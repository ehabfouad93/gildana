<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/email.php';
require_once __DIR__ . '/../includes/email_blocks.php';
require_once __DIR__ . '/../includes/email_import.php';

/**
 * The email editor. One design, three ways to work on it:
 *   Simple       — the blocks as a plain form, top to bottom (picture, heading, text, button…).
 *   Drag & drop  — the same blocks with a palette, drag handles and the colours / font panel.
 *   HTML         — paste the HTML from another tool (Mailchimp, Stripo, Canva…).
 * The preview on the right is the real email, rendered by the server in a sandboxed frame.
 */
$cid = (int) $CLIENT['id'];
$id  = (int) ($_GET['id'] ?? 0);
$tpl = $id ? db_row("SELECT * FROM email_templates WHERE id=? AND client_id=?", [$id, $cid]) : null;
if ($id && !$tpl) { http_response_code(404); exit('Template not found.'); }

/* ── AJAX: render a preview, send a test ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && !empty($_POST['ajax'])) {
    verify_csrf();
    $mode = ($_POST['mode'] ?? '') === 'html' ? 'html' : 'blocks';
    $doc = json_decode((string) ($_POST['doc'] ?? ''), true) ?: email_doc_default();
    $html = $mode === 'html' ? (string) ($_POST['html'] ?? '') : email_blocks_render($doc);
    /* Upload a designed email with its pictures: the pictures of a folder, a few at a time ('assets'),
       then its HTML with the map of where each went ('import'); or a .zip in one go ('import_zip'). */
    if (in_array($_POST['ajax'], ['assets', 'import', 'import_zip'], true) && !can_write()) json_out(['ok' => false, 'error' => 'You can only view templates.']);
    if ($_POST['ajax'] === 'assets') {
        $map = []; $skipped = [];
        $f = $_FILES['files'] ?? null; $paths = (array) ($_POST['paths'] ?? []);
        foreach ((array) ($f['tmp_name'] ?? []) as $i => $tmp) {
            $name = (string) ($f['name'][$i] ?? '');
            if ((int) ($f['error'][$i] ?? 1) !== UPLOAD_ERR_OK) { $skipped[] = $name . ': not received (too large?)'; continue; }
            $u = email_asset_store($cid, (string) $tmp, $name);
            if ($u[0] === '!') { $skipped[] = substr($u, 1); continue; }
            $map[email_asset_key((string) ($paths[$i] ?? $name))] = $u;
        }
        json_out(['ok' => true, 'map' => $map, 'skipped' => $skipped]);
    }
    if ($_POST['ajax'] === 'import') {
        $map = json_decode((string) ($_POST['map'] ?? ''), true) ?: [];
        $map = array_filter($map, fn($u) => is_string($u) && str_starts_with($u, email_asset_public($cid . '/email/')));   // only our own stored pictures
        $src = email_import_utf8((string) ($_POST['source'] ?? ''));
        if (strlen($src) > 2 * 1024 * 1024) json_out(['ok' => false, 'error' => 'The HTML file is larger than 2 MB.']);
        $dir = mb_strtolower(trim(dirname(str_replace('\\', '/', (string) ($_POST['html_path'] ?? 'x.html'))), './'));
        json_out(['ok' => true] + email_import_rewrite($src, $dir, $map));
    }
    if ($_POST['ajax'] === 'import_zip') {
        if (empty($_FILES['zip']['tmp_name']) || (int) ($_FILES['zip']['error'] ?? 1) !== UPLOAD_ERR_OK) json_out(['ok' => false, 'error' => 'The .zip did not arrive (larger than 32 MB?).']);
        json_out(email_import_zip($cid, (string) $_FILES['zip']['tmp_name']));
    }
    if ($_POST['ajax'] === 'preview') {
        $sample = ['name' => (string) ($ME['name'] ?? 'Sara Ahmed') ?: 'Sara Ahmed', 'email' => (string) ($ME['email'] ?? ''), 'phone_e164' => '201001234567'];
        json_out(['ok' => true, 'html' => email_personalise($html, $sample, '', email_cfg($CLIENT), (string) ($_POST['preheader'] ?? ''))]);
    }
    if ($_POST['ajax'] === 'test') {
        if (!can_write()) json_out(['ok' => false, 'error' => 'You can only view templates.']);
        $to = trim((string) ($_POST['to'] ?? '')) ?: (string) ($ME['email'] ?? '');
        $me = ['name' => (string) ($ME['name'] ?? ''), 'email' => $to];
        $subject = campaign_render_text((string) ($_POST['subject'] ?? 'Test'), $me) ?: 'Test';
        $r = email_send_one($CLIENT, $to, '[Test] ' . $subject, email_personalise($html, $me, '', email_cfg($CLIENT), (string) ($_POST['preheader'] ?? '')));
        json_out(['ok' => $r['ok'], 'error' => $r['ok'] ? '' : $r['error'], 'to' => $to]);
    }
    json_out(['ok' => false]);
}

/* ── Save ── */
$err = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf();
    if (!can_write()) { flash('You can only view templates.', 'error'); redirect('email.php?tab=templates'); }
    $name = mb_substr(trim((string) ($_POST['name'] ?? '')), 0, 160);
    $mode = ($_POST['mode'] ?? '') === 'html' ? 'html' : 'blocks';
    $doc = json_decode((string) ($_POST['doc'] ?? ''), true);
    $html = (string) ($_POST['html'] ?? '');
    if ($name === '') $err = 'Give the template a name.';
    elseif ($mode === 'html' && trim(strip_tags($html, '<img>')) === '') $err = 'Paste the email\'s HTML first.';
    elseif ($mode === 'blocks' && !is_array($doc)) $err = 'The design could not be read — try again.';
    if ($err === '') {
        $row = [$name, mb_substr(trim((string) ($_POST['subject'] ?? '')), 0, 255), mb_substr(trim((string) ($_POST['preheader'] ?? '')), 0, 255) ?: null,
                $mode, $mode === 'blocks' ? json_encode($doc, JSON_UNESCAPED_UNICODE) : ($tpl['blocks'] ?? null), $mode === 'html' ? $html : ($tpl['html'] ?? null)];
        if ($tpl) {
            db_run("UPDATE email_templates SET name=?, subject=?, preheader=?, mode=?, blocks=?, html=?, updated_at=NOW() WHERE id=? AND client_id=?", array_merge($row, [$id, $cid]));
        } else {
            $id = db_insert("INSERT INTO email_templates (name,subject,preheader,mode,blocks,html,client_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,NOW(),NOW())", array_merge($row, [$cid]));
        }
        flash('Template saved.');
        redirect(!empty($_POST['then_send']) ? 'email_campaign_new.php?template=' . $id : 'email_template_edit.php?id=' . $id);
    }
}

$start = (string) ($_GET['start'] ?? 'simple');
$mode  = $tpl ? (string) $tpl['mode'] : ($start === 'html' ? 'html' : 'blocks');
$doc   = $tpl && $tpl['blocks'] ? (json_decode((string) $tpl['blocks'], true) ?: email_doc_default()) : email_doc_default($start === 'blank' ? 'blank' : 'simple');
$view  = $mode === 'html' ? 'html' : ($start === 'blocks' || ($tpl && count((array) ($doc['blocks'] ?? [])) > 6) ? 'drag' : 'simple');
if ($_SERVER['REQUEST_METHOD'] === 'POST' && $err !== '') {
    $mode = ($_POST['mode'] ?? '') === 'html' ? 'html' : 'blocks';
    $doc = json_decode((string) ($_POST['doc'] ?? ''), true) ?: $doc;
}
$smtpOk = email_configured($CLIENT);

client_header($tpl ? 'Edit email · ' . $tpl['name'] : 'New email', 'email', $CLIENT);
page_head($tpl ? 'Edit email' : 'New email', '<a class="btn btn-ghost btn-sm" href="email.php?tab=templates">← Email templates</a>');
if ($err): ?><div class="alert error"><?= e($err) ?></div><?php endif; ?>

<form method="post" id="ee-form" class="ee"><?= csrf_field() ?>
  <input type="hidden" name="mode" id="ee-mode" value="<?= e($mode) ?>">
  <input type="hidden" name="doc" id="ee-doc">
  <div class="card ee-top">
    <div class="field"><span class="lbl">Template name</span><input name="name" required maxlength="160" value="<?= e((string) ($_POST['name'] ?? $tpl['name'] ?? '')) ?>" placeholder="e.g. November offer"></div>
    <div class="field"><span class="lbl">Subject</span><input name="subject" id="ee-subject" maxlength="255" value="<?= e((string) ($_POST['subject'] ?? $tpl['subject'] ?? '')) ?>" placeholder="{{first_name}}, your offer inside 🎁"></div>
    <div class="field"><span class="lbl">Preview text <span class="text-muted">(shown after the subject in the inbox)</span></span><input name="preheader" id="ee-pre" maxlength="255" value="<?= e((string) ($_POST['preheader'] ?? $tpl['preheader'] ?? '')) ?>" placeholder="20% off until Friday"></div>
  </div>

  <div class="ee-views" role="tablist" aria-label="How to edit">
    <button type="button" role="tab" data-view="simple">Simple</button>
    <button type="button" role="tab" data-view="drag">Drag &amp; drop</button>
    <button type="button" role="tab" data-view="html">HTML</button>
    <span class="text-muted ee-hint" id="ee-hint"></span>
  </div>

  <div class="ee-grid">
    <div class="ee-left">
      <div id="ee-blocks-pane">
        <div class="card ee-style" id="ee-style">
          <h3>Look</h3>
          <div class="ee-row">
            <label>Background <input type="color" data-st="bg"></label>
            <label>Card <input type="color" data-st="card"></label>
            <label>Buttons &amp; links <input type="color" data-st="accent"></label>
            <label>Text <input type="color" data-st="text"></label>
          </div>
          <div class="ee-row">
            <label>Font <select data-st="font"><option>Arial, Helvetica, sans-serif</option><option>Tahoma, Verdana, sans-serif</option><option>Georgia, serif</option><option>'Trebuchet MS', sans-serif</option><option>'Courier New', monospace</option></select></label>
            <label>Direction <select data-st="dir"><option value="auto">Automatic</option><option value="rtl">Right to left (Arabic)</option><option value="ltr">Left to right</option></select></label>
          </div>
        </div>
        <div class="ee-palette" id="ee-palette" aria-label="Add a block">
          <span class="text-muted">Add:</span>
          <button type="button" data-add="heading">Heading</button><button type="button" data-add="text">Text</button>
          <button type="button" data-add="image">Picture</button><button type="button" data-add="button">Button</button>
          <button type="button" data-add="columns" class="ee-adv">Two columns</button><button type="button" data-add="logo" class="ee-adv">Logo</button>
          <button type="button" data-add="divider" class="ee-adv">Line</button><button type="button" data-add="spacer" class="ee-adv">Space</button>
          <button type="button" data-add="social" class="ee-adv">Social links</button><button type="button" data-add="footer">Footer</button>
        </div>
        <div id="ee-list" class="ee-list"></div>
        <p class="text-muted" style="font-size:12px">Fill in per person: <code>{{name}}</code> <code>{{first_name}}</code> <code>{{email}}</code> <code>{{phone}}</code> and your contact fields. An unsubscribe link and your address are added at the bottom of every email.</p>
      </div>
      <div id="ee-html-pane" hidden>
        <div class="card">
          <h3 style="margin-top:0">Paste your email's HTML — or upload it with its pictures</h3>
          <div class="ee-imp">
            <label class="btn btn-primary btn-sm">⬆ Upload a folder<input type="file" id="ee-imp-dir" webkitdirectory directory multiple hidden></label>
            <label class="btn btn-ghost btn-sm">Upload a .zip<input type="file" id="ee-imp-zip" accept=".zip,application/zip" hidden></label>
            <label class="btn btn-ghost btn-sm">Upload files<input type="file" id="ee-imp-files" accept=".html,.htm,image/png,image/jpeg,image/gif,image/webp" multiple hidden></label>
            <span class="text-muted" style="font-size:12px">The HTML file and its images folder: the pictures are hosted for you and the links fixed.</span>
          </div>
          <div id="ee-imp-st" class="ee-imp-st" hidden></div>
          <textarea name="html" id="ee-html" rows="22" class="ltr mono" spellcheck="false" placeholder="<!DOCTYPE html>…"><?= e((string) ($_POST['html'] ?? $tpl['html'] ?? '')) ?></textarea>
          <p class="text-muted" style="font-size:12px">Use full links (https://…) for pictures. <code>{{first_name}}</code> and the other fields work here too; put <code>{{unsubscribe_url}}</code> where your design has its unsubscribe link, or Revenect adds one at the bottom.</p>
        </div>
      </div>
    </div>
    <div class="ee-right">
      <div class="ee-prev-bar">
        <div class="ee-dev"><button type="button" data-dev="desktop" class="on">Desktop</button><button type="button" data-dev="phone">Phone</button></div>
        <span class="text-muted" id="ee-prev-st"></span>
      </div>
      <div class="ee-frame-wrap" id="ee-frame-wrap"><iframe id="ee-frame" title="Email preview" sandbox="allow-popups allow-popups-to-escape-sandbox"></iframe></div>
      <div class="ee-test">
        <input id="ee-test-to" placeholder="<?= e((string) ($ME['email'] ?? 'you@example.com')) ?>" class="ltr" aria-label="Send a test to">
        <button type="button" class="btn btn-ghost btn-sm" id="ee-test-btn" <?= $smtpOk ? '' : 'disabled title="Set up Settings → Email first"' ?>>Send a test</button>
        <?php if (!$smtpOk): ?><a href="settings.php?s=email#email" style="font-size:12px">Set up email sending</a><?php endif; ?>
      </div>
    </div>
  </div>
  <div class="ee-save">
    <button class="btn btn-primary">Save template</button>
    <button class="btn btn-ghost" name="then_send" value="1">Save &amp; create a campaign</button>
  </div>
</form>

<script>
const CSRF = <?= json_encode(csrf_token()) ?>;
let DOC = <?= json_encode($doc, JSON_UNESCAPED_UNICODE) ?>;
let VIEW = <?= json_encode($view) ?>;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LABEL = {heading:'Heading', text:'Text', image:'Picture', button:'Button', columns:'Two columns', logo:'Logo', divider:'Line', spacer:'Space', social:'Social links', footer:'Footer'};
const NEW = {
  heading: () => ({type:'heading', text:'A clear headline', size:'h1', align:'start'}),
  text:    () => ({type:'text', html:'<p>Your text…</p>', align:'start'}),
  image:   () => ({type:'image', src:'', alt:'', href:'', width:100, align:'center'}),
  logo:    () => ({type:'logo', src:'', alt:'', href:'', width:40, align:'center'}),
  button:  () => ({type:'button', text:'Shop now', href:'https://', align:'center', color:''}),
  columns: () => ({type:'columns', left:{kind:'image', src:''}, right:{kind:'text', html:'<p>Text next to the picture.</p>'}}),
  divider: () => ({type:'divider'}),
  spacer:  () => ({type:'spacer', height:24}),
  social:  () => ({type:'social', facebook:'', instagram:'', whatsapp:'', tiktok:'', website:''}),
  footer:  () => ({type:'footer', html:'<p>Questions? Just reply to this email.</p>'}),
};

/* ── the rich-text box (bold, italic, link, list) ── */
function rte(html, onChange){
  const w = document.createElement('div'); w.className = 'ee-rte';
  w.innerHTML = `<div class="ee-rte-bar"><button type="button" data-c="bold"><b>B</b></button><button type="button" data-c="italic"><i>I</i></button><button type="button" data-c="underline"><u>U</u></button>
    <button type="button" data-c="link">Link</button><button type="button" data-c="insertUnorderedList">• List</button><button type="button" data-c="var">{{name}}</button></div>
    <div class="ee-rte-box" contenteditable="true" dir="auto"></div>`;
  const box = w.querySelector('.ee-rte-box'); box.innerHTML = html || '';
  w.querySelector('.ee-rte-bar').addEventListener('mousedown', e => e.preventDefault());
  w.querySelector('.ee-rte-bar').addEventListener('click', e => {
    const b = e.target.closest('[data-c]'); if (!b) return; box.focus();
    if (b.dataset.c === 'link') { const u = prompt('Link address (https://…)'); if (u) document.execCommand('createLink', false, u); }
    else if (b.dataset.c === 'var') document.execCommand('insertText', false, '{{first_name}}');
    else document.execCommand(b.dataset.c);
    onChange(box.innerHTML);
  });
  box.addEventListener('input', () => onChange(box.innerHTML));
  return w;
}

/* An image: upload or paste a link. */
function imgField(obj, key, label){
  const w = document.createElement('div'); w.className = 'ee-img';
  w.innerHTML = `<span class="lbl">${label}</span><div class="ee-img-row">${obj[key] ? `<img src="${esc(obj[key])}" alt="">` : ''}
    <input class="ltr" placeholder="https://… or upload" value="${esc(obj[key])}"><label class="btn btn-ghost btn-sm">Upload<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden></label></div>`;
  const inp = w.querySelector('input:not([type=file])');
  inp.addEventListener('input', () => { obj[key] = inp.value.trim(); changed(); });
  w.querySelector('input[type=file]').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    const fd = new FormData(); fd.append('csrf_token', CSRF); fd.append('media', f);
    inp.value = 'Uploading…';
    const d = await (await fetch('upload_media.php', {method:'POST', body:fd})).json().catch(() => ({ok:false}));
    if (d.ok) { obj[key] = d.url; draw(); changed(); } else { inp.value = obj[key] || ''; showToast(d.error || 'Upload failed.', true); }
  });
  return w;
}

function field(label, html){ const w = document.createElement('label'); w.className = 'ee-f'; w.innerHTML = `<span class="lbl">${label}</span>` + html; return w; }
function alignSel(b){ return `<select data-k="align">${[['start','Start'],['center','Centre'],['end','End']].map(([v,l]) => `<option value="${v}" ${b.align===v?'selected':''}>${l}</option>`).join('')}</select>`; }

function blockBody(b, i){
  const box = document.createElement('div'); box.className = 'ee-body';
  const bind = (el) => el.querySelectorAll('[data-k]').forEach(inp => inp.addEventListener('input', () => {
    b[inp.dataset.k] = inp.type === 'number' || inp.type === 'range' ? +inp.value : inp.value; changed();
  }));
  switch (b.type) {
    case 'heading': box.append(field('Text', `<input data-k="text" dir="auto" value="${esc(b.text)}">`), field('Size', `<select data-k="size"><option value="h1" ${b.size!=='h2'?'selected':''}>Big</option><option value="h2" ${b.size==='h2'?'selected':''}>Medium</option></select>`), field('Align', alignSel(b))); break;
    case 'text': case 'footer': box.append(rte(b.html, h => { b.html = h; changed(); })); if (b.type === 'text') box.append(field('Align', alignSel(b))); break;
    case 'image': case 'logo': box.append(imgField(b, 'src', 'Picture'), field('Opens this link when tapped (optional)', `<input data-k="href" class="ltr" value="${esc(b.href)}" placeholder="https://">`), field('Width', `<input type="range" min="20" max="100" data-k="width" value="${+b.width || 100}">`), field('Align', alignSel(b))); break;
    case 'button': box.append(field('Button text', `<input data-k="text" dir="auto" value="${esc(b.text)}">`), field('Link', `<input data-k="href" class="ltr" value="${esc(b.href)}" placeholder="https://">`), field('Colour (empty = your accent)', `<input type="color" data-k="color" value="${esc(b.color || DOC.style.accent)}">`), field('Align', alignSel(b))); break;
    case 'spacer': box.append(field('Height', `<input type="range" min="4" max="80" data-k="height" value="${+b.height || 24}">`)); break;
    case 'social': ['facebook','instagram','whatsapp','tiktok','linkedin','youtube','website'].forEach(k => box.append(field(k[0].toUpperCase() + k.slice(1), `<input data-k="${k}" class="ltr" value="${esc(b[k])}" placeholder="https://">`))); break;
    case 'columns': ['left','right'].forEach(side => {
        const c = b[side] = b[side] || {kind:'text', html:''};
        const wrap = document.createElement('div'); wrap.className = 'ee-col';
        wrap.innerHTML = `<div class="ee-col-h">${side === 'left' ? 'First half' : 'Second half'} <select><option value="text" ${c.kind!=='image'?'selected':''}>Text</option><option value="image" ${c.kind==='image'?'selected':''}>Picture</option></select></div>`;
        wrap.querySelector('select').addEventListener('change', e => { c.kind = e.target.value; draw(); changed(); });
        wrap.append(c.kind === 'image' ? imgField(c, 'src', 'Picture') : rte(c.html, h => { c.html = h; changed(); }));
        box.append(wrap);
      }); break;
    case 'divider': box.innerHTML = '<span class="text-muted">A thin line between sections.</span>'; break;
  }
  bind(box);
  return box;
}

let dragFrom = null;
function draw(){
  const list = $('ee-list'); list.innerHTML = '';
  DOC.blocks.forEach((b, i) => {
    const card = document.createElement('div'); card.className = 'ee-block'; card.dataset.i = i;
    card.innerHTML = `<div class="ee-bh"><span class="ee-grip" title="Drag to move" aria-hidden="true">⋮⋮</span><strong>${LABEL[b.type] || b.type}</strong>
      <span class="ee-tools"><button type="button" data-a="up" aria-label="Move up">↑</button><button type="button" data-a="down" aria-label="Move down">↓</button>
      <button type="button" data-a="copy" aria-label="Duplicate">⧉</button><button type="button" data-a="del" aria-label="Remove" class="ee-del">✕</button></span></div>`;
    card.append(blockBody(b, i));
    // Drag & drop: the handle starts it, the whole card is a drop target.
    const grip = card.querySelector('.ee-grip');
    grip.draggable = true;
    grip.addEventListener('dragstart', e => { dragFrom = i; card.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); try { e.dataTransfer.setDragImage(card, 20, 20); } catch (_) {} });
    grip.addEventListener('dragend', () => { dragFrom = null; card.classList.remove('dragging'); document.querySelectorAll('.ee-block').forEach(x => x.classList.remove('over')); });
    card.addEventListener('dragover', e => { if (dragFrom === null) return; e.preventDefault(); card.classList.add('over'); });
    card.addEventListener('dragleave', () => card.classList.remove('over'));
    card.addEventListener('drop', e => { e.preventDefault(); if (dragFrom === null || dragFrom === i) return; const [m] = DOC.blocks.splice(dragFrom, 1); DOC.blocks.splice(i, 0, m); dragFrom = null; draw(); changed(); });
    list.append(card);
  });
}
$('ee-list').addEventListener('click', e => {
  const t = e.target.closest('[data-a]'); if (!t) return;
  const i = +t.closest('.ee-block').dataset.i, B = DOC.blocks;
  if (t.dataset.a === 'up' && i > 0) [B[i-1], B[i]] = [B[i], B[i-1]];
  if (t.dataset.a === 'down' && i < B.length - 1) [B[i+1], B[i]] = [B[i], B[i+1]];
  if (t.dataset.a === 'copy') B.splice(i + 1, 0, JSON.parse(JSON.stringify(B[i])));
  if (t.dataset.a === 'del' && confirm('Remove this ' + (LABEL[B[i].type] || 'block').toLowerCase() + '?')) B.splice(i, 1);
  draw(); changed();
});
$('ee-palette').addEventListener('click', e => {
  const t = e.target.closest('[data-add]'); if (!t) return;
  const footerAt = DOC.blocks.findIndex(b => b.type === 'footer');
  const nb = NEW[t.dataset.add]();
  if (t.dataset.add !== 'footer' && footerAt >= 0) DOC.blocks.splice(footerAt, 0, nb); else DOC.blocks.push(nb);
  draw(); changed();
  const cards = document.querySelectorAll('.ee-block'); const c = cards[footerAt >= 0 && t.dataset.add !== 'footer' ? footerAt : cards.length - 1]; if (c) c.scrollIntoView({block:'nearest', behavior:'smooth'});
});

/* Look: colours, font, direction */
document.querySelectorAll('[data-st]').forEach(inp => {
  inp.value = DOC.style[inp.dataset.st] || inp.value;
  inp.addEventListener('input', () => { DOC.style[inp.dataset.st] = inp.value; changed(); });
});

/* Views */
function setView(v){
  VIEW = v;
  document.querySelectorAll('[data-view]').forEach(b => { b.classList.toggle('on', b.dataset.view === v); b.setAttribute('aria-selected', b.dataset.view === v); });
  $('ee-mode').value = v === 'html' ? 'html' : 'blocks';
  $('ee-html-pane').hidden = v !== 'html'; $('ee-blocks-pane').hidden = v === 'html';
  document.querySelector('.ee').classList.toggle('simple', v === 'simple');
  $('ee-hint').textContent = {simple:'Fill in the blocks top to bottom. Switch to Drag & drop for more blocks, colours and moving things around.',
                               drag:'Drag a block by ⋮⋮ to move it. Add blocks from the row above.',
                               html:'The pasted HTML is sent as it is. Switching back to Simple or Drag & drop uses the block design instead.'}[v];
  changed(true);
}
document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
  if (b.dataset.view === 'html' && VIEW !== 'html' && !$('ee-html').value.trim() && !confirm('Paste your own HTML instead of the block design? Your blocks are kept if you switch back.')) return;
  setView(b.dataset.view);
}));

/* Upload a designed email: a folder (HTML + images), a .zip, or chosen files. */
async function impPost(fd){ fd.append('csrf_token', CSRF); const r = await fetch('', {method:'POST', body:fd}); return r.json().catch(() => ({ok:false, error:'The server did not answer.'})); }
function impSay(cls, html){ const b = $('ee-imp-st'); b.hidden = false; b.className = 'ee-imp-st ' + cls; b.innerHTML = html; }
function impDone(d, skipped){
  if (!d.ok) { impSay('bad', esc(d.error || 'Could not read it.')); return; }
  $('ee-html').value = d.html; $('ee-html').dispatchEvent(new Event('input', {bubbles:true})); changed(true);
  const miss = d.missing || [], sk = (skipped || []).concat(d.skipped || []);
  impSay(miss.length || sk.length ? 'warn' : 'good', '✓ Imported — ' + d.replaced + ' picture link' + (d.replaced === 1 ? '' : 's') + ' now point to hosted copies.'
    + (miss.length ? '<br>Not found in what you uploaded: ' + miss.map(esc).join(', ') + ' — upload them too, or replace those links with full https:// addresses.' : '')
    + (sk.length ? '<br>Left out: ' + sk.map(esc).join('; ') : ''));
}
async function impFiles(list){
  const files = [...list].filter(f => !f.name.startsWith('.'));
  const htmls = files.filter(f => /\.html?$/i.test(f.name)).sort((a, b) => (a.webkitRelativePath || a.name).split('/').length - (b.webkitRelativePath || b.name).split('/').length);
  if (!htmls.length) { impSay('bad', 'No .html file among them — choose the folder that has the newsletter.html in it, or the .html file with its pictures.'); return; }
  const pics = files.filter(f => /\.(png|jpe?g|gif|webp)$/i.test(f.name));
  const rel = f => f.webkitRelativePath ? f.webkitRelativePath.split('/').slice(1).join('/') : f.name;   // without the chosen folder's own name
  const map = {}, skipped = [];
  for (let i = 0; i < pics.length; i += 15) {          // the server takes ~20 files per upload: send them in batches
    impSay('', 'Uploading pictures ' + Math.min(i + 15, pics.length) + ' / ' + pics.length + '…');
    const fd = new FormData(); fd.append('ajax', 'assets');
    pics.slice(i, i + 15).forEach(f => { fd.append('files[]', f, f.name); fd.append('paths[]', rel(f)); });
    const d = await impPost(fd);
    if (!d.ok) { impSay('bad', esc(d.error || 'Upload failed.')); return; }
    Object.assign(map, d.map); skipped.push(...(d.skipped || []));
  }
  impSay('', 'Fixing the links…');
  const fd = new FormData(); fd.append('ajax', 'import'); fd.append('source', await htmls[0].text()); fd.append('html_path', rel(htmls[0])); fd.append('map', JSON.stringify(map));
  impDone(await impPost(fd), skipped);
}
$('ee-imp-dir').addEventListener('change', e => { if (e.target.files.length) impFiles(e.target.files); e.target.value = ''; });
$('ee-imp-files').addEventListener('change', e => { if (e.target.files.length) impFiles(e.target.files); e.target.value = ''; });
$('ee-imp-zip').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  impSay('', 'Uploading ' + esc(f.name) + '…');
  const fd = new FormData(); fd.append('ajax', 'import_zip'); fd.append('zip', f, f.name);
  impDone(await impPost(fd));
});

/* Preview: the server renders it, a moment after the last change */
let pt = null, pseq = 0;
function changed(now){
  $('ee-doc').value = JSON.stringify(DOC);
  clearTimeout(pt); $('ee-prev-st').textContent = 'Updating…';
  pt = setTimeout(preview, now ? 0 : 450);
}
async function preview(){
  const my = ++pseq;
  const fd = new FormData(); fd.append('ajax','preview'); fd.append('csrf_token',CSRF); fd.append('mode',$('ee-mode').value);
  fd.append('doc', JSON.stringify(DOC)); fd.append('html', $('ee-html').value); fd.append('preheader', $('ee-pre').value);
  const d = await (await fetch('', {method:'POST', body:fd})).json().catch(() => null);
  if (my !== pseq) return;
  if (d && d.ok) { $('ee-frame').srcdoc = d.html; $('ee-prev-st').textContent = ''; } else $('ee-prev-st').textContent = 'Preview not available';
}
$('ee-html').addEventListener('input', () => changed());
$('ee-pre').addEventListener('input', () => changed());
document.querySelectorAll('[data-dev]').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('[data-dev]').forEach(x => x.classList.toggle('on', x === b));
  $('ee-frame-wrap').classList.toggle('phone', b.dataset.dev === 'phone');
}));
$('ee-test-btn').addEventListener('click', async () => {
  const b = $('ee-test-btn'); b.disabled = true; b.textContent = 'Sending…';
  const fd = new FormData(); fd.append('ajax','test'); fd.append('csrf_token',CSRF); fd.append('mode',$('ee-mode').value);
  fd.append('doc', JSON.stringify(DOC)); fd.append('html', $('ee-html').value); fd.append('subject', $('ee-subject').value); fd.append('preheader', $('ee-pre').value); fd.append('to', $('ee-test-to').value);
  const d = await (await fetch('', {method:'POST', body:fd})).json().catch(() => ({ok:false, error:'Something went wrong.'}));
  showToast(d.ok ? 'Test sent to ' + d.to + '.' : 'Not sent: ' + d.error, !d.ok);
  b.disabled = false; b.textContent = 'Send a test';
});
$('ee-form').addEventListener('submit', () => { $('ee-doc').value = JSON.stringify(DOC); });
draw(); setView(VIEW);
</script>
<?php layout_footer(); ?>
