<?php
declare(strict_types=1);
/**
 * Unified message log + live Inbox helpers (WhatsApp-style two-way conversations).
 * Every inbound (webhook) and outbound (automation/agent/manual/campaign) message is
 * recorded in `messages`; the Inbox UIs read threads from here and can reply within the
 * 24-hour customer-service window.
 */
require_once __DIR__ . '/crypto.php';
require_once __DIR__ . '/whatsapp.php';
require_once __DIR__ . '/channel.php';
require_once __DIR__ . '/credits.php';
require_once __DIR__ . '/crm.php';
require_once __DIR__ . '/sending.php';
require_once __DIR__ . '/inbox_media.php';     // pictures, voice notes and files people send
require_once __DIR__ . '/replies.php';         // which campaign or automation step an answer belongs to

/** Record one message. Returns the row id. $opts: type, wamid, status, error, source.
 *  Never throws — logging must not break sending if the `messages` table is missing
 *  (e.g. migration 008 not yet applied). */
function msg_log(int $clientId, int $contactId, string $direction, string $body, array $opts = []): int
{
    try {
        $cols = ['client_id', 'contact_id', 'direction', 'type', 'body', 'wa_message_id', 'status',
                 'error_title', 'source'];
        $vals = [$clientId, $contactId, $direction, (string) ($opts['type'] ?? 'text'), $body,
                 $opts['wamid'] ?? null, $opts['status'] ?? null,
                 // Meta's raw wording, kept so an unrecognised code still shows something truthful.
                 $opts['error'] ?? null, $opts['source'] ?? null];

        /* Columns added by later migrations:
             error_code     what the Inbox explains the failure from
             source_ref_id  what to re-run to send it again (campaign_messages / flow_runs id)
             template_id    which template it was, so a resend works with nothing queued

           Written only once they exist, because a deploy is a pull and THEN a migrate. In
           between, naming them throws — and the catch below swallows it, silently dropping
           every message this was asked to record. */
        foreach ([
            'error_code'    => isset($opts['error_code']) && $opts['error_code'] !== ''
                                 ? substr((string) $opts['error_code'], 0, 32) : null,
            'source_ref_id' => isset($opts['ref']) && (int) $opts['ref'] > 0 ? (int) $opts['ref'] : null,
            'template_id'   => isset($opts['template_id']) && (int) $opts['template_id'] > 0
                                 ? (int) $opts['template_id'] : null,
            // Who sent it by hand, and through which number — see includes/sending.php.
            'sent_by_user_id' => isset($opts['sent_by']) && (int) $opts['sent_by'] > 0 ? (int) $opts['sent_by'] : null,
            'via'             => isset($opts['via']) && $opts['via'] !== '' ? substr((string) $opts['via'], 0, 20) : null,
            // Which WhatsApp number (line) — see includes/numbers.php. Not on Messenger / Instagram.
            'line'            => isset($opts['line']) && $opts['line'] !== '' ? substr((string) $opts['line'], 0, 12) : null,
            // A picture, voice note, video or file: where to fetch it (includes/inbox_media.php).
            'media_ref'       => isset($opts['media_ref']) && $opts['media_ref'] !== '' ? substr((string) $opts['media_ref'], 0, 255) : null,
            'media_mime'      => isset($opts['media_mime']) && $opts['media_mime'] !== '' ? substr((string) $opts['media_mime'], 0, 100) : null,
            'media_name'      => isset($opts['media_name']) && $opts['media_name'] !== '' ? substr((string) $opts['media_name'], 0, 255) : null,
            // Messenger / Instagram: the channel, and Meta's id for the message. An automation step
            // that went out on a routed channel says so without being told (channel_route()).
            'channel'         => isset($opts['channel']) && $opts['channel'] !== '' ? (string) $opts['channel']
                                 : (function_exists('channel_route') && channel_route() && $direction === 'out' ? (string) channel_route()['channel'] : 'whatsapp'),
            'ext_id'          => isset($opts['ext']) && $opts['ext'] !== '' ? substr((string) $opts['ext'], 0, 190)
                                 : (function_exists('channel_route') && channel_route() && $direction === 'out' && !empty($opts['wamid']) ? substr((string) $opts['wamid'], 0, 190) : null),
        ] as $col => $val) {
            if (!db_has_column('messages', $col)) continue;
            $cols[] = $col; $vals[] = $val;
        }

        $ph = implode(',', array_fill(0, count($cols), '?'));
        // 'at': when it really happened — messages fetched afterwards from Facebook / Instagram keep their own time.
        $at = isset($opts['at']) && strtotime((string) $opts['at']) ? date('Y-m-d H:i:s', strtotime((string) $opts['at'])) : null;
        $cols[] = 'created_at'; $vals[] = $at ?? date('Y-m-d H:i:s');
        $id = db_insert(
            "INSERT INTO messages (" . implode(',', $cols) . ") VALUES ({$ph},?)",
            $vals
        );
        if (!empty($opts['line']) && function_exists('wa_line_touch')) wa_line_touch($contactId, (string) $opts['line']);
        if (!empty($opts['quiet'])) return $id;          // history being filled in: no response times, no rescoring
        // A person answering a lead — the sales report's first-response time.
        if ($direction === 'out' && ($opts['status'] ?? '') !== 'failed') {
            crm_mark_response($contactId, (string) ($opts['source'] ?? ''));
            if (in_array((string) ($opts['source'] ?? ''), ['manual', 'crm'], true)) crm_touch($contactId);
        }
        // They wrote to us: a warmer lead. Cheap enough to do per message; a no-op off the pipeline.
        if ($direction === 'in' && function_exists('crm_rescore')) crm_rescore($contactId);
        return $id;
    } catch (Throwable $e) {
        error_log('msg_log skipped: ' . $e->getMessage());
        return 0;
    }
}

/** Within the 24h window (free-form text allowed) of the contact's last inbound? */
function inbox_window_open(array $contact, array $client = []): bool
{
    // The 24-hour rule belongs to Meta's Cloud API. A personal number sends ordinary
    // messages, so an agent can always reply from the Inbox on that channel.
    if ($client && function_exists('channel_is_personal') && channel_is_personal($client)) return true;
    // Several numbers: the window is per number — they must have written to THIS number.
    if ($client && isset($client['__line']) && function_exists('wa_lines_ready') && wa_lines_ready() && !empty($contact['id'])) {
        $last = db_val("SELECT MAX(created_at) FROM messages WHERE contact_id=? AND direction='in' AND line=?", [(int) $contact['id'], (string) $client['__line']]);
        return $last && strtotime((string) $last) > time() - 86400;
    }
    $last = $contact['last_inbound_at'] ?? null;
    return $last && strtotime((string) $last) > time() - 86400;
}

/**
 * Several WhatsApp numbers: each customer has one conversation per number (the Admin's choice),
 * keyed by the line. With one number, nothing changes — one conversation per customer.
 */
function inbox_split(array $client): bool
{
    if (!function_exists('wa_lines_ready') || !wa_lines_ready()) return false;
    // Business numbers only: a salesperson's own phone was always part of the one conversation.
    // A disconnected or removed number keeps its conversations apart too, so they can be hidden.
    return count(array_filter(array_keys(wa_lines($client)), fn($k) => $k[0] !== 'u')) > 1 || inbox_offline_lines($client);
}

/**
 * The account's numbers that are not working now: disconnected (a phone unlinked, an API number
 * without its token) or removed in Settings. Their conversations leave everyone's Inbox; an Admin
 * can still pick them in the number filter. [line => ['label', 'phone', 'state' => off|removed]]
 */
function inbox_offline_lines(array $client): array
{
    if (!function_exists('wa_lines_ready') || !wa_lines_ready()) return [];
    $cache = &$GLOBALS['__ib_offline']; $cache ??= [];
    $ck = (int) $client['id'];
    if (isset($cache[$ck])) return $cache[$ck];
    $out = [];
    foreach (wa_lines($client) as $k => $l) {
        if (!$l['ready']) $out[$k] = ['label' => $l['label'], 'phone' => $l['phone'], 'state' => 'off'];
    }
    foreach (wa_numbers_for((int) $client['id'], false) as $n) {
        if ((int) $n['active']) continue;
        $out['n' . $n['id']] = ['label' => trim((string) $n['label']) ?: 'Removed number',
                                'phone' => wa_pretty_phone($n['kind'] === 'cloud' ? $n['display_phone'] : $n['msisdn']), 'state' => 'removed'];
    }
    return $cache[$ck] = $out;
}

/** An Admin of the account (or of the platform): sees disconnected numbers' conversations on request. */
function inbox_is_admin(): bool
{
    return function_exists('is_client_admin') && is_client_admin();
}

/** A line's state for the Inbox: connected, off (not connected) or removed. */
function inbox_line_state(array $client, string $line): string
{
    if ($line === '' || $line[0] === 'u') return 'connected';
    return inbox_offline_lines($client)[$line]['state'] ?? 'connected';
}

/** The lines this person's Inbox shows: every one, or only the number the Admin gave them. NULL = all. */
/** The numbers a person was given in the Inbox on the Team page, or null = not chosen. */
function inbox_lines_of(array $u): ?array
{
    $v = $u['inbox_lines'] ?? null;
    if ($v === null) return null;
    return array_values(array_filter(array_map('trim', explode(',', (string) $v)), fn($k) => $k !== '' && wa_line_valid($k)));
}

function inbox_visible_lines(array $client): ?array
{
    $u = function_exists('sending_user') ? sending_user() : null;
    if (!$u || ($u['role'] ?? '') === 'admin') return null;
    // Chosen on the Team page ("Sees in the Inbox"): every number, or exactly those numbers.
    if (($u['inbox_lines'] ?? null) === '*') return null;
    $chosen = inbox_lines_of($u);
    if ($chosen !== null) return array_values(array_intersect($chosen, array_keys(wa_lines($client, true))));
    if (in_array((string) ($u['send_via'] ?? ''), ['', 'any', 'none'], true)) return null;
    return array_keys(wa_lines_for_user($client, $u));
}

/** The linked phones this person may sync from the Inbox: ready, and visible to them. */
function inbox_sync_lines(array $client): array
{
    if (!function_exists('wa_lines') || !wa_lines_ready()) return [];
    $vis = inbox_visible_lines($client);
    $u = function_exists('sending_user') ? sending_user() : null;
    $out = [];
    foreach (wa_lines($client, true) as $k => $l) {
        if ($l['kind'] !== 'personal' || !$l['ready']) continue;
        if ($k[0] === 'u' && $u && ($u['role'] ?? '') !== 'admin' && !(function_exists('is_client_admin') && is_client_admin()) && $k !== 'u' . (int) $u['id']) continue;
        if ($vis !== null && $k[0] !== 'u' && !in_array($k, $vis, true)) continue;
        $out[$k] = $l;
    }
    return $out;
}

/** For the Sync button: whether any of those phones is being synced now, and how far it got. */
function inbox_sync_progress(array $client): ?array
{
    $lines = inbox_sync_lines($client);
    if (!$lines) return null;
    require_once __DIR__ . '/pw_history.php';
    if (!pw_history_ready()) return null;
    $ph = implode(',', array_fill(0, count($lines), '?'));
    $run = db_row("SELECT COUNT(*) n, COALESCE(SUM(imported),0) imported FROM pw_history WHERE client_id=? AND line IN ($ph) AND status IN ('queued','running')",
                  array_merge([(int) $client['id']], array_keys($lines)));
    return ['running' => (int) $run['n'] > 0, 'imported' => (int) $run['imported']];
}

/**
 * What the Inbox shows for a person. WhatsApp sometimes hides a customer's number behind an
 * internal id (an "@lid" address); until the real number is known the contact is filed under that
 * id's digits, which are not a phone number and must not be shown as one. Nor is a "name" that is
 * only digits. The real number replaces the id as soon as WhatsApp reveals it (webhook_personal.php,
 * pw_history.php).
 */
function inbox_person(array &$r): void
{
    $jid = (string) ($r['wa_jid'] ?? '');
    $phone = (string) ($r['phone_e164'] ?? '');
    $lid = str_ends_with($jid, '@lid') ? (preg_replace('/\D+/', '', explode('@', $jid)[0]) ?? '') : '';
    $r['no_number'] = $lid !== '' && ($phone === '' || $phone === $lid);
    if ($r['no_number']) $r['phone_e164'] = '';
    $name = trim((string) ($r['name'] ?? ''));
    if ($name !== '' && preg_match('/^\+?[\d\s-]{7,}$/', $name) && ($r['no_number'] || preg_replace('/\D+/', '', $name) === $lid || preg_replace('/\D+/', '', $name) === $phone)) $r['name'] = '';
    unset($r['wa_jid']);
}

/**
 * The Inbox's "From" filter: only the people a campaign was sent to (c<id>) or who went through an
 * automation (f<id>) — and, with $replied, only those who answered it. SQL on the contact `c`.
 * @return array{0:string, 1:array}
 */
/** The Inbox's Tag / List filter for this request (set by the threads call). */
function inbox_contact_filter(?array $set = null): array
{
    static $f = ['tag' => '', 'list' => 0, 'ad' => ''];
    if ($set !== null) $f = ['tag' => mb_substr(trim((string) ($set['tag'] ?? '')), 0, 60), 'list' => max(0, (int) ($set['list'] ?? 0)),
                             'ad' => mb_substr(trim((string) ($set['ad'] ?? '')), 0, 190)];
    return $f;
}

function inbox_from_sql(int $clientId, string $from, bool $replied): array
{
    // Tag / List first: it applies with or without a campaign or automation picked.
    $cf = inbox_contact_filter();
    if ($cf['ad'] !== '') {
        [$as, $ap] = inbox_ad_campaign_sql($clientId, $cf['ad']);
        inbox_contact_filter(['ad' => ''] + $cf);                    // the rest, then put it back
        try { [$rs, $rp] = inbox_from_sql($clientId, $from, $replied); } finally { inbox_contact_filter($cf); }
        return [$as . $rs, array_merge($ap, $rp)];
    }
    if ($cf['tag'] !== '' || $cf['list'] > 0) {
        require_once __DIR__ . '/contacts.php';
        if ($cf['list'] > 0 && !db_val("SELECT 1 FROM contact_lists WHERE id=? AND client_id=?", [$cf['list'], $clientId])) return [' AND 0', []];
        [$cs, $cp] = contact_filter_sql('c.id', $cf);
        [$fs, $fp] = inbox_from_sql_inner($clientId, $from, $replied);
        return [$cs . $fs, array_merge($cp, $fp)];
    }
    return inbox_from_sql_inner($clientId, $from, $replied);
}

/** Contacts Meta's ads brought, as SQL over `contacts c`: an ad or campaign id, or a Meta platform. */
function inbox_meta_origin_sql(): string
{
    return "(COALESCE(c.meta_campaign_id,'')<>'' OR COALESCE(c.meta_ad_id,'')<>'' OR c.platform IN ('facebook','instagram','messenger','whatsapp_ad','meta'))";
}

/**
 * The people of one Meta ad campaign, by its name in Ads Manager: the campaign that first brought
 * them, any later one they came back from (a comment, a message, a WhatsApp ad), or the campaign
 * of the ad they clicked when only the ad is known.
 */
function inbox_ad_campaign_sql(int $clientId, string $name): array
{
    $or = []; $p = [];
    if (db_has_column('contacts', 'campaign')) { $or[] = '(c.campaign=? AND ' . inbox_meta_origin_sql() . ')'; $p[] = $name; }
    if (db_has_column('meta_ad_map', 'campaign_name')) {
        $or[] = "(COALESCE(c.meta_ad_id,'')<>'' AND EXISTS (SELECT 1 FROM meta_ad_map am WHERE am.client_id=c.client_id AND am.ad_id=c.meta_ad_id AND am.campaign_name=?))"; $p[] = $name;
        if (db_has_column('contact_sources', 'campaign_id')) {
            $or[] = "EXISTS (SELECT 1 FROM contact_sources cs JOIN meta_ad_map am2 ON am2.client_id=cs.client_id AND am2.campaign_id=cs.campaign_id AND am2.campaign_name=?
                              WHERE cs.contact_id=c.id AND cs.client_id=c.client_id AND cs.campaign_id<>'')"; $p[] = $name;
        }
    }
    return $or ? [' AND (' . implode(' OR ', $or) . ')', $p] : [' AND 0', []];
}

/** The Meta ad campaigns the account's conversations came from: [[name, n (people), last], …], latest first. */
function inbox_ad_campaigns(int $clientId): array
{
    if (!db_has_column('contacts', 'campaign')) return [];
    $q = ["SELECT c.campaign name, c.id contact_id, COALESCE(c.referred_at, c.created_at) at FROM contacts c WHERE c.client_id=? AND COALESCE(c.campaign,'')<>'' AND " . inbox_meta_origin_sql()];
    $p = [$clientId];
    if (db_has_column('meta_ad_map', 'campaign_name')) {
        $q[] = "SELECT am.campaign_name, c.id, COALESCE(c.referred_at, c.created_at) FROM contacts c JOIN meta_ad_map am ON am.client_id=c.client_id AND am.ad_id=c.meta_ad_id
                 WHERE c.client_id=? AND COALESCE(am.campaign_name,'')<>''"; $p[] = $clientId;
        if (db_has_column('contact_sources', 'campaign_id')) {
            $q[] = "SELECT am.campaign_name, cs.contact_id, cs.created_at FROM contact_sources cs JOIN meta_ad_map am ON am.client_id=cs.client_id AND am.campaign_id=cs.campaign_id
                     WHERE cs.client_id=? AND cs.campaign_id<>'' AND COALESCE(am.campaign_name,'')<>''"; $p[] = $clientId;
        }
    }
    try {
        // Only people with a conversation, and only those this user may see.
        [$scope, $sp] = crm_scope('co');
        return db_all("SELECT x.name, COUNT(DISTINCT x.contact_id) n, MAX(x.at) last FROM (" . implode(' UNION ALL ', $q) . ") x JOIN contacts co ON co.id=x.contact_id
                        WHERE EXISTS (SELECT 1 FROM messages m WHERE m.client_id=co.client_id AND m.contact_id=co.id){$scope}
                        GROUP BY x.name ORDER BY last DESC LIMIT 200", array_merge($p, $sp));
    } catch (Throwable $e) { error_log('inbox_ad_campaigns: ' . $e->getMessage()); return []; }
}

function inbox_from_sql_inner(int $clientId, string $from, bool $replied): array
{
    if (!preg_match('/^([cf])(\d+)$/', $from, $m)) return ['', []];
    $id = (int) $m[2];
    $ok = function_exists('replies_ready') && replies_ready();
    if ($m[1] === 'c') {
        if (!db_val("SELECT 1 FROM campaigns WHERE id=? AND client_id=?", [$id, $clientId])) return [' AND 0', []];
        return $replied && $ok
            ? [" AND EXISTS (SELECT 1 FROM reply_events re WHERE re.campaign_id=? AND re.contact_id=c.id)", [$id]]
            : [" AND EXISTS (SELECT 1 FROM campaign_messages fx WHERE fx.campaign_id=? AND fx.contact_id=c.id AND fx.sent_at IS NOT NULL)", [$id]];
    }
    if (!db_val("SELECT 1 FROM flows WHERE id=? AND client_id=?", [$id, $clientId])) return [' AND 0', []];
    return $replied && $ok
        ? [" AND EXISTS (SELECT 1 FROM reply_events re WHERE re.flow_id=? AND re.contact_id=c.id)", [$id]]
        : [" AND EXISTS (SELECT 1 FROM flow_runs fx WHERE fx.flow_id=? AND fx.contact_id=c.id)", [$id]];
}

/**
 * What the "From" filter offers: the latest campaigns and the account's automations, each with a
 * second line that tells apart things with the same name (when it was sent, what kind it is).
 * [campaigns => [c<id> => [label, sub]], flows => [f<id> => [label, sub]]]
 */
function inbox_from_options(int $clientId): array
{
    $out = ['campaigns' => [], 'flows' => []];
    try {
        foreach (db_all("SELECT id, name, created_at, sent_count FROM campaigns WHERE client_id=? AND COALESCE(sent_count,0) > 0 ORDER BY id DESC LIMIT 60", [$clientId]) as $c) {
            $out['campaigns']['c' . $c['id']] = ['label' => (string) $c['name'], 'sub' => date('j M Y', strtotime((string) $c['created_at'])) . ' · ' . number_format((int) $c['sent_count']) . ' sent'];
        }
        foreach (db_all("SELECT f.id, f.name, f.kind, f.status, f.created_at, (SELECT COUNT(*) FROM flow_runs r WHERE r.flow_id=f.id) runs
                           FROM flows f WHERE f.client_id=? AND f.kind IN ('bot','qualifier') ORDER BY (f.status='active') DESC, f.id DESC LIMIT 100", [$clientId]) as $f) {
            $out['flows']['f' . $f['id']] = ['label' => (string) $f['name'],
                'sub' => ($f['kind'] === 'qualifier' ? 'Lead Qualifier' : 'Automation') . ' · ' . ($f['status'] === 'active' ? 'on' : 'off') . ' · ' . number_format((int) $f['runs']) . ' people · made ' . date('j M Y', strtotime((string) $f['created_at']))];
        }
    } catch (Throwable $e) {}
    return $out;
}

/** Thread list for a client: newest conversation first, with unread counts. */
function inbox_threads(int $clientId, string $q = '', int $limit = 200, string $channel = '', string $lineFilter = '', string $from = '', bool $replied = false): array
{
    $client = db_row("SELECT * FROM clients WHERE id=?", [$clientId]) ?: ['id' => $clientId];
    if (inbox_split($client)) return inbox_threads_split($client, $q, $limit, $channel, $lineFilter, $from, $replied);
    $params = [$clientId];
    $search = '';
    [$fSql, $fP] = inbox_from_sql($clientId, $from, $replied);
    $social = db_has_column('contacts', 'fb_psid');
    if ($q !== '') {
        $search = " AND (c.name LIKE ? OR c.phone_e164 LIKE ?" . ($social ? " OR c.ig_username LIKE ?" : '') . ")";
        array_push($params, "%$q%", "%$q%"); if ($social) $params[] = "%$q%";
    }
    // One channel's conversations: anyone who has written or been written to on it.
    if ($social && in_array($channel, ['whatsapp', 'messenger', 'instagram', 'web'], true)) {
        $search .= " AND EXISTS (SELECT 1 FROM messages xc WHERE xc.client_id=c.client_id AND xc.contact_id=c.id AND xc.channel=?)";
        $params[] = $channel;
    }
    $search .= $fSql; $params = array_merge($params, $fP);
    $sx = $social ? ', c.fb_psid IS NOT NULL has_fb, c.ig_sid IS NOT NULL has_ig, c.ig_username' : '';
    $mx = $social ? ', m.channel last_channel' : '';
    // A salesperson sees the conversations of their own leads, and nobody else's.
    [$scope, $sp] = crm_scope('c');
    $search .= $scope; $params = array_merge($params, $sp);
    $limit = max(1, min(500, $limit));
    /* Newest conversations first: the last message id per contact comes straight off the
       (client_id, contact_id, id) index, the page of them is picked, and only then are the
       unread counts worked out — for those rows alone. Counting unread for every contact before
       sorting took minutes on an account with 20,000 conversations. */
    $params = array_merge([$clientId], $params);
    $cidSql = (int) $clientId;
    $rows = db_all(
        "SELECT t.*, m.body last_body, m.direction last_dir, m.type last_type, m.created_at last_at{$mx},
                (SELECT COUNT(*) FROM messages mi
                   WHERE mi.client_id=? AND mi.contact_id=t.contact_id AND mi.direction='in' AND COALESCE(mi.source,'')<>'history'
                     AND mi.created_at > COALESCE(t.inbox_read_at,'2000-01-01')) unread
           FROM (SELECT c.id contact_id, c.phone_e164, c.name, c.wa_jid, c.last_inbound_at, c.inbox_read_at, lm.mat{$sx}
                   FROM (SELECT contact_id, MAX(created_at) mat FROM messages WHERE client_id=? GROUP BY contact_id) lm
                   JOIN contacts c ON c.id = lm.contact_id
                  WHERE c.client_id=?{$search}
                  ORDER BY lm.mat DESC
                  LIMIT {$limit}) t
           JOIN messages m ON m.id = (SELECT x.id FROM messages x WHERE x.client_id={$cidSql} AND x.contact_id=t.contact_id
                                       ORDER BY x.created_at DESC, x.id DESC LIMIT 1)
          ORDER BY t.mat DESC, m.id DESC",
        array_merge([$clientId], $params)
    );
    $hide = function_exists('crm_phone_hidden') && crm_phone_hidden();
    foreach ($rows as &$r) {
        unset($r['inbox_read_at'], $r['mat']);
        inbox_person($r);
        // The Inbox adds the "+" itself; a hidden number arrives already masked, without it.
        if ($hide && (string) $r['phone_e164'] !== '') $r['phone_e164'] = ltrim(crm_phone_mask((string) $r['phone_e164']), '+');
        $r['phone_e164'] = (string) ($r['phone_e164'] ?? '');
        $r['last_channel'] = (string) ($r['last_channel'] ?? 'whatsapp');
    }
    unset($r);
    // "[audio]" in the list reads like a fault; say what it is.
    $label = ['[audio]' => '🎤 Voice note', '[voice]' => '🎤 Voice note', '[image]' => '📷 Photo', '[video]' => '🎥 Video',
              '[document]' => '📎 File', '[sticker]' => 'Sticker'];
    foreach ($rows as &$r) $r['last_body'] = $label[(string) $r['last_body']] ?? $r['last_body'];
    unset($r);
    return $rows;
}

/**
 * The thread list when the account has several numbers: one row per customer AND number.
 * Messenger / Instagram / SMS messages (no line) make a thread of their own ('').
 */
function inbox_threads_split(array $client, string $q, int $limit, string $channel, string $lineFilter, string $from = '', bool $replied = false): array
{
    $clientId = (int) $client['id'];
    $where = ''; $p = [];
    [$fSql, $fP] = inbox_from_sql($clientId, $from, $replied);
    $where .= $fSql; $p = array_merge($p, $fP);
    if ($q !== '') { $where .= " AND (c.name LIKE ? OR c.phone_e164 LIKE ? OR c.ig_username LIKE ?)"; array_push($p, "%$q%", "%$q%", "%$q%"); }
    if (in_array($channel, ['messenger', 'instagram', 'web'], true)) {
        $where .= " AND lm.ln='' AND EXISTS (SELECT 1 FROM messages xc WHERE xc.client_id=c.client_id AND xc.contact_id=c.id AND xc.channel=?)"; $p[] = $channel;
    }
    elseif ($channel === 'whatsapp') { $where .= " AND lm.ln<>''"; }
    if ($lineFilter !== '' && wa_line_valid($lineFilter)) { $where .= " AND lm.ln=?"; $p[] = $lineFilter; }
    // A number that is not working now: gone from the Inbox, except for an Admin who picks it.
    $off = array_keys(inbox_offline_lines($client));
    if ($lineFilter !== '' && in_array($lineFilter, $off, true) && inbox_is_admin()) $off = [];
    if ($off) { $where .= " AND lm.ln NOT IN (" . implode(',', array_fill(0, count($off), '?')) . ")"; $p = array_merge($p, $off); }
    $vis = inbox_visible_lines($client);
    if ($vis !== null) { $where .= " AND (lm.ln='' OR lm.ln IN (" . ($vis ? implode(',', array_fill(0, count($vis), '?')) : "'-'") . "))"; $p = array_merge($p, $vis); }
    [$scope, $sp] = crm_scope('c');
    $where .= $scope; $p = array_merge($p, $sp);
    $limit = max(1, min(500, $limit));
    $rows = db_all(
        "SELECT t.*, m.body last_body, m.direction last_dir, m.type last_type, m.created_at last_at, m.channel last_channel,
                (SELECT COUNT(*) FROM messages mi
                  WHERE mi.client_id=? AND mi.contact_id=t.contact_id AND COALESCE(mi.line,'')=t.line AND mi.direction='in' AND COALESCE(mi.source,'')<>'history'
                    AND mi.created_at > COALESCE(t.read_at, '2000-01-01')) unread
           FROM (SELECT c.id contact_id, c.phone_e164, c.name, c.wa_jid, c.last_inbound_at, c.fb_psid IS NOT NULL has_fb, c.ig_sid IS NOT NULL has_ig, c.ig_username,
                        lm.ln line, lm.mat, COALESCE(ir.read_at, c.inbox_read_at) read_at
                   FROM (SELECT contact_id, COALESCE(line,'') ln, MAX(created_at) mat FROM messages WHERE client_id=? GROUP BY contact_id, COALESCE(line,'')) lm
                   JOIN contacts c ON c.id = lm.contact_id
                   LEFT JOIN inbox_reads ir ON ir.contact_id = lm.contact_id AND ir.line = lm.ln
                  WHERE c.client_id=?{$where}
                  ORDER BY lm.mat DESC LIMIT {$limit}) t
           JOIN messages m ON m.id = (SELECT x.id FROM messages x WHERE x.client_id={$clientId} AND x.contact_id=t.contact_id AND COALESCE(x.line,'')=t.line
                                       ORDER BY x.created_at DESC, x.id DESC LIMIT 1)
          ORDER BY t.mat DESC, m.id DESC",
        array_merge([$clientId, $clientId, $clientId], $p));
    $hide = function_exists('crm_phone_hidden') && crm_phone_hidden();
    $label = ['[audio]' => '🎤 Voice note', '[voice]' => '🎤 Voice note', '[image]' => '📷 Photo', '[video]' => '🎥 Video', '[document]' => '📎 File', '[sticker]' => 'Sticker'];
    foreach ($rows as &$r) {
        unset($r['read_at'], $r['mat']);
        inbox_person($r);
        if ($hide && (string) $r['phone_e164'] !== '') $r['phone_e164'] = ltrim(crm_phone_mask((string) $r['phone_e164']), '+');
        $r['phone_e164'] = (string) ($r['phone_e164'] ?? '');
        $r['last_channel'] = (string) ($r['last_channel'] ?? 'whatsapp');
        $r['line_label'] = $r['line'] !== '' ? wa_line_label($client, (string) $r['line']) : 'Messenger, Instagram, SMS & Website';
        $r['last_body'] = $label[(string) $r['last_body']] ?? $r['last_body'];
    }
    unset($r);
    return $rows;
}

/**
 * A sent template for the thread: the template's parts with the words that were actually sent in
 * place of the body, and each card's sample values in place of its variables. NULL when the
 * template is only text (the plain bubble already says everything).
 */
function inbox_template_view(array $components, string $sentBody): ?array
{
    $out = []; $rich = false;
    $fill = function (string $text, array $samples): string {
        return (string) preg_replace_callback('/\{\{\s*(\d+)\s*\}\}/', fn($m) => (string) ($samples[(int) $m[1] - 1] ?? $m[0]), $text);
    };
    $media = function (array $c): array {
        $h = ['type' => 'HEADER', 'format' => strtoupper((string) ($c['format'] ?? 'TEXT'))];
        if ($h['format'] === 'TEXT') $h['text'] = (string) ($c['text'] ?? '');
        else $h['_media'] = function_exists('wa_component_media') ? wa_component_media($c) : '';
        return $h;
    };
    $buttons = fn(array $c): array => ['type' => 'BUTTONS', 'buttons' => array_map(
        fn($b) => ['type' => strtoupper((string) ($b['type'] ?? '')), 'text' => (string) ($b['text'] ?? '')], array_values((array) ($c['buttons'] ?? [])))];
    foreach ($components as $c) {
        $t = strtoupper((string) ($c['type'] ?? ''));
        if ($t === 'HEADER') { $out[] = $media($c); $rich = $rich || strtoupper((string) ($c['format'] ?? 'TEXT')) !== 'TEXT'; }
        elseif ($t === 'BODY') $out[] = ['type' => 'BODY', 'text' => $sentBody !== '' ? $sentBody : (string) ($c['text'] ?? '')];
        elseif ($t === 'FOOTER' && isset($c['text'])) $out[] = ['type' => 'FOOTER', 'text' => (string) $c['text']];
        elseif ($t === 'BUTTONS') { $out[] = $buttons($c); $rich = true; }
        elseif ($t === 'LIMITED_TIME_OFFER') { $out[] = ['type' => $t, 'limited_time_offer' => ['text' => (string) ($c['limited_time_offer']['text'] ?? '')]]; $rich = true; }
        elseif ($t === 'CAROUSEL') {
            $cards = [];
            foreach ((array) ($c['cards'] ?? []) as $cd) {
                $cc = [];
                foreach ((array) ($cd['components'] ?? []) as $x) {
                    $xt = strtoupper((string) ($x['type'] ?? ''));
                    if ($xt === 'HEADER') $cc[] = $media($x);
                    elseif ($xt === 'BODY') $cc[] = ['type' => 'BODY', 'text' => $fill((string) ($x['text'] ?? ''), (array) ($x['example']['body_text'][0] ?? []))];
                    elseif ($xt === 'BUTTONS') $cc[] = $buttons($x);
                }
                $cards[] = ['components' => $cc];
            }
            $out[] = ['type' => 'CAROUSEL', 'cards' => $cards]; $rich = true;
        }
    }
    return $rich ? $out : null;
}

/**
 * The buttons (or list options) an automation message carried: ['kind' => 'buttons'|'list', 'items' => [titles], 'button' => list button].
 * Found through flow_messages — the same run and WhatsApp message id, else that run's step sent closest in time.
 */
function inbox_automation_buttons(array $m): ?array
{
    $run = (int) ($m['source_ref_id'] ?? 0);
    if ($run <= 0) return null;
    $wamid = (string) ($m['wa_message_id'] ?? '');
    $stepId = $wamid !== '' ? (int) db_val("SELECT step_id FROM flow_messages WHERE run_id=? AND wa_message_id=? LIMIT 1", [$run, $wamid]) : 0;
    if (!$stepId) {
        $stepId = (int) db_val("SELECT fm.step_id FROM flow_messages fm JOIN flow_steps s ON s.id=fm.step_id AND s.type IN ('buttons','list_msg')
                                 WHERE fm.run_id=? ORDER BY ABS(TIMESTAMPDIFF(SECOND, fm.created_at, ?)) LIMIT 1", [$run, (string) $m['created_at']]);
    }
    $step = $stepId ? db_row("SELECT type, config FROM flow_steps WHERE id=?", [$stepId]) : null;
    if (!$step) return null;
    $cfg = json_decode((string) $step['config'], true) ?: [];
    if ($step['type'] === 'buttons') {
        $items = array_values(array_filter(array_map(fn($b) => trim((string) ($b['title'] ?? '')), array_slice((array) ($cfg['buttons'] ?? []), 0, 3))));
        return $items ? ['kind' => 'buttons', 'items' => $items] : null;
    }
    if ($step['type'] === 'list_msg') {
        $items = array_values(array_filter(array_map(fn($o) => trim((string) ($o['title'] ?? '')), (array) ($cfg['options'] ?? []))));
        return $items ? ['kind' => 'list', 'items' => $items, 'button' => (string) ($cfg['button'] ?? 'Choose')] : null;
    }
    return null;
}

/** Messages in a thread after $afterId (ascending). */
function inbox_thread(int $clientId, int $contactId, int $afterId = 0, int $limit = 400, ?string $line = null): array
{
    $limit = max(1, min(1000, $limit));
    // One number's conversation ($line), or '' for Messenger / Instagram / SMS; NULL = everything.
    $lineSql = ''; $lineP = [];
    if ($line !== null && db_has_column('messages', 'line')) { $lineSql = " AND COALESCE(line,'')=?"; $lineP = [$line]; }

    /* Whether free text can still reach this contact at all. A failed TEXT message outside the
       24-hour window can never be resent as-is — WhatsApp accepts only templates there — so the
       thread must not offer a button whose single outcome is an error message. */
    $contact  = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [$contactId, $clientId]);
    $client   = $contact ? db_row("SELECT * FROM clients WHERE id=?", [$clientId]) : null;
    if ($client && $line !== null && $line !== '' && function_exists('wa_line_client')) $client = wa_line_client($client, $line) ?? $client;
    $windowOn = $contact && $client ? inbox_window_open($contact, $client) : true;

    // Same reason as msg_log below: between a pull and its migration these may not exist yet,
    // and a thread that will not load at all is far worse than one missing a Send again button.
    $extra = '';
    foreach (['error_code', 'source_ref_id', 'template_id', 'media_mime', 'media_name', 'wa_message_id', 'media_ref', 'media_path', 'via', 'channel', 'sent_by_user_id'] as $col) {
        if (db_has_column('messages', $col)) $extra .= ', ' . $col;
    }
    /* Opening a conversation shows its latest messages in the order they happened. Past chats
       brought in from a linked phone (pw_history.php) arrive after newer messages and so have
       higher ids — order by time, and keep them out of the "new since" poll, where they would
       otherwise land at the bottom as if they had just been sent. */
    $rows = $afterId > 0
        ? db_all("SELECT id, direction, type, body, status, error_title, source, created_at{$extra}
                    FROM messages WHERE client_id=? AND contact_id=? AND id>? AND COALESCE(source,'')<>'history'{$lineSql}
                   ORDER BY id ASC LIMIT {$limit}", array_merge([$clientId, $contactId, $afterId], $lineP))
        : array_reverse(db_all("SELECT id, direction, type, body, status, error_title, source, created_at{$extra}
                    FROM messages WHERE client_id=? AND contact_id=?{$lineSql}
                   ORDER BY created_at DESC, id DESC LIMIT {$limit}", array_merge([$clientId, $contactId], $lineP)));
    /* Meta's own wording is all the thread used to show — "This message was not delivered to
       maintain healthy ecosystem engagement" tells an agent nothing about whether the lead is
       reachable, whether it was their fault, or what to do next. Attach the plain-language
       explanation here so every caller of the thread gets the same answer. */
    /* Number each attempt at the same message. A resend that WhatsApp refuses again produces a
       NEW failed row identical to the first, so after a refresh the thread looked exactly as if
       the button had done nothing — the client could not tell "not retried" from "retried and
       refused". Attempts are linked by the queued item they re-ran (source + source_ref_id),
       which is exact; manual sends have no such item, so those fall back to the same body. */
    /* A picture, voice note, video or file: what it is and where the Inbox gets it. The body
       stays "[audio]" in the database; the thread shows a player instead. */
    $hasPhone = null;
    /* A template message: show what the customer got — its picture or video, buttons, footer and
       carousel cards — not only the words. Built from the template as it is now. */
    $tplCache = [];
    foreach ($rows as &$r) {
        $tid = (int) ($r['template_id'] ?? 0);
        if ($tid > 0 && ($r['direction'] ?? '') === 'out') {
            if (!array_key_exists($tid, $tplCache)) {
                $tc = db_val("SELECT components FROM templates WHERE id=? AND client_id=?", [$tid, $clientId]);
                $tplCache[$tid] = $tc ? (json_decode((string) $tc, true) ?: []) : [];
            }
            if ($tplCache[$tid] && ($view = inbox_template_view($tplCache[$tid], (string) $r['body']))) $r['tpl'] = $view;
        }
    }
    unset($r);
    foreach ($rows as &$r) {
        $kind = in_array($r['type'] ?? '', ['image', 'audio', 'voice', 'video', 'document', 'sticker'], true) ? ($r['type'] === 'voice' ? 'audio' : $r['type']) : null;
        if ($kind) {
            $r['media'] = ['kind' => $kind, 'url' => 'media.php?m=' . (int) $r['id'], 'name' => (string) ($r['media_name'] ?? ''),
                           'gone' => !inbox_media_fetchable($r, $hasPhone ??= (bool) db_val("SELECT personal_instance IS NOT NULL AND personal_instance<>'' FROM clients WHERE id=?", [$clientId]))];
            if (preg_match('/^\[\w+\]$/', (string) $r['body'])) $r['body'] = '';        // "[audio]" says nothing the player does not
        }
        /* An automation's buttons or list: the customer saw the buttons under the words, so the
           thread shows them too — taken from the step that sent it (its run and WhatsApp id). */
        if (($r['direction'] ?? '') === 'out' && ($r['source'] ?? '') === 'automation' && in_array($r['type'] ?? '', ['buttons', 'list'], true)
            && ($btns = inbox_automation_buttons($r))) $r['btns'] = $btns;
        // Where an outgoing message came from — which qualifier, automation, campaign or person.
        if (($r['direction'] ?? '') === 'out' && ($o = inbox_message_origin($clientId, $r))) $r['origin'] = $o;
        unset($r['wa_message_id'], $r['media_ref'], $r['media_path'], $r['via'], $r['sent_by_user_id']);
    }
    unset($r);

    $seen = [];
    foreach ($rows as &$r) {
        if (($r['direction'] ?? '') !== 'out') continue;
        $ref = (int) ($r['source_ref_id'] ?? 0);
        $key = $ref > 0 ? ($r['source'] ?? '') . ':' . $ref : 'body:' . md5((string) $r['body']);
        $seen[$key] = ($seen[$key] ?? 0) + 1;
        $r['attempt'] = $seen[$key];
    }
    unset($r);
    // A message that was retried is superseded by its later attempt: mark it so the thread can
    // quiet it down instead of showing two identical failures side by side.
    foreach ($rows as &$r) {
        if (($r['direction'] ?? '') !== 'out') continue;
        $ref = (int) ($r['source_ref_id'] ?? 0);
        $key = $ref > 0 ? ($r['source'] ?? '') . ':' . $ref : 'body:' . md5((string) $r['body']);
        $r['attempts_total'] = $seen[$key];
    }
    unset($r);

    foreach ($rows as &$r) {
        if (($r['status'] ?? '') !== 'failed') continue;
        $ex = wa_error_explain((string) ($r['error_code'] ?? ''), (string) ($r['error_title'] ?? ''));
        $r['error_label']  = $ex['label'];
        if ((int) ($r['attempt'] ?? 1) > 1) {
            // Say plainly that the resend DID happen. Otherwise it reads as a broken button.
            $r['error_label'] = 'Sent again — WhatsApp refused it again (attempt ' . (int) $r['attempt'] . ')';
        }
        $r['error_hint']   = strip_tags($ex['hint']);   // plain text: the thread escapes on render
        $r['error_action'] = $ex['action'];
        // Offer the button only when a resend can actually succeed AND we know what to re-run.
        /* Offered whenever the error can clear. A row with no source_ref_id still resends —
           inbox_resend() falls back to sending the text again, or to reopening the template
           picker — so withholding the button here would hide the feature from exactly the
           older messages that most need it. */
        /* A text message outside the window is the one 'later' error a resend cannot fix: the
           button would spend a click to say "use a template". Say that up front instead, and
           leave only the button that can actually work. */
        $textOutsideWindow = (string) ($r['type'] ?? 'text') === 'text' && !$windowOn;
        $r['can_resend']   = $ex['action'] === 'later' && !$textOutsideWindow;
        if ($textOutsideWindow) {
            $r['needs_template'] = true;
            $r['error_hint'] = 'This contact last wrote to you over 24 hours ago, so WhatsApp will '
                             . 'only accept an approved template now — sending the same text again '
                             . 'cannot work. Use "Try another template".';
        }

        /* The per-recipient cap is the one 'later' error with a real waiting period: WhatsApp
           clears it after roughly a day, and a resend before then returns the same error and
           spends another credit. Say how long is left rather than letting them find out by
           paying for it. The button still works — this is a warning, not a lock, because only
           the client knows whether the message is worth the gamble. */
        if (wa_error_is_capped((string) ($r['error_code'] ?? ''), (string) ($r['error_title'] ?? ''))) {
            $age = (time() - strtotime((string) $r['created_at'])) / 3600;
            if ($age < 24) $r['resend_wait'] = max(1, (int) ceil(24 - $age));
        }
    }
    unset($r);
    return $rows;
}

/**
 * What sent an outgoing message, for the thread: ['kind','label','name','url'] or null.
 * The Lead Qualifier / automation (by its run), the campaign (by its queued message), or the
 * person who sent it by hand. Cached per request: a thread repeats the same few sources.
 */
function inbox_message_origin(int $clientId, array $m): ?array
{
    static $cache = [];
    $src = (string) ($m['source'] ?? '');
    $ref = (int) ($m['source_ref_id'] ?? 0);
    $key = $src . ':' . $ref . ':' . (int) ($m['sent_by_user_id'] ?? 0) . ':' . (string) ($m['wa_message_id'] ?? '');
    if (array_key_exists($key, $cache)) return $cache[$key];
    $o = null;
    try {
        if (in_array($src, ['qualifier', 'automation', 'agent'], true) && $ref > 0) {
            $f = db_row("SELECT f.id, f.name, f.kind, r.enrol_key FROM flow_runs r JOIN flows f ON f.id=r.flow_id WHERE r.id=? AND r.client_id=?", [$ref, $clientId]);
            if ($f) {
                $kind = (string) $f['kind'];
                $o = ['kind' => $kind === 'qualifier' ? 'qualifier' : ($kind === 'agent' ? 'agent' : 'automation'),
                      'label' => $kind === 'qualifier' ? 'Lead Qualifier' : ($kind === 'agent' ? 'AI agent' : 'Automation'),
                      'name' => (string) $f['name'], 'id' => (int) $f['id'],
                      'url' => ($kind === 'qualifier' ? 'qualifier_edit.php?id=' : ($kind === 'agent' ? 'agent_edit.php?id=' : 'automation_edit.php?id=')) . (int) $f['id']];
                // A campaign's follow-up automation says so.
                if (preg_match('/^camp:(\d+):/', (string) ($f['enrol_key'] ?? ''), $cm)
                    && ($cn = db_val("SELECT name FROM campaigns WHERE id=? AND client_id=?", [(int) $cm[1], $clientId]))) $o['name'] .= ' (after campaign "' . $cn . '")';
                // Which step of it sent this message: its place in the automation and its kind.
                if (!empty($m['wa_message_id']) && ($sid = (int) db_val("SELECT step_id FROM flow_messages WHERE wa_message_id=? AND run_id=? LIMIT 1", [(string) $m['wa_message_id'], $ref]))) {
                    $st = db_row("SELECT id, type, sort FROM flow_steps WHERE id=?", [$sid]);
                    if ($st) {
                        $n = 1 + (int) db_val("SELECT COUNT(*) FROM flow_steps WHERE flow_id=? AND (sort < ? OR (sort = ? AND id < ?))", [(int) $f['id'], (int) $st['sort'], (int) $st['sort'], $sid]);
                        $o['name'] .= ' · step ' . $n . ' (' . str_replace('_', ' ', (string) $st['type']) . ')';
                    }
                }
            }
        } elseif ($src === 'campaign' && $ref > 0) {
            $c = db_row("SELECT c.id, c.name FROM campaign_messages cm JOIN campaigns c ON c.id=cm.campaign_id WHERE cm.id=? AND c.client_id=?", [$ref, $clientId]);
            if ($c) $o = ['kind' => 'campaign', 'label' => 'Campaign', 'name' => (string) $c['name'], 'id' => (int) $c['id'], 'url' => 'report.php?id=' . (int) $c['id']];
        }
        if (!$o && in_array($src, ['manual', 'crm'], true)) {
            $u = (int) ($m['sent_by_user_id'] ?? 0) ? db_row("SELECT name, email FROM users WHERE id=?", [(int) $m['sent_by_user_id']]) : null;
            $o = ['kind' => 'manual', 'label' => 'Sent by', 'name' => $u ? user_display_name($u) : 'a team member', 'url' => ''];
        }
        if (!$o && $src !== '' && $src !== 'inbound') {
            $o = ['kind' => $src, 'label' => ucfirst($src), 'name' => $ref > 0 ? '#' . $ref : '', 'url' => ''];
        }
    } catch (Throwable $e) { $o = null; }
    return $cache[$key] = $o;
}

/** Mark a thread read (clears its unread count). */
function inbox_mark_read(int $clientId, int $contactId, ?string $line = null): void
{
    if ($line !== null && db_has_column('messages', 'line')) {
        // Per conversation: keep the other numbers' threads as read (or unread) as they were.
        if (!db_val("SELECT 1 FROM contacts WHERE id=? AND client_id=?", [$contactId, $clientId])) return;
        db_run("INSERT IGNORE INTO inbox_reads (contact_id, line, read_at)
                SELECT DISTINCT m.contact_id, COALESCE(m.line,''), COALESCE(c.inbox_read_at, '2000-01-01')
                  FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.contact_id=?", [$contactId]);
        db_run("INSERT INTO inbox_reads (contact_id, line, read_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE read_at=NOW()", [$contactId, $line]);
    }
    db_run("UPDATE contacts SET inbox_read_at=NOW() WHERE id=? AND client_id=?", [$contactId, $clientId]);
}

/** Total unread across all threads for a client (for a nav badge). */
/**
 * Unread inbound messages. With $ownerId, only on that person's own leads — which is what a
 * salesperson's phone should count, or it would buzz with a number for colleagues' conversations.
 */
function inbox_unread_total(int $clientId, ?int $ownerId = null): int
{
    $own = $ownerId !== null ? ' AND c.owner_user_id = ?' : '';
    return (int) db_val(
        "SELECT COUNT(*) FROM messages m JOIN contacts c ON c.id=m.contact_id
          WHERE m.client_id=? AND m.direction='in' AND COALESCE(m.source,'')<>'history' AND m.created_at > COALESCE(c.inbox_read_at,'2000-01-01'){$own}",
        $ownerId !== null ? [$clientId, $ownerId] : [$clientId]
    );
}

/**
 * Whose count a subscription should see: a Sales user's own id, or NULL for the whole account.
 * Pushes and the service worker's badge both go through this, so they can never disagree.
 */
function push_scope_owner(?int $userId): ?int
{
    if (!$userId) return null;
    $u = db_row("SELECT client_role, role FROM users WHERE id=?", [$userId]);
    return $u && ($u['role'] ?? '') === 'client' && ($u['client_role'] ?? '') === 'sales' ? $userId : null;
}

/** Leads handed to this person recently that nobody has answered yet — "new lead for you". */
function push_new_leads(int $userId): int
{
    try {
        return (int) db_val("SELECT COUNT(*) FROM contacts WHERE owner_user_id=? AND first_response_at IS NULL
                               AND assigned_at > NOW() - INTERVAL 30 MINUTE", [$userId]);
    } catch (Throwable $e) {
        return 0;
    }
}

/** Shared AJAX endpoint for the Inbox UIs. Echoes JSON + exits if it handled a request. */
function inbox_handle_ajax(array $client): void
{
    $cid = (int) $client['id'];
    $a = (string) ($_GET['ajax'] ?? $_POST['ajax'] ?? '');
    if ($a === '') return;

    if ($a === 'threads') {
        inbox_contact_filter(['tag' => (string) ($_GET['tag'] ?? ''), 'list' => (int) ($_GET['list'] ?? 0), 'ad' => (string) ($_GET['ad'] ?? '')]);
        json_out(['ok' => true, 'threads' => inbox_threads($cid, trim((string) ($_GET['q'] ?? '')), 200, (string) ($_GET['ch'] ?? ''), (string) ($_GET['line'] ?? ''),
                                                           (string) ($_GET['from'] ?? ''), !empty($_GET['replied'])),
                  'split' => inbox_split($client), 'sync' => inbox_sync_progress($client)]);
    }
    /* Sync: bring in the linked phones' chats again (the one picked in the number filter, or all
       of them). Safe to repeat — every message is stored once (includes/pw_history.php). */
    if ($a === 'sync_history') {
        verify_csrf();
        if (function_exists('can_write') && !can_write()) json_out(['ok' => false, 'error' => 'You can only look at this account.']);
        $lines = inbox_sync_lines($client);
        $want = (string) ($_POST['line'] ?? '');
        if ($want !== '') $lines = array_intersect_key($lines, [$want => 1]);
        if (!$lines) json_out(['ok' => false, 'error' => 'There is no linked phone to sync. Link one in Settings → WhatsApp numbers.']);
        require_once __DIR__ . '/pw_history.php';
        $base = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: $client;
        foreach (array_keys($lines) as $ln) pw_history_start(wa_line_client($base, $ln) ?? $base, $ln, false, true);
        json_out(['ok' => true, 'message' => 'Syncing ' . (count($lines) === 1 ? reset($lines)['label'] : count($lines) . ' phones') . ' — chats appear here over the next minutes.',
                  'sync' => inbox_sync_progress($client)]);
    }
    /* Every action below names a contact. Check that this user may see it before any of them run:
       the thread list is scoped, but ids are guessable, and a salesperson must not be able to read
       or message a colleague's lead by typing its number into a request. Refused as not-found so
       guessing reveals nothing about which ids exist. */
    $cidReq = (int) ($_GET['contact'] ?? $_POST['contact'] ?? 0);
    if ($cidReq > 0) {
        $seen = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [$cidReq, $cid]);
        if (!$seen || !crm_can_see($seen)) json_out(['ok' => false, 'error' => 'Contact not found.']);
    }
    if ($a === 'optin_ask') {
        verify_csrf();
        if (function_exists('can_write') && !can_write()) json_out(['ok' => false, 'error' => 'You can only look at this account.']);
        require_once __DIR__ . '/social_campaigns.php';
        json_out(social_optin_request($client, (int) ($_POST['contact'] ?? 0), (string) ($_POST['title'] ?? ''), (string) ($_POST['frequency'] ?? 'WEEKLY')));
    }
    if ($a === 'resend') {
        $mid  = (int) ($_POST['message'] ?? 0);
        $mrow = db_row("SELECT c.* FROM messages m JOIN contacts c ON c.id=m.contact_id
                         WHERE m.id=? AND m.client_id=?", [$mid, $cid]);
        if (!$mrow || !crm_can_see($mrow)) json_out(['ok' => false, 'error' => 'Message not found.']);
    }

    if ($a === 'thread') {
        $contactId = (int) ($_GET['contact'] ?? 0);
        $after     = (int) ($_GET['after'] ?? 0);
        $contact = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [$contactId, $cid]);
        if (!$contact) json_out(['ok' => false]);
        // Several numbers: this conversation is one number's ('' = Messenger / Instagram / SMS).
        $split = inbox_split($client);
        $line = $split ? (string) ($_GET['line'] ?? '') : null;
        if ($line !== null && $line !== '' && !wa_line_valid($line)) json_out(['ok' => false]);
        $vis = $split ? inbox_visible_lines($client) : null;
        if ($line !== null && $line !== '' && $vis !== null && !in_array($line, $vis, true)) json_out(['ok' => false, 'error' => 'Contact not found.']);
        $lineState = $line !== null ? inbox_line_state($client, $line) : 'connected';
        if ($lineState !== 'connected' && !inbox_is_admin()) json_out(['ok' => false, 'error' => 'Contact not found.']);
        $msgs = inbox_thread($cid, $contactId, $after, 400, $line);
        inbox_mark_read($cid, $contactId, $line);
        // Every channel this person can be answered on, the one they last wrote on, and its 24-hour window.
        require_once __DIR__ . '/social.php';
        /* Which of this person's numbers the reply goes from. A linked phone (company or own) has no
           24-hour rule, so when the Business API window is closed and they may send from a phone,
           the phone is chosen — and they can switch in the reply box ("From"). */
        $fromLines = [];
        if ($line !== '' && function_exists('wa_lines_for_user') && wa_lines_ready() && !empty($contact['phone_e164'])) {
            foreach (wa_lines_for_user($client, sending_user()) as $k => $l) {
                if (!$l['ready']) continue;
                // In one number's conversation: that number, or a phone (which can always write).
                if ($line !== null && $k !== $line && $l['kind'] !== 'personal') continue;
                $lc = wa_line_client($client, $k);
                if (!$lc) continue;
                $fromLines[] = ['key' => $k, 'label' => $l['label'] . ($l['phone'] !== '' ? ' (' . $l['phone'] . ')' : ''), 'kind' => $l['kind'],
                                'open' => $l['kind'] === 'personal' || inbox_window_open($contact, $lc)];
            }
        }
        $want = null;
        if ($fromLines) {
            $byKey = array_column($fromLines, null, 'key');
            $last = (string) ($contact['last_line'] ?? '');
            if (isset($byKey[$last]) && $byKey[$last]['open']) $want = $last;                       // where they last talked, if it can reply
            elseif ($line !== null && isset($byKey[$line]) && $byKey[$line]['open']) $want = $line;   // this conversation's number
            else foreach ($fromLines as $fl) if ($fl['open']) { $want = $fl['key']; break; }        // else a number that can (a phone)
            $want ??= $line;
        } elseif ($line !== null && $line !== '') $want = $line;
        $s = sender_for($client, sending_user(), $want, $contact);
        // The website chat comes with the AI Chat Agent: there whenever this person chatted on the website.
        $reach = array_filter(social_reach($contact), fn($v, $ch) => $ch === 'web' || client_has_channel($client, $ch), ARRAY_FILTER_USE_BOTH);
        if ($line !== null) $reach = array_filter($reach, fn($v, $ch) => ($ch === 'whatsapp') === ($line !== ''), ARRAY_FILTER_USE_BOTH);
        $lastIn = db_has_column('messages', 'channel')
            ? (string) db_val("SELECT channel FROM messages WHERE client_id=? AND contact_id=? AND direction='in' ORDER BY id DESC LIMIT 1", [$cid, $contactId]) : '';
        $reply = isset($reach[$lastIn]) ? $lastIn : (array_key_first($reach) ?? 'whatsapp');
        $windows = [];
        foreach (array_keys($reach) as $ch) {
            $windows[$ch] = $ch === 'whatsapp' ? inbox_window_open($contact, $s['ok'] ? $s['client'] : $client) : social_window_open($contact, $ch);
        }
        $who = $contact; inbox_person($who);          // never WhatsApp's internal id as a number
        json_out([
            'ok' => true, 'messages' => $msgs,
            // Judged against the number THIS person sends from — own/company phone has no window.
            'window_open' => $windows[$reply] ?? inbox_window_open($contact, $s['ok'] ? $s['client'] : $client),
            'can_send'    => $reply !== 'whatsapp' || $s['ok'], 'send_error' => $reply !== 'whatsapp' || $s['ok'] ? '' : (string) $s['error'],
            'wa_can_send' => $s['ok'], 'wa_send_error' => $s['ok'] ? '' : (string) $s['error'],
            'wa_from' => count($fromLines) > 1 ? $fromLines : [], 'wa_line' => $s['line'] ?? null,
            'channels' => array_keys($reach), 'reply_channel' => $reply, 'windows' => $windows,
            'ig_username' => (string) ($contact['ig_username'] ?? ''),
            'in_crm' => $contact['stage_id'] !== null,
            'can_add_lead' => $contact['stage_id'] === null && function_exists('crm_enabled') && crm_enabled($client) && (!function_exists('can_write') || can_write()),
            // Messenger Marketing Messages: ask them, while they are inside the 24-hour window.
            'can_ask_optin' => !empty($contact['fb_psid']) && !empty($windows['messenger']) && function_exists('client_has_channel') && client_has_channel($client, 'social_mm')
                               && (!function_exists('can_write') || can_write())
                               && !db_val("SELECT 1 FROM social_optins WHERE client_id=? AND contact_id=? AND (status='active' OR asked_at > NOW() - INTERVAL 1 DAY)", [$cid, (int) $contact['id']]),
            'name' => (string) $who['name'], 'phone' => (string) $who['phone_e164'], 'no_number' => $who['no_number'],
            'line' => $line, 'line_label' => $line !== null && $line !== '' ? wa_line_label($client, $line) : '', 'line_state' => $lineState,
            'bot_paused' => inbox_bot_paused($contact),
            // Where they came from: the ad campaign (first source) and every campaign label since.
            // The campaign they came from first, then any other campaign labels — a label that only
            // repeats that campaign's name is not shown twice.
            'source' => (function () use ($cid, $contact) {
                $camp = trim((string) ($contact['campaign'] ?? ''));
                $first = $camp !== '' ? $camp . (trim((string) ($contact['adset'] ?? '')) !== '' ? ' · ' . trim((string) $contact['adset']) : '') : '';
                $labels = [];
                try { $labels = array_column(db_all("SELECT label FROM contact_sources WHERE client_id=? AND contact_id=? ORDER BY id", [$cid, (int) $contact['id']]), 'label'); } catch (Throwable $e) {}
                $seen = [mb_strtolower($camp) => 1];
                $out = $first !== '' ? [$first] : [];
                foreach ($labels as $l) { $k = mb_strtolower(trim((string) $l)); if ($k === '' || isset($seen[$k])) continue; $seen[$k] = 1; $out[] = trim((string) $l); }
                return $out;
            })(),
            // For the owner picker in the header — present only where it can be used.
            'owner'      => $contact['owner_user_id'] !== null ? (int) $contact['owner_user_id'] : null,
        ]);
    }
    if ($a === 'send') {
        verify_csrf();
        $ch = (string) ($_POST['channel'] ?? 'whatsapp');
        if (in_array($ch, ['messenger', 'instagram'], true)) {
            require_once __DIR__ . '/social.php';
            json_out(inbox_send_social($client, (int) ($_POST['contact'] ?? 0), (string) ($_POST['body'] ?? ''), $ch));
        }
        if ($ch === 'web') {
            if (function_exists('can_write') && !can_write()) json_out(['ok' => false, 'error' => 'You can only look at this account.']);
            require_once __DIR__ . '/webchat.php';
            json_out(inbox_send_web($client, (int) ($_POST['contact'] ?? 0), (string) ($_POST['body'] ?? '')));
        }
        $ln = (string) ($_POST['line'] ?? '');
        json_out(inbox_send($client, (int) ($_POST['contact'] ?? 0), (string) ($_POST['body'] ?? ''), $ln !== '' && wa_line_valid($ln) ? $ln : null));
    }
    /* "Add to CRM as lead" — for a conversation that is not in the pipeline (Messenger and Instagram
       when the account does not add them by itself, or any WhatsApp contact). A phone number given
       here joins the person to the WhatsApp contact with that number, if there is one. */
    if ($a === 'add_lead') {
        verify_csrf();
        if (function_exists('can_write') && !can_write()) json_out(['ok' => false, 'error' => 'You can only look at this account.']);
        if (!function_exists('crm_enabled') || !crm_enabled($client)) json_out(['ok' => false, 'error' => 'This account has no CRM.']);
        require_once __DIR__ . '/social.php';
        $contactId = (int) ($_POST['contact'] ?? 0);
        $phone = trim((string) ($_POST['phone'] ?? ''));
        if ($phone !== '') {
            $j = social_attach_phone($client, $contactId, $phone);
            if (!$j['ok']) json_out($j);
            $contactId = $j['contact_id'];
        }
        $c = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [$contactId, $cid]);
        if (!$c) json_out(['ok' => false, 'error' => 'Contact not found.']);
        if ($c['stage_id'] !== null) json_out(['ok' => true, 'contact' => $contactId, 'already' => true]);
        $owner = function_exists('is_sales') && is_sales() ? crm_actor_id() : 'auto';
        $social = !empty($c['fb_psid']) ? 'messenger' : (!empty($c['ig_sid']) ? 'instagram' : '');
        $ok = $social !== '' && empty($c['phone_e164']) ? social_add_lead($client, $contactId, $social, crm_actor_id(), $owner)
                                                        : crm_add_lead($client, $contactId, (string) ($c['source'] ?: 'inbound'), $owner, null, crm_actor_id());
        json_out(['ok' => $ok, 'contact' => $contactId, 'error' => $ok ? '' : 'Could not add the lead.']);
    }
    if ($a === 'resend') {
        verify_csrf();
        json_out(inbox_resend($client, (int) ($_POST['message'] ?? 0), !empty($_POST['schedule'])));
    }
    if ($a === 'automations') {
        json_out(['ok' => true, 'automations' => inbox_automations($cid)]);
    }
    if ($a === 'start_automation') {
        verify_csrf();
        if (function_exists('can_write') && !can_write()) json_out(['ok' => false, 'error' => 'You can only look at this account.']);
        $ln = (string) ($_POST['line'] ?? '');
        json_out(inbox_start_automation($client, (int) ($_POST['contact'] ?? 0), (int) ($_POST['flow'] ?? 0), (string) ($_POST['channel'] ?? 'whatsapp'),
                                        $ln !== '' && wa_line_valid($ln) ? $ln : null));
    }
    if ($a === 'templates') {
        json_out(['ok' => true, 'templates' => inbox_templates($cid)]);
    }
    if ($a === 'send_template') {
        verify_csrf();
        $strs = fn($k): array => array_map('strval', (array) ($_POST[$k] ?? []));
        json_out(inbox_send_template(
            $client, (int) ($_POST['contact'] ?? 0), (int) ($_POST['template'] ?? 0),
            $strs('vars'), $strs('header_vars'), (string) ($_POST['header_media'] ?? ''),
            ['line' => wa_line_valid((string) ($_POST['line'] ?? '')) ? (string) $_POST['line'] : null]));
    }
    /* Reassign from the conversation itself. An Admin reading a thread is exactly when they
       notice it belongs with someone else; making them go to the CRM to do it is friction. A
       contact not yet in the pipeline is added to it, since an owner only means something there. */
    if ($a === 'assign') {
        verify_csrf();
        if (!function_exists('is_client_admin') || !is_client_admin()) json_out(['ok' => false, 'error' => 'Only an Admin can reassign.']);
        $contactId = (int) ($_POST['contact'] ?? 0);
        $to = (string) ($_POST['user_id'] ?? '');
        $c = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [$contactId, $cid]);
        if (!$c) json_out(['ok' => false]);
        $uid = $to === 'none' || $to === '' ? null : ($to === 'auto' ? crm_assign_next($client) : (int) $to);
        if ($c['stage_id'] === null) crm_add_lead($client, $contactId, '', $uid === null ? 'none' : $uid, null, crm_actor_id());
        else crm_assign($client, $contactId, $uid, crm_actor_id());
        json_out(['ok' => true, 'owner' => $uid]);
    }

    // Live takeover: pause the bot for this contact / hand it back.
    if ($a === 'takeover' || $a === 'resume') {
        verify_csrf();
        $contactId = (int) ($_POST['contact'] ?? 0);
        if (!db_row("SELECT id FROM contacts WHERE id=? AND client_id=?", [$contactId, $cid])) json_out(['ok' => false]);
        $a === 'takeover' ? inbox_take_over($cid, $contactId) : inbox_resume_bot($cid, $contactId);
        json_out(['ok' => true, 'bot_paused' => $a === 'takeover']);
    }
    json_out(['ok' => false]);
}

/**
 * Resending a message that has no queued work item behind it.
 *
 * Returns null when nothing can be done; otherwise a result for inbox_resend() to hand back.
 * Two shapes, because two different things are missing:
 *
 *   plain text  — the body IS the message, so it goes straight back out. Only inside the
 *                 24-hour window; outside it WhatsApp accepts nothing but a template, and
 *                 saying so beats a Meta error the agent has to decode.
 *
 *   a template  — the body was rendered from variables that were never stored, so sending
 *                 "the same thing" is not something we can reconstruct. Rather than refuse or
 *                 silently send something different, name the template and let the UI reopen
 *                 the picker on it with the fields showing.
 */
function inbox_resend_fallback(array $client, array $m): ?array
{
    $cid       = (int) $client['id'];
    $contactId = (int) $m['contact_id'];
    $type      = (string) ($m['type'] ?? 'text');
    $body      = (string) ($m['body'] ?? '');

    if ($type === 'template' || $type === 'image') {
        /* Which template this was, best source first:
             template_id  recorded on the message since migration 031 — exact.
             the body      rows written before templates were rendered to text logged
                           "Template: <wa_name>", which still names it.
           Older rows have neither: the body is the rendered message and nothing points back.
           Those open the full picker rather than dead-ending, because "I cannot identify it"
           is not a reason to refuse — the agent can see the message and knows which it was. */
        $tid = (int) ($m['template_id'] ?? 0);
        if ($tid > 0 && !db_row("SELECT id FROM templates WHERE id=? AND client_id=? AND LOWER(status)='approved'", [$tid, $cid])) {
            $tid = 0;   // deleted, renamed, or approval withdrawn since
        }
        if ($tid <= 0 && preg_match('/Template:\s*(\S+)/u', $body, $mm)) {
            $row = db_row("SELECT id FROM templates WHERE client_id=? AND wa_name=? AND LOWER(status)='approved'",
                          [$cid, trim($mm[1])]);
            if ($row) $tid = (int) $row['id'];
        }

        return $tid > 0
            ? ['ok' => false, 'pick_template' => $tid,
               'error' => 'Fill in this template\'s fields and send it again.']
            : ['ok' => false, 'pick_template' => 0,
               'error' => 'This message is too old for us to tell which template it used — pick it below.'];
    }

    if (trim($body) === '') return null;

    $contact = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [$contactId, $cid]);
    if (!$contact) return ['ok' => false, 'error' => 'Contact not found.'];
    if (!inbox_window_open($contact, $client)) {
        return ['ok' => false, 'error' => 'More than 24 hours have passed, so only a template can reach '
                                        . 'this contact now — use “Try another template”.'];
    }
    // Again from the number it first went from.
    $res = inbox_send($client, $contactId, $body, !empty($m['line']) ? (string) $m['line'] : null);
    return ['ok' => !empty($res['ok']), 'error' => (string) ($res['error'] ?? '')];
}

/**
 * Send a failed message again, from the thread it failed in.
 *
 * The Inbox could already explain a failure but not act on it, so a client reading "this clears
 * by itself, try again tomorrow" had to go and find the campaign or qualifier it came from. This
 * re-runs the original work item rather than composing a new send: the template, its per-recipient
 * variables and the media are all already resolved on that row, and rebuilding them here would be
 * a second code path that could quietly disagree with the first.
 *
 * Two refusals matter more than the happy path:
 *
 *   - Only errors wa_error_explain() marks 'later' are resendable. A blocked number would return
 *     the identical error and cost another credit, so the button is not offered and this checks
 *     again server-side — the UI is a convenience, not the guard.
 *   - A message still queued or already sent is never re-queued. Without that check a double
 *     click, or a stale tab left open, sends the customer the same message twice and bills for it.
 *
 * @return array{ok:bool, error?:string}
 */
function inbox_resend(array $client, int $messageId, bool $schedule = false): array
{
    $cid = (int) $client['id'];
    $m = db_row("SELECT * FROM messages WHERE id=? AND client_id=?", [$messageId, $cid]);
    if (!$m)                              return ['ok' => false, 'error' => 'Message not found.'];
    if (($m['status'] ?? '') !== 'failed') return ['ok' => false, 'error' => 'That message did not fail, so there is nothing to send again.'];

    $ex = wa_error_explain((string) ($m['error_code'] ?? ''), (string) ($m['error_title'] ?? ''));
    if ($ex['action'] !== 'later') {
        return ['ok' => false, 'error' => $ex['action'] === 'never'
            ? 'This number cannot receive the message, so sending it again will not help.'
            : 'Fix the problem first: ' . strip_tags($ex['hint'])];
    }

    $ref    = (int) ($m['source_ref_id'] ?? 0);
    $source = (string) ($m['source'] ?? '');

    /* No queued item to re-run — either a message logged before source_ref_id existed, or one
       an agent sent by hand. Send it again directly rather than refusing: the client's question
       is "send this to this person again", and we still have the message.

       A template needs its variables, which were never stored, so this hands the UI the
       template to reopen the picker on instead of guessing values. Plain text we can simply
       send, when the 24-hour window still allows it. */
    if ($ref <= 0) {
        $again = inbox_resend_fallback($client, $m);
        if ($again !== null) return $again;
        return ['ok' => false, 'error' => 'There is nothing recorded to send again for this message.'];
    }

    /* Sending again means NOW unless the client explicitly asked us to wait.
       The Inbox is where an agent goes to push a stuck message out by hand, so defaulting to
       "we will try tomorrow" takes away the one thing the button is for. Scheduling is offered
       beside it for the capped case, where now is likely to fail — but it is their call, and
       only they know whether this lead is worth spending a credit to find out. */
    $waitUntil = null;
    if ($schedule && wa_error_is_capped((string) ($m['error_code'] ?? ''), (string) ($m['error_title'] ?? ''))) {
        $lifts = strtotime((string) $m['created_at']) + 24 * 3600;
        if ($lifts > time()) $waitUntil = date('Y-m-d H:i:s', $lifts);
    }

    if ($source === 'campaign') {
        $n = db_run("UPDATE campaign_messages
                        SET status='queued', attempt_count=0, next_attempt_at=?, claimed_by=NULL,
                            claimed_at=NULL, error_code=NULL, error_title=NULL, updated_at=NOW()
                      WHERE id=? AND client_id=? AND status IN ('failed','dead','review')",
                    [$waitUntil, $ref, $cid]);
        if (!$n) return ['ok' => false, 'error' => 'That message is already on its way.'];
        db_run("DELETE FROM send_attempts WHERE campaign_message_id=?", [$ref]);
    } elseif ($source === 'qualifier' || $source === 'automation') {
        // 'blocked' is where a failed outreach leaves the run; anything else is still running
        // and must not be restarted underneath itself.
        $n = db_run("UPDATE flow_runs SET status='queued', wait_until=?, updated_at=NOW()
                      WHERE id=? AND client_id=? AND status='blocked'", [$waitUntil, $ref, $cid]);
        if (!$n) return ['ok' => false, 'error' => 'That conversation has already moved on.'];
    } else {
        return ['ok' => false, 'error' => 'This message cannot be sent again automatically.'];
    }

    /* Mark the thread row so it stops offering the button and reads as handled. The real guard
       against a double send is the status check on the work item above — this is only what the
       thread shows. */
    db_run("UPDATE messages SET status='resent' WHERE id=?", [$messageId]);
    if (function_exists('trigger_worker')) trigger_worker();

    return $waitUntil === null
        ? ['ok' => true, 'queued' => 'now']
        : ['ok' => true, 'queued' => 'later',
           'hours' => max(1, (int) ceil((strtotime($waitUntil) - time()) / 3600))];
}

/**
 * The header media each template was last sent with, keyed by template id.
 *
 * Campaigns keep it in campaigns.variable_map; a qualifier's outreach step keeps it in the
 * step config, under 'header_media' on the Cloud path and 'media' on the personal one. Both are
 * searched, newest first, so whichever the client actually used is what comes back.
 *
 * Read rather than joined because both are JSON columns: a LIKE against JSON text would match
 * substrings of unrelated keys, and MySQL's JSON functions are not available on every MariaDB
 * build this ships to.
 *
 * @return array<int, string>
 */
function inbox_template_media(int $clientId): array
{
    $out = [];

    try {
        foreach (db_all(
            "SELECT template_id, variable_map FROM campaigns
              WHERE client_id=? AND template_id IS NOT NULL AND variable_map IS NOT NULL
              ORDER BY id DESC LIMIT 300", [$clientId]) as $c) {
            $tid = (int) $c['template_id'];
            if ($tid <= 0 || isset($out[$tid])) continue;          // newest wins
            $url = trim((string) ((json_decode((string) $c['variable_map'], true) ?: [])['header_media'] ?? ''));
            if ($url !== '') $out[$tid] = $url;
        }

        foreach (db_all(
            "SELECT config FROM flow_steps
              WHERE client_id=? AND type='template' AND config IS NOT NULL
              ORDER BY id DESC LIMIT 300", [$clientId]) as $st) {
            $cfg = json_decode((string) $st['config'], true) ?: [];
            $tid = (int) ($cfg['template_id'] ?? 0);
            if ($tid <= 0 || isset($out[$tid])) continue;
            $url = trim((string) ($cfg['header_media'] ?? $cfg['media'] ?? ''));
            if ($url !== '') $out[$tid] = $url;
        }
    } catch (Throwable $e) {
        // A prefill is a convenience; failing to find one must not stop the picker opening.
        error_log('inbox_template_media failed: ' . $e->getMessage());
    }

    return $out;
}

/**
 * Approved templates this client can send from the Inbox, with what each one needs filled in.
 *
 * The 24-hour window is the reason this exists. Once it closes the reply box is disabled and a
 * template is the ONLY thing that can reach the contact — but the Inbox offered no way to send
 * one, so an agent looking at a live conversation had to leave, build a one-person campaign, and
 * come back. The same picker doubles as the answer to a failed send: try a different template
 * rather than resending the one WhatsApp just held back.
 */
function inbox_templates(int $clientId): array
{
    $rows = db_all(
        "SELECT id, wa_name, language, category, components, body_text, variable_count
           FROM templates
          WHERE client_id=? AND LOWER(status)='approved'
          ORDER BY wa_name", [$clientId]);

    /* The header image this client last sent with each template.
       A media-header template needs a link, and asking an agent to paste one mid-conversation
       is asking for the wrong thing: the image was already uploaded when the campaign or the
       qualifier was built, and it is the same image every time. Look it up and prefill it, so
       the common case is nothing to fill in at all. */
    $media = inbox_template_media($clientId);

    $out = [];
    foreach ($rows as $t) {
        $components = json_decode((string) $t['components'], true) ?: [];
        $spec = function_exists('wa_template_spec') ? wa_template_spec($components) : [];
        $hf   = strtoupper((string) ($spec['header']['format'] ?? ''));
        $out[] = [
            'id'          => (int) $t['id'],
            'name'        => (string) $t['wa_name'],
            'language'    => (string) $t['language'],
            'category'    => (string) $t['category'],
            // What the agent will actually be sending, placeholders and all, so they can tell
            // two similarly-named templates apart without opening the Templates page.
            'preview'     => channel_render_template_text($components, [], [], null, (string) ($t['body_text'] ?? '')),
            'body_vars'   => (int) ($spec['body_vars'] ?? 0),
            'header_vars' => $hf === 'TEXT' ? (int) ($spec['header']['text_vars'] ?? 0) : 0,
            'needs_media' => in_array($hf, ['IMAGE', 'VIDEO', 'DOCUMENT'], true) ? strtolower($hf) : '',
            'last_media'  => (string) ($media[(int) $t['id']] ?? ''),
            /* The per-recipient cap applies to MARKETING only. When a number has just been
               capped, a utility template is the one thing that still gets through — which is
               the difference between a picker that solves the problem and one that repeats it. */
            'capped_risk' => strtolower((string) $t['category']) === 'marketing',
        ];
    }
    return $out;
}

/**
 * Send one approved template to one contact from the Inbox.
 *
 * Values arrive as plain strings the agent typed and are wrapped as 'static' so they flow
 * through the same wa_build_components() path campaigns use — the Inbox does not get its own
 * notion of what a template parameter is.
 *
 * Unlike inbox_send() this is deliberately allowed OUTSIDE the 24-hour window, because that is
 * the case it exists for. It is billed as a real template message, not a free service reply.
 *
 * @param string[] $vars       body parameters, in order
 * @param string[] $headerVars header text parameters, in order
 */
function inbox_send_template(array $client, int $contactId, int $templateId,
                             array $vars = [], array $headerVars = [], string $headerMedia = '', array $opts = []): array
{
    /* $opts, for the CRM sending by itself: 'source' (logged on the message — not 'manual', so it
       does not count as a salesperson's first response) and 'takeover' (false: an automatic
       message must not pause the bot the way a person typing does). */
    $logSource = (string) ($opts['source'] ?? 'manual');
    $takeover  = (bool) ($opts['takeover'] ?? true);
    $cid     = (int) $client['id'];
    $contact = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [$contactId, $cid]);
    if (!$contact) return ['ok' => false, 'error' => 'Contact not found.'];
    if (empty($contact['phone_e164'])) return ['ok' => false, 'error' => 'There is no WhatsApp number for this person yet.'];
    if (($contact['opt_in_status'] ?? '') === 'out') {
        return ['ok' => false, 'error' => 'This contact opted out, so we cannot message them.'];
    }

    $tpl = db_row("SELECT * FROM templates WHERE id=? AND client_id=?", [$templateId, $cid]);
    if (!$tpl) return ['ok' => false, 'error' => 'Template not found.'];
    if (strtolower((string) $tpl['status']) !== 'approved') {
        return ['ok' => false, 'error' => 'That template is not approved yet.'];
    }

    $components = json_decode((string) $tpl['components'], true) ?: [];
    $spec       = wa_template_spec($components);
    $hf         = strtoupper((string) ($spec['header']['format'] ?? ''));

    // Meta rejects the whole send when a parameter is missing (#132012), which costs an attempt
    // and tells the agent nothing. Check here where we can name the field instead.
    $needBody = (int) ($spec['body_vars'] ?? 0);
    for ($i = 1; $i <= $needBody; $i++) {
        if (trim((string) ($vars[$i - 1] ?? '')) === '') {
            return ['ok' => false, 'error' => "Fill in field {{{$i}}} before sending."];
        }
    }
    if (in_array($hf, ['IMAGE', 'VIDEO', 'DOCUMENT'], true) && trim($headerMedia) === '') {
        return ['ok' => false, 'error' => 'This template needs a ' . strtolower($hf) . ' — paste its link first.'];
    }

    $mk  = fn(array $list): array => array_reduce(
        array_keys($list),
        function (array $c, int $i) use ($list): array {
            $c[(string) ($i + 1)] = ['source' => 'static', 'value' => (string) $list[$i]];
            return $c;
        }, []);
    $cfg = ['vars' => $mk(array_values($vars)), 'header_vars' => $mk(array_values($headerVars))];
    if (trim($headerMedia) !== '') $cfg['header_media'] = trim($headerMedia);

    $who = sending_user();
    $snd = sender_for($client, $who, isset($opts['line']) && $opts['line'] !== '' ? (string) $opts['line'] : null, $contact);
    if (!$snd['ok']) return ['ok' => false, 'error' => $snd['error']];
    $via = $snd['client'];

    $category = (string) ($tpl['category'] ?: 'utility');
    $cost = function_exists('billing_message_credits')
          ? billing_message_credits($via, (string) $contact['phone_e164'], $category) : 1;
    if (credits_adjust($cid, -$cost, 'inbox_template', null) === null) {
        return ['ok' => false, 'error' => 'No credits left.'];
    }

    // A personal number has no approved templates; channel_send_template renders it to text there.
    $res = channel_send_template($via, (string) $contact['phone_e164'], $tpl, $cfg, $contact);
    if (empty($res['ok'])) {
        credits_adjust($cid, $cost, 'inbox_template_refund', null);
    } elseif (function_exists('billing_record_messages')) {
        billing_record_messages($client, (string) $contact['phone_e164'], $category, 1,
            billing_message_cost($client, (string) $contact['phone_e164'], $category), $cost);
    }

    // Log the words, not the template name — same reason the campaign path does.
    $body = channel_render_template_text($components, $cfg, $contact, null, (string) ($tpl['body_text'] ?? ''));
    if ($body === '') $body = '📄 Template: ' . $tpl['wa_name'];

    $id = msg_log($cid, $contactId, 'out', $body, [
        'type' => 'template', 'source' => $logSource,
        'status' => !empty($res['ok']) ? 'sent' : 'failed',
        'wamid' => $res['wamid'] ?? null,
        'error' => $res['error_title'] ?? null, 'error_code' => (string) ($res['error_code'] ?? ''),
        'template_id' => $templateId, 'sent_by' => (int) ($who['id'] ?? 0), 'via' => $snd['via'], 'line' => $snd['line'] ?? null,
    ]);
    // An agent sending by hand is taking the conversation over, same as a typed reply.
    if (!empty($res['ok']) && $takeover) inbox_take_over($cid, $contactId);

    if (!empty($res['ok'])) return ['ok' => true, 'id' => $id];

    /* Say what WhatsApp said, in words plus its code. "Send failed" tells an agent nothing and
       tells support less; the code is what separates a marketing cap (wait, or use a utility
       template) from a bad token (nothing will send until Settings is fixed). */
    $code = (string) ($res['error_code'] ?? '');
    $ex   = wa_error_explain($code, (string) ($res['error_title'] ?? ''));
    return ['ok' => false, 'id' => $id, 'error_code' => $code,
            'error' => $ex['label'] . ($code !== '' ? ' (#' . $code . ')' : '')
                     . ' — ' . strip_tags($ex['hint'])];
}

/** Send a manual reply (free-form text, 24h window only). Costs 1 credit. */
function inbox_send(array $client, int $contactId, string $body, ?string $line = null): array
{
    $body = trim($body);
    if ($body === '') return ['ok' => false, 'error' => 'Type a message first.'];
    $contact = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [$contactId, (int) $client['id']]);
    if (!$contact) return ['ok' => false, 'error' => 'Contact not found.'];
    if (empty($contact['phone_e164'])) return ['ok' => false, 'error' => 'There is no WhatsApp number for this person yet — answer on Messenger or Instagram.'];

    // Out through THIS person's number: the API, the company phone, their own, or not at all.
    $who = sending_user();
    $snd = sender_for($client, $who, $line, $contact);
    if (!$snd['ok']) return ['ok' => false, 'error' => $snd['error']];
    $via = $snd['client'];

    // The 24-hour rule belongs to the Business API; a personal number (company or own) has none.
    if (!inbox_window_open($contact, $via)) {
        return ['ok' => false, 'error' => 'Outside the 24-hour window — you can only reach this contact with an approved template (use Campaigns).'];
    }
    /* Only reachable inside the 24-hour window (checked just above), so this is always a
       service message — the category Meta does not charge for. */
    $cost = function_exists('billing_message_credits')
          ? billing_message_credits($via, (string) $contact['phone_e164'], 'service') : 1;
    $bal = credits_adjust((int) $client['id'], -$cost, 'inbox', null);
    if ($bal === null) return ['ok' => false, 'error' => 'No credits left.'];
    $res = channel_send_text($via, (string) $contact['phone_e164'], $body);
    if (empty($res['ok'])) {
        credits_adjust((int) $client['id'], $cost, 'inbox_refund', null);
    } elseif (function_exists('billing_record_messages')) {
        billing_record_messages($client, (string) $contact['phone_e164'], 'service', 1, 0.0, $cost);
    }
    $id = msg_log((int) $client['id'], $contactId, 'out', $body, [
        'source' => 'manual', 'status' => !empty($res['ok']) ? 'sent' : 'failed',
        'wamid' => $res['wamid'] ?? null, 'error' => $res['error_title'] ?? null,
        'error_code' => (string) ($res['error_code'] ?? ''),
        'sent_by' => (int) ($who['id'] ?? 0), 'via' => $snd['via'], 'line' => $snd['line'] ?? null,
    ]);
    // A human just replied → take the conversation over so the bot can't talk over them.
    if (!empty($res['ok'])) inbox_take_over((int) $client['id'], $contactId);
    return ['ok' => !empty($res['ok']), 'error' => !empty($res['ok']) ? '' : (string) ($res['error_title'] ?? 'Send failed.'), 'id' => $id];
}

/* ─────────────────────────────────────────────
   Human handoff (live takeover)
───────────────────────────────────────────── */

/** Pause the bot for this contact and stop any run that would resume it on a timer. */
function inbox_take_over(int $clientId, int $contactId, int $hours = 24): void
{
    try {
        db_run("UPDATE contacts SET bot_paused_until = DATE_ADD(NOW(), INTERVAL ? HOUR) WHERE id=? AND client_id=?",
            [max(1, $hours), $contactId, $clientId]);
        // Otherwise a waiting_timer run could fire mid-conversation behind the agent's back.
        db_run("UPDATE flow_runs SET status='stopped', updated_at=NOW()
                 WHERE contact_id=? AND client_id=? AND status IN ('active','waiting_input','waiting_timer')",
            [$contactId, $clientId]);
    } catch (Throwable $e) {
        error_log('inbox_take_over skipped: ' . $e->getMessage());   // migration 009 not applied yet
    }
}

/** Hand the conversation back to the bot. */
function inbox_resume_bot(int $clientId, int $contactId): void
{
    try {
        db_run("UPDATE contacts SET bot_paused_until=NULL WHERE id=? AND client_id=?", [$contactId, $clientId]);
    } catch (Throwable $e) {
        error_log('inbox_resume_bot skipped: ' . $e->getMessage());
    }
}

/** Is the bot currently paused for this contact? */
function inbox_bot_paused(array $contact): bool
{
    $u = $contact['bot_paused_until'] ?? null;
    return $u !== null && strtotime((string) $u) > time();
}

/* ───────────────────── starting an automation from a conversation ───────────────────── */

/**
 * The automations a person can be put into from the Inbox: switched on, with a first step, and
 * not one that answers a comment. 'template' says it opens with an approved template, which is
 * the only kind WhatsApp lets through after 24 hours.
 */
function inbox_automations(int $clientId): array
{
    $out = [];
    foreach (db_all("SELECT f.id, f.name, f.kind, s.type first FROM flows f JOIN flow_steps s ON s.id=f.first_step_id
                      WHERE f.client_id=? AND f.kind IN ('bot','agent') AND f.status='active' AND s.type NOT IN ('comment_reply','comment_dm')
                      ORDER BY f.name", [$clientId]) as $f) {
        $out[] = ['id' => (int) $f['id'], 'name' => (string) $f['name'], 'kind' => $f['kind'] === 'agent' ? 'AI Chat Agent' : 'Automation', 'template' => $f['first'] === 'template'];
    }
    return $out;
}

/**
 * Start an automation for this person now, from the number (or channel) of the conversation.
 * On the Business API and Messenger / Instagram they must have written in the last 24 hours;
 * a linked phone has no such rule. Whatever was running for them ends, and a bot paused by a
 * takeover is handed back — starting an automation is asking the bot to carry on.
 */
function inbox_start_automation(array $client, int $contactId, int $flowId, string $channel = 'whatsapp', ?string $line = null): array
{
    require_once __DIR__ . '/automation.php';
    require_once __DIR__ . '/social.php';
    $cid = (int) $client['id'];
    $no = fn(string $e) => ['ok' => false, 'error' => $e];
    $contact = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [$contactId, $cid]);
    if (!$contact) return $no('Contact not found.');
    if (($contact['opt_in_status'] ?? '') === 'out') return $no('This contact opted out, so we cannot message them.');
    $flow = null;
    foreach (inbox_automations($cid) as $x) if ($x['id'] === $flowId) $flow = $x;
    if (!$flow) return $no('That automation is not switched on.');
    if (!in_array($channel, ['whatsapp', 'messenger', 'instagram', 'web'], true)) $channel = 'whatsapp';
    if (!isset(social_reach($contact)[$channel])) return $no('This person cannot be reached on ' . $channel . '.');

    $via = $client;
    if ($channel === 'whatsapp') {
        $snd = sender_for($client, sending_user(), $line, $contact);
        if (!$snd['ok']) return $no((string) $snd['error']);
        // Their answers on a salesperson's own phone never reach the bot, so it would stop at the first question.
        if (str_starts_with((string) ($snd['line'] ?? ''), 'u')) return $no('Automations do not run on a salesperson\'s own phone — choose one of the company\'s numbers under "From".');
        $via = $snd['client'];
        if (!$flow['template'] && !inbox_window_open($contact, $via)) return $no('More than 24 hours since they last wrote to this number. Choose an automation that opens with a template, or send from a linked phone.');
    } elseif (!social_window_open($contact, $channel)) {
        return $no('More than 24 hours since they last wrote here — Meta does not allow a message now.');
    }
    // A double click, or two people at once.
    if (db_val("SELECT 1 FROM flow_runs WHERE flow_id=? AND contact_id=? AND created_at > NOW() - INTERVAL 15 SECOND LIMIT 1", [$flowId, $contactId])) return $no('It was started just now.');

    db_run("UPDATE flow_runs SET status='stopped', updated_at=NOW() WHERE contact_id=? AND client_id=? AND status IN ('active','waiting_input','waiting_timer')", [$contactId, $cid]);
    inbox_resume_bot($cid, $contactId);
    $contact['bot_paused_until'] = null;
    $lastMsg = (int) db_val("SELECT COALESCE(MAX(id),0) FROM messages WHERE client_id=? AND contact_id=?", [$cid, $contactId]);
    $was = auto_replying(); auto_replying(true);       // a person asked for it now: not queued behind campaigns
    try {
        auto_start($via, $contact, db_row("SELECT * FROM flows WHERE id=?", [$flowId]), '', [], $channel, ['trigger_kind' => 'inbox']);
    } finally {
        auto_replying($was);
        if (function_exists('channel_route')) channel_route(null, true);
    }
    $run  = db_row("SELECT id, status FROM flow_runs WHERE flow_id=? AND contact_id=? ORDER BY id DESC LIMIT 1", [$flowId, $contactId]) ?: ['id' => 0, 'status' => ''];
    $msgs = db_all("SELECT status, error_title FROM messages WHERE client_id=? AND contact_id=? AND direction='out' AND id>? ORDER BY id", [$cid, $contactId, $lastMsg]);
    $sent = count(array_filter($msgs, fn($m) => ($m['status'] ?? '') !== 'failed'));
    $bad  = array_values(array_filter($msgs, fn($m) => ($m['status'] ?? '') === 'failed'));
    $res = match (true) {
        !$sent && (bool) $bad           => $no('It started, but the first message was refused: ' . rtrim((string) $bad[0]['error_title'] ?: 'unknown error', '. ') . '.'),
        !$sent && $run['status'] === 'blocked' => $no('It could not send its first message — check your credits and the first step.'),
        !$sent                          => ['ok' => true, 'message' => '"' . $flow['name'] . '" started. Nothing is sent yet — it carries on when they write, or when its wait ends.'],
        default                         => ['ok' => true, 'message' => '"' . $flow['name'] . '" started.'],
    };
    if (function_exists('activity_log')) {
        activity_log('inbox.php', 'start_automation', ['client_id' => $cid, 'target_type' => $flow['kind'] === 'Automation' ? 'automation' : 'agent', 'target_id' => $flowId, 'target_name' => $flow['name'],
            'ok' => $res['ok'], 'result' => 'For ' . ((string) $contact['name'] ?: '+' . $contact['phone_e164']) . ' — ' . ($res['message'] ?? $res['error'])]);
    }
    return $res;
}
