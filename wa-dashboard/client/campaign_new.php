<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/campaign.php';

$cid = (int) $CLIENT['id'];
require_once __DIR__ . '/../includes/sending.php';
/* Send from: which WhatsApp number this campaign goes out on (only those this person may use).
   A linked phone writes its own text; a Business API number sends an approved template. */
$fromOpts = wa_lines_ready() ? wa_line_options($CLIENT, sending_user()) : [];
$fromLine = (string) ($_POST['line'] ?? $_GET['from'] ?? '');
if (!isset($fromOpts[$fromLine])) $fromLine = isset($fromOpts[wa_line_default($CLIENT)]) ? wa_line_default($CLIENT) : (string) (array_key_first($fromOpts) ?? '');
$fromKind = $fromLine !== '' ? (wa_lines($CLIENT, true)[$fromLine]['kind'] ?? 'cloud') : (channel_is_personal($CLIENT) ? 'personal' : 'cloud');

/* ── AJAX: how many people the chosen lists reach — opted in, with a number, once each ── */
if (isset($_GET['count'])) {
    $ids = array_map('intval', explode(',', (string) $_GET['count']));
    json_out(['count' => campaign_audience($cid, $ids, true)]);
}

$templates = db_all("SELECT * FROM templates WHERE client_id=? AND status='APPROVED' ORDER BY wa_name", [$cid]);
$lists     = db_all("SELECT l.*, (SELECT COUNT(*) FROM contact_list_members m WHERE m.list_id=l.id) AS members FROM contact_lists l WHERE l.client_id=? ORDER BY l.name", [$cid]);
// Flows this campaign can hand its recipients to once the message has landed.
$flows     = db_all("SELECT id, name, kind, status, first_step_id FROM flows WHERE client_id=? AND status <> 'archived' ORDER BY name", [$cid]);

/* ── The automation canvas, from the campaign: make a new automation for this campaign, and list
   them again (with whether each can start) after one was built or changed in the canvas. ── */
if (($_GET['ajax'] ?? '') === 'flows') {
    json_out(['ok' => true, 'flows' => array_map(fn($f) => ['id' => (int) $f['id'], 'name' => (string) $f['name'], 'ready' => (bool) $f['first_step_id'], 'status' => (string) $f['status']],
        db_all("SELECT id, name, status, first_step_id FROM flows WHERE client_id=? AND status <> 'archived' AND kind='bot' ORDER BY name", [$cid]))]);
}
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['ajax'] ?? '') === 'new_flow') {
    verify_csrf();
    if (!can_write() || (function_exists('can_use') && !can_use('automations'))) json_out(['ok' => false, 'error' => 'You cannot create automations.']);
    $nm = mb_substr(trim((string) ($_POST['name'] ?? '')), 0, 120) ?: 'Campaign follow-up';
    // A keyword automation with no keywords: it answers nothing by itself, only what the campaign hands it.
    $newId = db_insert("INSERT INTO flows (client_id,name,kind,status,trigger_type,trigger_config,created_at) VALUES (?,?, 'bot','active','keyword',?,NOW())",
                       [$cid, $nm, json_encode(['keywords' => [], 'match_type' => 'contains'])]);
    json_out(['ok' => true, 'id' => $newId, 'name' => $nm]);
}
$err = '';

/* ── Duplicate: open this form already filled in from an existing campaign ──
   Deliberately not a one-click clone. Creating a campaign queues a message per contact and
   spends a credit each, so a copy goes through exactly the same read-it-and-confirm as a new
   one. Everything about the message is carried over; the audience and timing are the two
   things worth looking at again, so the schedule is never inherited — a copy of a campaign
   that was set for last Tuesday would be rejected as a past date anyway. */
$copy = [];
if (($copyId = (int) ($_GET['copy'] ?? 0)) > 0) {
    $src = db_row("SELECT * FROM campaigns WHERE id=? AND client_id=?", [$copyId, $cid]);
    if ($src) {
        $vm = campaign_config(json_decode((string) $src['variable_map'], true) ?: []);
        $copy = [
            'name'        => campaign_copy_name((string) $src['name'], $cid),
            'template_id' => (int) $src['template_id'],
            'list_id'     => (int) $src['list_id'],
            'list_ids'    => campaign_list_ids($src),
            'body_text'   => (string) $src['body_text'],
            'body_media'  => (string) ($vm['header_media'] ?? ''),
            'fields'      => $vm,
            'follow_flow' => (int) $src['follow_flow_id'],
            'follow_trig' => (string) $src['follow_trigger'],
            'follow_del'  => (int) $src['follow_delay_minutes'],
            'follow_aud'  => (string) $src['follow_audience'],
            'follow_btns' => json_decode((string) ($src['follow_buttons'] ?? ''), true) ?: (trim((string) ($src['follow_button'] ?? '')) !== '' ? [(string) $src['follow_button'] => (int) $src['follow_flow_id']] : []),
        ];
    } else {
        $err = 'That campaign could not be found, so there was nothing to copy.';
    }
}

/* ── Create campaign ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'create') {
    verify_csrf();
    $name       = trim((string) ($_POST['name'] ?? ''));
    $templateId = (int) ($_POST['template_id'] ?? 0);
    // One list or several: everyone on them, once each.
    $listIds    = array_values(array_unique(array_filter(array_map('intval', (array) ($_POST['list_ids'] ?? [$_POST['list_id'] ?? 0])))));
    if ($listIds) $listIds = array_map('intval', array_column(db_all("SELECT id FROM contact_lists WHERE client_id=? AND id IN (" . implode(',', $listIds) . ")", [$cid]), 'id'));
    $listId     = (int) ($listIds[0] ?? 0);
    // A personal number has no approved templates — the campaign carries its own text.
    $isPersonal = $fromKind === 'personal';
    $bodyText   = trim((string) ($_POST['body_text'] ?? ''));
    $bodyMedia  = trim((string) ($_POST['body_media'] ?? ''));   // optional image, sent with the text as its caption
    $when       = (string) ($_POST['when'] ?? 'now');
    $schedRaw   = trim((string) ($_POST['scheduled_at'] ?? ''));

    $template = db_row("SELECT * FROM templates WHERE id=? AND client_id=? AND status='APPROVED'", [$templateId, $cid]);
    $list     = db_row("SELECT * FROM contact_lists WHERE id=? AND client_id=?", [$listId, $cid]);

    /* ── Follow-up automation (optional) ──
       Only accept a flow this client owns and that is not archived, so a posted id can't
       enrol their contacts into somebody else's flow. */
    $followFlowId = (int) ($_POST['follow_flow_id'] ?? 0) ?: null;
    if ($followFlowId !== null) {
        $ff = db_row("SELECT id FROM flows WHERE id=? AND client_id=? AND status <> 'archived'", [$followFlowId, $cid]);
        if (!$ff) $followFlowId = null;
    }
    $followTrigger  = in_array(($_POST['follow_trigger'] ?? ''), ['sent','delivered','read','replied','no_reply','button'], true)
                    ? (string) $_POST['follow_trigger'] : 'replied';
    /* "When they tap a button": an automation for each quick-reply button of the template (a button
       left on "nothing" starts none). Only this account's automations, only that template's buttons. */
    $followButtons = [];
    if ($followTrigger === 'button' && !empty($_POST['has_follow'])) {
        $tplRow = db_row("SELECT components FROM templates WHERE id=? AND client_id=?", [(int) ($_POST['template_id'] ?? 0), $cid]);
        $tsp = wa_template_spec($tplRow ? (json_decode((string) $tplRow['components'], true) ?: []) : []);
        /* A button's key is its text — or "c2|text" for a card's button whose text sits on more
           than one card, so each card can start its own automation. */
        $names = [];
        $qrs = wa_template_quick_replies($tsp);
        $seen = array_count_values(array_map(fn($q) => $q['title'], $qrs));
        foreach ($qrs as $q) $names[$q['card'] && $seen[$q['title']] > 1 ? 'c' . $q['card'] . '|' . $q['title'] : $q['title']] = true;
        foreach ((array) ($_POST['follow_btn_flow'] ?? []) as $btn => $fidv) {
            $btn = (string) $btn; $fidv = (int) $fidv;
            if ($fidv <= 0 || !isset($names[$btn])) continue;
            if (db_val("SELECT 1 FROM flows WHERE id=? AND client_id=? AND status <> 'archived'", [$fidv, $cid])) $followButtons[$btn] = $fidv;
        }
        $followFlowId = $followButtons ? (int) reset($followButtons) : null;      // marks the campaign as having a follow-up
        if (!$followButtons) $err = 'Choose an automation for at least one button — or pick another trigger under "Start it".';
    }
    $followAudience = in_array(($_POST['follow_audience'] ?? ''), ['all','delivered','replied','not_replied'], true)
                    ? (string) $_POST['follow_audience'] : 'all';
    $followDelay    = max(0, min(43200, (int) ($_POST['follow_delay_minutes'] ?? 0)));   // cap at 30 days
    // "After N minutes with no reply" is meaningless with no wait — default it to a day.
    if ($followTrigger === 'no_reply' && $followDelay === 0) $followDelay = 1440;

    $scheduledAt = null;
    if ($when === 'later') {
        $ts = strtotime($schedRaw);
        if ($ts === false || $ts < time() - 60) $err = 'Choose a valid future date & time to schedule.';
        else $scheduledAt = date('Y-m-d H:i:s', $ts);
    }

    if ($name === '')                      $err = $err ?: 'Enter a campaign name.';
    elseif ($isPersonal && $bodyText === '') $err = $err ?: 'Write the message you want to send.';
    elseif (!$isPersonal && !$template)      $err = $err ?: 'Choose an approved template.';
    elseif (!$list)                          $err = $err ?: 'Choose at least one list to send to.';

    // ── Build the FULL field config from POST (header media/text/location, body vars,
    //    dynamic buttons) so templates with an image header send correctly.
    //    Skipped entirely on the personal channel, which sends plain text. ──
    $tplComponents = $template ? (json_decode((string) $template['components'], true) ?: []) : [];
    $spec = wa_template_spec($tplComponents);

    $varMap = ['vars' => [], 'header_vars' => [], 'header_loc' => [], 'buttons' => [], 'header_media' => ''];
    for ($i = 1; $i <= (int) $spec['body_vars']; $i++) {
        $varMap['vars'][(string) $i] = [
            'source'   => (string) ($_POST['var_source'][$i] ?? 'static'),
            'value'    => (string) ($_POST['var_value'][$i] ?? ''),
            'fallback' => (string) ($_POST['var_fallback'][$i] ?? ''),
        ];
    }
    $hf = strtoupper((string) $spec['header']['format']);
    if (in_array($hf, ['IMAGE', 'VIDEO', 'DOCUMENT'], true)) {
        $varMap['header_media'] = trim((string) ($_POST['header_media'] ?? ''));
    } elseif ($hf === 'LOCATION') {
        $varMap['header_loc'] = [
            'lat'     => trim((string) ($_POST['header_lat'] ?? '')),
            'lng'     => trim((string) ($_POST['header_lng'] ?? '')),
            'name'    => trim((string) ($_POST['header_loc_name'] ?? '')),
            'address' => trim((string) ($_POST['header_address'] ?? '')),
        ];
    } elseif ($hf === 'TEXT') {
        for ($i = 1; $i <= (int) $spec['header']['text_vars']; $i++) {
            $varMap['header_vars'][(string) $i] = [
                'source'   => (string) ($_POST['hvar_source'][$i] ?? 'static'),
                'value'    => (string) ($_POST['hvar_value'][$i] ?? ''),
                'fallback' => (string) ($_POST['hvar_fallback'][$i] ?? ''),
            ];
        }
    }
    foreach ((array) $spec['buttons'] as $b) {
        if (empty($b['dynamic'])) continue;
        $bi = (int) $b['index'];
        $varMap['buttons'][(string) $bi] = trim((string) ($_POST['btn_value'][$bi] ?? ''));
    }
    // A carousel: each card's picture or video and its link, when the campaign changes them.
    foreach ((array) $spec['cards'] as $card) {
        $ci = (int) $card['index'];
        $cm = trim((string) ($_POST['card_media'][$ci] ?? ''));
        $row = [];
        if ($cm !== '' && $cm !== $card['media']) {
            if (!preg_match('#^https://#i', $cm) && !preg_match('#/uploads/' . $cid . '/#', $cm)) $err = $err ?: 'Card ' . ($ci + 1) . ': use an https:// link or upload the file.';
            $row['media'] = $cm;
        }
        foreach ($card['buttons'] as $cb) {
            if (!$cb['dynamic']) continue;
            $v = trim((string) ($_POST['card_btn'][$ci][(int) $cb['index']] ?? ''));
            if ($v !== '') $row['buttons'][(string) $cb['index']] = $v;
        }
        if ($row) $varMap['cards'][(string) $ci] = $row;
    }
    // A limited-time offer with a countdown: when it ends.
    if (!empty($spec['lto']['has_expiration'])) {
        $le = trim((string) ($_POST['lto_expires'] ?? ''));
        if ($le === '' || !strtotime($le)) $err = $err ?: 'Set when the offer ends.';
        elseif (strtotime($le) <= time()) $err = $err ?: 'The offer end time is in the past.';
        else $varMap['lto_expires'] = date('Y-m-d H:i:s', strtotime($le));
    }

    // A personal campaign's image lives in the same slot as a template's header media, so the
    // report and the worker read it from one place on either channel.
    if ($isPersonal) $varMap['header_media'] = $bodyMedia;

    // Catch the missing-header-media case here rather than letting Meta reject every message.
    if (!$isPersonal && $template && in_array($hf, ['IMAGE', 'VIDEO', 'DOCUMENT'], true) && $varMap['header_media'] === '') {
        $err = $err ?: 'This template has a ' . strtolower($hf) . ' header — upload or paste a ' . strtolower($hf) . ' URL before sending.';
    }

    if (!$err) {
        // Messenger/Instagram people with no number yet are left out; someone on two lists gets one message.
        $recipients = campaign_audience($cid, $listIds);
        if (!$recipients) {
            $err = count($listIds) > 1 ? 'Those lists have no opted-in contacts to message.' : 'That list has no opted-in contacts to message.';
        } else {
            $pdo = db();
            $pdo->beginTransaction();
            try {
                $status = $scheduledAt ? 'scheduled' : 'sending';
                $campaignId = db_insert(
                    "INSERT INTO campaigns (client_id,name,template_id,body_text,list_id,variable_map,status,scheduled_at,
                                            follow_flow_id,follow_trigger,follow_delay_minutes,follow_audience,
                                            total_count,created_at,started_at)
                     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(),?)",
                    [$cid, $name, $isPersonal ? null : $templateId, $isPersonal ? $bodyText : null,
                     $listId, json_encode($varMap, JSON_UNESCAPED_UNICODE),
                     $status, $scheduledAt,
                     $followFlowId, $followTrigger, $followDelay, $followAudience,
                     count($recipients), $scheduledAt ? null : date('Y-m-d H:i:s')]
                );
                if ($followButtons && db_has_column('campaigns', 'follow_buttons')) {
                    db_run("UPDATE campaigns SET follow_buttons=? WHERE id=?", [json_encode($followButtons, JSON_UNESCAPED_UNICODE), $campaignId]);
                }
                if ($fromLine !== '' && wa_lines_ready()) db_run("UPDATE campaigns SET line=? WHERE id=?", [$fromLine, $campaignId]);
                if (count($listIds) > 1 && db_has_column('campaigns', 'list_ids')) db_run("UPDATE campaigns SET list_ids=? WHERE id=?", [json_encode($listIds), $campaignId]);

                $ins = $pdo->prepare(
                    "INSERT INTO campaign_messages (campaign_id,client_id,contact_id,phone_e164,rendered_components,status,updated_at)
                     VALUES (?,?,?,?,?, 'queued', NOW())"
                );
                foreach ($recipients as $c) {
                    // Personal: store the finished text per recipient (same slot as the
                    // Cloud path's components) so the worker sends without re-rendering.
                    $components = $isPersonal
                        ? ['text' => campaign_render_text($bodyText, $c)] + ($bodyMedia !== '' ? ['image' => $bodyMedia] : [])
                        : campaign_components($varMap, $tplComponents, $c);
                    $ins->execute([
                        $campaignId, $cid, (int) $c['id'], (string) $c['phone_e164'],
                        json_encode($components, JSON_UNESCAPED_UNICODE),
                    ]);
                }
                $pdo->commit();
                if (!$scheduledAt) {
                    trigger_worker(); // start sending immediately, don't wait for the cron
                    flash('Campaign created — sending has started.');
                } else {
                    flash('Campaign scheduled for ' . date('d M Y, H:i', strtotime($scheduledAt)) . '.');
                }
                redirect('report.php?id=' . $campaignId);
            } catch (Throwable $ex) {
                if ($pdo->inTransaction()) $pdo->rollBack();
                error_log('campaign create failed: ' . $ex->getMessage());
                $err = 'Could not create the campaign. Please try again.';
            }
        }
    }
}

$isCopy = $copy !== [];
client_header($isCopy ? 'Duplicate Campaign' : 'New Campaign', 'campaigns', $CLIENT);
page_head($isCopy ? 'Duplicate Campaign' : 'New Campaign');
if ($isCopy): ?>
  <div class="alert info">Copied from <strong><?= e((string) $src['name']) ?></strong> — the message and
    its settings are filled in below. <strong>Check the audience and timing</strong>, then create it.
    Nothing is sent until you do.</div>
<?php endif;

if (!client_ready($CLIENT)): ?>
  <div class="alert error"><?= channel_is_personal($CLIENT)
      ? 'Your WhatsApp number isn\'t linked yet. Go to <strong>Settings → My WhatsApp Number</strong> and scan the QR code first.'
      : 'Your WhatsApp account isn\'t connected yet. Contact ' . e(BRAND_PARENT) . ' before sending campaigns.' ?></div>
  <?php layout_footer(); exit;
endif;

$PERSONAL = $fromKind === 'personal';
// Templates are a Cloud API concept — a personal number has none and needs none.
if (!$PERSONAL && !$templates): ?>
  <div class="alert info">You have no <strong>approved</strong> templates yet. Go to <a href="templates.php">Templates</a> and sync them first.</div>
  <?php layout_footer(); exit;
endif;
if (!$lists): ?>
  <div class="alert info">You have no audience lists yet. Create one in <a href="lists.php">Lists</a> first.</div>
  <?php layout_footer(); exit;
endif;

if ($err): ?><div class="alert error"><?= e($err) ?></div><?php endif; ?>

<form method="post" id="camp-form">
  <?= csrf_field() ?>
  <input type="hidden" name="action" value="create">

  <div class="card">
    <h2>1 · Campaign &amp; Message</h2>
    <div class="field"><span class="lbl">Campaign Name</span><input type="text" name="name" value="<?= old('name', (string) ($copy['name'] ?? '')) ?>" placeholder="e.g. July Promo" required></div>
    <?php if (count($fromOpts) > 1): ?>
      <div class="field" style="max-width:460px"><span class="lbl">Send from</span>
        <select name="line" id="camp-line" onchange="if (this.dataset.kind !== this.selectedOptions[0].dataset.kind) { const u = new URL(location.href); u.searchParams.set('from', this.value); location.href = u.toString(); }" data-kind="<?= e($fromKind) ?>">
          <?php foreach ($fromOpts as $k => $lbl): ?><option value="<?= e($k) ?>" data-kind="<?= e(wa_lines($CLIENT, true)[$k]['kind'] ?? 'cloud') ?>" <?= $k === $fromLine ? 'selected' : '' ?>><?= e($lbl) ?></option><?php endforeach; ?>
        </select>
        <span class="text-muted" style="font-size:12px">Replies come back to this number's conversations in the Inbox.<?= $fromKind === 'cloud' ? ' The template must exist in this number\'s WhatsApp Business Account.' : '' ?></span></div>
    <?php elseif ($fromLine !== ''): ?><input type="hidden" name="line" value="<?= e($fromLine) ?>"><?php endif; ?>

    <?php if ($PERSONAL): ?>
      <!-- Personal number: no approved templates exist, so the message is written here. -->
      <div class="field">
        <span class="lbl">Message</span>
        <textarea name="body_text" id="body_text" rows="6" required
                  placeholder="أهلاً {{name}} 👋&#10;عرض خاص النهاردة…"><?= old('body_text', (string) ($copy['body_text'] ?? '')) ?></textarea>
        <span class="text-muted" style="font-size:12px">
          Personalise with <code>{{name}}</code>, <code>{{phone}}</code>, or any contact attribute
          (e.g. <code>{{city}}</code>). Blank if the contact has no value.
        </span>
      </div>
      <div class="field">
        <span class="lbl">Image <span class="text-muted">(optional)</span></span>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input type="text" id="pm-url" name="body_media" value="<?= old('body_media', (string) ($copy['body_media'] ?? '')) ?>" placeholder="https://… or click Upload" style="flex:1;min-width:220px">
          <input type="file" id="pm-file" style="display:none" accept=".jpg,.jpeg,.png,.webp">
          <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('pm-file').click()">Upload</button>
          <span id="pm-status" class="text-muted" style="font-size:12px"></span>
        </div>
        <span class="text-muted" style="font-size:12px">Sent as a photo with the message above as its caption.</span>
      </div>
      <div class="alert info" style="font-size:12.5px">
        Sending from <strong>your own number</strong> — no template approval needed. Messages go out
        <strong><?= (int) ($CLIENT['slot_size'] ?: 15) ?> at a time</strong>, then pause
        <strong><?= round((int) ($CLIENT['slot_pause_sec'] ?: 180) / 60, 1) ?> minutes</strong>, to protect the number.
      </div>
    <?php else: ?>
      <div class="field">
        <span class="lbl">Template</span>
        <select name="template_id" id="template_id" required onchange="onTemplate()">
          <option value="">— choose an approved template —</option>
          <?php foreach ($templates as $t): ?>
            <option value="<?= (int) $t['id'] ?>" <?= (int) ($copy['template_id'] ?? 0) === (int) $t['id'] ? 'selected' : '' ?>
                    data-body="<?= e((string) $t['body_text']) ?>" data-lang="<?= e((string) $t['language']) ?>">
              <?= e((string) $t['wa_name']) ?> (<?= e((string) $t['language']) ?>)
            </option>
          <?php endforeach; ?>
        </select>
      </div>
      <div id="tpl-preview" class="mt10" style="display:none">
        <span class="lbl">Preview</span>
        <div style="background:var(--paper);border-radius:10px;padding:14px;white-space:pre-wrap;font-size:13.5px" id="tpl-preview-body"></div>
      </div>
    <?php endif; ?>
  </div>

  <div class="card" id="vars-card" style="display:<?= $PERSONAL ? 'none' : 'none' ?>"<?= $PERSONAL ? ' hidden' : '' ?>>
    <h2>2 · Template Fields</h2>
    <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">Fill everything this template needs — header media, variables and dynamic buttons. Variables can be a fixed value or pulled from each contact's name / attribute (with a fallback if empty).</p>
    <div id="header-wrap"></div>
    <div id="vars-wrap"></div>
    <div id="btns-wrap"></div>
  </div>

  <div class="card">
    <h2>3 · Audience &amp; Timing</h2>
    <div class="field">
      <span class="lbl">Send to lists <span class="text-muted">(one or more — someone on two lists gets one message)</span></span>
      <?php $picked = array_map('intval', (array) ($_POST['list_ids'] ?? ($copy['list_ids'] ?? []))); ?>
      <div class="ls-pick" id="ls-pick">
        <?php if (count($lists) > 6): ?><input type="search" class="ls-q" id="ls-q" placeholder="Search lists…" aria-label="Search lists"><?php endif; ?>
        <div class="ls-rows">
        <?php foreach ($lists as $l): ?>
          <label class="ls-row"><input type="checkbox" name="list_ids[]" value="<?= (int) $l['id'] ?>" <?= in_array((int) $l['id'], $picked, true) ? 'checked' : '' ?>>
            <span class="ls-n"><?= e((string) $l['name']) ?></span><span class="ls-c"><?= number_format((int) $l['members']) ?> members</span></label>
        <?php endforeach; ?>
        </div>
      </div>
      <div class="hint" id="reach-hint"></div>
    </div>
    <div class="field">
      <span class="lbl">When</span>
      <label style="display:flex;gap:8px;align-items:center;font-weight:normal;margin-bottom:6px"><input type="radio" name="when" value="now" checked onchange="onWhen()" style="width:auto"> Send now</label>
      <label style="display:flex;gap:8px;align-items:center;font-weight:normal"><input type="radio" name="when" value="later" onchange="onWhen()" style="width:auto"> Schedule for later</label>
      <input type="datetime-local" name="scheduled_at" id="sched" style="display:none;margin-top:8px;max-width:280px">
    </div>
  </div>

  <?php /* ── After sending: hand the recipients to an automation ── */ ?>
  <div class="card">
    <h2 style="margin-top:0">After sending</h2>
    <?php if (!$flows): ?>
      <p class="text-muted">Once you build an automation, you'll be able to continue this
        campaign into it — so people who reply keep talking to your bot instead of the
        conversation stopping here.
        <a href="automations.php">Create an automation →</a></p>
    <?php else: ?>
      <?php $hasFollow = (int) ($copy['follow_flow'] ?? 0) > 0; ?>
      <label style="display:flex;gap:8px;align-items:center;font-weight:normal;margin-bottom:6px">
        <input type="radio" name="has_follow" value="0" <?= $hasFollow ? '' : 'checked' ?> onchange="onFollow()" style="width:auto"> Do nothing
      </label>
      <label style="display:flex;gap:8px;align-items:center;font-weight:normal">
        <input type="radio" name="has_follow" value="1" <?= $hasFollow ? 'checked' : '' ?> onchange="onFollow()" style="width:auto"> Continue into an automation
      </label>

      <div id="follow-box" style="display:none;margin-top:12px">
        <div class="grid3">
          <div class="field" id="follow-flow-wrap">
            <span class="lbl">Automation</span>
            <div style="display:flex;gap:6px;align-items:center">
            <select name="follow_flow_id" id="follow_flow_id" style="flex:1;min-width:0" onchange="flowWarn()">
              <?php foreach ($flows as $f): ?>
                <option value="<?= (int) $f['id'] ?>" data-ready="<?= $f['first_step_id'] ? 1 : 0 ?>" <?= (int) ($copy['follow_flow'] ?? 0) === (int) $f['id'] ? 'selected' : '' ?>><?= e((string) $f['name'] . ($f['first_step_id'] ? '' : ' — no steps yet')) ?></option>
              <?php endforeach; ?>
            </select>
              <button type="button" class="btn btn-ghost btn-sm" onclick="canvasOpen(document.getElementById('follow_flow_id'))" title="Open this automation on the canvas">Edit</button>
              <button type="button" class="btn btn-ghost btn-sm" onclick="canvasNew(document.getElementById('follow_flow_id'))" title="Build a new automation for this campaign">+ New</button>
            </div>
            <span class="text-muted" style="font-size:11.5px;color:var(--danger)" id="follow-flow-warn" hidden></span>
          </div>
          <div class="field">
            <span class="lbl">Start it</span>
            <?php $ft = (string) ($copy['follow_trig'] ?? 'replied'); $fsel = fn(string $v) => $ft === $v ? 'selected' : ''; ?>
            <select name="follow_trigger" id="follow_trigger" onchange="onFollow()">
              <option value="replied" <?= $fsel('replied') ?>>When they reply</option>
              <?php if (!$PERSONAL): ?><option value="button" <?= $fsel('button') ?>>When they tap a button</option><?php endif; ?>
              <option value="read" <?= $fsel('read') ?>>When they read it</option>
              <option value="delivered" <?= $fsel('delivered') ?>>When it is delivered</option>
              <option value="sent" <?= $fsel('sent') ?>>A set time after sending</option>
              <option value="no_reply" <?= $fsel('no_reply') ?>>When they haven't replied</option>
            </select>
          </div>
          <div class="field">
            <span class="lbl" id="delay-label">Wait first (minutes)</span>
            <input type="number" name="follow_delay_minutes" id="follow_delay" min="0" max="43200" value="<?= (int) ($copy['follow_del'] ?? 0) ?>">
            <span class="text-muted" style="font-size:11.5px">60 = an hour · 1440 = a day</span>
          </div>
        </div>
        <div class="field" id="follow-btn-wrap" style="display:none">
          <span class="lbl">An automation for each button</span>
          <div id="follow-btn-rows"></div>
          <span class="text-muted" style="font-size:11.5px" id="follow-btn-note"></span>
        </div>
        <div class="field">
          <span class="lbl">Who goes in</span>
          <?php $fa = (string) ($copy['follow_aud'] ?? 'all'); $asel = fn(string $v) => $fa === $v ? 'selected' : ''; ?>
          <select name="follow_audience" id="follow_audience">
            <option value="all" <?= $asel('all') ?>>Everyone who got the message</option>
            <option value="delivered" <?= $asel('delivered') ?>>Only those it reached</option>
            <option value="replied" <?= $asel('replied') ?>>Only those who replied</option>
            <option value="not_replied" <?= $asel('not_replied') ?>>Only those who didn't reply</option>
          </select>
          <span class="text-muted" style="font-size:11.5px">Messages that failed are never followed up.</span>
        </div>
        <div class="alert info" style="font-size:12.5px">
          For this campaign's recipients, the automation starts on <strong>this</strong> trigger — whatever trigger it has of its own (a keyword, a welcome, an ad).
          A reply or a button tap that belongs to this campaign goes to this automation, not to your keyword or default automations.
        </div>
        <div class="alert warn" id="follow-window-warn" style="display:none">
          Starting before they reply means WhatsApp's 24-hour rule still applies, so only
          <strong>template</strong> steps will go out until they answer. Plain text, images and
          buttons will be held. Starting <em>when they reply</em> avoids this entirely.
        </div>
      </div>
    <?php endif; ?>
  </div>

  <div class="card">
    <div class="row-between">
      <div>
        <div class="lbl" style="font-size:12px">Estimated cost</div>
        <div style="font-size:20px;font-weight:800" id="cost">—</div>
        <div class="text-muted" style="font-size:12px">Balance: <?= number_format((int) $CLIENT['credits_balance']) ?> credits · 1 credit per message</div>
        <div class="alert error" id="cost-warn" style="display:none;margin-top:10px">Not enough credits for the full audience — messages beyond your balance will fail until topped up.</div>
      </div>
      <button type="submit" class="btn btn-primary" id="submit-btn">Create Campaign</button>
    </div>
  </div>
</form>

<script src="../assets/tpl_preview.js?v=1"></script>
<script>
const FOLLOW_BTNS = <?= json_encode((object) ($copy['follow_btns'] ?? []), JSON_UNESCAPED_UNICODE | JSON_HEX_TAG) ?>;
const BALANCE = <?= (int) $CLIENT['credits_balance'] ?>;
const CSRF = <?= json_encode(csrf_token()) ?>;
// Full parameter spec per template: what the send payload must supply.
const SPECS = <?= json_encode(array_reduce($templates, function ($acc, $t) {
    $comp = json_decode((string) $t['components'], true) ?: [];
    $s = wa_template_spec($comp);
    $s['header_example'] = wa_template_header_example($comp);
    $s['components'] = $comp;                     // for the preview
    $acc[(int) $t['id']] = $s;
    return $acc;
}, [])) ?>;
let reach = 0;
const eatt = s => (s==null?'':String(s)).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');

function onTemplate(){
  const sel = document.getElementById('template_id');
  if (!sel) return;                     // personal channel: no template picker on the page
  const opt = document.querySelector('#template_id option:checked');
  const body = opt?.dataset.body || '';
  const prev = document.getElementById('tpl-preview');
  if (opt && opt.value){ prev.style.display='block'; const sp = SPECS[opt.value];
    const pb = document.getElementById('tpl-preview-body');
    if (window.tplPreview && sp && sp.components) { pb.style.whiteSpace='normal'; pb.style.padding='0'; pb.innerHTML = tplPreview(sp.components); } else pb.textContent = body || '(no body text)'; }
  else prev.style.display='none';

  const spec = SPECS[opt?.value] || null;
  const card = document.getElementById('vars-card');
  const hw = document.getElementById('header-wrap'), vw = document.getElementById('vars-wrap'), bw = document.getElementById('btns-wrap');
  hw.innerHTML=''; vw.innerHTML=''; bw.innerHTML='';
  if(!spec){ card.style.display='none'; return; }

  const fmt = (spec.header?.format||'').toUpperCase();
  const dynBtns = (spec.buttons||[]).filter(b=>b.dynamic);
  let any = false;

  // ── HEADER ──
  if(['IMAGE','VIDEO','DOCUMENT'].includes(fmt)){
    any = true;
    const kind = fmt.toLowerCase();
    const cur = spec.header_example || '';
    const note = cur ? ' <span class="text-muted">(sample from the template — upload your own to be safe)</span>' : '';
    hw.insertAdjacentHTML('beforeend', sect(`Header ${kind}${note}`,
      `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
         <input type="text" id="hm-url" name="header_media" value="${eatt(cur)}" placeholder="https://… or click Upload" style="flex:1;min-width:220px">
         <input type="file" id="hm-file" style="display:none" accept="${kind==='image'?'.jpg,.jpeg,.png,.webp':kind==='video'?'.mp4,.3gp':'.pdf'}">
         <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('hm-file').click()">Upload</button>
         <span id="hm-status" class="text-muted" style="font-size:12px"></span>
       </div>
       <div class="hint">Uploaded once to WhatsApp and reused for the whole campaign — this is what makes big image sends reliable.</div>`));
  } else if(fmt==='LOCATION'){
    any = true;
    hw.insertAdjacentHTML('beforeend', sect('Header location',
      `<div class="grid2">
         <label><span class="lbl">Latitude</span><input type="text" name="header_lat" placeholder="30.0444"></label>
         <label><span class="lbl">Longitude</span><input type="text" name="header_lng" placeholder="31.2357"></label>
       </div>
       <div class="grid2">
         <label><span class="lbl">Name</span><input type="text" name="header_loc_name" placeholder="Showroom"></label>
         <label><span class="lbl">Address</span><input type="text" name="header_address" placeholder="Nasr City, Cairo"></label>
       </div>`));
  } else if(fmt==='TEXT' && (spec.header?.text_vars||0)>0){
    any = true;
    let h='';
    for(let i=1;i<=spec.header.text_vars;i++) h+=varRow(i,'hvar','Header variable');
    hw.insertAdjacentHTML('beforeend', sect('Header text variables', h));
  }

  // ── BODY ──
  if((spec.body_vars||0)>0){
    any = true;
    let h='';
    for(let i=1;i<=spec.body_vars;i++) h+=varRow(i,'var','Variable');
    vw.insertAdjacentHTML('beforeend', sect('Message variables', h));
  }

  // ── DYNAMIC BUTTONS ──
  if(dynBtns.length){
    any = true;
    let h='';
    dynBtns.forEach(b=>{
      const isCode = b.type==='COPY_CODE';
      h += `<label style="display:block;margin-bottom:10px"><span class="lbl">${eatt(b.text||('Button '+(b.index+1)))} — ${isCode?'coupon code':'URL suffix'}</span>
        <input type="text" name="btn_value[${b.index}]" value="${eatt(b.example||'')}" placeholder="${isCode?'e.g. EID20':'e.g. summer-sale'}"></label>`;
    });
    bw.insertAdjacentHTML('beforeend', sect('Dynamic buttons', h));
  }

  // ── LIMITED-TIME OFFER: when it ends ──
  if (spec.lto && spec.lto.has_expiration) {
    any = true;
    const d = new Date(Date.now() + 86400000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    bw.insertAdjacentHTML('beforeend', sect('Offer ends',
      `<input type="datetime-local" name="lto_expires" required value="${d.toISOString().slice(0,16)}" style="max-width:260px">
       <div class="hint">Customers see a countdown to this time; after it the code is shown as expired.</div>`));
  }

  // ── CAROUSEL: each card's picture or video and link ──
  if ((spec.cards||[]).length) {
    any = true;
    let h = '<div class="hint" style="margin-bottom:8px">Each card sends the picture approved with the template unless you change it here. Card variables use the message variables above.</div>';
    spec.cards.forEach(c => {
      const kind = (c.format||'IMAGE').toLowerCase();
      h += `<div style="border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:8px">
        <div class="lbl" style="margin-bottom:6px">Card ${c.index+1}${c.text ? ' — ' + eatt(c.text.slice(0,50)) : ''}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input type="text" id="cm-${c.index}" name="card_media[${c.index}]" value="${eatt(c.media||'')}" placeholder="https://… or click Upload" style="flex:1;min-width:220px">
          <input type="file" id="cf-${c.index}" style="display:none" accept="${kind==='video'?'.mp4':'.jpg,.jpeg,.png'}" onchange="cardUpload(${c.index}, this)">
          <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('cf-${c.index}').click()">Upload ${kind==='video'?'video':'picture'}</button>
          <span id="cs-${c.index}" class="text-muted" style="font-size:12px"></span></div>
        ${(c.buttons||[]).filter(b=>b.dynamic).map(b=>`<label style="display:block;margin-top:8px"><span class="lbl">${eatt(b.text||'Link')} — end of the link</span>
          <input type="text" name="card_btn[${c.index}][${b.index}]" value="${eatt(b.example||'')}"></label>`).join('')}
      </div>`;
    });
    bw.insertAdjacentHTML('beforeend', sect('Carousel cards', h));
  }

  card.style.display = any ? 'block' : 'none';
  bindUpload();
  if (typeof onFollow === 'function') onFollow();      // the button list follows the template
}
async function cardUpload(i, f){
  if(!f.files || !f.files[0]) return;
  const st=document.getElementById('cs-'+i); st.textContent='Uploading…';
  const fd=new FormData(); fd.append('csrf_token',CSRF); fd.append('media',f.files[0]);
  try{ const d=await (await fetch('upload_media.php',{method:'POST',body:fd})).json();
    if(d.ok){ document.getElementById('cm-'+i).value=d.url; st.textContent='✓ Uploaded'; } else st.textContent='⚠ '+(d.error||'Upload failed'); }
  catch(e){ st.textContent='⚠ Upload failed'; }
}
function sect(title, inner){
  return `<div class="card" style="background:var(--paper);border:0;padding:14px 16px;margin-bottom:12px">
    <div class="lbl" style="margin-bottom:8px">${title}</div>${inner}</div>`;
}
function varRow(i, prefix, label){
  return `<div style="margin-bottom:12px">
    <div class="lbl" style="margin-bottom:6px">${label} {{${i}}}</div>
    <div class="grid3">
      <label><span class="lbl">Source</span>
        <select name="${prefix}_source[${i}]" onchange="toggleVar(this,'${prefix}',${i})">
          <option value="static">Fixed text</option>
          <option value="name">Contact name</option>
          <option value="attribute">Contact attribute</option>
        </select>
      </label>
      <label id="${prefix}v-${i}"><span class="lbl">Value</span><input type="text" name="${prefix}_value[${i}]" placeholder="e.g. 20%"></label>
      <label id="${prefix}f-${i}" style="display:none"><span class="lbl">Fallback if empty</span><input type="text" name="${prefix}_fallback[${i}]" placeholder="e.g. Customer"></label>
    </div>
  </div>`;
}
function toggleVar(sel,prefix,i){
  const vv=document.getElementById(prefix+'v-'+i), vf=document.getElementById(prefix+'f-'+i);
  const lbl=vv.querySelector('.lbl'), inp=vv.querySelector('input');
  if(sel.value==='static'){ vv.style.display=''; lbl.textContent='Value'; inp.placeholder='e.g. 20%'; vf.style.display='none'; }
  else if(sel.value==='name'){ vv.style.display='none'; vf.style.display=''; }
  else { vv.style.display=''; lbl.textContent='Attribute key'; inp.placeholder='e.g. city'; vf.style.display=''; }
}
function bindUpload(){
  const f=document.getElementById('hm-file'); if(!f) return;
  f.addEventListener('change', async ()=>{
    if(!f.files || !f.files[0]) return;
    const st=document.getElementById('hm-status'); st.textContent='Uploading…';
    const fd=new FormData(); fd.append('csrf_token',CSRF); fd.append('media',f.files[0]);
    try{
      const r=await fetch('upload_media.php',{method:'POST',body:fd}); const d=await r.json();
      if(d.ok){ document.getElementById('hm-url').value=d.url; st.textContent='✓ Uploaded'; }
      else st.textContent='⚠ '+(d.error||'Upload failed');
    }catch(e){ st.textContent='⚠ Upload failed'; }
  });
}
/* Personal channel: the campaign's own image (no template, so it has its own uploader). */
(function bindPersonalUpload(){
  const f=document.getElementById('pm-file'); if(!f) return;
  f.addEventListener('change', async ()=>{
    if(!f.files || !f.files[0]) return;
    const st=document.getElementById('pm-status'); st.textContent='Uploading…';
    const fd=new FormData(); fd.append('csrf_token',CSRF); fd.append('media',f.files[0]);
    try{
      const r=await fetch('upload_media.php',{method:'POST',body:fd}); const d=await r.json();
      if(d.ok){ document.getElementById('pm-url').value=d.url; st.textContent='✓ Uploaded'; }
      else st.textContent='⚠ '+(d.error||'Upload failed');
    }catch(e){ st.textContent='⚠ Upload failed'; }
  });
})();
/* The lists picked → how many people that reaches. One count at a time, after the clicking
   stops: a slow answer for an earlier choice can never overwrite the one for the current. */
let listSeq = 0, listT = null;
function pickedLists(){ return [...document.querySelectorAll('#ls-pick input[name="list_ids[]"]:checked')].map(i => i.value); }
function onList(){
  clearTimeout(listT);
  const ids = pickedLists(), hint = document.getElementById('reach-hint');
  if(!ids.length){ reach=0; updateCost(); hint.textContent='Choose at least one list.'; return; }
  hint.textContent = 'Counting…';
  listT = setTimeout(async () => {
    const my = ++listSeq;
    try {
      const r = await fetch('campaign_new.php?count='+ids.join(',')); const d = await r.json();
      if(my !== listSeq) return;                 // a newer choice is on its way
      reach = d.count||0;
      hint.textContent = reach.toLocaleString()+' opted-in contact'+(reach===1?'':'s')+' will receive this'+(ids.length>1?' (from '+ids.length+' lists, each person once).':'.');
      updateCost();
    } catch(e){ if(my === listSeq) hint.textContent = 'Could not count — check your connection.'; }
  }, 250);
}
document.getElementById('ls-pick').addEventListener('change', onList);
const lsQ = document.getElementById('ls-q');
if(lsQ) lsQ.addEventListener('input', () => { const q = lsQ.value.trim().toLowerCase();
  document.querySelectorAll('#ls-pick .ls-row').forEach(r => r.hidden = q && !r.textContent.toLowerCase().includes(q)); });
/* A personal number has no 24-hour window, so the warning below only concerns Cloud API
   accounts. Sent from PHP so the two never disagree about which channel this client is on. */
const ON_CLOUD = <?= $PERSONAL ? 'false' : 'true' ?>;

function onFollow(){
  const box = document.getElementById('follow-box');
  if(!box) return;
  const on = (document.querySelector('input[name=has_follow]:checked')||{}).value === '1';
  box.style.display = on ? 'block' : 'none';
  // Not chosen → send no id at all, so the campaign saves with no follow-up.
  document.getElementById('follow_flow_id').disabled = !on;

  const trig = document.getElementById('follow_trigger').value;
  const delay = document.getElementById('follow_delay');

  // For "haven't replied" the wait IS the rule, so it must not be zero.
  const isNoReply = trig === 'no_reply';
  document.getElementById('delay-label').textContent = isNoReply ? 'Wait this long for a reply (minutes)' : 'Wait first (minutes)';
  if (isNoReply && Number(delay.value) === 0) delay.value = 1440;
  delay.min = isNoReply ? 1 : 0;

  /* "When they tap a button": one row per quick-reply button of the chosen template (carousel
     cards too), each with its own automation — or nothing. */
  const bw = document.getElementById('follow-btn-wrap');
  if (bw) {
    const byBtn = on && trig === 'button';
    bw.style.display = byBtn ? '' : 'none';
    document.getElementById('follow-flow-wrap').style.display = byBtn ? 'none' : '';
    const rows = document.getElementById('follow-btn-rows');
    const sp = (typeof SPECS !== 'undefined' && document.getElementById('template_id')) ? SPECS[document.getElementById('template_id').value] : null;
    // The same text on several cards → one row per card (key "c2|text"), so each card can start its own automation.
    const qrs = [];
    if (sp) {
      (sp.buttons||[]).forEach(b => { if (b.type === 'QUICK_REPLY' && b.text) qrs.push({t: b.text, c: 0}); });
      (sp.cards||[]).forEach(cd => (cd.buttons||[]).forEach(b => { if (b.type === 'QUICK_REPLY' && b.text) qrs.push({t: b.text, c: (parseInt(cd.index)||0) + 1}); }));
    }
    const cnt = {}; qrs.forEach(q => { cnt[q.t] = (cnt[q.t]||0) + 1; });
    const names = [], labels = {};
    qrs.forEach(q => { const k = q.c && cnt[q.t] > 1 ? 'c' + q.c + '|' + q.t : q.t; if (!names.includes(k)) { names.push(k); labels[k] = (q.c && cnt[q.t] > 1 ? 'Card ' + q.c + ' · ' : '') + q.t; } });
    // Keep what was already chosen when the list is redrawn (another trigger and back, another template with the same button).
    const chosen = Object.assign({}, FOLLOW_BTNS);
    rows.querySelectorAll('select').forEach(sl => { chosen[sl.dataset.btn] = sl.value; });
    const flowOpts = document.getElementById('follow_flow_id').innerHTML.replace(/ selected(="[^"]*")?/g, '');
    rows.innerHTML = names.map(n => `<div style="display:flex;gap:10px;align-items:center;margin-bottom:8px;flex-wrap:wrap">
        <span class="pill blue" style="min-width:90px;text-align:center">${eatt(labels[n])}</span><span class="text-muted">starts</span>
        <select name="follow_btn_flow[${eatt(n)}]" data-btn="${eatt(n)}" style="flex:1;min-width:200px" onchange="flowWarn()"><option value="">— nothing —</option>${flowOpts}</select>
        <button type="button" class="btn btn-ghost btn-sm" onclick="canvasOpen(this.parentElement.querySelector('select'))">Edit</button>
        <button type="button" class="btn btn-ghost btn-sm" onclick="canvasNew(this.parentElement.querySelector('select'), ${JSON.stringify(n).replace(/"/g,'&quot;')})">+ New</button></div>`).join('');
    rows.querySelectorAll('select').forEach(sl => { if (chosen[sl.dataset.btn]) sl.value = String(chosen[sl.dataset.btn]); });
    if (typeof flowWarn === 'function') flowWarn();
    document.getElementById('follow-btn-note').textContent = !sp ? 'Choose the template first.'
      : (names.length ? 'Choose a different automation for each button, the same one for several, or nothing. Website and call buttons are not listed: WhatsApp does not report those taps.'
                      : 'This template has no quick-reply buttons — choose another trigger or template.');
  }
  // A reply or a button tap opens the 24-hour window; everything else starts before it.
  const beforeReply = on && ON_CLOUD && trig !== 'replied' && trig !== 'button';
  document.getElementById('follow-window-warn').style.display = beforeReply ? 'block' : 'none';
}

function onWhen(){
  const later = document.querySelector('input[name=when]:checked').value==='later';
  const s=document.getElementById('sched'); s.style.display = later?'block':'none'; if(later) s.required=true; else s.required=false;
  document.getElementById('submit-btn').textContent = later ? 'Schedule Campaign' : 'Create Campaign';
}
function updateCost(){
  document.getElementById('cost').textContent = reach ? (reach+' credits') : '—';
  document.getElementById('cost-warn').style.display = (reach>BALANCE)?'block':'none';
}
/* ── Duplicating: put the copied template fields back ───────────────────────────────
   The header, variable and button inputs don't exist until a template is picked — they are
   built by onTemplate() from the template's own spec. So the copy has to build them first
   and then fill them, rather than rendering values into markup that isn't there yet. */
const PREFILL = <?= json_encode($copy['fields'] ?? null, JSON_UNESCAPED_UNICODE) ?>;
(function applyCopy(){
  if(!PREFILL) return;
  onTemplate();                                  // Cloud only; returns immediately on a personal number
  const put = (sel, v) => { const el = document.querySelector(sel); if(el && v != null && v !== '') el.value = v; };

  // Body and header variables: the source drives which inputs are visible, so set it first.
  const vars = (prefix, rows) => Object.entries(rows || {}).forEach(([i, v]) => {
    const sel = document.querySelector(`select[name="${prefix}_source[${i}]"]`);
    if(sel){ sel.value = v.source || 'static'; toggleVar(sel, prefix, i); }
    put(`input[name="${prefix}_value[${i}]"]`, v.value);
    put(`input[name="${prefix}_fallback[${i}]"]`, v.fallback);
  });
  vars('var',  PREFILL.vars);
  vars('hvar', PREFILL.header_vars);

  put('#hm-url', PREFILL.header_media);
  const loc = PREFILL.header_loc || {};
  put('input[name="header_lat"]', loc.lat);
  put('input[name="header_lng"]', loc.lng);
  put('input[name="header_loc_name"]', loc.name);
  put('input[name="header_address"]', loc.address);
  Object.entries(PREFILL.buttons || {}).forEach(([i, v]) => put(`input[name="btn_value[${i}]"]`, v));
  Object.entries(PREFILL.cards || {}).forEach(([i, c]) => { put(`#cm-${i}`, c.media); Object.entries(c.buttons || {}).forEach(([j, v]) => put(`input[name="card_btn[${i}][${j}]"]`, v)); });
  if (PREFILL.lto_expires) put('input[name="lto_expires"]', String(PREFILL.lto_expires).replace(' ', 'T').slice(0, 16));

  onList();                                      // show the audience size straight away
})();

// Set the follow-up controls to their correct initial state — in particular the flow select
// starts disabled, so a campaign saved without choosing one posts no id at all.
onFollow();
</script>

<!-- The automation canvas, inside the campaign: build or change the follow-up without leaving. -->
<div class="modal-back" id="m-canvas" style="z-index:200">
  <div class="modal" style="width:min(1400px,96vw);max-width:none;height:92vh;display:flex;flex-direction:column;padding:12px">
    <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px">
      <h2 style="margin:0;font-size:16px;flex:1" id="m-canvas-title">Automation</h2>
      <span class="text-muted" style="font-size:12px">Saved as you go</span>
      <button type="button" class="btn btn-primary btn-sm" onclick="canvasClose()" style="margin-inline-end:38px">Done</button>
    </div>
    <!-- Its own ✕ (the page's usual one would close it without saving or refreshing the lists). -->
    <button type="button" class="modal-x" aria-label="Close" onclick="canvasClose()">&times;</button>
    <iframe id="m-canvas-frame" title="Automation canvas" style="flex:1;width:100%;border:1px solid var(--line);border-radius:10px;background:var(--surface)"></iframe>
  </div>
</div>
<script>
let CANVAS_FOR = null;
function flowWarn(){
  // An automation with nothing connected to its start cannot send anything: say so here.
  const msgs = [];
  const check = sel => { if (!sel || sel.disabled || !sel.value) return; const o = sel.selectedOptions[0]; if (o && o.dataset.ready === '0') msgs.push('“' + o.textContent.replace(/ — no steps yet$/, '') + '” has no steps connected to its start yet, so it will not send anything. Click Edit to build it.'); };
  const byBtn = document.getElementById('follow_trigger') && document.getElementById('follow_trigger').value === 'button';
  if (byBtn) document.querySelectorAll('#follow-btn-rows select').forEach(check); else check(document.getElementById('follow_flow_id'));
  const w = document.getElementById('follow-flow-warn'), bw = document.getElementById('follow-btn-note');
  if (w) { w.hidden = byBtn || !msgs.length; w.textContent = msgs.join(' '); }
  if (byBtn && bw && msgs.length) bw.textContent = msgs.join(' ');
}
function canvasOpen(sel, name){
  if (!sel || !sel.value) { alert('Choose an automation first, or click + New.'); return; }
  CANVAS_FOR = sel;
  document.getElementById('m-canvas-title').textContent = name || sel.selectedOptions[0].textContent.replace(/ — no steps yet$/, '');
  document.getElementById('m-canvas-frame').src = 'automation_edit.php?embed=1&id=' + encodeURIComponent(sel.value);
  document.getElementById('m-canvas').classList.add('open');
}
async function canvasNew(sel, btn){
  const camp = (document.querySelector('input[name=name]').value || 'Campaign').trim();
  const nm = prompt('Name of the new automation', camp + (btn ? ' — ' + btn : ' — follow-up'));
  if (nm === null) return;
  const fd = new FormData(); fd.append('ajax', 'new_flow'); fd.append('csrf_token', CSRF); fd.append('name', nm);
  const d = await (await fetch('campaign_new.php', {method: 'POST', body: fd})).json();
  if (!d.ok) { alert(d.error || 'Could not create it.'); return; }
  await canvasRefresh(d.id, sel);
  canvasOpen(sel, d.name);
}
/* After the canvas: reload the automation lists (names, and whether each now has steps), keeping every choice. */
async function canvasRefresh(pickId, pickSel){
  const d = await (await fetch('campaign_new.php?ajax=flows')).json();
  if (!d.ok) return;
  const opts = d.flows.map(f => `<option value="${f.id}" data-ready="${f.ready ? 1 : 0}">${eatt(f.name + (f.ready ? '' : ' — no steps yet'))}</option>`).join('');
  const main = document.getElementById('follow_flow_id');
  const keep = new Map([...document.querySelectorAll('#follow_flow_id, #follow-btn-rows select')].map(s => [s, s.value]));
  if (main) main.innerHTML = opts;
  document.querySelectorAll('#follow-btn-rows select').forEach(s => { s.innerHTML = '<option value="">— nothing —</option>' + opts; });
  keep.forEach((v, s) => { s.value = v; });
  if (pickSel && pickId) pickSel.value = String(pickId);
  flowWarn();
}
async function canvasClose(){
  const fr = document.getElementById('m-canvas-frame');
  try { const w = fr.contentWindow; if (w && w.saveNow) { clearTimeout(w.SAVE_T); await w.saveNow(); } } catch (e) {}
  document.getElementById('m-canvas').classList.remove('open');
  fr.src = 'about:blank';
  await canvasRefresh(null, null);
}
// Escape and a click outside close it the same way — saved, and the lists refreshed — not the page's usual way.
window.addEventListener('keydown', e => { if (e.key === 'Escape' && document.getElementById('m-canvas').classList.contains('open')) { e.stopPropagation(); canvasClose(); } }, true);
document.getElementById('m-canvas')._xClose = 1;
document.getElementById('m-canvas').addEventListener('mousedown', e => { if (e.target.id === 'm-canvas') canvasClose(); });
flowWarn();
</script>

<?php layout_footer(); ?>
