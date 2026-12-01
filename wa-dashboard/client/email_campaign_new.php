<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/email.php';

/** Send an email template to one or more lists — now or at a set time. */
$cid = (int) $CLIENT['id'];

if (isset($_GET['count'])) json_out(['count' => email_audience($cid, array_map('intval', explode(',', (string) $_GET['count'])), true)]);

$tpls = email_templates($cid);
$lists = db_all("SELECT l.id, l.name, (SELECT COUNT(*) FROM contact_list_members m WHERE m.list_id=l.id) members FROM contact_lists l WHERE l.client_id=? ORDER BY l.name", [$cid]);
$err = '';
$pickTpl = (int) ($_POST['template_id'] ?? $_GET['template'] ?? ($tpls[0]['id'] ?? 0));

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf();
    if (!can_write()) { flash('You can only view campaigns.', 'error'); redirect('email.php'); }
    $tpl = db_row("SELECT * FROM email_templates WHERE id=? AND client_id=?", [$pickTpl, $cid]);
    $listIds = array_values(array_unique(array_filter(array_map('intval', (array) ($_POST['list_ids'] ?? [])))));
    if ($listIds) $listIds = array_map('intval', array_column(db_all("SELECT id FROM contact_lists WHERE client_id=? AND id IN (" . implode(',', $listIds) . ")", [$cid]), 'id'));
    $name = trim((string) ($_POST['name'] ?? ''));
    $subject = trim((string) ($_POST['subject'] ?? ''));
    $sched = null;
    if (($_POST['when'] ?? 'now') === 'later') {
        $ts = strtotime((string) ($_POST['scheduled_at'] ?? ''));
        if ($ts === false || $ts < time() - 60) $err = 'Choose a future date and time.'; else $sched = date('Y-m-d H:i:s', $ts);
    }
    if (!email_configured($CLIENT)) $err = 'Connect your email server in Settings → Email first.';
    elseif ($name === '') $err = $err ?: 'Give the campaign a name.';
    elseif (!$tpl) $err = $err ?: 'Choose a template.';
    elseif ($subject === '') $err = $err ?: 'Write a subject.';
    elseif (!$listIds) $err = $err ?: 'Choose at least one list.';
    if ($err === '') {
        $r = email_campaign_create($CLIENT, ['name' => mb_substr($name, 0, 160), 'list_ids' => $listIds, 'subject' => mb_substr($subject, 0, 255),
            'preheader' => mb_substr(trim((string) ($_POST['preheader'] ?? '')), 0, 255), 'html' => email_template_html($tpl), 'scheduled_at' => $sched, 'template_id' => (int) $tpl['id']]);
        if ($r['ok']) {
            flash($sched ? 'Scheduled for ' . date('d M Y, H:i', strtotime($sched)) . ' — ' . number_format($r['count']) . ' people.' : 'Sending to ' . number_format($r['count']) . ' people has started.');
            redirect('email_report.php?id=' . $r['id']);
        }
        $err = $r['error'];
    }
}
$tplRow = $pickTpl ? db_row("SELECT * FROM email_templates WHERE id=? AND client_id=?", [$pickTpl, $cid]) : null;
$picked = array_map('intval', (array) ($_POST['list_ids'] ?? []));
$perCredit = max(1, (int) (db_val("SELECT v FROM app_settings WHERE k='email_per_credit'") ?: 1));
$cap = (int) ($CLIENT['email_daily_cap'] ?? 0);

client_header('New email campaign', 'email', $CLIENT);
page_head('New email campaign', '<a class="btn btn-ghost btn-sm" href="email.php">← Email</a>');
if ($err): ?><div class="alert error"><?= e($err) ?></div><?php endif; ?>
<?php if (!email_configured($CLIENT)): ?><div class="alert warn">Connect your mailbox first: <a href="settings.php?s=email#email">Settings → Email</a>.</div><?php endif; ?>
<?php if (!$tpls): ?>
  <div class="card"><div class="empty">Make an email template first — <a href="email_template_edit.php?start=simple">start with a simple one</a>.</div></div>
<?php else: ?>
<form method="post" class="ec-grid"><?= csrf_field() ?>
  <div class="card">
    <div class="field"><span class="lbl">Campaign name</span><input name="name" required value="<?= e((string) ($_POST['name'] ?? (($tplRow['name'] ?? '') . ' · ' . date('j M')))) ?>"></div>
    <div class="field"><span class="lbl">Email template</span>
      <select name="template_id" id="ec-tpl" onchange="location.href='email_campaign_new.php?template='+this.value">
        <?php foreach ($tpls as $t): ?><option value="<?= (int) $t['id'] ?>" <?= (int) $t['id'] === $pickTpl ? 'selected' : '' ?>><?= e((string) $t['name']) ?></option><?php endforeach; ?>
      </select>
      <a href="email_template_edit.php?id=<?= $pickTpl ?>" style="font-size:12px">Edit this template</a></div>
    <div class="field"><span class="lbl">Subject</span><input name="subject" required maxlength="255" value="<?= e((string) ($_POST['subject'] ?? $tplRow['subject'] ?? '')) ?>"></div>
    <div class="field"><span class="lbl">Preview text</span><input name="preheader" maxlength="255" value="<?= e((string) ($_POST['preheader'] ?? $tplRow['preheader'] ?? '')) ?>"></div>
    <div class="field"><span class="lbl">Send to</span>
      <div class="ls-pick" id="ls-pick"><div class="ls-rows">
        <?php foreach ($lists as $l): ?>
          <label class="ls-row"><input type="checkbox" name="list_ids[]" value="<?= (int) $l['id'] ?>" <?= in_array((int) $l['id'], $picked, true) ? 'checked' : '' ?>>
            <span class="ls-n"><?= e((string) $l['name']) ?></span><span class="ls-c"><?= number_format((int) $l['members']) ?> members</span></label>
        <?php endforeach; ?>
        <?php if (!$lists): ?><span class="text-muted">No lists yet — make one in <a href="lists.php">Lists</a>.</span><?php endif; ?>
      </div></div>
      <div class="text-muted" id="ec-reach" style="font-size:12.5px;margin-top:6px">Choose at least one list.</div></div>
    <div class="field"><span class="lbl">When</span>
      <label class="mod-all"><input type="radio" name="when" value="now" <?= ($_POST['when'] ?? 'now') === 'now' ? 'checked' : '' ?>> Now</label>
      <label class="mod-all"><input type="radio" name="when" value="later" <?= ($_POST['when'] ?? '') === 'later' ? 'checked' : '' ?>> Later: <input type="datetime-local" name="scheduled_at" value="<?= e((string) ($_POST['scheduled_at'] ?? '')) ?>"></label></div>
    <p class="text-muted" style="font-size:12.5px">Only people with an email address, who have not unsubscribed or bounced, get it — each once even if on two lists.
      <?= $perCredit > 1 ? '1 credit per ' . $perCredit . ' emails.' : '1 credit per email.' ?> <?= $cap ? 'Your server sends at most ' . number_format($cap) . ' a day; the rest go out the next day.' : '' ?></p>
    <button class="btn btn-primary" <?= email_configured($CLIENT) ? '' : 'disabled' ?>>Create campaign</button>
  </div>
  <div class="card ec-prev"><div class="ee-frame-wrap"><iframe title="The email" sandbox="" srcdoc="<?= e($tplRow ? email_personalise(email_template_html($tplRow), ['name' => (string) ($ME['name'] ?? 'Sara Ahmed')], '', email_cfg($CLIENT)) : '') ?>"></iframe></div></div>
</form>
<script>
let rt = null, rs = 0;
document.getElementById('ls-pick').addEventListener('change', () => {
  clearTimeout(rt);
  const ids = [...document.querySelectorAll('#ls-pick input:checked')].map(i => i.value), h = document.getElementById('ec-reach');
  if (!ids.length) { h.textContent = 'Choose at least one list.'; return; }
  h.textContent = 'Counting…';
  rt = setTimeout(async () => { const my = ++rs;
    const d = await (await fetch('email_campaign_new.php?count=' + ids.join(','))).json().catch(() => null);
    if (my !== rs) return;
    h.textContent = d ? d.count.toLocaleString() + ' people with an email address will get it.' : 'Could not count.'; }, 250);
});
document.getElementById('ls-pick').dispatchEvent(new Event('change'));
</script>
<?php endif; ?>
<?php layout_footer(); ?>
