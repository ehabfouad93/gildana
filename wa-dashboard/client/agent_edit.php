<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/ai.php';
require_once __DIR__ . '/../includes/notify.php';
require_once __DIR__ . '/../includes/automation.php';

$cid  = (int) $CLIENT['id'];
$id   = (int) ($_GET['id'] ?? 0);
$flow = db_row("SELECT * FROM flows WHERE id=? AND client_id=? AND kind='agent'", [$id, $cid]);
if (!$flow) { http_response_code(404); exit('Agent not found.'); }

require_once __DIR__ . '/../includes/kb_sources.php';
/* ── Live knowledge sources: add, refresh, preview, rename, remove (AJAX) ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && str_starts_with((string) ($_POST['action'] ?? ''), 'kb_')) {
    verify_csrf();
    if (!can_write()) json_out(['ok' => false, 'error' => 'You can only view this agent.']);
    $a = (string) $_POST['action'];
    if ($a === 'kb_add') {
        @set_time_limit(90);
        if (count(kb_sources_for($id)) >= 15) json_out(['ok' => false, 'error' => 'Up to 15 live sources per agent.']);
        $r = kb_add($cid, $id, (string) ($_POST['url'] ?? ''), (int) ($_POST['refresh'] ?? 60), trim((string) ($_POST['title'] ?? '')));
        json_out($r + ['html' => $r['ok'] ? kb_rows_html($id) : '']);
    }
    $src = db_row("SELECT * FROM kb_sources WHERE id=? AND flow_id=? AND client_id=?", [(int) ($_POST['src'] ?? 0), $id, $cid]);
    if (!$src) json_out(['ok' => false, 'error' => 'That source is not there any more.']);
    if ($a === 'kb_refresh') { @set_time_limit(90); $r = kb_refresh($src); json_out(['ok' => $r['ok'], 'error' => $r['error'], 'changed' => $r['changed'], 'html' => kb_rows_html($id)]); }
    if ($a === 'kb_preview') json_out(['ok' => true, 'text' => mb_substr((string) $src['content'], 0, 1500)]);
    if ($a === 'kb_update') {
        $ref = (int) ($_POST['refresh'] ?? $src['refresh_minutes']);
        db_run("UPDATE kb_sources SET title=?, refresh_minutes=? WHERE id=?", [mb_substr(trim((string) ($_POST['title'] ?? $src['title'])), 0, 160) ?: $src['title'], isset(KB_REFRESH[$ref]) ? $ref : 60, (int) $src['id']]);
        json_out(['ok' => true]);
    }
    if ($a === 'kb_remove') { db_run("DELETE FROM kb_sources WHERE id=?", [(int) $src['id']]); json_out(['ok' => true, 'html' => kb_rows_html($id)]); }
    json_out(['ok' => false]);
}

/** The live sources list (also sent back after each change). */
function kb_rows_html(int $flowId): string
{
    $ago = function (?string $t): string {
        if (!$t) return 'never';
        $m = (int) round((time() - strtotime($t)) / 60);
        return $m < 1 ? 'just now' : ($m < 60 ? $m . ' min ago' : ($m < 1440 ? round($m / 60) . ' h ago' : date('j M, H:i', strtotime($t))));
    };
    $icon = ['sheet' => ['▦', 'Google Sheet'], 'doc' => ['≣', 'Google Doc'], 'file' => ['⎙', 'File'], 'page' => ['⌂', 'Web page']];
    $h = '';
    foreach (kb_sources_for($flowId) as $s) {
        [$ic, $kl] = $icon[$s['kind']] ?? ['•', ''];
        $good = (int) $s['chars'] > 0;
        $status = $s['last_error']
            ? '<span class="pill red" title="' . e((string) $s['last_error']) . '">' . ($good ? 'Last refresh failed' : 'Could not read') . '</span> <span class="kb-err">' . e((string) $s['last_error']) . ($good ? ' The copy from ' . e($ago($s['changed_at'] ?: $s['fetched_at'])) . ' is still used.' : '') . '</span>'
            : ($good ? '<span class="pill green">Up to date</span> <span class="text-muted">read ' . e($ago($s['fetched_at'])) . ' · ' . number_format((int) $s['rows']) . ($s['kind'] === 'sheet' || ($s['kind'] === 'file' && str_contains((string) $s['content'], ' | ')) ? ' rows' : ' lines') . ' · changed ' . e($ago($s['changed_at'])) . '</span>' : '<span class="pill gray">Not read yet</span>');
        $h .= '<div class="kb-row" data-src="' . (int) $s['id'] . '">'
            . '<span class="kb-ic kb-' . e((string) $s['kind']) . '" title="' . e($kl) . '" aria-hidden="true">' . $ic . '</span>'
            . '<div class="kb-main"><input class="kb-title" value="' . e((string) $s['title']) . '" aria-label="Name of this source" maxlength="160">'
            . '<a class="kb-url ltr" href="' . e((string) $s['url']) . '" target="_blank" rel="noopener noreferrer">' . e(mb_strimwidth((string) $s['url'], 0, 70, '…')) . '</a>'
            . '<div class="kb-st">' . $status . '</div></div>'
            . '<div class="kb-act"><select class="kb-ref" aria-label="How often to read it again">'
            . implode('', array_map(fn($m, $l) => '<option value="' . $m . '"' . ((int) $s['refresh_minutes'] === $m ? ' selected' : '') . '>' . $l . '</option>', array_keys(KB_REFRESH), KB_REFRESH)) . '</select>'
            . '<button type="button" class="btn btn-ghost btn-sm" data-kb="kb_refresh">↻ Refresh now</button>'
            . '<button type="button" class="btn-link" data-kb="kb_preview"' . ($good ? '' : ' disabled') . '>Preview</button>'
            . '<button type="button" class="btn-link" style="color:var(--danger)" data-kb="kb_remove">Remove</button></div>'
            . '<pre class="kb-prev" hidden></pre></div>';
    }
    return $h;
}

$err = '';
// Social channels this client is offered, on which the agent can also answer.
$agentChannels = array_values(array_filter(['messenger', 'instagram'], fn($ch) => function_exists('client_has_channel') && client_has_channel($CLIENT, $ch)));
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'save') {
    verify_csrf();
    $name    = trim((string) ($_POST['name'] ?? $flow['name']));
    $trigger = in_array(($_POST['trigger_type'] ?? ''), ['welcome', 'keyword', 'website'], true) ? (string) $_POST['trigger_type'] : 'welcome';
    $match   = in_array(($_POST['match_type'] ?? ''), ['contains', 'exact', 'starts'], true) ? (string) $_POST['match_type'] : 'contains';
    $keywords = array_values(array_filter(array_map('trim', explode(',', (string) ($_POST['keywords'] ?? '')))));

    $knowledge = trim((string) ($_POST['knowledge'] ?? ''));
    if (!empty($_FILES['kb_file']['tmp_name']) && (int) ($_FILES['kb_file']['error'] ?? 1) === UPLOAD_ERR_OK) {
        $extracted = extract_text_from_upload((string) $_FILES['kb_file']['tmp_name'], (string) $_FILES['kb_file']['name']);
        if ($extracted !== '') $knowledge = trim($knowledge . "\n\n" . $extracted);
    }
    $intro        = trim((string) ($_POST['chat_intro'] ?? ''));
    $persona      = trim((string) ($_POST['chat_persona'] ?? ''));
    $instructions = trim((string) ($_POST['chat_instructions'] ?? ''));
    $maxTurns     = max(1, min(30, (int) ($_POST['chat_max_turns'] ?? 8)));
    $goals    = array_values(array_filter(array_map('trim', (array) ($_POST['chat_goal'] ?? []))));
    $captures = []; $usedKeys = [];
    foreach (array_values(array_filter(array_map('trim', (array) ($_POST['capture'] ?? [])))) as $ci => $lab) {
        $key = trim((string) preg_replace('/[^a-z0-9]+/', '_', strtolower($lab)), '_');
        if ($key === '') $key = 'field_' . ($ci + 1);
        $base = $key; $k = 2; while (in_array($key, $usedKeys, true)) { $key = $base . '_' . $k; $k++; }
        $usedKeys[] = $key;
        $captures[] = ['key' => $key, 'label' => $lab];
    }

    $hasLive = (bool) db_val("SELECT 1 FROM kb_sources WHERE flow_id=? AND chars>0 LIMIT 1", [$id]);
    if ($knowledge === '' && !$hasLive) $err = 'Add a knowledge base — write it, upload a document, or add a live link — the agent answers only from it.';
    if ($err === '') {
        $triggerConfig = $trigger === 'keyword' ? json_encode(['keywords' => $keywords, 'match_type' => $match], JSON_UNESCAPED_UNICODE) : null;
        $pdo = db();
        $pdo->beginTransaction();
        try {
            // Steps keep their ids where the chain keeps its shape, so conversations under way stay attached.
            $oldSteps = db_all("SELECT id, type FROM flow_steps WHERE flow_id=? ORDER BY sort, id", [$id]);
            db_run("DELETE FROM flow_steps WHERE flow_id=?", [$id]);
            // Compile: ai_chat → collect → End.
            $chain = [
                ['type' => 'ai_chat', 'config' => [
                    'knowledge' => $knowledge, 'intro' => $intro, 'persona' => $persona,
                    'instructions' => $instructions,
                    'goals' => $goals, 'captures' => $captures, 'max_turns' => $maxTurns,
                ]],
                ['type' => 'collect', 'config' => ['sheet_name' => 'Chats', 'fields' => ['phone', 'name', 'last_reply', 'tags']]],
            ];
            $ids = [];
            foreach ($chain as $pos => $st) {
                $cfgJson = json_encode($st['config'], JSON_UNESCAPED_UNICODE);
                if (isset($oldSteps[$pos]) && $oldSteps[$pos]['type'] === $st['type']) {
                    db_run("INSERT INTO flow_steps (id,flow_id,client_id,sort,type,config,created_at) VALUES (?,?,?,?,?,?,NOW())",
                           [(int) $oldSteps[$pos]['id'], $id, $cid, $pos, $st['type'], $cfgJson]);
                    $ids[$pos] = (int) $oldSteps[$pos]['id'];
                } else {
                    $ids[$pos] = db_insert("INSERT INTO flow_steps (flow_id,client_id,sort,type,config,created_at) VALUES (?,?,?,?,?,NOW())",
                        [$id, $cid, $pos, $st['type'], $cfgJson]);
                }
            }
            foreach ($chain as $pos => $st) {
                db_run("UPDATE flow_steps SET next_step_id=? WHERE id=?", [$ids[$pos + 1] ?? null, $ids[$pos]]);
            }
            db_run("UPDATE flows SET name=?, trigger_type=?, trigger_config=?, first_step_id=?, updated_at=NOW() WHERE id=?",
                [$name, $trigger, $triggerConfig, $ids[0] ?? null, $id]);
            // Which WhatsApp number it answers on: one of the account's, or all (website chat: none applies).
            if (wa_lines_ready()) {
                $ln = $trigger === 'website' ? '' : (string) ($_POST['line'] ?? '');
                db_run("UPDATE flows SET line=? WHERE id=?", [$ln !== '' && isset(wa_lines($CLIENT)[$ln]) ? $ln : null, $id]);
            }
            // The same agent can also answer on Messenger / Instagram, started the same way.
            if (function_exists('auto_save_triggers')) {
                $rows = [];
                foreach ($agentChannels as $ch) {
                    // Website only: nothing starts it on Messenger or Instagram either.
                    if ($trigger === 'website' || !in_array($ch, (array) ($_POST['also_on'] ?? []), true)) continue;
                    $rows[] = $trigger === 'keyword'
                        ? ['kind' => $ch . '_keyword', 'config' => ['keywords' => $keywords, 'match_type' => $match]]
                        : ['kind' => $ch . '_any', 'config' => []];
                }
                auto_save_triggers($CLIENT, $id, $rows);
            }
            $pdo->commit();
            flash('Agent saved.');
            redirect('agent_edit.php?id=' . $id);
        } catch (Throwable $ex) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            error_log('agent save: ' . $ex->getMessage());
            $err = 'Could not save. Please try again.';
        }
    }
    $flow = db_row("SELECT * FROM flows WHERE id=? AND client_id=?", [$id, $cid]);
}

/* reconstruct form */
$tc = json_decode((string) $flow['trigger_config'], true) ?: [];
$alsoOn = [];
foreach ((function_exists('auto_flow_triggers') ? auto_flow_triggers($id) : []) as $t) {
    if (preg_match('/^(messenger|instagram)_/', $t['kind'], $m)) $alsoOn[$m[1]] = true;
}
$kwStr = implode(', ', (array) ($tc['keywords'] ?? [])); $matchType = (string) ($tc['match_type'] ?? 'contains');
$steps = db_all("SELECT * FROM flow_steps WHERE flow_id=? ORDER BY sort, id", [$id]);
$knowledge = ''; $chatIntro = ''; $chatPersona = ''; $chatInstructions = ''; $chatMaxTurns = 8; $chatGoals = []; $chatCaptures = [];
foreach ($steps as $s) {
    if ($s['type'] !== 'ai_chat') continue;
    $c = json_decode((string) $s['config'], true) ?: [];
    $knowledge        = (string) ($c['knowledge'] ?? '');
    $chatIntro        = (string) ($c['intro'] ?? '');
    $chatPersona      = (string) ($c['persona'] ?? '');
    $chatInstructions = (string) ($c['instructions'] ?? '');
    $chatMaxTurns     = (int) ($c['max_turns'] ?? 8);
    $chatGoals        = (array) ($c['goals'] ?? []);
    $chatCaptures     = (array) ($c['captures'] ?? []);
}
if (!$chatGoals) $chatGoals = [''];
if (!$chatCaptures) $chatCaptures = [['key' => '', 'label' => '']];

client_header('Agent · ' . $flow['name'], 'agents', $CLIENT);
?>
<div class="page-head"><h1><?= e((string) $flow['name']) ?></h1>
  <div class="page-actions">
    <?= guide_button('agents') ?>
    <a class="btn btn-ghost btn-sm" href="agents.php">← All</a>
    <a class="btn btn-ghost btn-sm" href="agent_web.php?flow=<?= $id ?>">Website chat</a>
    <a class="btn btn-ghost btn-sm" href="agent_chats.php?flow=<?= $id ?>">Chats →</a>
  </div>
</div>
<?php if ($err): ?><div class="alert error"><?= e($err) ?></div><?php endif; ?>

<form method="post" enctype="multipart/form-data">
  <?= csrf_field() ?><input type="hidden" name="action" value="save">

  <div class="card">
    <h2>1 · Trigger</h2>
    <div class="field"><span class="lbl">Name</span><input type="text" name="name" value="<?= e((string) $flow['name']) ?>" required></div>
    <div class="grid3">
      <div class="field"><span class="lbl">Start when…</span>
        <select name="trigger_type" id="trig">
          <option value="welcome" <?= $flow['trigger_type'] === 'welcome' ? 'selected' : '' ?>>Any customer messages</option>
          <option value="keyword" <?= $flow['trigger_type'] === 'keyword' ? 'selected' : '' ?>>A keyword is received</option>
          <option value="website" <?= $flow['trigger_type'] === 'website' ? 'selected' : '' ?>>Only on my website (Website chat)</option>
        </select>
      </div>
      <div class="field wa-trig"><span class="lbl">Keywords <span class="text-muted">(comma separated)</span></span><input type="text" name="keywords" value="<?= e($kwStr) ?>" placeholder="price, info, مهتم"></div>
      <div class="field wa-trig"><span class="lbl">Match</span>
        <select name="match_type">
          <?php foreach (['contains' => 'Contains', 'exact' => 'Exact', 'starts' => 'Starts with'] as $mv => $ml): ?>
            <option value="<?= $mv ?>" <?= $matchType === $mv ? 'selected' : '' ?>><?= $ml ?></option>
          <?php endforeach; ?>
        </select>
      </div>
    </div>
    <?php $agLines = wa_lines_ready() ? wa_lines($CLIENT) : []; if (count($agLines) > 1): ?>
      <div class="field wa-trig" style="max-width:520px"><span class="lbl">WhatsApp number</span>
        <select name="line">
          <option value="">All numbers — answers on whichever number they wrote to</option>
          <?php foreach ($agLines as $k => $l): ?><option value="<?= e($k) ?>" <?= ($flow['line'] ?? '') === $k ? 'selected' : '' ?>>Only <?= e($l['label'] . ($l['phone'] !== '' ? ' (' . $l['phone'] . ')' : '')) ?></option><?php endforeach; ?>
        </select>
        <div class="hint">"Only" a number: the agent answers messages sent to that number and replies from it; your other numbers are left to their own automations.</div>
      </div>
    <?php endif; ?>
    <?php if ($agentChannels): ?>
      <div class="field wa-trig"><span class="lbl">Answer on</span>
        <div style="display:flex;gap:16px;flex-wrap:wrap">
          <label class="mod-opt"><input type="checkbox" checked disabled> WhatsApp</label>
          <?php foreach ($agentChannels as $ch): ?>
            <label class="mod-opt"><input type="checkbox" name="also_on[]" value="<?= $ch ?>" <?= !empty($alsoOn[$ch]) ? 'checked' : '' ?>> <?= $ch === 'messenger' ? 'Messenger' : 'Instagram' ?></label>
          <?php endforeach; ?>
        </div>
        <div class="hint">The agent answers there the same way (same trigger and keywords). Buttons become quick replies.</div>
      </div>
    <?php endif; ?>
    <div class="hint wa-trig">Free-form AI replies only work within 24h of the customer's last message; each sent message costs 1 credit.</div>
    <div class="alert info web-trig" style="font-size:12.5px;margin-top:10px">This agent answers only visitors on your website and landing pages — messages to your WhatsApp number, Messenger or Instagram never start it.
      Put it on a page from <a href="agent_web.php?flow=<?= $id ?>"><strong>Website chat</strong></a>. Each AI reply costs 1 credit.</div>
  </div>

  <div class="card">
    <h2>2 · Knowledge base</h2>
    <div class="alert info" style="font-size:12px">The agent answers <strong>only</strong> from this. Anything not covered → it says a colleague will follow up (never invents prices or promises).</div>
    <div class="field"><span class="lbl">Everything the agent may answer from</span>
      <textarea name="knowledge" rows="9" placeholder="Company, products, prices, offers, working hours, FAQs… (optional when you add a live link below)"><?= e($knowledge) ?></textarea>
    </div>
    <div class="field"><span class="lbl">Or upload a document <span class="text-muted">(.txt or .docx — read once)</span></span><input type="file" name="kb_file" accept=".txt,.docx"></div>
    <div class="field kb-box"><span class="lbl">Live sources <span class="text-muted">— read again automatically, so the agent always answers from the latest version</span></span>
      <div id="kb-list"><?= kb_rows_html($id) ?></div>
      <div class="kb-add">
        <input type="url" id="kb-url" class="ltr" placeholder="Paste a Google Sheet, Google Doc, Drive / Dropbox file or web page link">
        <select id="kb-refresh" aria-label="How often to read it"><?php foreach (KB_REFRESH as $m => $l): ?><option value="<?= $m ?>" <?= $m === 60 ? 'selected' : '' ?>><?= $l ?></option><?php endforeach; ?></select>
        <button type="button" class="btn btn-primary btn-sm" id="kb-add-btn">+ Add link</button>
      </div>
      <div class="text-muted" style="font-size:12px">Sheets: each row becomes facts the agent can quote (prices, units, availability). Share files as <strong>Anyone with the link (Viewer)</strong><?= function_exists('google_connected') && google_connected($CLIENT) ? '' : ' — or connect Google in <a href="settings.php?s=google#google">Settings → Google Sheets</a> for private Sheets' ?>. Up to 15 links.</div>
    </div>
    <div class="field"><span class="lbl">Instructions <span class="text-muted">(language, dialect, tone, wording rules — followed strictly)</span></span>
      <textarea name="chat_instructions" rows="3" placeholder="مثال: رد دايماً باللهجة المصرية العامية، بلاش فصحى ولا إنجليزي. كن مختصر ومهذب."><?= e($chatInstructions) ?></textarea>
    </div>
  </div>

  <div class="card">
    <h2>3 · Personality &amp; goals</h2>
    <div class="grid3">
      <div class="field"><span class="lbl">Greeting <span class="text-muted">(optional — sent before first reply)</span></span><input type="text" name="chat_intro" value="<?= e($chatIntro) ?>" placeholder="أهلاً! اسأل عن أي حاجة 🙂"></div>
      <div class="field"><span class="lbl">Who is the AI? <span class="text-muted">(persona)</span></span><input type="text" name="chat_persona" value="<?= e($chatPersona) ?>" placeholder="e.g. a support agent at Amer Group"></div>
      <div class="field"><span class="lbl">Max AI replies per chat</span><input type="number" name="chat_max_turns" value="<?= (int) $chatMaxTurns ?>" min="1" max="30"></div>
    </div>
    <div class="field"><span class="lbl">Goals <span class="text-muted">(the AI pursues these while helping)</span></span>
      <div id="goals">
        <?php foreach ($chatGoals as $g): ?>
          <div class="grow" style="display:flex;gap:8px;margin-bottom:8px"><input type="text" name="chat_goal[]" value="<?= e((string) $g) ?>" placeholder="e.g. book an appointment"><button type="button" class="icon-btn" onclick="this.closest('.grow').remove()">&#x2715;</button></div>
        <?php endforeach; ?>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" onclick="addGoal()">+ Goal</button>
    </div>
    <div class="field"><span class="lbl">Capture from chat <span class="text-muted">(e.g. mobile, final request)</span></span>
      <div id="caps">
        <?php foreach ($chatCaptures as $cap): ?>
          <div class="crow" style="display:flex;gap:8px;margin-bottom:8px"><input type="text" name="capture[]" value="<?= e((string) ($cap['label'] ?? '')) ?>" placeholder="e.g. Mobile number"><button type="button" class="icon-btn" onclick="this.closest('.crow').remove()">&#x2715;</button></div>
        <?php endforeach; ?>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" onclick="addCap()">+ Capture</button>
    </div>
  </div>

  <div class="form-actions" style="display:flex;gap:10px;justify-content:flex-end">
    <a class="btn btn-ghost" href="agents.php">Cancel</a>
    <button class="btn btn-primary">Save agent</button>
  </div>
</form>

<script>
// Website only: the WhatsApp trigger fields do not apply.
(function(){ const t = document.getElementById('trig');
  const sync = () => { const web = t.value === 'website';
    document.querySelectorAll('.wa-trig').forEach(el => el.style.display = web ? 'none' : '');
    document.querySelectorAll('.web-trig').forEach(el => el.style.display = web ? '' : 'none'); };
  t.addEventListener('change', sync); sync(); })();
function addGoal(){ document.getElementById('goals').insertAdjacentHTML('beforeend',
  '<div class="grow" style="display:flex;gap:8px;margin-bottom:8px"><input type="text" name="chat_goal[]" placeholder="e.g. get their budget"><button type="button" class="icon-btn" onclick="this.closest(\'.grow\').remove()">&#x2715;</button></div>'); }
function addCap(){ document.getElementById('caps').insertAdjacentHTML('beforeend',
  '<div class="crow" style="display:flex;gap:8px;margin-bottom:8px"><input type="text" name="capture[]" placeholder="e.g. Final request"><button type="button" class="icon-btn" onclick="this.closest(\'.crow\').remove()">&#x2715;</button></div>'); }
</script>
<script>
/* Live knowledge sources: every change is saved at once (no need to press Save agent). */
(function(){
  const CSRF = <?= json_encode(csrf_token()) ?>, list = document.getElementById('kb-list');
  async function call(fields){
    const fd = new FormData(); fd.append('csrf_token', CSRF);
    for (const k in fields) fd.append(k, fields[k]);
    return (await fetch('agent_edit.php?id=<?= $id ?>', {method:'POST', body:fd})).json().catch(() => ({ok:false, error:'Something went wrong.'}));
  }
  const btn = document.getElementById('kb-add-btn'), url = document.getElementById('kb-url');
  btn.addEventListener('click', async () => {
    if (!url.value.trim()) { url.focus(); return; }
    btn.disabled = true; btn.textContent = 'Reading…';
    const d = await call({action:'kb_add', url:url.value.trim(), refresh:document.getElementById('kb-refresh').value});
    btn.disabled = false; btn.textContent = '+ Add link';
    if (!d.ok) { showToast(d.error, true); return; }
    list.innerHTML = d.html; url.value = '';
    showToast(d.fetched ? 'Added and read — the agent uses it from now on.' : 'Added, but it could not be read yet: ' + d.error, !d.fetched);
  });
  url.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); btn.click(); } });
  list.addEventListener('click', async e => {
    const b = e.target.closest('[data-kb]'); if (!b) return;
    const row = b.closest('.kb-row'), src = row.dataset.src, a = b.dataset.kb;
    if (a === 'kb_remove' && !confirm('Remove this source? The agent stops using it.')) return;
    if (a === 'kb_preview') {
      const pre = row.querySelector('.kb-prev');
      if (!pre.hidden) { pre.hidden = true; return; }
      const d = await call({action:a, src}); pre.textContent = d.ok ? (d.text || '(empty)') + (d.text.length >= 1500 ? '\n…' : '') : d.error; pre.hidden = false; return;
    }
    b.disabled = true; if (a === 'kb_refresh') b.textContent = 'Reading…';
    const d = await call({action:a, src});
    if (d.html !== undefined) list.innerHTML = d.html;
    if (a === 'kb_refresh') showToast(d.ok ? (d.changed ? 'Read again — it had changed.' : 'Read again — no change.') : d.error, !d.ok);
    if (!d.ok && a !== 'kb_refresh') { showToast(d.error, true); b.disabled = false; }
  });
  list.addEventListener('change', async e => {
    const row = e.target.closest('.kb-row'); if (!row) return;
    const d = await call({action:'kb_update', src:row.dataset.src, title:row.querySelector('.kb-title').value, refresh:row.querySelector('.kb-ref').value});
    showToast(d.ok ? 'Saved.' : d.error, !d.ok);
  });
})();
</script>

<?php layout_footer(); ?>
