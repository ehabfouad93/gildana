<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/email.php';
require_once __DIR__ . '/../includes/contacts.php';
require_once __DIR__ . '/../includes/import.php';

/** Send an email template to one or more lists — now or at a set time. */
$cid = (int) $CLIENT['id'];

if (isset($_GET['count'])) json_out(['count' => email_audience($cid, array_map('intval', explode(',', (string) $_GET['count'])), true)]);

/* Add emails straight from here: pasted, or a CSV / Excel file. Each is saved to Contacts (found by
   its email, so nobody twice) and put in a list — a new one or one you have — which is then ticked. */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['ajax'] ?? '') === 'add_emails') {
    verify_csrf();
    if (!can_write()) json_out(['ok' => false, 'error' => 'You can only view campaigns.']);
    @set_time_limit(300);
    $people = contact_parse_emails((string) ($_POST['emails'] ?? ''));
    if (!empty($_FILES['file']['tmp_name']) && (int) ($_FILES['file']['error'] ?? 1) === UPLOAD_ERR_OK) {
        $rd = import_read((string) $_FILES['file']['tmp_name'], (string) $_FILES['file']['name']);
        if (!$rd['ok']) json_out(['ok' => false, 'error' => $rd['error']]);
        $map = import_guess_mapping($rd['header'], $cid);
        $ei = $map['email'] ?? null; $ni = $map['name'] ?? null;
        $seen = array_flip(array_column($people, 'email'));
        // A file with no header row: the first row is an address — read it too.
        $grid = $rd['rows'];
        if ($ei === null && contact_parse_emails(implode("\t", $rd['header']))) array_unshift($grid, $rd['header']);
        foreach ($grid as $r) {
            $em = $ei !== null ? mb_strtolower(trim((string) ($r[$ei] ?? ''))) : '';
            if (!filter_var($em, FILTER_VALIDATE_EMAIL)) { $found = contact_parse_emails(implode("\t", array_map('strval', $r))); $em = $found[0]['email'] ?? ''; }
            if ($em === '' || isset($seen[$em])) continue;
            $seen[$em] = 1;
            $people[] = ['email' => $em, 'name' => $ni !== null ? trim((string) ($r[$ni] ?? '')) : ''];
        }
    }
    if (!$people) json_out(['ok' => false, 'error' => 'No email addresses found — paste them (one per line), or upload a CSV / Excel file with an email column.']);
    if (count($people) > 50000) json_out(['ok' => false, 'error' => 'More than 50,000 addresses — import them in Contacts → Import instead.']);
    $listId = (int) ($_POST['list_id'] ?? 0);
    if ($listId && !db_val("SELECT 1 FROM contact_lists WHERE id=? AND client_id=?", [$listId, $cid])) $listId = 0;
    if (!$listId) {
        $ln = mb_substr(trim((string) ($_POST['list_name'] ?? '')), 0, 160) ?: 'Emails ' . date('j M Y');
        $listId = (int) db_val("SELECT id FROM contact_lists WHERE client_id=? AND LOWER(name)=? LIMIT 1", [$cid, mb_strtolower($ln)])
               ?: db_insert("INSERT INTO contact_lists (client_id,name,created_at) VALUES (?,?,NOW())", [$cid, $ln]);
    }
    $added = $updated = 0; $bad = [];
    foreach ($people as $p) {
        $r = contact_save_email($cid, $p['email'], $p['name'], '', [], [$listId], 'email_import');
        if ($r['error'] !== '') { if (count($bad) < 5) $bad[] = $r['error']; continue; }
        $r['new'] ? $added++ : $updated++;
    }
    $l = db_row("SELECT id, name, (SELECT COUNT(*) FROM contact_list_members m WHERE m.list_id=contact_lists.id) members FROM contact_lists WHERE id=?", [$listId]);
    json_out(['ok' => true, 'added' => $added, 'updated' => $updated, 'bad' => $bad,
              'list' => ['id' => (int) $l['id'], 'name' => (string) $l['name'], 'members' => (int) $l['members']]]);
}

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
    <div class="field"><span class="lbl">Send to lists <span class="text-muted">(tick one or more — someone on two lists gets one email)</span></span>
      <div class="ls-pick" id="ls-pick">
        <?php if (count($lists) > 6): ?><input type="search" class="ls-q" placeholder="Search lists…" aria-label="Search lists" oninput="var q=this.value.trim().toLowerCase();this.parentNode.querySelectorAll('.ls-row').forEach(function(r){r.hidden=q&&r.textContent.toLowerCase().indexOf(q)<0;})"><?php endif; ?>
        <div class="ls-rows">
        <?php foreach ($lists as $l): ?>
          <label class="ls-row"><input type="checkbox" name="list_ids[]" value="<?= (int) $l['id'] ?>" <?= in_array((int) $l['id'], $picked, true) ? 'checked' : '' ?>>
            <span class="ls-n"><?= e((string) $l['name']) ?></span><span class="ls-c"><?= number_format((int) $l['members']) ?> members</span></label>
        <?php endforeach; ?>
        <?php if (!$lists): ?><span class="text-muted">No lists yet — make one in <a href="lists.php">Lists</a>.</span><?php endif; ?>
      </div></div>
      <div class="text-muted" id="ec-reach" style="font-size:12.5px;margin-top:6px">Choose at least one list.</div>
      <details class="ec-add" id="ec-add">
        <summary>＋ Add emails — paste them or upload a sheet</summary>
        <div class="ec-add-b">
          <textarea id="ea-text" rows="5" class="ltr" placeholder="sara@company.com&#10;Ahmed Ali <ahmed@mail.com>&#10;one per line — a name next to the address is kept"></textarea>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <label class="btn btn-ghost btn-sm">Upload CSV / Excel<input type="file" id="ea-file" accept=".csv,.txt,.xlsx" hidden></label>
            <span class="text-muted" id="ea-fname" style="font-size:12px">A column named “email” (and “name”) — or any column with addresses.</span>
          </div>
          <div class="grid2" style="margin-top:8px">
            <label><span class="lbl">Put them in</span><select id="ea-list"><option value="0">A new list</option>
              <?php foreach ($lists as $l): ?><option value="<?= (int) $l['id'] ?>"><?= e((string) $l['name']) ?></option><?php endforeach; ?></select></label>
            <label id="ea-newname"><span class="lbl">New list name</span><input id="ea-lname" value="Emails <?= e(date('j M Y')) ?>"></label>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="ea-go">Save to Contacts and use this list</button>
          <div id="ea-st" class="text-muted" style="font-size:12.5px;margin-top:6px"></div>
        </div>
      </details></div>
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
/* Add emails: saved to Contacts, put in a list, and that list ticked here. */
const ea = id => document.getElementById(id);
ea('ea-list').addEventListener('change', e => { ea('ea-newname').hidden = e.target.value !== '0'; });
ea('ea-file').addEventListener('change', e => { ea('ea-fname').textContent = e.target.files[0] ? e.target.files[0].name : ''; });
ea('ea-go').addEventListener('click', async () => {
  const fd = new FormData(); fd.append('ajax', 'add_emails'); fd.append('csrf_token', <?= json_encode(csrf_token()) ?>);
  fd.append('emails', ea('ea-text').value); fd.append('list_id', ea('ea-list').value); fd.append('list_name', ea('ea-lname').value);
  if (ea('ea-file').files[0]) fd.append('file', ea('ea-file').files[0]);
  ea('ea-go').disabled = true; ea('ea-st').textContent = 'Saving…';
  const d = await (await fetch('email_campaign_new.php', {method:'POST', body:fd})).json().catch(() => ({ok:false, error:'The server did not answer.'}));
  ea('ea-go').disabled = false;
  if (!d.ok) { ea('ea-st').textContent = '✕ ' + d.error; return; }
  // The list in the picker: tick it (add it when it is new), with its new member count.
  let cb = document.querySelector('#ls-pick input[value="' + d.list.id + '"]');
  if (!cb) {
    const row = document.createElement('label'); row.className = 'ls-row';
    row.innerHTML = '<input type="checkbox" name="list_ids[]" value="' + d.list.id + '"><span class="ls-n"></span><span class="ls-c"></span>';
    row.querySelector('.ls-n').textContent = d.list.name;
    document.querySelector('#ls-pick .ls-rows').prepend(row); cb = row.querySelector('input');
    const o = document.createElement('option'); o.value = d.list.id; o.textContent = d.list.name; ea('ea-list').append(o);
  }
  cb.closest('.ls-row').querySelector('.ls-c').textContent = d.list.members.toLocaleString() + ' members';
  cb.checked = true; cb.closest('.ls-row').scrollIntoView({block:'nearest'});
  document.getElementById('ls-pick').dispatchEvent(new Event('change'));
  ea('ea-st').textContent = '✓ ' + d.added + ' new contact' + (d.added === 1 ? '' : 's') + (d.updated ? ', ' + d.updated + ' already in Contacts' : '')
    + ' — in “' + d.list.name + '”, now selected above.' + (d.bad.length ? ' Left out: ' + d.bad.join(' ') : '');
  ea('ea-text').value = ''; ea('ea-file').value = ''; ea('ea-fname').textContent = '';
});
</script>
<?php endif; ?>
<?php layout_footer(); ?>
