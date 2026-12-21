<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/charts.php';
require_once __DIR__ . '/../includes/campaign.php';   // campaign_list_names
require_once __DIR__ . '/../includes/sms.php';   // sms_error_explain for SMS campaigns
require_once __DIR__ . '/../includes/inbox.php'; // replies.php: who answered the campaign
require_once __DIR__ . '/../includes/contacts.php'; // the Tag / List filter
$CF = contact_filter_from_get();
[$cfSql, $cfP] = contact_filter_sql('campaign_messages.contact_id', $CF);

$cid = (int) $CLIENT['id'];
$id  = (int) ($_GET['id'] ?? 0);
$camp = db_row(
    "SELECT c.*, t.wa_name AS template_name, l.name AS list_name
       FROM campaigns c LEFT JOIN templates t ON t.id=c.template_id
       LEFT JOIN contact_lists l ON l.id=c.list_id
      WHERE c.id=? AND c.client_id=?", [$id, $cid]
);
if (!$camp) { http_response_code(404); exit('Campaign not found.'); }
if (($camp['channel'] ?? '') === 'email') redirect('email_report.php?id=' . $id);    // its own report: opens, clicks, bounces

/* ── Resend failed messages (all, or one), or delete the campaign ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf();
    if (!can_write()) { flash('You can only view campaigns.', 'error'); redirect('report.php?id=' . $id); }
    $a = (string) ($_POST['action'] ?? '');
    if ($a === 'resend_failed' || $a === 'resend_one') {
        $r = campaign_resend($cid, $id, $a === 'resend_one' ? [(int) ($_POST['msg'] ?? 0)] : null);
        flash($r['n'] ? 'Sending ' . number_format($r['n']) . ' message' . ($r['n'] === 1 ? '' : 's') . ' again.'
                        . ($r['skipped'] ? ' ' . number_format($r['skipped']) . ' left out: they opted out, or WhatsApp said those numbers cannot receive it.' : '')
                      : ($r['skipped'] ? 'Nothing to resend — the ' . number_format($r['skipped']) . ' failed message(s) went to people who opted out or cannot receive WhatsApp messages.' : 'No failed messages to resend.'),
              $r['n'] ? 'success' : 'error');
        redirect('report.php?id=' . $id . ($a === 'resend_failed' ? '' : '&status=failed'));
    }
    // Follow-ups stopped by the old "No outreach template configured" fault: start them again, now.
    if ($a === 'restart_stuck' && !empty($camp['follow_flow_id'])) {
        require_once __DIR__ . '/../includes/automation.php';
        $n = 0; $late = 0;
        foreach (db_all("SELECT * FROM flow_runs WHERE client_id=? AND enrol_key LIKE ? AND status='blocked' AND context LIKE ?", [$cid, 'camp:' . $id . ':%', '%No outreach template configured%']) as $r) {
            $flow = db_row("SELECT * FROM flows WHERE id=? AND client_id=? AND status NOT IN ('archived','paused')", [(int) $r['flow_id'], $cid]);
            $contact = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [(int) $r['contact_id'], $cid]);
            if (!$flow || !$contact || ($contact['opt_in_status'] ?? 'in') === 'out') continue;
            db_run("DELETE FROM flow_runs WHERE id=?", [(int) $r['id']]);
            if (!automation_campaign_enrol($CLIENT, $flow, $contact, (string) $r['enrol_key'], (string) ($camp['line'] ?? ''))) continue;
            $st = (string) db_val("SELECT status FROM flow_runs WHERE enrol_key=?", [(string) $r['enrol_key']]);
            if ($st === 'blocked') $late++; else $n++;
        }
        flash(($n ? 'Started the automation again for ' . number_format($n) . ' ' . ($n === 1 ? 'person' : 'people') . ' — see their conversations in the Inbox.' : 'Nobody could be started.')
              . ($late ? ' ' . number_format($late) . ' could not be reached: more than 24 hours since they last wrote, and WhatsApp then allows only a template — start the automation with a template step to reach them.' : ''),
              $n ? 'success' : 'error');
        redirect('report.php?id=' . $id . '#camp-follow');
    }
    if ($a === 'delete') {
        $r = campaign_delete($cid, $id);
        if ($r['ok']) { flash('Campaign "' . $camp['name'] . '" deleted.'); redirect('campaigns.php'); }
        flash($r['error'], 'error'); redirect('report.php?id=' . $id);
    }
}

/* ── Excel: every person, with their answer at every stage of the follow-up automation ── */
if (($_GET['export'] ?? '') === 'stages' && !empty($camp['follow_flow_id'])) {
    require_once __DIR__ . '/../includes/campaign_stages.php';
    require_once __DIR__ . '/../includes/sheets_io.php';
    $rows = campaign_stages_rows($camp, $cfSql, $cfP);
    xlsx_download('campaign-' . $id . '-stages-' . date('Y-m-d') . '.xlsx', $rows, array_merge([22, 16, 14, 26, 22, 22], array_fill(0, max(0, count($rows[0]) - 6), 30)));
}

/* ── Excel export of per-message results ── */
if (($_GET['export'] ?? '') === '1') {
    $exF = ['sent' => "status IN ('sent','delivered','read')", 'delivered' => "status IN ('delivered','read')", 'read' => "status='read'",
            'unread' => "status IN ('sent','delivered')", 'failed' => "status IN ('failed','dead','review')", 'queued' => "status IN ('queued','sending')"][(string) ($_GET['status'] ?? '')] ?? '1=1';
    $rx = replies_ready();
    if (($_GET['status'] ?? '') === 'replied' && $rx) $exF = "EXISTS (SELECT 1 FROM reply_events r WHERE r.campaign_message_id=campaign_messages.id)";
    // What each person answered: every reply and tapped button, oldest first.
    $rcol = $rx ? ", (SELECT GROUP_CONCAT(CONCAT(IF(r.kind='button','[button] ',''), r.body) ORDER BY r.id SEPARATOR ' | ') FROM reply_events r WHERE r.campaign_message_id=campaign_messages.id) reply,
                    (SELECT MIN(r.created_at) FROM reply_events r WHERE r.campaign_message_id=campaign_messages.id) replied_at" : ", NULL reply, NULL replied_at";
    $rows = db_all("SELECT id cm_id, contact_id, COALESCE(phone_e164, (SELECT COALESCE(NULLIF(k.name,''), CONCAT('@', k.ig_username)) FROM contacts k WHERE k.id=contact_id)) phone_e164,
                           status,wa_message_id,error_title,sent_at,delivered_at,read_at{$rcol}, (SELECT k.name FROM contacts k WHERE k.id=contact_id) cname,
                           (SELECT k.tags FROM contacts k WHERE k.id=contact_id) ctags FROM campaign_messages WHERE campaign_id=? AND $exF{$cfSql} ORDER BY id", array_merge([$id], $cfP));
    /* Each reply in its own column (Reply 1, Reply 2…), and — when the campaign continues into an
       automation — their answer at each of its steps (Step 1, Step 2…). */
    $replies = []; $maxR = 0;
    if ($rx && $rows) {
        foreach (array_chunk(array_column($rows, 'cm_id'), 500) as $ch) {
            foreach (db_all("SELECT campaign_message_id m, kind, body, created_at FROM reply_events WHERE campaign_message_id IN (" . implode(',', array_map('intval', $ch)) . ") ORDER BY id") as $e) {
                $replies[(int) $e['m']][] = ($e['kind'] === 'button' ? '[button] ' : '') . $e['body'];
            }
        }
        foreach ($replies as $list) $maxR = max($maxR, count($list));
    }
    $stepCols = [];                                          // [header, flowId, stepId, asks]
    if (!empty($camp['follow_flow_id'])) {
        require_once __DIR__ . '/../includes/campaign_stages.php';
        $multi = count(cs_rules($camp)) > 1;
        foreach (cs_rules($camp) as $rule) foreach (cs_steps($rule['flow']) as $k => $st) {
            $stepCols[] = [($multi ? $rule['flow']['name'] . ' · ' : '') . 'Step ' . ($k + 1) . ' reply · ' . cs_label($st), (int) $rule['flow']['id'], (int) $st['id'], in_array($st['type'], CS_ASKS, true)];
        }
    }
    $head = ['Phone', 'Name', 'Tags', 'Status', 'WhatsApp message id', 'Error', 'Sent at', 'Delivered at', 'Read at', 'Replied at', 'All replies'];
    for ($k = 1; $k <= $maxR; $k++) $head[] = 'Reply ' . $k;
    if ($stepCols) { $head[] = 'Automation status'; foreach ($stepCols as $sc) $head[] = $sc[0]; }
    $out = [$head];
    $runWords = ['completed' => 'Finished', 'waiting_input' => 'Waiting for their answer', 'waiting_timer' => 'Waiting (timer)', 'active' => 'Running',
                 'queued' => 'Queued', 'stopped' => 'Stopped', 'blocked' => 'Blocked', 'failed' => 'Failed'];
    foreach ($rows as $r) {
        $line = [(string) $r['phone_e164'], (string) $r['cname'], (string) $r['ctags'], (string) $r['status'], (string) $r['wa_message_id'], (string) $r['error_title'],
                 (string) $r['sent_at'], (string) $r['delivered_at'], (string) $r['read_at'], (string) $r['replied_at'], (string) $r['reply']];
        $mine = $replies[(int) $r['cm_id']] ?? [];
        for ($k = 0; $k < $maxR; $k++) $line[] = $mine[$k] ?? '';
        if ($stepCols) {
            $run = $r['contact_id'] ? db_row("SELECT id, flow_id, status FROM flow_runs WHERE enrol_key=? ORDER BY id DESC LIMIT 1", ['camp:' . $id . ':' . (int) $r['contact_id']]) : null;
            $line[] = $run ? ($runWords[$run['status']] ?? $run['status']) : '';
            foreach ($stepCols as [, $fid, $sid, $asks]) {
                if (!$run || (int) $run['flow_id'] !== $fid) { $line[] = ''; continue; }
                $ans = $rx ? implode(' | ', cs_run_answers((int) $run['id'], (int) $run['flow_id'])[$sid] ?? []) : '';
                if ($ans === '') {
                    $st = db_val("SELECT status FROM flow_messages WHERE run_id=? AND step_id=? ORDER BY id DESC LIMIT 1", [(int) $run['id'], $sid]);
                    $ans = $st === null || $st === false ? '' : ($st === 'failed' ? '(not delivered)' : ($asks ? '(sent — no answer yet)' : '(sent)'));
                }
                $line[] = $ans;
            }
        }
        $out[] = $line;
    }
    // Excel, every cell as text: phone numbers stay whole (not 2.01E+11) and dates show in full.
    require_once __DIR__ . '/../includes/sheets_io.php';
    $stF = preg_replace('/[^a-z]/', '', (string) ($_GET['status'] ?? ''));
    xlsx_download('campaign-' . $id . ($stF !== '' ? '-' . $stF : '') . ($CF['tag'] !== '' ? '-tag-' . preg_replace('/[^A-Za-z0-9_-]+/', '_', $CF['tag']) : '') . ($CF['list'] ? '-list-' . $CF['list'] : '') . '-' . date('Y-m-d') . '.xlsx',
                  $out, array_merge([16, 22, 14, 11, 20, 24, 18, 18, 18, 18, 30], array_fill(0, max(0, count($head) - 11), 26)));
}

/* ── live counters (JSON for polling) ── */
if (($_GET['stats'] ?? '') === '1') {
    $c = db_row("SELECT status,total_count,sent_count,delivered_count,read_count,failed_count FROM campaigns WHERE id=? AND client_id=?", [$id, $cid]);
    $queued = (int) db_val("SELECT COUNT(*) FROM campaign_messages WHERE campaign_id=? AND status IN ('queued','sending')", [$id]);
    $c['queued'] = $queued;
    json_out($c);
}

$counts = [
    'total'     => (int) $camp['total_count'],
    'sent'      => (int) $camp['sent_count'],
    'delivered' => (int) $camp['delivered_count'],
    'read'      => (int) $camp['read_count'],
    'failed'    => (int) $camp['failed_count'],
];
$counts['unread'] = max(0, $counts['sent'] - $counts['read']);       // reached the phone, not opened yet
$pct = fn(int $n, int $of) => $of > 0 ? round(100 * $n / $of) . '%' : '—';
$queued = (int) db_val("SELECT COUNT(*) FROM campaign_messages WHERE campaign_id=? AND status IN ('queued','sending')", [$id]);

// per-message list (paged)
$page = max(1, (int) ($_GET['page'] ?? 1)); $per = 50; $off = ($page - 1) * $per;
$statusFilter = (string) ($_GET['status'] ?? '');
$where = "campaign_id=?"; $params = [$id];
// Each filter matches its tile: Sent = everything that went out, Unread = went out but not read yet,
// Failed = failed for good (including given up after retries, or never confirmed).
$filterSql = ['sent' => "status IN ('sent','delivered','read')", 'delivered' => "status IN ('delivered','read')", 'read' => "status='read'",
              'unread' => "status IN ('sent','delivered')", 'failed' => "status IN ('failed','dead','review')", 'queued' => "status IN ('queued','sending')"];
$RX = replies_ready();
if ($RX) $filterSql['replied'] = "EXISTS (SELECT 1 FROM reply_events r WHERE r.campaign_message_id=campaign_messages.id)";
if (isset($filterSql[$statusFilter])) $where .= " AND " . $filterSql[$statusFilter];
$where .= $cfSql; $params = array_merge($params, $cfP);   // only people with that tag / in that list
/* Replies and actions: who answered this campaign, which buttons they tapped, who opted out. */
$rep = $RX ? (db_row("SELECT COUNT(DISTINCT contact_id) people, COUNT(DISTINCT IF(kind='button', contact_id, NULL)) tapped, COUNT(DISTINCT IF(kind='stop', contact_id, NULL)) stopped,
                             COUNT(*) total FROM reply_events WHERE campaign_id=?", [$id]) ?: []) : [];
$repButtons = $RX ? db_all("SELECT body, COUNT(*) n, COUNT(DISTINCT contact_id) people FROM reply_events WHERE campaign_id=? AND kind='button' GROUP BY body ORDER BY n DESC LIMIT 12", [$id]) : [];
$repLatest = $RX ? db_all("SELECT r.*, c.name, c.phone_e164 FROM reply_events r JOIN contacts c ON c.id=r.contact_id WHERE r.campaign_id=? ORDER BY r.id DESC LIMIT 30", [$id]) : [];
$msgTotal = (int) db_val("SELECT COUNT(*) FROM campaign_messages WHERE $where", $params);
$messages = db_all("SELECT campaign_messages.*, (SELECT COALESCE(NULLIF(k.name,''), CONCAT('@', k.ig_username)) FROM contacts k WHERE k.id=campaign_messages.contact_id) AS who"
                     . ($RX ? ", (SELECT CONCAT(r.kind, '|', r.body) FROM reply_events r WHERE r.campaign_message_id=campaign_messages.id ORDER BY r.id DESC LIMIT 1) AS last_reply,
                                 (SELECT COUNT(*) FROM reply_events r WHERE r.campaign_message_id=campaign_messages.id) AS reply_n" : ", NULL AS last_reply, 0 AS reply_n") . "
                       FROM campaign_messages WHERE $where ORDER BY id DESC LIMIT $per OFFSET $off", $params);
$social = in_array((string) ($camp['channel'] ?? 'whatsapp'), ['messenger', 'instagram'], true);
$pages = (int) max(1, ceil($msgTotal / $per));

/* With a filter on, both downloads are offered: just what the filter shows, or everyone. */
$isFiltered = isset($filterSql[$statusFilter]) || $CF['tag'] !== '' || $CF['list'];
$allTotal = $isFiltered ? (int) db_val("SELECT COUNT(*) FROM campaign_messages WHERE campaign_id=?", [$id]) : $msgTotal;
$actions = ($isFiltered
        ? '<a class="btn btn-primary btn-sm" href="report.php?id=' . $id . '&export=1' . (isset($filterSql[$statusFilter]) ? '&status=' . urlencode($statusFilter) : '') . e(contact_filter_qs($CF)) . '" title="Only the messages the filter shows">Export filtered (' . number_format($msgTotal) . ')</a>'
        . '<a class="btn btn-ghost btn-sm" href="report.php?id=' . $id . '&export=1" title="Every message of this campaign, ignoring the filter">Export all (' . number_format($allTotal) . ')</a>'
        : '<a class="btn btn-ghost btn-sm" href="report.php?id=' . $id . '&export=1">Export Excel (' . number_format($allTotal) . ')</a>')
    . '<a class="btn btn-ghost btn-sm" href="campaigns.php">← Campaigns</a>';
/* Resend: every failed message that can still arrive. */
$canResend = can_write() && ($camp['channel'] ?? 'whatsapp') !== 'sms';
$failedN = 0;
if ($canResend) foreach (db_all("SELECT m.error_code, m.error_title, COALESCE(c.opt_in_status,'in') opt FROM campaign_messages m LEFT JOIN contacts c ON c.id=m.contact_id
                                  WHERE m.campaign_id=? AND m.status IN ('failed','dead')", [$id]) as $fr_)
    if ($fr_['opt'] !== 'out' && wa_error_explain((string) $fr_['error_code'], (string) $fr_['error_title'])['action'] !== 'never') $failedN++;   // the ones a resend can deliver
if ($failedN) $actions = '<form method="post" style="display:inline;margin:0" onsubmit="return confirm(\'Send the ' . $failedN . ' failed message(s) of this campaign again? Each costs a credit again.\')">' . csrf_field()
    . '<input type="hidden" name="action" value="resend_failed"><button class="btn btn-primary btn-sm">↻ Resend failed (' . number_format($failedN) . ')</button></form>' . $actions;
if (can_write() && $camp['status'] !== 'sending') $actions .= '<form method="post" style="display:inline;margin:0" onsubmit="return confirm(\'Delete this campaign and its report? Replies stay in the Inbox. This cannot be undone.\')">' . csrf_field()
    . '<input type="hidden" name="action" value="delete"><button class="btn btn-ghost btn-sm" style="color:var(--danger)">Delete</button></form>';
client_header('Report · ' . $camp['name'], 'campaigns', $CLIENT);
?>
<div class="page-head">
  <h1><?= e((string) $camp['name']) ?> <span id="status-pill"><?= status_pill((string) $camp['status']) ?></span></h1>
  <div class="page-actions"><?= guide_button('campaigns') . $actions ?></div>
</div>

<p class="text-muted" style="margin:-10px 0 20px;font-size:13px">
  <?php if (($camp['channel'] ?? '') === 'sms'): $vmS = json_decode((string) $camp['variable_map'], true) ?: []; ?>
  SMS<?= !empty($vmS['sender']) ? ' from <strong>' . e((string) $vmS['sender']) . '</strong>' : '' ?> · “<?= e(mb_strimwidth((string) $camp['body_text'], 0, 80, '…')) ?>” ·
  <?php elseif ($social): ?>
  <?= $camp['channel'] === 'instagram' ? 'Instagram' : 'Messenger' ?> · <strong><?= $camp['audience_kind'] === 'optin' ? 'People who agreed to receive offers' : 'People who wrote in the last 24 hours' ?></strong> ·
  <?php else: ?>
  Template <strong><?= e((string) ($camp['template_name'] ?? '—')) ?></strong> ·
  <?php endif; ?>
  <?php $lnames = function_exists('campaign_list_names') ? campaign_list_names($camp) : (string) ($camp['list_name'] ?? ''); ?>
  <?= count(campaign_list_ids($camp)) > 1 ? 'Lists' : 'List' ?> <strong><?= e($lnames !== '' ? $lnames : '—') ?></strong> ·
  Created <?= e(date('d M Y, H:i', strtotime((string) $camp['created_at']))) ?>
</p>

<div class="stats-row">
  <a class="stat-tile" href="report.php?id=<?= $id ?>"><span class="lbl">Total</span><span class="val" id="s-total"><?= $counts['total'] ?></span><span class="sub" id="s-queued"><?= $queued ?> pending</span></a>
  <a class="stat-tile" href="report.php?id=<?= $id ?>&status=sent"><span class="lbl">Sent</span><span class="val" id="s-sent"><?= $counts['sent'] ?></span><span class="sub" id="p-sent"><?= $pct($counts['sent'], $counts['total']) ?> of all</span></a>
  <a class="stat-tile" href="report.php?id=<?= $id ?>&status=delivered"><span class="lbl">Delivered</span><span class="val" id="s-delivered"><?= $counts['delivered'] ?></span><span class="sub" id="p-delivered"><?= $pct($counts['delivered'], $counts['sent']) ?> of sent</span></a>
  <a class="stat-tile" href="report.php?id=<?= $id ?>&status=read"><span class="lbl">Read</span><span class="val accent" id="s-read"><?= $counts['read'] ?></span><span class="sub" id="p-read"><?= $pct($counts['read'], $counts['sent']) ?> of sent</span></a>
  <a class="stat-tile" href="report.php?id=<?= $id ?>&status=unread"><span class="lbl">Unread</span><span class="val" id="s-unread"><?= $counts['unread'] ?></span><span class="sub" id="p-unread"><?= $pct($counts['unread'], $counts['sent']) ?> of sent</span></a>
  <?php if ($RX): ?><a class="stat-tile" href="report.php?id=<?= $id ?>&status=replied"><span class="lbl">Replied</span><span class="val accent" id="s-replied"><?= (int) ($rep['people'] ?? 0) ?></span><span class="sub"><?= $pct((int) ($rep['people'] ?? 0), $counts['sent']) ?> of sent<?= (int) ($rep['tapped'] ?? 0) ? ' · ' . (int) $rep['tapped'] . ' tapped a button' : '' ?></span></a><?php endif; ?>
  <a class="stat-tile" href="report.php?id=<?= $id ?>&status=failed"><span class="lbl">Failed</span><span class="val danger" id="s-failed"><?= $counts['failed'] ?></span><span class="sub" id="p-failed"><?= $pct($counts['failed'], $counts['total']) ?> of all</span></a>
</div>

<?php
/* How the campaign landed: who it reached step by step, and how fast it was read. */
$replied = $RX ? (int) ($rep['people'] ?? 0) : (int) db_val("SELECT COUNT(DISTINCT cm.contact_id) FROM campaign_messages cm WHERE cm.campaign_id=? AND cm.sent_at IS NOT NULL
                          AND EXISTS (SELECT 1 FROM messages i WHERE i.contact_id=cm.contact_id AND i.direction='in'
                                        AND i.created_at BETWEEN cm.sent_at AND cm.sent_at + INTERVAL 3 DAY)", [$id]);
$t0 = db_val("SELECT MIN(sent_at) FROM campaign_messages WHERE campaign_id=?", [$id]);
$readCurve = []; $hours = 72;
if ($t0 && $counts['read']) {
    $byH = [];
    foreach (db_all("SELECT LEAST(?, GREATEST(0, TIMESTAMPDIFF(HOUR, ?, read_at))) h, COUNT(*) n FROM campaign_messages
                      WHERE campaign_id=? AND read_at IS NOT NULL GROUP BY h", [$hours, $t0, $id]) as $r) $byH[(int) $r['h']] = (int) $r['n'];
    $run = 0;
    for ($h = 0; $h < $hours; $h++) { $run += $byH[$h] ?? 0; $readCurve['+' . ($h + 1) . 'h'] = $counts['sent'] ? round(100 * $run / $counts['sent'], 1) : 0; }
}
?>
<div class="viz-grid2" style="margin-bottom:16px">
  <?php $isSms = ($camp['channel'] ?? '') === 'sms'; ?>
  <?= viz_card('Who it reached', viz_funnel(array_values(array_filter([['Recipients', $counts['total']], ['Sent', $counts['sent']], ['Delivered', $counts['delivered']],
        $isSms ? null : ['Read', $counts['read']], ['Replied', $replied]])), ['empty' => 'Nothing sent yet.']),
      'Replied = people who answered this campaign: tapped one of its buttons or wrote back while it was the last thing they received (within 3 days).', 'camp-funnel') ?>
  <?php if (!$isSms): ?>
  <?= viz_card('How fast it was read', $readCurve
        ? viz_trend(array_keys($readCurve), [['label' => 'Read so far', 'values' => array_values($readCurve), 'slot' => 1]],
                    ['fmt' => 'pct', 'height' => 200, 'aria' => 'Share of sent messages read, hour by hour after sending', 'x_label' => 'Hours after sending'])
          . '<p class="viz-note">' . (($h50 = array_search(true, array_map(fn($v) => $v >= 50 * $counts['read'] / max(1, $counts['sent']), array_values($readCurve)), true)) !== false
              ? 'Half of the reads came within <strong>' . ($h50 + 1) . ' hour' . ($h50 ? 's' : '') . '</strong> of sending.' : '') . '</p>'
        : '<div class="viz-empty">No reads yet.</div>',
      'Share of sent messages read, hour by hour over the first 3 days.', 'camp-readcurve') ?>
  <?php else: ?>
  <?= viz_card('Delivery', '<p class="text-muted" style="font-size:13px">SMS has no read receipts. Delivered is reported by the SMS provider where it supports delivery reports; otherwise messages stay at Sent.</p>', '', 'camp-sms-note') ?>
  <?php endif; ?>
</div>

<?php if ($RX && !$isSms): ?>
<div class="viz-grid2" style="margin-bottom:16px" id="camp-replies">
  <div class="card" style="margin:0">
    <h2>Buttons tapped</h2>
    <?php if (!$repButtons): ?><div class="viz-empty">No button taps yet.</div>
    <?php else: ?><?= viz_bars(array_map(fn($b) => ['label' => (string) $b['body'], 'n' => (int) $b['people']], $repButtons), [['n', 'People', 1]]) ?><?php endif; ?>
    <p class="viz-note">Quick-reply buttons only: WhatsApp does not tell anyone when a website or call button is tapped.<?= (int) ($rep['stopped'] ?? 0) ? ' <strong>' . (int) $rep['stopped'] . '</strong> asked to stop (opted out).' : '' ?></p>
  </div>
  <div class="card" style="margin:0">
    <h2>What people answered <span class="text-muted" style="font-size:12px;font-weight:400"><?= number_format((int) ($rep['total'] ?? 0)) ?> answer<?= (int) ($rep['total'] ?? 0) === 1 ? '' : 's' ?> from <?= number_format((int) ($rep['people'] ?? 0)) ?> people</span></h2>
    <?php if (!$repLatest): ?><div class="viz-empty">No replies yet.</div>
    <?php else: ?><div style="max-height:260px;overflow:auto">
      <?php foreach ($repLatest as $r): ?>
        <div style="display:flex;gap:10px;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--line);font-size:13px">
          <div style="min-width:0"><a href="inbox.php?contact=<?= (int) $r['contact_id'] ?>"><strong><?= e((string) $r['name'] ?: ('+' . $r['phone_e164'])) ?></strong></a>
            <?php if ($r['kind'] === 'button'): ?><span class="pill blue" style="margin-inline-start:4px">button</span><?php elseif ($r['kind'] === 'stop'): ?><span class="pill red" style="margin-inline-start:4px">opted out</span><?php endif; ?>
            <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><?= e((string) $r['body']) ?></div></div>
          <span class="text-muted" style="white-space:nowrap;font-size:12px"><?= e(date('d M H:i', strtotime((string) $r['created_at']))) ?></span>
        </div>
      <?php endforeach; ?></div>
      <p class="viz-note"><a href="report.php?id=<?= $id ?>&status=replied">Everyone who replied</a> · <a href="inbox.php?from=c<?= $id ?>&replied=1">Open them in the Inbox</a></p>
    <?php endif; ?>
  </div>
</div>
<?php endif; ?>

<?php
/* The follow-up automation(s): how many people each one started for, and anything that stops it. */
if (!empty($camp['follow_flow_id'])):
    require_once __DIR__ . '/../includes/automation.php';
    $rulesF = ((string) $camp['follow_trigger'] === 'button' && ($bm = automation_campaign_buttons($camp))) ? $bm : ['' => (int) $camp['follow_flow_id']];
    $trigWords = ['replied' => 'when they reply', 'button' => 'when they tap', 'read' => 'when they read it', 'delivered' => 'when it is delivered',
                  'sent' => 'a set time after sending', 'no_reply' => 'when they have not replied'][(string) $camp['follow_trigger']] ?? (string) $camp['follow_trigger'];
?>
<?php require_once __DIR__ . '/../includes/campaign_stages.php'; $stagesData = campaign_stages($camp); $stagesByFlow = [];
      foreach ($stagesData as $sd) $stagesByFlow[(int) $sd['flow']['id']] = $sd; ?>
<style>.cs-tbl td:first-child{min-width:220px}.cs-n{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:var(--brand-soft,#ede9fe);color:var(--brand,#6d28d9);font-size:11px;font-weight:700;margin-inline-end:6px}</style>
<div class="card" style="margin-bottom:16px" id="camp-follow">
  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
    <h2 style="margin:0">Follow-up automation</h2>
    <a class="btn btn-primary btn-sm" href="report.php?id=<?= $id ?>&amp;export=stages<?= e(contact_filter_qs($CF)) ?>" title="One row per person: the campaign, then their answer at every stage">⬇ Every stage &amp; reply (Excel)</a>
  </div>
  <?php foreach ($rulesF as $btn => $fidF): $fl = db_row("SELECT id, name, status, first_step_id FROM flows WHERE id=? AND client_id=?", [$fidF, $cid]);
        $sd = $stagesByFlow[(int) $fidF] ?? null;
        $started = $sd ? $sd['started'] : 0;
        $problem = !$fl ? 'This automation was deleted.' : ($fl['status'] === 'archived' ? 'This automation is archived.' : ($fl['status'] === 'paused' ? 'This automation is paused — switch it on to start it.'
                 : (!$fl['first_step_id'] ? 'Nothing is connected to its start, so it cannot send anything. Open it and connect the first step.' : ''))); ?>
    <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:10px 0 6px;border-bottom:1px solid var(--line);font-size:13px">
      <span><?= $btn !== '' ? 'Tapped <span class="pill blue">' . e(preg_match('/^c(\d+)\|(.*)$/s', (string) $btn, $bm2) ? 'Card ' . $bm2[1] . ' · ' . $bm2[2] : (string) $btn) . '</span> →' : 'Starts ' . e($trigWords) . (((int) $camp['follow_delay_minutes']) ? ' (after ' . (int) $camp['follow_delay_minutes'] . ' min)' : '') . ' →' ?></span>
      <strong><?= $fl ? '<a href="automation_edit.php?id=' . (int) $fl['id'] . '">' . e((string) $fl['name']) . '</a>' : '—' ?></strong>
      <span class="text-muted"><?= number_format($started) ?> started<?= $sd ? ' · ' . number_format($sd['completed']) . ' finished · ' . number_format($sd['waiting']) . ' still going' . ($sd['blocked'] ? ' · <span style="color:var(--danger,#b91c1c)" title="Stopped: usually more than 24 hours since they last wrote, when WhatsApp allows only a template">' . number_format($sd['blocked']) . ' blocked</span>' : '') : '' ?></span>
      <?php if ($problem !== ''): ?><span class="pill red"><?= e($problem) ?></span><?php endif; ?>
    </div>
    <?php if ($sd && $sd['stages']): ?>
    <div class="table-wrap cs-wrap" style="overflow-x:auto">
      <table class="data cs-tbl">
        <thead><tr><th>Stage</th><th class="num">Reached</th><th class="num">Answered</th><th class="num">Waiting here</th><th>Their choices</th></tr></thead>
        <tbody>
        <?php foreach ($sd['stages'] as $i => $s): $pct = $s['reached'] ? round($s['answered'] / $s['reached'] * 100) : 0; ?>
          <tr>
            <td><span class="cs-n"><?= $i + 1 ?></span> <?= e($s['label']) ?></td>
            <td class="num"><?= number_format($s['reached']) ?><?= $s['failed'] ? ' <span class="text-muted" title="Not delivered">(' . number_format($s['failed']) . ' failed)</span>' : '' ?></td>
            <td class="num"><?= $s['asks'] ? number_format($s['answered']) . ($s['reached'] ? ' <span class="text-muted">' . $pct . '%</span>' : '') : '<span class="text-muted">—</span>' ?></td>
            <td class="num"><?= $s['asks'] ? number_format($s['waiting']) : '<span class="text-muted">—</span>' ?></td>
            <td><?php foreach ($s['choices'] as $ch => $n): ?><span class="pill gray" style="margin:1px 4px 1px 0"><?= e((string) $ch) ?> · <?= number_format($n) ?></span><?php endforeach; ?></td>
          </tr>
        <?php endforeach; ?>
        </tbody>
      </table>
    </div>
    <?php endif; ?>
  <?php endforeach; ?>
  <?php $stuck = (int) db_val("SELECT COUNT(*) FROM flow_runs WHERE client_id=? AND enrol_key LIKE ? AND status='blocked' AND context LIKE ?", [$cid, 'camp:' . $id . ':%', '%No outreach template configured%']);
        if ($stuck && can_write()): ?>
    <div class="alert warn" style="margin-top:10px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <span><strong><?= number_format($stuck) ?></strong> <?= $stuck === 1 ? 'person' : 'people' ?> never got the automation: it stopped with "No outreach template configured" (a fault now fixed). Outside WhatsApp's 24-hour window only a template can reach them.</span>
      <form method="post" style="margin:0"><?= csrf_field() ?><input type="hidden" name="action" value="restart_stuck"><button class="btn btn-primary btn-sm">Start them now</button></form>
    </div>
  <?php endif; ?>
  <p class="viz-note">Reached: the stage's message went to them. Answered: they replied or tapped there. A person who wrote from the Inbox to them after this campaign went out is left to that conversation, and is not started.</p>
</div>
<?php endif; ?>

<?php
/* Why did messages fail? Group the top reasons so "0 sent / N failed" is never a mystery. */
$failReasons = db_all(
    "SELECT COALESCE(NULLIF(error_title,''),'Unknown error') AS reason, error_code, COUNT(*) AS n
       FROM campaign_messages WHERE campaign_id=? AND status='failed'
      GROUP BY reason, error_code ORDER BY n DESC LIMIT 5", [$id]
);
if ($failReasons): ?>
  <div class="alert error" style="margin-bottom:16px">
    <strong>Why messages failed</strong>
    <ul style="margin:8px 0 0;padding-inline-start:18px;font-size:13px">
      <?php foreach ($failReasons as $fr): ?>
        <li><strong><?= number_format((int) $fr['n']) ?>×</strong> <?= e((string) $fr['reason']) ?><?php
          $code = trim((string) $fr['error_code']);
          if ($code !== '') echo ' <span class="text-muted">(#' . e($code) . ')</span>';
          // Plain-language cause + what to actually do about it. The ladder itself lives in
          // wa_error_explain() so this page, the Inbox and Needs attention cannot disagree
          // about whether a given code is worth retrying.
          $hint = (($camp['channel'] ?? '') === 'sms' ? sms_error_explain($code, (string) $fr['reason']) : wa_error_explain($code, (string) $fr['reason']))['hint'];
          if ($hint !== '') echo '<div class="text-muted" style="font-size:12px;margin-top:2px">' . $hint . '</div>';
        ?></li>
      <?php endforeach; ?>
    </ul>
  </div>
<?php endif; ?>

<div class="card card-flush">
  <div style="padding:14px 18px" class="row-between">
    <div style="display:flex;gap:6px;flex-wrap:wrap">
      <?php
      $filters = ['' => 'All', 'sent' => 'Sent', 'delivered' => 'Delivered', 'read' => 'Read', 'unread' => 'Unread'] + ($RX ? ['replied' => 'Replied'] : []) + ['failed' => 'Failed', 'queued' => 'Pending'];
      foreach ($filters as $val => $lbl):
        $on = ($val === $statusFilter || ($val === '' && $statusFilter === ''));
      ?>
        <a class="btn <?= $on ? 'btn-dark' : 'btn-ghost' ?> btn-sm" href="report.php?id=<?= $id ?><?= $val ? '&status=' . $val : '' ?><?= e(contact_filter_qs($CF)) ?>"><?= $lbl ?></a>
      <?php endforeach; ?>
    </div>
    <span class="text-muted" style="font-size:12.5px"><?= number_format($msgTotal) ?> message<?= $msgTotal === 1 ? '' : 's' ?></span>
  </div>
  <div style="padding:0 18px"><?= contact_filter_bar($cid, $CF, ['id' => $id, 'status' => $statusFilter]) ?></div>
  <div class="table-wrap">
    <table class="data">
      <thead><tr><th><?= $social ? 'Person' : 'Phone' ?></th><th>Status</th><th>Sent</th><th>Delivered</th><th>Read</th><th>Reply / action</th><th>Error</th></tr></thead>
      <tbody>
      <?php if (!$messages): ?><tr><td colspan="7"><div class="empty">No messages<?= $statusFilter ? ' with this status' : '' ?>.</div></td></tr><?php endif; ?>
      <?php foreach ($messages as $m): ?>
        <tr>
          <td class="<?= $social ? '' : 'mono' ?>"><?= $social ? e((string) ($m['who'] ?? '—')) : '+' . e((string) $m['phone_e164']) ?></td>
          <td><?= msg_status_pill((string) $m['status']) ?></td>
          <td class="text-muted"><?= $m['sent_at'] ? e(date('d M H:i', strtotime((string) $m['sent_at']))) : '—' ?></td>
          <td class="text-muted"><?= $m['delivered_at'] ? e(date('d M H:i', strtotime((string) $m['delivered_at']))) : '—' ?></td>
          <td class="text-muted"><?= $m['read_at'] ? e(date('d M H:i', strtotime((string) $m['read_at']))) : '—' ?></td>
          <td style="font-size:12.5px;max-width:260px"><?php if (!empty($m['last_reply'])): [$rk, $rb] = explode('|', (string) $m['last_reply'], 2) + ['', '']; ?>
            <a href="inbox.php?contact=<?= (int) $m['contact_id'] ?>" title="Open the conversation"><?= $rk === 'button' ? '<span class="pill blue">button</span> ' : ($rk === 'stop' ? '<span class="pill red">opted out</span> ' : '') ?><?= e(mb_strimwidth($rb, 0, 60, '…')) ?></a><?= (int) $m['reply_n'] > 1 ? ' <span class="text-muted">+' . ((int) $m['reply_n'] - 1) . '</span>' : '' ?>
          <?php else: ?><span class="text-muted">—</span><?php endif; ?></td>
          <td class="text-muted" style="font-size:12px"><?= e((string) ($m['error_title'] ?? '')) ?>
            <?php if ($canResend && in_array($m['status'], ['failed', 'dead', 'review'], true)): ?>
              <form method="post" style="display:inline;margin:0"<?= $m['status'] === 'review' ? ' onsubmit="return confirm(\'WhatsApp never confirmed whether this one arrived. Send it again anyway?\')"' : '' ?>><?= csrf_field() ?><input type="hidden" name="action" value="resend_one"><input type="hidden" name="msg" value="<?= (int) $m['id'] ?>">
                <button class="btn-link" style="font-size:12px">Resend</button></form>
            <?php endif; ?></td>
        </tr>
      <?php endforeach; ?>
      </tbody>
    </table>
  </div>
  <?php if ($pages > 1): ?>
    <div style="padding:14px 18px;display:flex;gap:6px;justify-content:center;flex-wrap:wrap">
      <?php for ($p = 1; $p <= min($pages, 30); $p++): ?>
        <a class="btn <?= $p === $page ? 'btn-dark' : 'btn-ghost' ?> btn-sm" href="report.php?id=<?= $id ?><?= $statusFilter ? '&status=' . $statusFilter : '' ?><?= e(contact_filter_qs($CF)) ?>&page=<?= $p ?>"><?= $p ?></a>
      <?php endfor; ?>
    </div>
  <?php endif; ?>
</div>

<script>
/* Live-poll counters while the campaign is still active. */
const ACTIVE = <?= in_array($camp['status'], ['sending','scheduled','queued'], true) ? 'true' : 'false' ?>;
if (ACTIVE) {
  const poll = setInterval(async () => {
    try {
      const r = await fetch('report.php?id=<?= $id ?>&stats=1');
      const d = await r.json();
      for (const k of ['total','sent','delivered','read','failed']) {
        const el = document.getElementById('s-'+k); if (el) el.textContent = d[k+'_count'] ?? d[k] ?? el.textContent;
      }
      const sent = +d.sent_count || 0, read = +d.read_count || 0, total = +d.total_count || 0;
      const pc = (n, of) => of > 0 ? Math.round(100 * n / of) + '%' : '—';
      document.getElementById('s-unread').textContent = Math.max(0, sent - read);
      document.getElementById('p-sent').textContent = pc(sent, total) + ' of all';
      document.getElementById('p-delivered').textContent = pc(+d.delivered_count || 0, sent) + ' of sent';
      document.getElementById('p-read').textContent = pc(read, sent) + ' of sent';
      document.getElementById('p-unread').textContent = pc(Math.max(0, sent - read), sent) + ' of sent';
      document.getElementById('p-failed').textContent = pc(+d.failed_count || 0, total) + ' of all';
      document.getElementById('s-queued').textContent = (d.queued||0)+' pending';
      if (['completed','failed','canceled'].includes(d.status)) { clearInterval(poll); location.reload(); }
    } catch(e){}
  }, 5000);
}
</script>

<?php layout_footer(); ?>
