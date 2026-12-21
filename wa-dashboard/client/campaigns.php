<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';

$cid = (int) $CLIENT['id'];
require_once __DIR__ . '/../includes/campaign.php';

/* ── One campaign's status change: pause, resume, cancel. True when it applied. ── */
$transition = function (array $camp, string $a): bool {
    $id = (int) $camp['id'];
    if ($a === 'pause' && in_array($camp['status'], ['sending', 'scheduled'], true)) {
        db_run("UPDATE campaigns SET status='paused' WHERE id=?", [$id]);
        return true;
    }
    if ($a === 'resume' && $camp['status'] === 'paused') {
        db_run("UPDATE campaigns SET status='sending', started_at=COALESCE(started_at,NOW()) WHERE id=?", [$id]);
        return true;
    }
    if ($a === 'cancel' && in_array($camp['status'], ['sending', 'scheduled', 'paused'], true)) {
        db_run("UPDATE campaigns SET status='canceled', completed_at=NOW() WHERE id=?", [$id]);
        // Drop still-queued messages so they never send.
        db_run("UPDATE campaign_messages SET status='failed', error_code='canceled', error_title='Campaign canceled', updated_at=NOW() WHERE campaign_id=? AND status IN ('queued','sending')", [$id]);
        return true;
    }
    return false;
};

/* ── Several campaigns at once: one CSV with every message of the ticked ones ── */
if (($_GET['export'] ?? '') === '1') {
    $ids = array_values(array_filter(array_map('intval', explode(',', (string) ($_GET['ids'] ?? '')))));
    $rows = $ids ? db_all("SELECT k.name camp, m.phone_e164, c.name cname, c.tags ctags, m.status, m.wa_message_id, m.error_title, m.sent_at, m.delivered_at, m.read_at,
                                  (SELECT GROUP_CONCAT(CONCAT(IF(r.kind='button','[button] ',''), r.body) ORDER BY r.id SEPARATOR ' | ') FROM reply_events r WHERE r.campaign_message_id=m.id) reply
                             FROM campaign_messages m JOIN campaigns k ON k.id=m.campaign_id LEFT JOIN contacts c ON c.id=m.contact_id
                            WHERE k.client_id=? AND k.id IN (" . implode(',', $ids) . ") ORDER BY k.id DESC, m.id", [$cid]) : [];
    header('Content-Type: text/csv; charset=UTF-8');
    header('Content-Disposition: attachment; filename="campaigns-' . date('Y-m-d') . '.csv"');
    echo "\xEF\xBB\xBF" . implode(',', array_map('csv_cell', ['campaign', 'phone', 'name', 'tags', 'status', 'wa_message_id', 'error', 'sent_at', 'delivered_at', 'read_at', 'reply'])) . "\n";
    foreach ($rows as $r) echo implode(',', array_map('csv_cell', [(string) $r['camp'], (string) $r['phone_e164'], (string) $r['cname'], (string) $r['ctags'], (string) $r['status'],
        (string) $r['wa_message_id'], (string) $r['error_title'], (string) $r['sent_at'], (string) $r['delivered_at'], (string) $r['read_at'], (string) $r['reply']])) . "\n";
    exit;
}

/* ── AJAX status actions: one campaign (id) or the ticked ones (bulk_*, ids[]) ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && !empty($_POST['ajax'])) {
    verify_csrf();
    $a  = (string) ($_POST['action'] ?? '');
    if (str_starts_with($a, 'bulk_')) {
        if (!can_write()) json_out(['ok' => false, 'error' => 'You can only view campaigns.']);
        $what = substr($a, 5);
        $ids = array_values(array_unique(array_filter(array_map('intval', (array) ($_POST['ids'] ?? [])))));
        $camps = $ids ? db_all("SELECT * FROM campaigns WHERE client_id=? AND id IN (" . implode(',', $ids) . ")", [$cid]) : [];
        $done = 0; $skipped = 0; $msgs = 0; $left = 0;
        foreach ($camps as $camp) {
            if (in_array($what, ['pause', 'resume', 'cancel'], true)) { $transition($camp, $what) ? $done++ : $skipped++; continue; }
            if ($what === 'delete') { campaign_delete($cid, (int) $camp['id'])['ok'] ? $done++ : $skipped++; continue; }
            if ($what === 'resend') {
                $r = campaign_resend($cid, (int) $camp['id']);
                $msgs += $r['n']; $left += $r['skipped']; $r['n'] ? $done++ : $skipped++;
                continue;
            }
        }
        if ($what === 'resume' && $done) trigger_worker();
        $pl = fn(int $n) => $n . ' campaign' . ($n === 1 ? '' : 's');
        $message = match ($what) {
            'pause'  => 'Paused ' . $pl($done) . '.',
            'resume' => 'Resumed ' . $pl($done) . '.',
            'cancel' => 'Canceled ' . $pl($done) . '.',
            'delete' => 'Deleted ' . $pl($done) . '.',
            'resend' => $msgs ? 'Sending ' . number_format($msgs) . ' failed message' . ($msgs === 1 ? '' : 's') . ' again, from ' . $pl($done) . '.' : 'Nothing to resend.',
            default  => '',
        };
        if ($message === '') json_out(['ok' => false, 'error' => 'Unknown action.']);
        if ($skipped && $what !== 'resend') $message .= ' ' . $pl($skipped) . ($what === 'delete' ? ' still sending were left — cancel them first.' : ' could not change from their status and were left as they were.');
        if ($left) $message .= ' ' . number_format($left) . ' left out: opted out, or WhatsApp said they cannot receive it.';
        json_out(['ok' => $done > 0, 'done' => $done, 'skipped' => $skipped, 'message' => $message, 'error' => $done ? '' : $message]);
    }
    $id = (int) ($_POST['id'] ?? 0);
    $camp = db_row("SELECT * FROM campaigns WHERE id=? AND client_id=?", [$id, $cid]);
    if (!$camp) json_out(['ok' => false]);
    if (in_array($a, ['pause', 'resume', 'cancel'], true)) {
        $ok = $transition($camp, $a);
        if ($ok && $a === 'resume') trigger_worker(); // resume sending immediately
        json_out($ok ? ['ok' => true] : ['ok' => false, 'error' => 'invalid transition']);
    }
    if ($a === 'delete') {
        if (!can_write()) json_out(['ok' => false, 'error' => 'You can only view campaigns.']);
        $r = campaign_delete($cid, $id);
        json_out(['ok' => $r['ok'], 'error' => $r['error']]);
    }
    json_out(['ok' => false, 'error' => 'invalid transition']);
}

$campaigns = db_all(
    "SELECT c.*, t.wa_name AS template_name, l.name AS list_name
       FROM campaigns c
       LEFT JOIN templates t ON t.id = c.template_id
       LEFT JOIN contact_lists l ON l.id = c.list_id
      WHERE c.client_id = ? ORDER BY c.id DESC", [$cid]
);

$actions = '<a class="btn btn-primary btn-sm" href="campaign_new.php">+ New Campaign</a>';
if (can_use('sms')) $actions = '<a class="btn btn-ghost btn-sm" href="sms.php">+ SMS</a>' . $actions;
if (can_use('email')) $actions = '<a class="btn btn-ghost btn-sm" href="email_campaign_new.php">+ Email</a>' . $actions;
if (client_has_channel($CLIENT, 'messenger') || client_has_channel($CLIENT, 'instagram')) {
    $actions = '<a class="btn btn-ghost btn-sm" href="campaign_social.php">+ Messenger / Instagram</a>' . $actions;
}
client_header('Campaigns', 'campaigns', $CLIENT);
page_head('Campaigns', $actions);

// Every campaign together: how many people were sent to, read it, have not read it yet, or never got it.
$sum = ['total' => 0, 'sent' => 0, 'read' => 0, 'failed' => 0];
foreach ($campaigns as $c_) { $sum['total'] += (int) $c_['total_count']; $sum['sent'] += (int) $c_['sent_count']; $sum['read'] += (int) $c_['read_count']; $sum['failed'] += (int) $c_['failed_count']; }
$sum['unread'] = max(0, $sum['sent'] - $sum['read']);
$pc = fn(int $n, int $of) => $of > 0 ? round(100 * $n / $of) . '%' : '—';
?>
<?php if ($campaigns): ?>
<div class="stats-row">
  <div class="stat-tile"><span class="lbl">Recipients</span><span class="val"><?= number_format($sum['total']) ?></span><span class="sub"><?= count($campaigns) ?> campaign<?= count($campaigns) === 1 ? '' : 's' ?></span></div>
  <div class="stat-tile"><span class="lbl">Sent</span><span class="val"><?= number_format($sum['sent']) ?></span><span class="sub"><?= $pc($sum['sent'], $sum['total']) ?> of recipients</span></div>
  <div class="stat-tile"><span class="lbl">Read</span><span class="val accent"><?= number_format($sum['read']) ?></span><span class="sub"><?= $pc($sum['read'], $sum['sent']) ?> of sent</span></div>
  <div class="stat-tile"><span class="lbl">Unread</span><span class="val"><?= number_format($sum['unread']) ?></span><span class="sub"><?= $pc($sum['unread'], $sum['sent']) ?> of sent</span></div>
  <div class="stat-tile"><span class="lbl">Failed</span><span class="val danger"><?= number_format($sum['failed']) ?></span><span class="sub"><?= $pc($sum['failed'], $sum['total']) ?> of recipients</span></div>
</div>
<?php endif; ?>

<?php /* Appears only when campaigns are ticked. Each button says how many of them it applies to. */ ?>
<div class="bulkbar" id="cbulk" hidden>
  <strong id="cbulk-n">0 selected</strong> · <button type="button" class="btn-link" onclick="cClear()">Clear</button>
  <span class="grow"></span>
  <?php if (can_write()): ?>
  <button type="button" class="btn btn-ghost btn-sm" data-bulk="pause">Pause</button>
  <button type="button" class="btn btn-ghost btn-sm" data-bulk="resume">Resume</button>
  <button type="button" class="btn btn-ghost btn-sm" data-bulk="cancel">Cancel</button>
  <button type="button" class="btn btn-ghost btn-sm" data-bulk="resend">↻ Resend failed</button>
  <?php endif; ?>
  <button type="button" class="btn btn-ghost btn-sm" data-bulk="export">Export CSV</button>
  <?php if (can_write()): ?><button type="button" class="btn btn-ghost btn-sm danger" data-bulk="delete">Delete</button><?php endif; ?>
</div>
<div class="card card-flush">
  <div class="table-wrap">
    <table class="data">
      <thead><tr><th style="width:34px"><input type="checkbox" id="ck-all" aria-label="Select every campaign" onchange="cTogglePage(this.checked)"></th><th>Campaign</th><th>Template</th><th>Status</th><th>Progress</th><th class="num">Sent</th><th class="num">Read</th><th class="num">Unread</th><th class="num">Failed</th><th>When</th><th></th></tr></thead>
      <tbody>
      <?php if (!$campaigns): ?>
        <tr><td colspan="11"><div class="empty">No campaigns yet.</div></td></tr>
      <?php endif; ?>
      <?php foreach ($campaigns as $c):
        $total = max(1, (int) $c['total_count']);
        $sentPct = (int) round(100 * (int) $c['sent_count'] / $total);
        $delPct  = (int) round(100 * (int) $c['delivered_count'] / $total);
        $failPct = (int) round(100 * (int) $c['failed_count'] / $total);
      ?>
        <tr data-status="<?= e((string) $c['status']) ?>" data-failed="<?= ($c['channel'] ?? 'whatsapp') === 'sms' ? 0 : (int) $c['failed_count'] ?>">
          <td><input type="checkbox" class="ck-camp" value="<?= (int) $c['id'] ?>" aria-label="Select <?= e((string) $c['name']) ?>" onchange="cPick()"></td>
          <td><strong><?= e((string) $c['name']) ?></strong></td>
          <td class="text-muted"><?php if (($c['channel'] ?? '') === 'email'): ?><span class="pill blue">Email</span> <?= e(mb_strimwidth((string) $c['email_subject'], 0, 40, '…')) ?><?php elseif (($c['channel'] ?? '') === 'sms'): ?><span class="pill gray">SMS</span> <?= e(mb_strimwidth((string) $c['body_text'], 0, 40, '…')) ?><?php elseif (in_array($c['channel'] ?? 'whatsapp', ['messenger', 'instagram'], true)): ?><span class="pill <?= $c['channel'] === 'instagram' ? 'gold' : 'blue' ?>"><?= $c['channel'] === 'instagram' ? 'Instagram' : 'Messenger' ?></span> <?= $c['audience_kind'] === 'optin' ? 'Offers opt-in' : 'Last 24h' ?><?php else: ?><?= e((string) ($c['template_name'] ?? '—')) ?><?php endif; ?></td>
          <td><?= status_pill((string) $c['status']) ?></td>
          <td style="min-width:150px">
            <div class="progress" title="<?= (int) $c['sent_count'] ?> sent / <?= (int) $c['total_count'] ?>">
              <span class="p-delivered" style="width:<?= $delPct ?>%"></span>
              <span class="p-sent" style="width:<?= max(0, $sentPct - $delPct) ?>%"></span>
              <span class="p-failed" style="width:<?= $failPct ?>%"></span>
            </div>
            <small class="text-muted"><?= (int) $c['sent_count'] ?>/<?= (int) $c['total_count'] ?> sent · <?= (int) $c['delivered_count'] ?> delivered</small>
          </td>
          <?php $unread = max(0, (int) $c['sent_count'] - (int) $c['read_count']); $rl = 'report.php?id=' . (int) $c['id'] . '&status='; ?>
          <td class="num"><a href="<?= $rl ?>sent"><?= (int) $c['sent_count'] ?></a></td>
          <td class="num"><a href="<?= $rl ?>read"><?= (int) $c['read_count'] ?></a>
            <?php if ((int) $c['sent_count']): ?><small class="text-muted cm-pct"><?= round(100 * (int) $c['read_count'] / (int) $c['sent_count']) ?>%</small><?php endif; ?></td>
          <td class="num"><a href="<?= $rl ?>unread"><?= $unread ?></a></td>
          <td class="num"><?= (int) $c['failed_count'] ? '<a href="' . $rl . 'failed" class="pill red">' . (int) $c['failed_count'] . '</a>' : '0' ?></td>
          <td class="text-muted">
            <?= $c['status'] === 'scheduled' && $c['scheduled_at']
                ? e(date('d M, H:i', strtotime((string) $c['scheduled_at'])))
                : e(date('d M, H:i', strtotime((string) $c['created_at']))) ?>
          </td>
          <td style="text-align: end;white-space:nowrap">
            <a class="btn btn-ghost btn-sm" href="<?= ($c['channel'] ?? '') === 'email' ? 'email_report.php' : 'report.php' ?>?id=<?= (int) $c['id'] ?>">Report</a>
            <?= activity_button('campaign', (int) $c['id']) ?>
            <?php /* Opens the new-campaign form filled in, rather than queueing a send behind
                      a single click — the audience and timing deserve a second look. */ ?>
            <?php if (($c['channel'] ?? 'whatsapp') === 'whatsapp'): ?>
            <a class="btn btn-ghost btn-sm" href="campaign_new.php?copy=<?= (int) $c['id'] ?>"
               title="Send this again — opens a copy you can check first">Duplicate</a>
            <?php endif; ?>
            <?php if (in_array($c['status'], ['sending', 'scheduled'], true)): ?>
              <button class="btn-link" onclick="act('pause',<?= (int) $c['id'] ?>)">Pause</button>
            <?php elseif ($c['status'] === 'paused'): ?>
              <button class="btn-link" onclick="act('resume',<?= (int) $c['id'] ?>)">Resume</button>
            <?php endif; ?>
            <?php if (in_array($c['status'], ['sending', 'scheduled', 'paused'], true)): ?>
              <button class="btn-link" style="color:var(--danger)" onclick="if(confirm('Cancel this campaign? Unsent messages will not go out.'))act('cancel',<?= (int) $c['id'] ?>)">Cancel</button>
            <?php endif; ?>
            <?php if ($c['status'] !== 'sending' && can_write()): ?>
              <button class="btn-link" style="color:var(--danger)" title="Delete this campaign and its report" onclick="if(confirm('Delete this campaign and its report? Replies stay in the Inbox. This cannot be undone.'))act('delete',<?= (int) $c['id'] ?>)">Delete</button>
            <?php endif; ?>
          </td>
        </tr>
      <?php endforeach; ?>
      </tbody>
    </table>
  </div>
</div>

<script>
const CSRF = <?= json_encode(csrf_token()) ?>;
/* ── several campaigns at once ── */
const cBoxes = () => [...document.querySelectorAll('.ck-camp')];
const cPicked = () => cBoxes().filter(b => b.checked);
const cFits = {
  pause:  r => ['sending','scheduled'].includes(r.dataset.status),
  resume: r => r.dataset.status === 'paused',
  cancel: r => ['sending','scheduled','paused'].includes(r.dataset.status),
  resend: r => +r.dataset.failed > 0,
  delete: r => r.dataset.status !== 'sending',
  export: r => true,
};
const cLabel = {pause:'Pause', resume:'Resume', cancel:'Cancel', resend:'↻ Resend failed', delete:'Delete', export:'Export CSV'};
function cPick(){
  const p = cPicked(), all = cBoxes(), bar = document.getElementById('cbulk');
  bar.hidden = !p.length;
  document.getElementById('cbulk-n').textContent = p.length + ' selected';
  bar.querySelectorAll('[data-bulk]').forEach(b => {
    const n = p.filter(x => cFits[b.dataset.bulk](x.closest('tr'))).length;
    b.textContent = cLabel[b.dataset.bulk] + (n ? ' (' + n + ')' : '');
    b.disabled = !n;
  });
  const ca = document.getElementById('ck-all');
  ca.checked = p.length > 0 && p.length === all.length; ca.indeterminate = p.length > 0 && p.length < all.length;
}
function cTogglePage(on){ cBoxes().forEach(b => b.checked = on); cPick(); }
function cClear(){ cTogglePage(false); }
document.getElementById('cbulk').addEventListener('click', async e => {
  const b = e.target.closest('[data-bulk]'); if (!b || b.disabled) return;
  const what = b.dataset.bulk, ids = cPicked().filter(x => cFits[what](x.closest('tr'))).map(x => x.value);
  if (what === 'export') { location.href = 'campaigns.php?export=1&ids=' + ids.join(','); return; }
  const ask = {delete: 'Delete ' + ids.length + ' campaign(s) and their reports? Replies stay in the Inbox. This cannot be undone.',
               cancel: 'Cancel ' + ids.length + ' campaign(s)? Their unsent messages will not go out.',
               resend: 'Send the failed messages of ' + ids.length + ' campaign(s) again? Each costs a credit again.'}[what];
  if (ask && !confirm(ask)) return;
  const fd = new FormData(); fd.append('ajax','1'); fd.append('csrf_token',CSRF); fd.append('action','bulk_' + what);
  ids.forEach(i => fd.append('ids[]', i));
  b.disabled = true;
  const d = await (await fetch('', {method:'POST', body:fd})).json().catch(() => ({ok:false, error:'Something went wrong.'}));
  showToast(d.message || d.error || (d.ok ? 'Done.' : 'Could not update.'), !d.ok);
  if (d.ok) setTimeout(() => location.reload(), 900); else b.disabled = false;
});
async function act(action, id){
  const fd=new FormData(); fd.append('ajax','1'); fd.append('csrf_token',CSRF); fd.append('action',action); fd.append('id',id);
  const r=await fetch('',{method:'POST',body:fd}); const d=await r.json();
  if(d.ok){ showToast('Done.'); setTimeout(()=>location.reload(),500);} else showToast(d.error||'Could not update.',true);
}
</script>

<?php layout_footer(); ?>
