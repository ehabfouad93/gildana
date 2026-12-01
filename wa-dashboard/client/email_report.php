<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/email.php';

/** One email campaign: delivered, opened, clicked, bounced, unsubscribed — and who. */
$cid = (int) $CLIENT['id'];
$id = (int) ($_GET['id'] ?? 0);
$camp = db_row("SELECT * FROM campaigns WHERE id=? AND client_id=? AND channel='email'", [$id, $cid]);
if (!$camp) { http_response_code(404); exit('Campaign not found.'); }

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf();
    if (!can_write()) { flash('You can only view campaigns.', 'error'); redirect('email_report.php?id=' . $id); }
    $a = (string) ($_POST['action'] ?? '');
    if ($a === 'resend') {
        $r = campaign_resend($cid, $id);
        flash($r['n'] ? 'Sending ' . number_format($r['n']) . ' email(s) again.' . ($r['skipped'] ? ' ' . $r['skipped'] . ' left out (unsubscribed or bounced).' : '') : 'Nothing to resend.', $r['n'] ? 'success' : 'error');
    } elseif (in_array($a, ['pause', 'resume', 'cancel'], true)) {
        $map = ['pause' => [['sending', 'scheduled'], 'paused'], 'resume' => [['paused'], 'sending'], 'cancel' => [['sending', 'scheduled', 'paused'], 'canceled']];
        if (in_array($camp['status'], $map[$a][0], true)) {
            db_run("UPDATE campaigns SET status=? WHERE id=?", [$map[$a][1], $id]);
            if ($a === 'cancel') db_run("UPDATE campaign_messages SET status='failed', error_code='canceled', error_title='Campaign canceled', updated_at=NOW() WHERE campaign_id=? AND status IN ('queued','sending')", [$id]);
            if ($a === 'resume') trigger_worker();
            campaign_refresh_counts($id);
        }
    } elseif ($a === 'delete') {
        $r = campaign_delete($cid, $id);
        if ($r['ok']) { flash('Campaign deleted.'); redirect('email.php'); }
        flash($r['error'], 'error');
    }
    redirect('email_report.php?id=' . $id);
}

$f = in_array($_GET['f'] ?? '', ['opened', 'clicked', 'unopened', 'bounced', 'failed', 'unsub', 'pending'], true) ? (string) $_GET['f'] : '';
$fw = ['opened' => "m.read_at IS NOT NULL", 'clicked' => "m.clicked_at IS NOT NULL", 'unopened' => "m.status='delivered' AND m.read_at IS NULL",
       'bounced' => "m.error_code='bounce'", 'failed' => "m.status IN ('failed','dead') AND COALESCE(m.error_code,'')<>'bounce'", 'unsub' => "m.unsub_at IS NOT NULL",
       'pending' => "m.status IN ('queued','sending')"][$f] ?? '1=1';
$k = db_row("SELECT COUNT(*) total, SUM(status IN ('delivered','read')) delivered, SUM(read_at IS NOT NULL) opened, SUM(clicked_at IS NOT NULL) clicked,
                    SUM(error_code='bounce') bounced, SUM(status IN ('failed','dead') AND COALESCE(error_code,'')<>'bounce') failed, SUM(unsub_at IS NOT NULL) unsub,
                    SUM(status IN ('queued','sending')) pending FROM campaign_messages WHERE campaign_id=?", [$id]);
$k = array_map('intval', $k ?: []);

if (($_GET['export'] ?? '') === '1') {
    $rows = db_all("SELECT m.*, c.name FROM campaign_messages m LEFT JOIN contacts c ON c.id=m.contact_id WHERE m.campaign_id=? AND $fw ORDER BY m.id", [$id]);
    header('Content-Type: text/csv; charset=UTF-8');
    header('Content-Disposition: attachment; filename="email-campaign-' . $id . ($f ? '-' . $f : '') . '-' . date('Y-m-d') . '.csv"');
    echo "\xEF\xBB\xBF" . implode(',', array_map('csv_cell', ['email', 'name', 'status', 'sent_at', 'opened_at', 'clicked_at', 'clicks', 'unsubscribed_at', 'error'])) . "\n";
    foreach ($rows as $r) echo implode(',', array_map('csv_cell', [(string) $r['recipient_ext'], (string) $r['name'], $r['read_at'] ? 'opened' : (string) $r['status'], (string) $r['sent_at'],
        (string) $r['read_at'], (string) $r['clicked_at'], (string) $r['click_count'], (string) $r['unsub_at'], (string) $r['error_title']])) . "\n";
    exit;
}

$page = max(1, (int) ($_GET['page'] ?? 1)); $per = 50;
$n = (int) db_val("SELECT COUNT(*) FROM campaign_messages m WHERE m.campaign_id=? AND $fw", [$id]);
$rows = db_all("SELECT m.*, c.name FROM campaign_messages m LEFT JOIN contacts c ON c.id=m.contact_id WHERE m.campaign_id=? AND $fw ORDER BY m.id DESC LIMIT $per OFFSET " . (($page - 1) * $per), [$id]);
$links = db_all("SELECT url, COUNT(*) clicks, COUNT(DISTINCT message_id) people FROM email_clicks WHERE campaign_id=? GROUP BY url ORDER BY clicks DESC LIMIT 10", [$id]);
$pc = fn(int $a, int $b) => $b ? round(100 * $a / $b, 1) . '%' : '—';
$resendable = (int) db_val("SELECT COUNT(*) FROM campaign_messages m LEFT JOIN contacts c ON c.id=m.contact_id WHERE m.campaign_id=? AND m.status IN ('failed','dead')
                              AND COALESCE(m.error_code,'') NOT IN ('bounce','opted_out','canceled') AND c.email_status IS NULL", [$id]);

$act = '';
if (can_write()) {
    $btn = fn(string $a, string $l, string $cls = 'btn-ghost', string $ask = '') => '<form method="post" style="display:inline;margin:0"' . ($ask ? ' onsubmit="return confirm(\'' . $ask . '\')"' : '') . '>' . csrf_field() . '<input type="hidden" name="action" value="' . $a . '"><button class="btn ' . $cls . ' btn-sm">' . $l . '</button></form>';
    if ($resendable) $act .= $btn('resend', '↻ Resend failed (' . $resendable . ')', 'btn-primary', 'Send the failed emails again?');
    if (in_array($camp['status'], ['sending', 'scheduled'], true)) $act .= $btn('pause', 'Pause');
    if ($camp['status'] === 'paused') $act .= $btn('resume', 'Resume');
    if (in_array($camp['status'], ['sending', 'scheduled', 'paused'], true)) $act .= $btn('cancel', 'Cancel', 'btn-ghost', 'Cancel? Emails not sent yet will not go out.');
}
$act .= '<a class="btn btn-ghost btn-sm" href="email_report.php?id=' . $id . '&export=1' . ($f ? '&f=' . $f : '') . '">Export CSV' . ($f ? ' (filtered)' : '') . '</a>';
if (can_write() && $camp['status'] !== 'sending') $act .= $btn('delete', 'Delete', 'btn-ghost', 'Delete this campaign and its report?');

client_header('Email · ' . $camp['name'], 'email', $CLIENT);
?>
<div class="page-head"><h1><?= e((string) $camp['name']) ?> <?= status_pill((string) $camp['status']) ?></h1><div class="page-actions"><?= $act ?><a class="btn btn-ghost btn-sm" href="email.php">← Email</a></div></div>
<p class="text-muted" style="margin-top:-8px">Subject: <strong><?= e((string) $camp['email_subject']) ?></strong> · <?= $camp['scheduled_at'] && $camp['status'] === 'scheduled' ? 'scheduled for ' . e(date('d M Y, H:i', strtotime((string) $camp['scheduled_at']))) : 'created ' . e(date('d M Y, H:i', strtotime((string) $camp['created_at']))) ?></p>

<div class="stats-row">
  <div class="stat-tile"><span class="lbl">Delivered</span><span class="val"><?= number_format($k['delivered']) ?></span><span class="sub">of <?= number_format($k['total']) ?><?= $k['pending'] ? ' · ' . number_format($k['pending']) . ' waiting' : '' ?></span></div>
  <div class="stat-tile"><span class="lbl">Opened</span><span class="val accent"><?= number_format($k['opened']) ?></span><span class="sub"><?= $pc($k['opened'], $k['delivered']) ?> of delivered</span></div>
  <div class="stat-tile"><span class="lbl">Clicked</span><span class="val"><?= number_format($k['clicked']) ?></span><span class="sub"><?= $pc($k['clicked'], $k['delivered']) ?> of delivered · <?= $pc($k['clicked'], $k['opened']) ?> of opened</span></div>
  <div class="stat-tile"><span class="lbl">Bounced</span><span class="val danger"><?= number_format($k['bounced']) ?></span><span class="sub">address refused — not mailed again</span></div>
  <div class="stat-tile"><span class="lbl">Unsubscribed</span><span class="val"><?= number_format($k['unsub']) ?></span><span class="sub"><?= $k['failed'] ? number_format($k['failed']) . ' other failures' : 'no other failures' ?></span></div>
</div>
<p class="text-muted" style="font-size:12px">Opens are counted when the email's pictures load — Apple Mail loads them for everyone and some apps block them, so treat opens as a guide; clicks are exact.</p>

<?php if ($links): ?>
<div class="card card-flush" style="margin-top:14px"><div style="padding:14px 18px"><h2 style="margin:0;border:0;padding:0">Links clicked</h2></div>
  <div class="table-wrap"><table class="data"><thead><tr><th>Link</th><th class="num">People</th><th class="num">Clicks</th></tr></thead><tbody>
  <?php foreach ($links as $l): ?><tr><td class="ltr" style="max-width:520px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><a href="<?= e((string) $l['url']) ?>" target="_blank" rel="noopener noreferrer"><?= e((string) $l['url']) ?></a></td><td class="num"><?= (int) $l['people'] ?></td><td class="num"><?= (int) $l['clicks'] ?></td></tr><?php endforeach; ?>
  </tbody></table></div></div>
<?php endif; ?>

<div class="card card-flush" style="margin-top:14px">
  <div style="padding:14px 18px;display:flex;gap:6px;flex-wrap:wrap">
    <?php foreach (['' => 'All', 'opened' => 'Opened', 'clicked' => 'Clicked', 'unopened' => 'Not opened', 'bounced' => 'Bounced', 'unsub' => 'Unsubscribed', 'failed' => 'Failed', 'pending' => 'Waiting'] as $v => $l): ?>
      <a class="btn btn-sm <?= $f === $v ? 'btn-primary' : 'btn-ghost' ?>" href="?id=<?= $id ?><?= $v ? '&f=' . $v : '' ?>"><?= $l ?></a>
    <?php endforeach; ?>
    <span class="text-muted" style="margin-inline-start:auto;font-size:12.5px"><?= number_format($n) ?> people</span>
  </div>
  <div class="table-wrap"><table class="data">
    <thead><tr><th>Email</th><th>Name</th><th>Status</th><th>Sent</th><th>Opened</th><th>Clicked</th><th>Note</th></tr></thead><tbody>
    <?php if (!$rows): ?><tr><td colspan="7"><div class="empty">Nobody here.</div></td></tr><?php endif; ?>
    <?php foreach ($rows as $r):
      $s = $r['unsub_at'] ? ['Unsubscribed', 'gray'] : ($r['error_code'] === 'bounce' ? ['Bounced', 'red'] : ($r['clicked_at'] ? ['Clicked', 'green'] : ($r['read_at'] ? ['Opened', 'green'] :
           (['delivered' => ['Delivered', 'blue'], 'queued' => ['Waiting', 'gray'], 'sending' => ['Sending', 'gray'], 'failed' => ['Failed', 'red'], 'dead' => ['Failed', 'red']][$r['status']] ?? [ucfirst((string) $r['status']), 'gray'])))); ?>
      <tr><td class="ltr"><?= e((string) $r['recipient_ext']) ?></td><td><?= $r['contact_id'] ? '<a href="inbox.php?contact=' . (int) $r['contact_id'] . '">' . e((string) $r['name']) . '</a>' : '—' ?></td>
        <td><span class="pill <?= $s[1] ?>"><?= $s[0] ?></span></td>
        <td class="text-muted"><?= $r['sent_at'] ? e(date('d M H:i', strtotime((string) $r['sent_at']))) : '—' ?></td>
        <td class="text-muted"><?= $r['read_at'] ? e(date('d M H:i', strtotime((string) $r['read_at']))) : '—' ?></td>
        <td class="text-muted"><?= $r['clicked_at'] ? e(date('d M H:i', strtotime((string) $r['clicked_at']))) . ((int) $r['click_count'] > 1 ? ' ×' . (int) $r['click_count'] : '') : '—' ?></td>
        <td class="text-muted" style="font-size:12px;max-width:280px"><?= e((string) ($r['error_title'] ?? '')) ?></td></tr>
    <?php endforeach; ?>
    </tbody></table></div>
  <?php if ($n > $per): ?><div style="padding:12px 18px;display:flex;gap:6px">
    <?php if ($page > 1): ?><a class="btn btn-ghost btn-sm" href="?id=<?= $id ?>&f=<?= $f ?>&page=<?= $page - 1 ?>">← Newer</a><?php endif; ?>
    <?php if ($page * $per < $n): ?><a class="btn btn-ghost btn-sm" href="?id=<?= $id ?>&f=<?= $f ?>&page=<?= $page + 1 ?>">Older →</a><?php endif; ?></div><?php endif; ?>
</div>

<details class="card" style="margin-top:14px"><summary><strong>The email that was sent</strong></summary>
  <div class="ee-frame-wrap" style="margin-top:10px"><iframe title="The email" sandbox="" srcdoc="<?= e(email_personalise((string) $camp['email_html'], ['name' => 'Sara Ahmed'], '', email_cfg($CLIENT), (string) ($camp['email_preheader'] ?? ''))) ?>"></iframe></div>
</details>
<?php layout_footer(); ?>
