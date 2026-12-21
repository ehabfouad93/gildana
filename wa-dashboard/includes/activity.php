<?php
declare(strict_types=1);

/**
 * Activity log: who did what in an account.
 *
 * Every change in the dashboard is a form sent (POST), and every client page passes through
 * client/_init.php (admin pages through admin/_init.php). So one hook there — activity_capture()
 * — records all of them, including pages added later, instead of each page remembering to.
 * What it says: the page and its action ("Lead Qualifier · Send now"), the thing it was done to
 * (by its id, with its name read BEFORE the page runs, so a deletion still has a name), the
 * fields sent (secrets never), and the message the page showed back ("Sent now: 5 new …").
 *
 * The same action on the same thing within two minutes — an editor autosaving — folds into one
 * row with a count, rather than a hundred rows nobody can read.
 *
 * Logging must never break the page: everything here swallows its own errors.
 */

function activity_ready(): bool
{
    static $ok = null;
    if ($ok === null) { try { $ok = (bool) db_val("SHOW TABLES LIKE 'activity_log'"); } catch (Throwable $e) { $ok = false; } }
    return $ok;
}

/** Page file → what people call that part of the app. */
function activity_areas(): array
{
    return [
        'qualifiers.php' => 'Lead Qualifier', 'qualifier_edit.php' => 'Lead Qualifier', 'leads.php' => 'Lead Qualifier · leads', 'qualifier_report.php' => 'Lead Qualifier · report',
        'automations.php' => 'Automations', 'automation_edit.php' => 'Automation', 'automation_report.php' => 'Automation · report', 'automation_data.php' => 'Automation · data',
        'agents.php' => 'AI agents', 'agent_edit.php' => 'AI agent', 'agent_web.php' => 'AI agent · website',
        'campaigns.php' => 'Campaigns', 'campaign_new.php' => 'Campaign', 'campaign_social.php' => 'Messenger / Instagram campaign', 'report.php' => 'Campaign · report', 'failed.php' => 'Campaign · failed',
        'templates.php' => 'Templates', 'template_new.php' => 'Template',
        'contacts.php' => 'Contacts', 'lists.php' => 'Lists', 'contact_search.php' => 'Contacts',
        'email.php' => 'Email', 'email_campaign_new.php' => 'Email campaign', 'email_template_edit.php' => 'Email template', 'email_report.php' => 'Email · report',
        'sms.php' => 'SMS', 'settings.php' => 'Settings', 'social.php' => 'Facebook & Instagram', 'team.php' => 'Team', 'billing.php' => 'Billing',
        'apps.php' => 'Connected apps', 'google_sheet.php' => 'Google Sheets', 'meta_leads.php' => 'Facebook lead forms', 'comments.php' => 'Comments',
        'crm.php' => 'CRM', 'crm_lead.php' => 'CRM · lead', 'crm_import.php' => 'CRM · import', 'crm_team.php' => 'CRM · team', 'crm_rules.php' => 'CRM · rules',
        'crm_setup.php' => 'CRM · setup', 'crm_messages.php' => 'CRM · messages', 'crm_calendar.php' => 'CRM · calendar', 'crm_events.php' => 'CRM · events',
        'crm_materials.php' => 'CRM · materials', 'crm_manage.php' => 'CRM · requests', 'crm_integrations.php' => 'CRM · integrations',
        'profile.php' => 'Profile', 'my_whatsapp.php' => 'My WhatsApp', 'diagnostics.php' => 'Health check', 'inbox.php' => 'Inbox',
        'login.php' => 'Sign-in', 'logout.php' => 'Sign-in',
        'clients.php' => 'Admin · clients', 'client.php' => 'Admin · client', 'plans.php' => 'Admin · plans', 'rates.php' => 'Admin · rates', 'requests.php' => 'Admin · requests',
        'open_workspace.php' => 'Admin · open workspace', 'exit_workspace.php' => 'Admin · leave workspace',
    ];
}

/** What a page's id points at: [type, SQL for its name (one ? = id, client-scoped where it can be)]. */
function activity_target_rule(string $page): ?array
{
    $flow = "SELECT name FROM flows WHERE id=? AND client_id=?";
    return match ($page) {
        'qualifiers.php', 'qualifier_edit.php', 'leads.php', 'qualifier_report.php' => ['qualifier', $flow],
        'automations.php', 'automation_edit.php', 'automation_report.php', 'automation_data.php' => ['automation', $flow],
        'agents.php', 'agent_edit.php', 'agent_web.php' => ['agent', $flow],
        'campaigns.php', 'campaign_new.php', 'campaign_social.php', 'report.php', 'failed.php', 'email_report.php' => ['campaign', "SELECT name FROM campaigns WHERE id=? AND client_id=?"],
        'templates.php', 'template_new.php' => ['template', "SELECT wa_name FROM templates WHERE id=? AND client_id=?"],
        'email_template_edit.php' => ['email_template', "SELECT name FROM email_templates WHERE id=? AND client_id=?"],
        'lists.php' => ['list', "SELECT name FROM contact_lists WHERE id=? AND client_id=?"],
        'contacts.php', 'crm.php', 'crm_lead.php' => ['contact', "SELECT COALESCE(NULLIF(name,''), phone_e164) FROM contacts WHERE id=? AND client_id=?"],
        'team.php', 'crm_team.php' => ['user', "SELECT email FROM users WHERE id=? AND client_id=?"],
        'client.php', 'open_workspace.php' => ['client', "SELECT name FROM clients WHERE id=? AND (? IS NULL OR 1)"],
        default => null,
    };
}

/** Field names never written down, whatever their value. */
function activity_secret_field(string $k): bool
{
    return (bool) preg_match('/pass|secret|token|api_?key|apikey|private|credential|cvv|card|otp|_enc$/i', $k);
}

/** "send_now" → "Send now". */
function activity_words(string $s): string
{
    $s = trim(str_replace(['_', '-'], ' ', $s));
    return $s === '' ? '' : mb_strtoupper(mb_substr($s, 0, 1)) . mb_substr($s, 1);
}

/** The posted fields, short: name=value, secrets and bulky values left out. */
function activity_fields(array $post): string
{
    $skip = ['csrf_token', 'action', 'ajax', 'id', 'MAX_FILE_SIZE'];
    $out = [];
    foreach ($post as $k => $v) {
        $k = (string) $k;
        if (in_array($k, $skip, true)) continue;
        if (activity_secret_field($k)) { $out[] = $k . '=•••'; continue; }
        if (is_array($v)) {
            $flat = [];
            array_walk_recursive($v, function ($x) use (&$flat) { if (is_scalar($x) && (string) $x !== '') $flat[] = (string) $x; });
            $val = count($flat) . ' value' . (count($flat) === 1 ? '' : 's') . (count($flat) && count($flat) <= 5 && mb_strlen(implode(', ', $flat)) <= 80 ? ': ' . implode(', ', $flat) : '');
        } else {
            $val = (string) $v;
            if (mb_strlen($val) > 80) $val = mb_substr($val, 0, 77) . '…';
            $val = preg_replace('/\s+/u', ' ', $val);
        }
        if ($val === '' || $val === '0 values') continue;
        $out[] = $k . '=' . $val;
    }
    foreach ($_FILES as $k => $f) if (!empty($f['name']) && is_string($f['name'])) $out[] = $k . '=file "' . mb_substr($f['name'], 0, 60) . '"';
    return mb_substr(implode(' · ', $out), 0, 2000);
}

/**
 * Write one row. $ev: page, action, target_type, target_id, target_name, detail, result, ok,
 * client_id, user_id, user_email, as_admin. Folds a repeat (same who/what/target within 2 min).
 */
function activity_write(array $ev): void
{
    if (!activity_ready()) return;
    try {
        $cid = isset($ev['client_id']) && $ev['client_id'] !== null ? (int) $ev['client_id'] : null;
        $uid = isset($ev['user_id']) && $ev['user_id'] ? (int) $ev['user_id'] : null;
        $page = mb_substr((string) ($ev['page'] ?? ''), 0, 64);
        $action = mb_substr((string) ($ev['action'] ?? ''), 0, 64);
        $tt = isset($ev['target_type']) ? mb_substr((string) $ev['target_type'], 0, 32) : null;
        $tid = isset($ev['target_id']) && $ev['target_id'] ? (int) $ev['target_id'] : null;
        $ok = !empty($ev['ok']) ? 1 : 0;
        $prev = db_val("SELECT id FROM activity_log WHERE user_id <=> ? AND client_id <=> ? AND page=? AND action=? AND target_id <=> ? AND ok=?
                          AND last_at > NOW() - INTERVAL 2 MINUTE ORDER BY id DESC LIMIT 1", [$uid, $cid, $page, $action, $tid, $ok]);
        if ($prev) {
            db_run("UPDATE activity_log SET repeats=repeats+1, last_at=NOW(), result=COALESCE(?, result), detail=COALESCE(?, detail) WHERE id=?",
                [isset($ev['result']) && $ev['result'] !== '' ? mb_substr((string) $ev['result'], 0, 500) : null,
                 isset($ev['detail']) && $ev['detail'] !== '' ? (string) $ev['detail'] : null, (int) $prev]);
            return;
        }
        db_run("INSERT INTO activity_log (client_id,user_id,user_email,as_admin,page,action,target_type,target_id,target_name,detail,result,ok,ip,created_at,last_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(),NOW())", [
            $cid, $uid, isset($ev['user_email']) ? mb_substr((string) $ev['user_email'], 0, 190) : null, !empty($ev['as_admin']) ? 1 : 0,
            $page, $action, $tt, $tid, isset($ev['target_name']) && $ev['target_name'] !== '' ? mb_substr((string) $ev['target_name'], 0, 190) : null,
            isset($ev['detail']) && $ev['detail'] !== '' ? (string) $ev['detail'] : null,
            isset($ev['result']) && $ev['result'] !== '' ? mb_substr((string) $ev['result'], 0, 500) : null,
            $ok, mb_substr((string) ($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45) ?: null,
        ]);
    } catch (Throwable $e) { /* never break the page over its log */ }
}

/** Record one thing by hand (sign-in, a background step a page wants named). */
function activity_log(string $page, string $action, array $extra = []): void
{
    $u = function_exists('current_user') ? current_user() : null;
    activity_write($extra + [
        'page' => $page, 'action' => $action,
        'client_id' => $extra['client_id'] ?? ($GLOBALS['CLIENT']['id'] ?? ($u['client_id'] ?? null)),
        'user_id' => $u['id'] ?? null, 'user_email' => $u['email'] ?? null,
        'as_admin' => ($u['role'] ?? '') === 'admin', 'ok' => $extra['ok'] ?? true,
    ]);
}

/**
 * The hook: on a form sent to a dashboard page, note who/what/which now, and write it when the
 * page has finished — with what the page said back and whether it worked.
 */
function activity_capture(?array $client): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' || !activity_ready()) return;
    $page = basename((string) ($_SERVER['SCRIPT_NAME'] ?? ''));
    // Not user decisions: file transfers, read-outs, the Inbox's own message log (it records the sender).
    if (in_array($page, ['upload_media.php', 'media.php', 'material_file.php', 'inbox.php', 'notices.php', 'push_subscribe.php', 'prefs.php'], true)) return;
    $action = (string) ($_POST['action'] ?? ($_POST['act'] ?? ($_POST['do'] ?? '')));
    // Read-only calls made with POST (a status check, a count, a preview): not actions.
    if (preg_match('/^(sheet_status|status|count|preview|search|poll|check|list|ping|load|fetch_|get_|lookup|estimate|test_preview)/i', $action)) return;
    $u = function_exists('current_user') ? current_user() : null;
    if (!$u) return;

    $id = (int) ($_POST['id'] ?? ($_GET['id'] ?? ($_POST['flow_id'] ?? ($_POST['campaign_id'] ?? ($_POST['contact_id'] ?? 0)))));
    $cid = $client ? (int) $client['id'] : null;
    $rule = activity_target_rule($page);
    $name = null;
    if ($rule && $id > 0) {
        try { $name = db_val($rule[1], [$id, $cid]); } catch (Throwable $e) { $name = null; }
        if ($name === false) $name = null;
    }
    $flashBefore = count((array) ($_SESSION['flash'] ?? []));
    $ev = [
        'page' => $page, 'action' => $action, 'client_id' => $cid,
        'user_id' => $u['id'], 'user_email' => $u['email'] ?? null, 'as_admin' => ($u['role'] ?? '') === 'admin',
        'target_type' => $rule[0] ?? null, 'target_id' => $id ?: null, 'target_name' => $name,
        'detail' => activity_fields($_POST),
    ];
    register_shutdown_function(function () use ($ev, $flashBefore) {
        // What the page showed back: its newest message from this request, if it set one.
        $fl = array_slice((array) ($_SESSION['flash'] ?? []), $flashBefore);
        $last = $fl ? end($fl) : null;
        $code = http_response_code() ?: 200;
        $ok = $code < 400 && !($last && in_array($last['type'] ?? '', ['error', 'danger'], true));
        $result = $last ? (string) ($last['msg'] ?? '') : ($code >= 400 ? 'Refused (' . $code . ')' : '');
        // An AJAX action has no message to show: the page can name its outcome (activity_result()).
        if (!empty($GLOBALS['ACTIVITY_RESULT'])) $result = (string) $GLOBALS['ACTIVITY_RESULT'];
        // Renamed by this very save: show the name it has now (a deleted one keeps its old name).
        if (!empty($ev['target_id']) && ($rule = activity_target_rule($ev['page']))) {
            try { $n = db_val($rule[1], [(int) $ev['target_id'], $ev['client_id']]); if ($n !== false && $n !== null && $n !== '') $ev['target_name'] = $n; } catch (Throwable $e) {}
        }
        // A new thing has an id only after the page made it: a redirect to ?id=N says which.
        if (empty($ev['target_id'])) {
            foreach (headers_list() as $h) if (stripos($h, 'Location:') === 0 && preg_match('/[?&]id=(\d+)/', $h, $m)) {
                $ev['target_id'] = (int) $m[1];
                $rule = activity_target_rule($ev['page']);
                if ($rule) { try { $n = db_val($rule[1], [(int) $m[1], $ev['client_id']]); if ($n !== false && $n !== null) $ev['target_name'] = $n; } catch (Throwable $e) {} }
                break;
            }
        }
        activity_write($ev + ['ok' => $ok, 'result' => strip_tags($result)]);
    });
}

/** What an action did, when the page answers with JSON rather than a message ("Switched on"). */
function activity_result(string $text): void { $GLOBALS['ACTIVITY_RESULT'] = $text; }

/** One row, in words: "Lead Qualifier · Send now". */
function activity_what(array $r): string
{
    $area = activity_areas()[(string) $r['page']] ?? activity_words(preg_replace('/\.php$/', '', (string) $r['page']));
    $act = activity_words((string) $r['action']);
    return $area . ($act !== '' ? ' · ' . $act : ' · Save');
}

/** Link to the thing a row is about, when there is a page for it. */
function activity_target_url(array $r, string $base = ''): string
{
    $id = (int) ($r['target_id'] ?? 0);
    $page = [
        'qualifier' => 'qualifier_edit.php', 'automation' => 'automation_edit.php', 'agent' => 'agent_edit.php',
        'campaign' => 'report.php', 'email_template' => 'email_template_edit.php', 'contact' => 'crm_lead.php',
    ][(string) ($r['target_type'] ?? '')] ?? '';
    return $id && $page !== '' ? $base . $page . '?id=' . $id : '';
}

/**
 * The log, filtered: [rows, total]. $f: user, area (page file or prefix), q (words), from, to,
 * type + target (one thing's history), failed (only what went wrong). $clientId null = every account.
 */
function activity_query(?int $clientId, array $f, int $limit = 100, int $offset = 0): array
{
    if (!activity_ready()) return [[], 0];
    $w = ['1=1']; $p = [];
    if ($clientId !== null) { $w[] = 'a.client_id=?'; $p[] = $clientId; }
    elseif (!empty($f['client'])) { $w[] = 'a.client_id=?'; $p[] = (int) $f['client']; }
    if (!empty($f['user'])) { $w[] = 'a.user_id=?'; $p[] = (int) $f['user']; }
    if (!empty($f['area'])) {
        $pages = array_keys(array_filter(activity_areas(), fn($a) => $a === $f['area'] || str_starts_with($a, $f['area'] . ' ·')));
        if ($pages) { $w[] = 'a.page IN (' . implode(',', array_fill(0, count($pages), '?')) . ')'; array_push($p, ...$pages); }
    }
    if (!empty($f['type']) && !empty($f['target'])) { $w[] = 'a.target_type=? AND a.target_id=?'; $p[] = (string) $f['type']; $p[] = (int) $f['target']; }
    if (!empty($f['failed'])) $w[] = 'a.ok=0';
    if (!empty($f['from'])) { $w[] = 'a.created_at >= ?'; $p[] = $f['from'] . ' 00:00:00'; }
    if (!empty($f['to']))   { $w[] = 'a.created_at <= ?'; $p[] = $f['to'] . ' 23:59:59'; }
    if (trim((string) ($f['q'] ?? '')) !== '') {
        foreach (preg_split('/\s+/u', trim((string) $f['q'])) as $word) {
            $w[] = "CONCAT_WS(' ', a.page, a.action, a.target_name, a.detail, a.result, a.user_email) LIKE ?";
            $p[] = '%' . addcslashes($word, '%_\\') . '%';
        }
    }
    $where = implode(' AND ', $w);
    $total = (int) db_val("SELECT COUNT(*) FROM activity_log a WHERE $where", $p);
    $rows = db_all("SELECT a.*, u.name AS user_name, c.name AS client_name FROM activity_log a
                      LEFT JOIN users u ON u.id=a.user_id LEFT JOIN clients c ON c.id=a.client_id
                     WHERE $where ORDER BY a.id DESC LIMIT " . (int) $limit . " OFFSET " . (int) $offset, $p);
    return [$rows, $total];
}

/**
 * What the account's own records say about one item, for its History: when it was made, last
 * saved, started and finished, and what it sent day by day. The records keep no "who", but they
 * cover the time before the log existed — and what the system did by itself since.
 * [['at' => datetime, 'what' => text, 'result' => text], …] newest first.
 */
function activity_record_events(int $clientId, string $type, int $id): array
{
    $ev = [];
    $add = function ($at, string $what, string $result = '') use (&$ev) { if ($at) $ev[] = ['at' => (string) $at, 'what' => $what, 'result' => $result]; };
    try {
        if (in_array($type, ['qualifier', 'automation', 'agent'], true)) {
            $f = db_row("SELECT * FROM flows WHERE id=? AND client_id=?", [$id, $clientId]);
            if (!$f) return [];
            $add($f['created_at'], 'Created', preg_match('/\(copy( \d+)?\)\s*$/i', (string) $f['name']) ? 'Made as a copy of another one' : '');
            if (!empty($f['updated_at']) && $f['updated_at'] !== $f['created_at']) $add($f['updated_at'], 'Last saved', 'Now ' . ($f['status'] === 'active' ? 'switched on' : ($f['status'] === 'paused' ? 'switched off' : (string) $f['status'])));
            foreach (db_all("SELECT DATE(created_at) d, MIN(created_at) at, COUNT(*) n FROM flow_runs WHERE flow_id=? AND created_at > NOW() - INTERVAL 90 DAY GROUP BY DATE(created_at) ORDER BY d DESC LIMIT 60", [$id]) as $r)
                $add($r['at'], $type === 'qualifier' ? 'Leads added' : 'Conversations started', number_format((int) $r['n']) . ($type === 'qualifier' ? ' lead' : ' conversation') . ((int) $r['n'] === 1 ? '' : 's') . ' on ' . date('d M', strtotime((string) $r['d'])));
            foreach (db_all("SELECT DATE(created_at) d, MIN(created_at) at, SUM(status<>'failed') ok, SUM(status='failed') bad FROM flow_messages WHERE flow_id=? AND created_at > NOW() - INTERVAL 90 DAY GROUP BY DATE(created_at) ORDER BY d DESC LIMIT 60", [$id]) as $r)
                $add($r['at'], 'Messages sent', number_format((int) $r['ok']) . ' sent' . ((int) $r['bad'] ? ', ' . number_format((int) $r['bad']) . ' failed' : '') . ' on ' . date('d M', strtotime((string) $r['d'])));
        } elseif ($type === 'campaign') {
            $c = db_row("SELECT c.*, t.wa_name FROM campaigns c LEFT JOIN templates t ON t.id=c.template_id WHERE c.id=? AND c.client_id=?", [$id, $clientId]);
            if (!$c) return [];
            $add($c['created_at'], 'Created', number_format((int) $c['total_count']) . ' recipient' . ((int) $c['total_count'] === 1 ? '' : 's') . (!empty($c['wa_name']) ? ' · template ' . $c['wa_name'] : ''));
            if (!empty($c['scheduled_at'])) $add($c['created_at'], 'Scheduled', 'for ' . date('d M Y, H:i', strtotime((string) $c['scheduled_at'])));
            $add($c['started_at'], 'Sending started');
            $add($c['completed_at'], 'Finished', number_format((int) $c['sent_count']) . ' sent · ' . number_format((int) $c['delivered_count']) . ' delivered · ' . number_format((int) $c['read_count']) . ' read · ' . number_format((int) $c['failed_count']) . ' failed');
            if (in_array((string) $c['status'], ['paused', 'cancelled'], true)) $add($c['completed_at'] ?: $c['started_at'] ?: $c['created_at'], 'Now ' . $c['status']);
        } elseif ($type === 'template') {
            $t = db_row("SELECT * FROM templates WHERE id=? AND client_id=?", [$id, $clientId]);
            if ($t) $add($t['synced_at'], 'Last synced from Meta', 'Status ' . strtolower((string) $t['status']));
        } elseif ($type === 'list') {
            $l = db_row("SELECT * FROM contact_lists WHERE id=? AND client_id=?", [$id, $clientId]);
            if ($l) $add($l['created_at'], 'Created');
        }
    } catch (Throwable $e) {}
    usort($ev, fn($a, $b) => strcmp($b['at'], $a['at']));
    return $ev;
}

/** An item's own name, from its table, for the History heading. */
function activity_item_name(int $clientId, string $type, int $id): string
{
    $sql = ['qualifier' => "SELECT name FROM flows WHERE id=? AND client_id=?", 'automation' => "SELECT name FROM flows WHERE id=? AND client_id=?",
            'agent' => "SELECT name FROM flows WHERE id=? AND client_id=?", 'campaign' => "SELECT name FROM campaigns WHERE id=? AND client_id=?",
            'template' => "SELECT wa_name FROM templates WHERE id=? AND client_id=?", 'list' => "SELECT name FROM contact_lists WHERE id=? AND client_id=?"][$type] ?? null;
    if (!$sql) return '';
    try { return (string) (db_val($sql, [$id, $clientId]) ?: ''); } catch (Throwable $e) { return ''; }
}

/** The History button for an item's row in its list (account admins only). */
function activity_button(string $type, int $id, string $cls = 'btn btn-ghost btn-sm'): string
{
    if (function_exists('is_client_admin') && !is_client_admin()) return '';
    return '<a class="' . e($cls) . '" href="activity.php?type=' . e($type) . '&amp;target=' . $id . '" title="Who changed, sent or switched this, and when">History</a>';
}

/**
 * The page body (filters + table), shared by Settings → Activity log and Admin → Activity.
 * $clientId null: every account, with an account column and filter. $base: link prefix to client pages.
 */
function activity_render(?int $clientId, string $base = ''): void
{
    if (!activity_ready()) { echo '<div class="alert warn">The activity log starts once the latest update is installed (database migration 087).</div>'; return; }
    $f = ['user' => (int) ($_GET['user'] ?? 0), 'area' => trim((string) ($_GET['area'] ?? '')), 'q' => trim((string) ($_GET['q'] ?? '')),
          'from' => preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) ($_GET['from'] ?? '')) ? (string) $_GET['from'] : '',
          'to' => preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) ($_GET['to'] ?? '')) ? (string) $_GET['to'] : '',
          'type' => preg_replace('/[^a-z_]/', '', (string) ($_GET['type'] ?? '')), 'target' => (int) ($_GET['target'] ?? 0),
          'failed' => !empty($_GET['failed']), 'client' => (int) ($_GET['client'] ?? 0)];
    $page = max(1, (int) ($_GET['p'] ?? 1)); $per = 100;
    [$rows, $total] = activity_query($clientId, $f, $per, ($page - 1) * $per);
    $scope = $clientId ?? ($f['client'] ?: null);
    $users = db_all("SELECT DISTINCT a.user_id id, COALESCE(NULLIF(u.name,''), a.user_email) n FROM activity_log a LEFT JOIN users u ON u.id=a.user_id
                      WHERE a.user_id IS NOT NULL" . ($scope ? " AND a.client_id=" . (int) $scope : '') . " ORDER BY n LIMIT 300");
    $areas = array_values(array_unique(array_map(fn($a) => explode(' · ', $a)[0], activity_areas())));
    sort($areas);
    $clients = $clientId === null ? db_all("SELECT id, name FROM clients ORDER BY name") : [];
    $targetName = '';
    $recEvents = [];
    if ($f['type'] && $f['target']) {
        $recClient = $clientId ?? ($f['client'] ?: (int) db_val("SELECT client_id FROM activity_log WHERE target_type=? AND target_id=? AND client_id IS NOT NULL LIMIT 1", [$f['type'], $f['target']]));
        $targetName = ($recClient ? activity_item_name((int) $recClient, $f['type'], $f['target']) : '')
            ?: (string) (db_val("SELECT target_name FROM activity_log WHERE target_type=? AND target_id=? AND target_name IS NOT NULL" . ($clientId !== null ? " AND client_id=" . (int) $clientId : '') . " ORDER BY id DESC LIMIT 1", [$f['type'], $f['target']]) ?: ('#' . $f['target']));
        if ($recClient) $recEvents = activity_record_events((int) $recClient, $f['type'], $f['target']);
    }
    $firstAt = db_val("SELECT MIN(created_at) FROM activity_log" . ($clientId !== null ? " WHERE client_id=" . (int) $clientId : ''));
    $qs = fn(array $o) => '?' . http_build_query(array_filter(array_merge($_GET, $o), fn($v) => $v !== '' && $v !== null && $v !== 0 && $v !== false));
    if (!activity_ready()) { echo '<div class="alert warn">The activity log starts once the latest update is installed (database migration 087).</div>'; return; }
    ?>
<style>
.act-f{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px}
.act-f>label.field{display:flex;flex-direction:column;gap:4px;margin:0}.act-f>label.field .lbl{margin:0}
.act-f input,.act-f select{width:auto;min-width:130px;height:38px}
.act-f .act-chk{display:inline-flex;flex-direction:row;align-items:center;gap:6px;font-weight:400;margin:0;height:38px;white-space:nowrap}
.act-f .act-chk input{width:auto;min-width:0;height:auto;margin:0}
@media (max-width:640px){.act-f>label.field{flex:1 1 45%;min-width:0}.act-f input,.act-f select{width:100%;min-width:0;height:auto}.act-f .act-chk{height:auto}}
.act-t td{vertical-align:top;font-size:13px}.act-t .act-d{font-size:11.5px;color:var(--muted);margin-top:3px;word-break:break-word;max-width:520px}
.act-t .act-r{font-size:12px;margin-top:3px}.act-t .act-bad{color:var(--danger,#c0392b)}.act-rep{font-size:11px;color:var(--muted)}
.act-time{white-space:nowrap;font-variant-numeric:tabular-nums}
</style>
<?php if ($targetName !== ''): ?><div class="alert info" style="font-size:12.5px">History of <strong><?= e($targetName) ?></strong> — <a href="<?= e($qs(['type' => '', 'target' => '', 'p' => ''])) ?>">show everything</a></div><?php endif; ?>
<form class="act-f" method="get">
  <?php if ($f['type'] && $f['target']): ?><input type="hidden" name="type" value="<?= e($f['type']) ?>"><input type="hidden" name="target" value="<?= (int) $f['target'] ?>"><?php endif; ?>
  <?php if ($clientId === null): ?><label class="field"><span class="lbl">Account</span><select name="client"><option value="">All</option><?php foreach ($clients as $c): ?><option value="<?= (int) $c['id'] ?>" <?= $f['client'] === (int) $c['id'] ? 'selected' : '' ?>><?= e((string) $c['name']) ?></option><?php endforeach; ?></select></label><?php endif; ?>
  <label class="field"><span class="lbl">Who</span><select name="user"><option value="">Everyone</option><?php foreach ($users as $us): ?><option value="<?= (int) $us['id'] ?>" <?= $f['user'] === (int) $us['id'] ? 'selected' : '' ?>><?= e((string) $us['n']) ?></option><?php endforeach; ?></select></label>
  <label class="field"><span class="lbl">Where</span><select name="area"><option value="">Anywhere</option><?php foreach ($areas as $a): ?><option <?= $f['area'] === $a ? 'selected' : '' ?>><?= e($a) ?></option><?php endforeach; ?></select></label>
  <label class="field"><span class="lbl">From</span><input type="date" name="from" value="<?= e($f['from']) ?>"></label>
  <label class="field"><span class="lbl">To</span><input type="date" name="to" value="<?= e($f['to']) ?>"></label>
  <label class="field" style="flex:1 1 200px"><span class="lbl">Search</span><input type="search" name="q" value="<?= e($f['q']) ?>" placeholder="a name, a word…" style="width:100%"></label>
  <label class="act-chk"><input type="checkbox" name="failed" value="1" <?= $f['failed'] ? 'checked' : '' ?>> Only what failed</label>
  <button class="btn btn-primary btn-sm">Filter</button>
  <?php if (array_filter($f)): ?><a class="btn btn-ghost btn-sm" href="?">Clear</a><?php endif; ?>
</form>
<div class="card card-flush"><div class="table-wrap"><table class="data act-t">
  <thead><tr><th>When</th><?php if ($clientId === null): ?><th>Account</th><?php endif; ?><th>Who</th><th>What</th><th>On</th></tr></thead>
  <tbody>
  <?php if (!$rows): ?><tr><td colspan="<?= $clientId === null ? 5 : 4 ?>"><div class="empty">No one has changed anything here<?= array_filter($f) ? ' for these filters' : '' ?> since the log started<?= $firstAt ? ' (' . e(date('d M Y, H:i', strtotime((string) $firstAt))) . ')' : ' — every change made from now on shows here' ?>.<?= $recEvents ? ' What the records show is below.' : ' Older activity: open an item\'s History from its list — Lead Qualifier, Campaigns, Automations.' ?></div></td></tr><?php endif; ?>
  <?php foreach ($rows as $r):
    $who = trim((string) ($r['user_name'] ?? '')) ?: (string) ($r['user_email'] ?? '') ?: '—';
    $url = $clientId !== null ? activity_target_url($r, $base) : '';
  ?>
    <tr>
      <td class="act-time" title="<?= e((string) $r['created_at']) ?>"><?= e(date('d M, H:i', strtotime((string) $r['created_at']))) ?>
        <?php if ((int) $r['repeats'] > 1): ?><div class="act-rep">×<?= (int) $r['repeats'] ?> until <?= e(date('H:i', strtotime((string) $r['last_at']))) ?></div><?php endif; ?></td>
      <?php if ($clientId === null): ?><td><?= e((string) ($r['client_name'] ?? '—')) ?></td><?php endif; ?>
      <td><a href="<?= e($qs(['user' => (int) $r['user_id'], 'p' => ''])) ?>" style="color:inherit"><?= e($who) ?></a><?= (int) $r['as_admin'] ? ' <span class="pill gray" title="A platform admin working inside this account">admin</span>' : '' ?></td>
      <td><strong<?= (int) $r['ok'] ? '' : ' class="act-bad"' ?>><?= (int) $r['ok'] ? '' : '✕ ' ?><?= e(activity_what($r)) ?></strong>
        <?php if (trim((string) ($r['result'] ?? '')) !== ''): ?><div class="act-r<?= (int) $r['ok'] ? '' : ' act-bad' ?>"><?= e((string) $r['result']) ?></div><?php endif; ?>
        <?php if (trim((string) ($r['detail'] ?? '')) !== ''): ?><div class="act-d"><?= e((string) $r['detail']) ?></div><?php endif; ?></td>
      <td><?php if ($r['target_id']): $tn = (string) ($r['target_name'] ?? '') ?: ('#' . $r['target_id']); ?>
          <?= $url !== '' ? '<a href="' . e($url) . '">' . e($tn) . '</a>' : e($tn) ?>
          <div><a class="act-rep" href="<?= e($qs(['type' => (string) $r['target_type'], 'target' => (int) $r['target_id'], 'p' => ''])) ?>">its history</a></div>
        <?php else: ?><span class="text-muted">—</span><?php endif; ?></td>
    </tr>
  <?php endforeach; ?>
  </tbody></table></div></div>
<?php if ($total > $per): ?>
<div style="display:flex;gap:8px;align-items:center;margin-top:10px;font-size:13px">
  <?php if ($page > 1): ?><a class="btn btn-ghost btn-sm" href="<?= e($qs(['p' => $page - 1])) ?>">← Newer</a><?php endif; ?>
  <span class="text-muted"><?= number_format(($page - 1) * $per + 1) ?>–<?= number_format(min($total, $page * $per)) ?> of <?= number_format($total) ?></span>
  <?php if ($page * $per < $total): ?><a class="btn btn-ghost btn-sm" href="<?= e($qs(['p' => $page + 1])) ?>">Older →</a><?php endif; ?>
</div>
<?php endif; ?>
<?php if ($recEvents): ?>
<h3 style="margin:22px 0 4px;font-size:15px">From the records</h3>
<p class="text-muted" style="font-size:12px;margin:0 0 10px">When it was made, saved, started and what it sent — including before the log started. The records do not say who.</p>
<div class="card card-flush"><div class="table-wrap"><table class="data act-t">
  <thead><tr><th>When</th><th>What</th></tr></thead><tbody>
  <?php foreach ($recEvents as $r): ?>
    <tr><td class="act-time"><?= e(date('d M Y, H:i', strtotime($r['at']))) ?></td>
        <td><strong><?= e($r['what']) ?></strong><?php if ($r['result'] !== ''): ?><div class="act-r"><?= e($r['result']) ?></div><?php endif; ?></td></tr>
  <?php endforeach; ?>
  </tbody></table></div></div>
<?php endif;
}
