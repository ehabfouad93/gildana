<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/ai.php';
require_once __DIR__ . '/../includes/channel.php';
require_once __DIR__ . '/../includes/profile.php';
require_once __DIR__ . '/../includes/google.php';

$cid = (int) $CLIENT['id'];

/* ── AJAX: connect / inspect this client's own WhatsApp number ──
   Only meaningful on the personal channel. The client never sees a gateway URL or key —
   they scan a QR (or use the pairing code), exactly like WhatsApp Web. */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && in_array(($_POST['action'] ?? ''), ['pw_connect', 'pw_qr', 'pw_status', 'pw_pair', 'pw_logout', 'pw_resync'], true)) {
    verify_csrf();
    $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: [];
    if (!channel_is_personal($fresh)) json_out(['ok' => false, 'error' => 'This account sends through the WhatsApp Cloud API.']);
    if (!pw_configured())            json_out(['ok' => false, 'error' => 'The WhatsApp gateway is not set up yet — contact support.']);

    $action = (string) $_POST['action'];
    if ($action === 'pw_connect') {
        $r = pw_instance_create($fresh);
        if (empty($r['ok'])) json_out(['ok' => false, 'error' => $r['error']]);
        $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: [];
        $q = pw_qr($fresh);
        json_out(['ok' => $q['ok'], 'qr' => $q['qr'], 'error' => $q['error']]);
    }
    if ($action === 'pw_resync') {
        // Re-registers the inbound webhook without touching the linked session — for a
        // number that's already connected but whose replies never showed up in the Inbox.
        $r = pw_set_webhook($fresh);
        json_out(['ok' => $r['ok'], 'error' => $r['error']]);
    }
    if ($action === 'pw_qr') {
        // QR codes rotate every ~20-60s, so the page re-fetches instead of showing a dead one.
        $q = pw_qr($fresh);
        json_out(['ok' => $q['ok'], 'qr' => $q['qr'], 'error' => $q['error']]);
    }
    if ($action === 'pw_pair') {
        $r = pw_pair_code($fresh, (string) ($_POST['msisdn'] ?? ''));
        json_out(['ok' => $r['ok'], 'code' => $r['code'], 'error' => $r['error']]);
    }
    if ($action === 'pw_logout') {
        pw_logout($fresh);
        json_out(['ok' => true]);
    }
    $st = pw_status($fresh);
    json_out(['ok' => true, 'state' => $st['state'], 'msisdn' => $st['msisdn'], 'error' => $st['error']]);
}

/* ── Google: start / stop the connection ── */
/* ── WhatsApp numbers: the account's extra Business API numbers and linked phones ──
   How many the account may add is set by the platform admin (clients.max_numbers). Only the
   account's Admin adds, renames, links or removes them. See includes/numbers.php. */
require_once __DIR__ . '/../includes/sending.php';
if ($_SERVER['REQUEST_METHOD'] === 'POST' && str_starts_with((string) ($_POST['action'] ?? ''), 'nw_')) {
    verify_csrf();
    $a = (string) $_POST['action'];
    $ajax = in_array($a, ['nw_connect', 'nw_qr', 'nw_status', 'nw_pair', 'nw_logout', 'nw_resync'], true);
    $fail = function (string $e) use ($ajax) { if ($ajax) json_out(['ok' => false, 'error' => $e]); flash($e, 'error'); redirect('settings.php?s=whatsapp#numbers'); };
    if (!is_client_admin()) $fail('Only an Admin of the account can change its WhatsApp numbers.');
    $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: [];
    if ($a === 'nw_add_cloud' || $a === 'nw_add_phone') {
        if (wa_numbers_room($fresh) <= 0) $fail('Your account has no room for another number. Ask ' . BRAND_PARENT . ' to raise the limit.');
        $label = mb_substr(trim((string) ($_POST['label'] ?? '')), 0, 60);
        if ($a === 'nw_add_phone') {
            if (!pw_configured()) $fail('Linking phones is not available on this platform yet — contact ' . BRAND_PARENT . '.');
            $id = db_insert("INSERT INTO wa_numbers (client_id,kind,label,status,created_by,created_at) VALUES (?, 'personal', ?, 'disconnected', ?, NOW())", [$cid, $label, (int) ($PERM_USER['id'] ?? 0) ?: null]);
            db_run("UPDATE wa_numbers SET instance=? WHERE id=?", ['client' . $cid . 'n' . $id, $id]);
            flash('Phone added. Scan the code below with that phone to link it.');
            redirect('settings.php?link=' . $id . '#numbers');
        }
        if (!client_may_edit_credentials($fresh) && !is_impersonating()) $fail('Your WhatsApp is managed by ' . BRAND_PARENT . ' — ask them to add the number.');
        $pnid = preg_replace('/\D/', '', (string) ($_POST['phone_number_id'] ?? ''));
        $waba = preg_replace('/\D/', '', (string) ($_POST['waba_id'] ?? ''));
        if (strlen($pnid) < 5) $fail('Enter the Phone Number ID from Meta (WhatsApp Manager → Phone numbers).');
        if ($pnid === (string) ($fresh['phone_number_id'] ?? '') || db_val("SELECT 1 FROM wa_numbers WHERE phone_number_id=?", [$pnid]) || db_val("SELECT 1 FROM clients WHERE phone_number_id=?", [$pnid])) $fail('That Phone Number ID is already connected.');
        $tok = trim((string) ($_POST['access_token'] ?? '')); $sec = trim((string) ($_POST['app_secret'] ?? ''));
        $appId = preg_replace('/\D/', '', (string) ($_POST['app_id'] ?? ''));
        // A number in another Meta app: its App ID, token and app secret go together.
        if ($appId !== '' && $appId !== (string) ($fresh['app_id'] ?? '') && ($tok === '' || $sec === '')) $fail('A number in a different Meta app needs that app\'s access token and app secret too.');
        $row = ['phone_number_id' => $pnid, 'waba_id' => $waba ?: null, 'access_token_enc' => $tok !== '' ? encrypt_secret($tok) : null, 'app_secret_enc' => $sec !== '' ? encrypt_secret($sec) : null];
        // Check it with Meta before saving, so a wrong id is caught now rather than at the first send.
        $chk = wa_number_check(array_merge($fresh, ['phone_number_id' => $pnid, 'access_token_enc' => $row['access_token_enc'] ?? $fresh['access_token_enc']]));
        if (!$chk['ok']) $fail('Meta did not accept that number with this account\'s access: ' . $chk['error']);
        db_insert("INSERT INTO wa_numbers (client_id,kind,label,phone_number_id,waba_id,display_phone,access_token_enc,app_secret_enc,status,created_by,created_at)
                   VALUES (?, 'cloud', ?, ?, ?, ?, ?, ?, 'connected', ?, NOW())",
                  [$cid, $label ?: mb_substr($chk['name'], 0, 60), $pnid, $row['waba_id'], $chk['phone'] ?: null, $row['access_token_enc'], $row['app_secret_enc'], (int) ($PERM_USER['id'] ?? 0) ?: null]);
        if ($appId !== '' && db_has_column('wa_numbers', 'app_id')) db_run("UPDATE wa_numbers SET app_id=? WHERE phone_number_id=?", [$appId, $pnid]);
        $sub = $row['waba_id'] ? wa_waba_subscribe(array_merge($fresh, ['waba_id' => $row['waba_id'], 'access_token_enc' => $row['access_token_enc'] ?? $fresh['access_token_enc']])) : ['ok' => false, 'error' => 'no WhatsApp Business Account ID was given'];
        flash('Business API number added' . ($chk['phone'] ? ' (+' . $chk['phone'] . ')' : '') . '.'
              . ($appId !== '' && $appId !== (string) ($fresh['app_id'] ?? '')
                  ? ' In that Meta app, set the WhatsApp webhook to ' . app_base_url() . '/webhook.php with the same verify token as your main number, and subscribe to "messages" — otherwise replies and button taps from this number do not arrive.'
                  : ' Its replies arrive through the same webhook as your main number.')
              . ($sub['ok'] ? '' : ' Could not connect its WhatsApp Business Account to the app (' . $sub['error'] . ') — add the account ID under "Meta details" and press "Check replies".'));
        redirect('settings.php?s=whatsapp#numbers');
    }
    if ($a === 'nw_history') {
        // Bring in a linked phone's past chats again (they also come in by themselves when it links).
        require_once __DIR__ . '/../includes/pw_history.php';
        $ln = (string) ($_POST['line'] ?? '');
        $l = wa_lines($fresh)[$ln] ?? null;
        if (!$l || $l['kind'] !== 'personal') $fail('That is not a linked phone of this account.');
        if (!$l['ready']) $fail('Link the phone first.');
        pw_history_start(wa_line_client($fresh, $ln) ?? $fresh, $ln);
        flash('Bringing in the past chats of ' . $l['label'] . ' — they appear in the Inbox over the next minutes.');
        redirect('settings.php?s=whatsapp#numbers');
    }
    $n = wa_number((int) ($_POST['number'] ?? 0), $cid);
    if (!$n || !(int) $n['active']) $fail('That number is not on this account.');
    $lc = wa_line_client($fresh, 'n' . $n['id']);
    /* The Meta details of an extra Business API number, changed after it was added. Blank = keep. */
    if ($a === 'nw_meta' && $n['kind'] === 'cloud') {
        if (!client_may_edit_credentials($fresh) && !is_impersonating()) $fail('Your WhatsApp is managed by ' . BRAND_PARENT . ' — ask them to change it.');
        $set = []; $vals = [];
        $appId = preg_replace('/\D/', '', (string) ($_POST['app_id'] ?? ''));
        if (db_has_column('wa_numbers', 'app_id')) { $set[] = 'app_id=?'; $vals[] = $appId !== '' ? $appId : null; }
        $waba = preg_replace('/\D/', '', (string) ($_POST['waba_id'] ?? '')); $set[] = 'waba_id=?'; $vals[] = $waba !== '' ? $waba : null;
        $tok = trim((string) ($_POST['access_token'] ?? '')); $sec = trim((string) ($_POST['app_secret'] ?? ''));
        if ($tok !== '') {
            $chk = wa_number_check(array_merge($fresh, ['phone_number_id' => (string) $n['phone_number_id'], 'access_token_enc' => encrypt_secret($tok)]));
            if (!$chk['ok']) $fail('Meta did not accept that token for this number: ' . $chk['error']);
            $set[] = 'access_token_enc=?'; $vals[] = encrypt_secret($tok);
        }
        if ($sec !== '') { $set[] = 'app_secret_enc=?'; $vals[] = encrypt_secret($sec); }
        $vals[] = (int) $n['id'];
        db_run("UPDATE wa_numbers SET " . implode(', ', $set) . " WHERE id=?", $vals);
        $sub = wa_waba_subscribe(wa_line_client($fresh, 'n' . $n['id']) ?? $fresh);
        if (!$sub['ok']) flash('Saved, but its WhatsApp Business Account could not be connected to the app: ' . $sub['error'], 'error');
        else flash('Saved.' . ($appId !== '' && $appId !== (string) ($fresh['app_id'] ?? '') ? ' Make sure that Meta app\'s WhatsApp webhook points to ' . app_base_url() . '/webhook.php.' : ''));
        redirect('settings.php?s=whatsapp#numbers');
    }
    /* "Replies not arriving": connect the WABA to the app again and say what Revenect last heard. */
    if ($a === 'nw_hook' && $n['kind'] === 'cloud') {
        $sub = wa_waba_subscribe($lc ?? $fresh);
        $h = wa_webhook_health((string) $n['phone_number_id']);
        $ok = $h['ok_at'] ? strtotime((string) $h['ok_at']) : 0; $bad = $h['bad_at'] ? strtotime((string) $h['bad_at']) : 0;
        $msg = [];
        $msg[] = $sub['ok'] ? 'Its WhatsApp Business Account is connected to the app.' : 'Could not connect its WhatsApp Business Account to the app: ' . $sub['error'];
        if ($bad && $bad >= $ok) $msg[] = 'Meta reaches Revenect for this number (last ' . date('j M H:i', $bad) . ') but the app secret does not match, so it is refused. Paste that Meta app\'s App secret (App settings → Basic) under "Meta details".';
        elseif ($ok) $msg[] = 'Last message from Meta for this number: ' . date('j M H:i', $ok) . '.';
        else $msg[] = 'Nothing has arrived from Meta for this number yet. In that Meta app: WhatsApp → Configuration → Webhook URL ' . app_base_url() . '/webhook.php, Verify and save, then Manage → subscribe to "messages". The app must be Live (not Development) to receive messages from customers.';
        flash(implode(' ', $msg), $sub['ok'] && ($ok > $bad) ? 'success' : 'error');
        redirect('settings.php?s=whatsapp#numbers');
    }
    if ($a === 'nw_rename') {
        db_run("UPDATE wa_numbers SET label=? WHERE id=?", [mb_substr(trim((string) ($_POST['label'] ?? '')), 0, 60), (int) $n['id']]);
        flash('Saved.'); redirect('settings.php?s=whatsapp#numbers');
    }
    if ($a === 'nw_remove') {
        if ($n['kind'] === 'personal' && pw_configured()) pw_logout($lc);
        db_run("UPDATE wa_numbers SET active=0, status='disconnected' WHERE id=?", [(int) $n['id']]);
        db_run("UPDATE users SET send_via=NULL WHERE client_id=? AND send_via=?", [$cid, 'n' . $n['id']]);
        flash('Number removed. Its conversations stay in the Inbox.'); redirect('settings.php?s=whatsapp#numbers');
    }
    if ($n['kind'] !== 'personal') $fail('Only a linked phone has a QR code.');
    if (!pw_configured()) $fail('The WhatsApp gateway is not set up yet — contact support.');
    if ($a === 'nw_connect') {
        $r = pw_instance_create($lc);
        if (empty($r['ok'])) json_out(['ok' => false, 'error' => $r['error']]);
        $q = pw_qr(wa_line_client($fresh, 'n' . $n['id']));
        json_out(['ok' => $q['ok'], 'qr' => $q['qr'], 'error' => $q['error']]);
    }
    if ($a === 'nw_qr')     { $q = pw_qr($lc); json_out(['ok' => $q['ok'], 'qr' => $q['qr'], 'error' => $q['error']]); }
    if ($a === 'nw_pair')   { $r = pw_pair_code($lc, (string) ($_POST['msisdn'] ?? '')); json_out(['ok' => $r['ok'], 'code' => $r['code'], 'error' => $r['error']]); }
    if ($a === 'nw_logout') { pw_logout($lc); json_out(['ok' => true]); }
    if ($a === 'nw_resync') { $r = pw_set_webhook($lc); json_out(['ok' => $r['ok'], 'error' => $r['error']]); }
    $st = pw_status($lc);
    json_out(['ok' => true, 'state' => $st['state'], 'msisdn' => $st['msisdn'], 'error' => $st['error']]);
}

if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'google_connect') {
    verify_csrf();
    if (!google_configured()) {
        $err = 'Google isn\'t set up on this platform yet — contact ' . BRAND_PARENT . '.';
    } else {
        // Off to Google's consent screen; google_oauth.php brings them back here.
        header('Location: ' . google_auth_url($cid, (int) $ME['id'], 'client/settings.php?s=google#google'));
        exit;
    }
}
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'google_disconnect') {
    verify_csrf();
    google_disconnect($cid);
    flash('Google account disconnected.');
    redirect('settings.php?s=google#google');
}

/* ── AJAX: test the AI key ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'test_ai') {
    verify_csrf();
    $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]);
    $res = ai_test_key($fresh ?: []);
    json_out(['ok' => $res['ok'], 'error' => $res['error']]);
}

$err = '';

/* ── Switch sending channel ──
   The client owns this choice: they may have both a Cloud API number and their own phone and
   want to move between them without waiting on support. Each direction is only offered when
   it can actually send, so switching can't leave the account unable to send at all. */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'save_channel') {
    verify_csrf();
    $want = ($_POST['channel'] ?? 'cloud') === 'personal' ? 'personal' : 'cloud';
    if ($want === channel_of($CLIENT)) {
        redirect('settings.php?s=whatsapp#channel');
    } elseif ($want === 'personal' && !pw_configured()) {
        $err = 'Sending from your own number isn\'t available on your account yet — contact ' . BRAND_PARENT . '.';
    } elseif ($want === 'cloud' && !($CLIENT['access_token_enc'] && $CLIENT['phone_number_id'])) {
        $err = 'Your WhatsApp Cloud API number isn\'t set up, so there is nothing to switch to. Contact ' . BRAND_PARENT . '.';
    } else {
        db_run("UPDATE clients SET channel=? WHERE id=?", [$want, $cid]);
        flash($want === 'personal'
            ? 'Now sending from your own number — link it below to start.'
            : 'Now sending through the WhatsApp Cloud API.');
        redirect('settings.php?s=whatsapp#' . ($want === 'personal' ? 'mynumber' : 'channel'));
    }
}

/* ── AJAX: does the Cloud API actually answer with these credentials? ──
   Saving credentials and knowing they work are different things, and a client should not have
   to ask their operator which of the two just happened. Same check the admin screen runs. */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'test_connection') {
    verify_csrf();
    $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: [];
    if (!client_may_edit_credentials($fresh)) json_out(['ok' => false, 'error' => 'Not available on this account.']);
    $res = wa_fetch_templates($fresh);
    if ($res['ok']) {
        $approved = count(array_filter($res['templates'], fn($t) => strtoupper((string) ($t['status'] ?? '')) === 'APPROVED'));
        json_out(['ok' => true, 'count' => count($res['templates']), 'approved' => $approved]);
    }
    json_out(['ok' => false, 'error' => $res['error']]);
}

/* ── Save this client's own WhatsApp credentials ──
   A port of the admin screen's handler, scoped to the signed-in client so onboarding and an
   expired token no longer need the operator in the loop. The rules are the same because the
   column constraints are the same: a blank secret keeps the stored one (they are never shown
   back, so an empty box means "unchanged", not "erase"), and phone_number_id is written NULL
   rather than '' so the unique index still allows many clients without one. */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'save_credentials') {
    verify_csrf();
    $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: [];

    // Hidden in the UI for platform-WABA accounts; refused here too. A control that is only
    // hidden is not a control — the POST is what has to be rejected.
    if (!client_may_edit_credentials($fresh)) {
        $err = 'Your WhatsApp number is managed by ' . BRAND_PARENT . ' — contact them to change it.';
    } else {
        $token  = trim((string) ($_POST['access_token'] ?? ''));
        $secret = trim((string) ($_POST['app_secret'] ?? ''));
        $pnid   = trim((string) ($_POST['phone_number_id'] ?? ''));
        $tokenEnc  = $token  !== '' ? encrypt_secret($token)  : $fresh['access_token_enc'];
        $secretEnc = $secret !== '' ? encrypt_secret($secret) : $fresh['app_secret_enc'];
        try {
            db_run(
                "UPDATE clients SET app_id=?, phone_number_id=?, waba_id=?, access_token_enc=?,
                        app_secret_enc=?, require_signed_webhook=?, token_updated_at=NOW()
                  WHERE id=?",
                [
                    trim((string) ($_POST['app_id'] ?? '')),
                    $pnid !== '' ? $pnid : null,
                    trim((string) ($_POST['waba_id'] ?? '')),
                    $tokenEnc, $secretEnc,
                    // Only enforceable once there is a secret to check the signature against.
                    (!empty($secretEnc) && !empty($_POST['require_signed_webhook'])) ? 1 : 0,
                    $cid,
                ]
            );
            flash('WhatsApp credentials saved. Use "Test connection" to check they work.');
            redirect('settings.php?s=whatsapp#credentials');
        } catch (PDOException $ex) {
            if (str_contains($ex->getMessage(), 'uq_phone_number_id')) {
                $err = 'That Phone Number ID is already in use on another account.';
            } else {
                error_log('client save credentials failed: ' . $ex->getMessage());
                $err = 'Could not save credentials. Please try again.';
            }
        }
    }
}

/* ── Save AI settings ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'save_ai') {
    verify_csrf();
    $provider = strtolower(trim((string) ($_POST['ai_provider'] ?? '')));
    if (!in_array($provider, ['', 'claude', 'openai'], true)) $provider = '';
    $model = trim((string) ($_POST['ai_model'] ?? ''));
    $key   = (string) ($_POST['ai_api_key'] ?? '');
    $keyEnc = trim($key) !== '' ? encrypt_secret(trim($key)) : $CLIENT['ai_api_key_enc'];
    db_run("UPDATE clients SET ai_provider=?, ai_model=?, ai_api_key_enc=? WHERE id=?",
        [$provider, $model, $keyEnc, $cid]);
    flash('AI settings saved.');
    redirect('settings.php?s=ai#ai');
}

/* ── SMS gateway: their own provider accounts and which gateway sends (shared with SMS → Settings) ── */
/* ── Email: the account's own SMTP server ── */
require_once __DIR__ . '/../includes/email.php';
if ($_SERVER['REQUEST_METHOD'] === 'POST' && in_array(($_POST['action'] ?? ''), ['email_save', 'email_test', 'email_test_send'], true)) {
    verify_csrf();
    if (!is_client_admin()) { flash('Only an account Admin can change the email server.', 'error'); redirect('settings.php?s=email#email'); }
    $ea = (string) $_POST['action'];
    $why = email_save_cfg($cid, $_POST);
    if ($why !== '') { flash($why, 'error'); redirect('settings.php?s=email#email'); }
    $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: $CLIENT;
    if ($ea === 'email_test') {
        $err = email_test_connection($fresh);
        flash($err === '' ? 'Saved — connected and signed in to ' . $fresh['smtp_host'] . '.' : 'Saved, but the connection failed: ' . $err, $err === '' ? 'success' : 'error');
    } elseif ($ea === 'email_test_send') {
        $to = trim((string) ($_POST['test_to'] ?? '')) ?: (string) ($ME['email'] ?? '');
        $r = email_send_one($fresh, $to, 'Test email from ' . $CLIENT['name'], '<p style="font-family:Arial">It works — Revenect can send email from <b>' . htmlspecialchars((string) $fresh['email_from'], ENT_QUOTES, 'UTF-8') . '</b>.</p>');
        flash($r['ok'] ? 'Test email sent to ' . $to . '. Check the inbox (and the spam folder).' : 'Not sent: ' . $r['error'], $r['ok'] ? 'success' : 'error');
    } else {
        flash('Email settings saved.');
    }
    redirect('settings.php?s=email#email');
}

$smsHere = function_exists('client_modules') && in_array('sms', client_modules($CLIENT), true) && db_has_column('clients', 'sms_choice');
if ($smsHere) require_once __DIR__ . '/../includes/sms_forms.php';
if ($smsHere && $_SERVER['REQUEST_METHOD'] === 'POST' && (isset($_POST['gw_action']) || ($_POST['action'] ?? '') === 'sms_choose')) {
    verify_csrf();
    $r = sms_client_panel_handle($CLIENT, $_POST, is_client_admin());
    if ($r) flash($r[0], $r[1]);
    redirect('settings.php?s=sms#sms-gateway');
}

// A person's own name, picture and password now live on profile.php, open to every role.

/* One part of Settings per page, picked from the sub-menu under Settings in the sidebar.
   Every card is still drawn (their scripts expect each other); the others are hidden. */
$SECTIONS = settings_sections($CLIENT);
$SEC = (string) ($_GET['s'] ?? 'general');
if (!isset($SECTIONS[$SEC])) $SEC = 'general';
client_header('Settings · ' . $SECTIONS[$SEC], 'settings', $CLIENT);
page_head($SECTIONS[$SEC]);
echo '<style>.card[data-sec]:not([data-sec="' . e($SEC) . '"]){display:none!important}</style>';
/* An old link like settings.php#google lands on the part that holds it. */
echo "<script>(function(){var h=location.hash.slice(1),el=h&&document.getElementById(h);document.addEventListener('DOMContentLoaded',function(){el=h&&document.getElementById(h);if(el&&el.dataset.sec&&el.dataset.sec!==" . json_encode($SEC) . ")location.replace('settings.php?s='+el.dataset.sec+'#'+h);});})();</script>";
if ($err): ?><div class="alert error"><?= e($err) ?></div><?php endif; ?>

<div class="card" data-sec="general" id="account">
  <h2>Account</h2>
  <div class="grid2">
    <div class="field"><span class="lbl">Account Name</span><input type="text" value="<?= e((string) $CLIENT['name']) ?>" disabled></div>
    <div class="field"><span class="lbl">Login Email</span><input type="text" value="<?= e((string) $ME['email']) ?>" disabled></div>
    <div class="field"><span class="lbl">Credit Balance</span><input type="text" value="<?= number_format((int) $CLIENT['credits_balance']) ?> credits" disabled></div>
    <div class="field"><span class="lbl">WhatsApp Connection</span>
      <?php if (channel_is_personal($CLIENT)): ?>
        <input type="text" value="<?= $CLIENT['personal_status'] === 'connected'
            ? 'Your own number' . ($CLIENT['personal_msisdn'] ? ' (+' . e((string) $CLIENT['personal_msisdn']) . ')' : '')
            : 'Your own number — not linked yet' ?>" disabled>
      <?php else: ?>
        <input type="text" value="<?= client_ready($CLIENT) ? 'Connected' : 'Not connected — contact support' ?>" disabled>
      <?php endif; ?>
    </div>
  </div>
  <p class="text-muted" style="font-size:12.5px">Need more credits or a credential change? Contact <?= e(BRAND_PARENT) ?> — these are managed for you.</p>
</div>

<?php
$onPersonal  = channel_is_personal($CLIENT);
$hasCloud    = (bool) ($CLIENT['access_token_enc'] && $CLIENT['phone_number_id']);
$hasPersonal = pw_configured();
// The card always shows where messages currently go out from; the option they can't use yet
// is disabled with the reason on it, rather than hidden with no explanation.
?>
<div class="card" data-sec="whatsapp" id="channel">
  <h2>Sending Channel</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    Your account's usual number: what campaigns, automations, the Lead Qualifier and the Inbox use when nothing
    else chooses one. With several numbers (WhatsApp numbers, below), each of them can also pick its own.
  </p>
  <form method="post">
    <?= csrf_field() ?><input type="hidden" name="action" value="save_channel">
    <div class="field" style="max-width:420px"><span class="lbl">Send from</span>
      <select name="channel" id="ch-sel" onchange="chNote()">
        <option value="cloud"    <?= $onPersonal ? '' : 'selected' ?> <?= $hasCloud    ? '' : 'disabled' ?>>Business number (WhatsApp Cloud API)<?= $hasCloud ? '' : ' — not set up' ?></option>
        <option value="personal" <?= $onPersonal ? 'selected' : '' ?> <?= $hasPersonal ? '' : 'disabled' ?>>My own WhatsApp number<?= $hasPersonal ? '' : ' — not available' ?></option>
      </select>
    </div>
    <div id="ch-note-personal" style="display:<?= $onPersonal ? 'block' : 'none' ?>">
      <div class="alert error" style="font-size:12.5px">
        <strong>Read this before switching.</strong> Sending from your own number uses a WhatsApp Web
        session, which is against WhatsApp's Terms — the number can be banned, and the risk rises the
        faster it sends. That's why messages go out
        <strong><?= (int) ($CLIENT['slot_size'] ?: 15) ?> at a time</strong> with a
        <strong><?= round((int) ($CLIENT['slot_pause_sec'] ?: 180) / 60, 1) ?>-minute</strong> pause between
        batches, shared across every module. There are no approved templates and no 24-hour window
        here — you write your messages directly.
      </div>
    </div>
    <div id="ch-note-cloud" style="display:<?= $onPersonal ? 'none' : 'block' ?>">
      <div class="alert info" style="font-size:12.5px">
        The official channel: full speed, no ban risk, but the first message to a customer must use a
        Meta-<strong>approved template</strong> and free-form replies only work inside the 24-hour window.
      </div>
    </div>
    <?php if ($onPersonal ? $hasCloud : $hasPersonal): ?>
      <button type="submit" class="btn btn-primary">Save channel</button>
    <?php else: ?>
      <p class="text-muted" style="font-size:12.5px;margin:0">
        There is only one channel set up on your account. To add the other one, contact <?= e(BRAND_PARENT) ?>.
      </p>
    <?php endif; ?>
  </form>
</div>
<script>
function chNote(){
  var p = document.getElementById('ch-sel').value === 'personal';
  document.getElementById('ch-note-personal').style.display = p ? 'block' : 'none';
  document.getElementById('ch-note-cloud').style.display    = p ? 'none' : 'block';
}
</script>

<?php if (wa_lines_ready()):
  $nwAdmin = is_client_admin();
  $nwLines = wa_lines($CLIENT);
  $nwRows  = [];
  foreach (wa_numbers_for($cid) as $nr) $nwRows[(int) $nr['id']] = $nr;
  $nwRoom  = wa_numbers_room($CLIENT);
  $nwCanApi = client_may_edit_credentials($CLIENT) || is_impersonating();
  $nwLink  = (int) ($_GET['link'] ?? 0); ?>
<div class="card" data-sec="whatsapp" id="numbers">
  <h2>WhatsApp numbers</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    Every number your account sends from. Each one has its own conversations in the Inbox, and wherever you send — campaigns, automations, the Lead Qualifier, the CRM —
    you choose which number it goes from. On the Team page, decide who may use which number.
  </p>
  <div class="table-wrap"><table class="data">
    <thead><tr><th>Number</th><th>Type</th><th>Status</th><th></th></tr></thead>
    <tbody>
    <?php foreach ($nwLines as $k => $l): $nr = isset($l['id']) ? ($nwRows[$l['id']] ?? null) : null; ?>
      <tr data-line="<?= e($k) ?>">
        <td><strong><?= e($l['label']) ?></strong><?php if ($l['phone'] !== ''): ?> <span class="text-muted ltr" style="unicode-bidi:isolate"><?= e($l['phone']) ?></span><?php endif; ?>
          <?php if (!$nr): ?><span class="pill gray" style="margin-inline-start:6px">Main</span><?php endif; ?></td>
        <td><?= $l['kind'] === 'cloud' ? 'Business API' : 'Linked phone' ?></td>
        <td><span class="pill <?= $l['ready'] ? 'green' : 'red' ?>" id="nw-st-<?= e($k) ?>"><?= $l['ready'] ? 'Connected' : 'Not connected' ?></span></td>
        <td style="white-space:nowrap">
          <?php if ($l['kind'] === 'personal'):
            require_once __DIR__ . '/../includes/pw_history.php';
            $hj = pw_history_last($cid, $k); ?>
            <span class="text-muted" style="font-size:11.5px;display:block;margin-bottom:4px"><?php
              if (!$hj) echo $l['ready'] ? 'Past chats: waiting to start' : 'Past chats come in when it links';
              elseif (in_array($hj['status'], ['queued', 'running'], true)) echo 'Bringing in past chats… ' . (int) $hj['imported'] . ' so far';
              elseif ($hj['status'] === 'done') echo 'Past chats: ' . number_format((int) $hj['imported']) . ' messages brought in, ' . e(date('j M', strtotime((string) $hj['updated_at'])));
              else echo 'Past chats: ' . e((string) ($hj['error'] ?: 'not brought in')); ?></span>
            <?php if ($nwAdmin && $l['ready'] && (!$hj || !in_array($hj['status'], ['queued', 'running'], true))): ?>
              <form method="post" style="display:inline"><?= csrf_field() ?><input type="hidden" name="action" value="nw_history"><input type="hidden" name="line" value="<?= e($k) ?>">
                <button class="btn btn-ghost btn-sm" title="Bring in this phone's past chats again">Sync past chats</button></form>
            <?php endif; ?>
          <?php endif; ?>
          <?php if ($nr && $nwAdmin): ?>
            <?php if ($nr['kind'] === 'personal'): ?>
              <button type="button" class="btn btn-ghost btn-sm" onclick="nwLink(<?= (int) $nr['id'] ?>, <?= e(json_encode($l['label'])) ?>)"><?= $l['ready'] ? 'Re-link' : 'Link phone' ?></button>
            <?php endif; ?>
            <?php if ($nr['kind'] === 'cloud' && $nwCanApi): ?>
            <details style="display:inline-block;position:relative"><summary class="btn btn-ghost btn-sm">Meta details</summary>
              <form method="post" style="position:absolute;inset-inline-end:0;z-index:6;background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:12px;min-width:330px;text-align:start">
                <?= csrf_field() ?><input type="hidden" name="action" value="nw_meta"><input type="hidden" name="number" value="<?= (int) $nr['id'] ?>">
                <div class="field"><span class="lbl">Meta App ID</span><input name="app_id" inputmode="numeric" class="ltr" value="<?= e((string) ($nr['app_id'] ?? '')) ?>" placeholder="Same app as the main number"></div>
                <div class="field"><span class="lbl">WhatsApp Business Account ID</span><input name="waba_id" inputmode="numeric" class="ltr" value="<?= e((string) ($nr['waba_id'] ?? '')) ?>" placeholder="Same as the main number"></div>
                <div class="field"><span class="lbl">Access token</span><input type="password" name="access_token" autocomplete="new-password" class="ltr" placeholder="<?= $nr['access_token_enc'] ? 'Saved — leave empty to keep' : 'Uses the main token' ?>"></div>
                <div class="field"><span class="lbl">App secret</span><input type="password" name="app_secret" autocomplete="new-password" class="ltr" placeholder="<?= $nr['app_secret_enc'] ? 'Saved — leave empty to keep' : 'Uses the main app secret' ?>"></div>
                <button class="btn btn-primary btn-sm">Save</button></form></details>
            <form method="post" style="display:inline"><?= csrf_field() ?><input type="hidden" name="action" value="nw_hook"><input type="hidden" name="number" value="<?= (int) $nr['id'] ?>">
              <button class="btn btn-ghost btn-sm" title="Connect this number to its Meta app again and see whether replies are reaching Revenect">Check replies</button></form>
            <?php $wh = wa_webhook_health((string) $nr['phone_number_id']);
              $whOk = $wh['ok_at'] ? strtotime((string) $wh['ok_at']) : 0; $whBad = $wh['bad_at'] ? strtotime((string) $wh['bad_at']) : 0; ?>
            <span style="font-size:11.5px;display:block;margin-top:4px;color:<?= $whBad && $whBad >= $whOk ? 'var(--danger)' : 'var(--muted, #888)' ?>"><?php
              if ($whBad && $whBad >= $whOk) echo 'Replies refused: wrong app secret';
              elseif ($whOk) echo 'Last from Meta: ' . e(date('j M H:i', $whOk));
              else echo 'Nothing received from Meta yet'; ?></span>
            <?php endif; ?>
            <details style="display:inline-block;position:relative"><summary class="btn btn-ghost btn-sm">Rename</summary>
              <form method="post" style="position:absolute;inset-inline-end:0;z-index:5;background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:10px;display:flex;gap:6px;min-width:260px">
                <?= csrf_field() ?><input type="hidden" name="action" value="nw_rename"><input type="hidden" name="number" value="<?= (int) $nr['id'] ?>">
                <input name="label" maxlength="60" value="<?= e((string) $nr['label']) ?>" placeholder="Sales, Support, Branch 2…"><button class="btn btn-primary btn-sm">Save</button></form></details>
            <form method="post" style="display:inline" onsubmit="return confirm('Remove <?= e(addslashes($l['label'])) ?>? Nothing more will be sent or received on it. Its conversations stay in the Inbox.')">
              <?= csrf_field() ?><input type="hidden" name="action" value="nw_remove"><input type="hidden" name="number" value="<?= (int) $nr['id'] ?>">
              <button class="btn-link" style="color:var(--danger)">Remove</button></form>
          <?php elseif (!$nr): ?>
            <span class="text-muted" style="font-size:12px"><?= $l['kind'] === 'cloud' ? 'Set under WhatsApp API Credentials' : 'Linked under My WhatsApp Number' ?></span>
          <?php endif; ?>
        </td>
      </tr>
    <?php endforeach; ?>
    <?php if (!$nwLines): ?><tr><td colspan="4" class="text-muted">No WhatsApp number yet.</td></tr><?php endif; ?>
    </tbody></table></div>

  <?php if ($nwAdmin): ?>
    <?php if ($nwRoom > 0): ?>
      <p class="text-muted" style="font-size:12.5px">You can add <?= $nwRoom ?> more number<?= $nwRoom === 1 ? '' : 's' ?>.</p>
      <div class="grid2">
        <?php if ($nwCanApi): ?>
        <details class="int-add"><summary class="btn btn-primary btn-sm">+ Add a Business API number</summary>
          <form method="post" class="mt10"><?= csrf_field() ?><input type="hidden" name="action" value="nw_add_cloud">
            <div class="field"><span class="lbl">Name</span><input name="label" maxlength="60" placeholder="Sales, Support, Branch 2…"></div>
            <div class="field"><span class="lbl">Phone Number ID</span><input name="phone_number_id" required inputmode="numeric" class="ltr" placeholder="WhatsApp Manager → Phone numbers"></div>
            <div class="field"><span class="lbl">WhatsApp Business Account ID <span class="text-muted">(if it is in another account than your main number)</span></span><input name="waba_id" inputmode="numeric" class="ltr"></div>
            <div class="field"><span class="lbl">Meta App ID <span class="text-muted">(only if this number is in a different Meta app)</span></span><input name="app_id" inputmode="numeric" class="ltr" placeholder="<?= e((string) ($CLIENT['app_id'] ?? '') ?: 'Same app as the main number') ?>"></div>
            <div class="field"><span class="lbl">Access token <span class="text-muted">(only if your main token cannot reach this number)</span></span><input type="password" name="access_token" autocomplete="new-password" class="ltr"></div>
            <div class="field"><span class="lbl">App secret <span class="text-muted">(only for a different Meta app)</span></span><input type="password" name="app_secret" autocomplete="new-password" class="ltr"></div>
            <p class="text-muted" style="font-size:12px">We check the number with Meta before saving. In the same Meta app, the WhatsApp webhook stays as it is — every number of the app arrives at it.
              In a <strong>different</strong> app, give its App ID, access token and app secret, and set that app's WhatsApp webhook to <span class="ltr" style="unicode-bidi:isolate"><?= e(app_base_url()) ?>/webhook.php</span> with the same verify token, subscribed to "messages".</p>
            <button class="btn btn-primary btn-sm">Add number</button></form></details>
        <?php endif; ?>
        <?php if (pw_configured()): ?>
        <details class="int-add"><summary class="btn btn-primary btn-sm">+ Link another phone</summary>
          <form method="post" class="mt10"><?= csrf_field() ?><input type="hidden" name="action" value="nw_add_phone">
            <div class="field"><span class="lbl">Name</span><input name="label" maxlength="60" placeholder="Sales phone, Branch 2…"></div>
            <div class="alert error" style="font-size:12px">A linked phone uses a WhatsApp Web session, which is against WhatsApp's Terms: the number can be banned, more so when it sends fast. Messages go out in small paced batches.</div>
            <button class="btn btn-primary btn-sm">Add and link</button></form></details>
        <?php endif; ?>
      </div>
    <?php else: ?>
      <p class="text-muted" style="font-size:12.5px;margin-bottom:0">To add more numbers, ask <?= e(BRAND_PARENT) ?> to raise your account's limit.</p>
    <?php endif; ?>
  <?php endif; ?>

  <!-- linking a phone -->
  <div id="nw-modal" class="modal-back" role="dialog" aria-modal="true" aria-labelledby="nw-title">
    <div class="modal" style="max-width:560px">
      <h2 id="nw-title" style="margin-top:0">Link a phone</h2>
      <div id="nw-msg" class="text-muted" style="font-size:13px">Preparing…</div>
      <div id="nw-linking" style="display:none;gap:18px;flex-wrap:wrap;align-items:flex-start;margin-top:10px">
        <img id="nw-qr" alt="WhatsApp QR code" style="width:220px;height:220px;border:1px solid var(--line);border-radius:10px;background:#fff">
        <div style="flex:1;min-width:200px">
          <ol style="padding-inline-start:18px;line-height:1.9;font-size:13px;margin:0">
            <li>Open <strong>WhatsApp</strong> on that phone</li><li><strong>Settings</strong> → <strong>Linked devices</strong></li><li><strong>Link a device</strong> and scan</li></ol>
          <button type="button" class="btn-link mt10" onclick="document.getElementById('nw-pair').hidden=false">Link with the phone number instead</button>
          <div id="nw-pair" hidden style="margin-top:8px"><div style="display:flex;gap:6px"><input id="nw-msisdn" placeholder="201012345678" class="ltr"><button type="button" class="btn btn-ghost btn-sm" onclick="nwPair()">Get code</button></div>
            <div id="nw-code" style="font-size:24px;letter-spacing:.2em;font-weight:700;margin-top:6px"></div></div>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;margin-top:14px"><button type="button" class="btn btn-ghost" onclick="nwClose()">Close</button></div>
    </div>
  </div>
</div>
<script>
(function(){
  const CS = <?= json_encode(csrf_token()) ?>; let id = 0, tq = null, ts = null;
  const el = i => document.getElementById(i);
  async function post(action, extra){ const fd = new FormData(); fd.append('csrf_token', CS); fd.append('action', action); fd.append('number', id);
    for (const k in (extra||{})) fd.append(k, extra[k]); const r = await fetch('settings.php', {method:'POST', body:fd}); return r.json(); }
  function stop(){ clearInterval(tq); clearInterval(ts); tq = ts = null; }
  window.nwClose = function(){ stop(); el('nw-modal').classList.remove('open'); if (id) location.reload(); };
  window.nwLink = async function(n, label){
    id = n; el('nw-title').textContent = 'Link ' + label; el('nw-msg').textContent = 'Preparing…'; el('nw-linking').style.display = 'none'; el('nw-modal').classList.add('open');
    const d = await post('nw_connect');
    if (!d.ok) { el('nw-msg').textContent = d.error || 'Could not start.'; return; }
    el('nw-msg').textContent = 'Scan this code with the phone you are linking.'; if (d.qr) el('nw-qr').src = d.qr; el('nw-linking').style.display = 'flex';
    tq = setInterval(async () => { const q = await post('nw_qr'); if (q.ok && q.qr) el('nw-qr').src = q.qr; }, 20000);
    ts = setInterval(async () => { const s = await post('nw_status'); if (s.ok && s.state === 'connected') { stop(); el('nw-linking').style.display = 'none'; el('nw-msg').textContent = 'Linked' + (s.msisdn ? ' — +' + s.msisdn : '') + '. You can close this.'; } }, 3000);
  };
  window.nwPair = async function(){ const d = await post('nw_pair', {msisdn: el('nw-msisdn').value}); el('nw-code').textContent = d.ok ? d.code : (d.error || 'Could not get a code.'); };
  <?php if ($nwLink && isset($nwRows[$nwLink]) && $nwRows[$nwLink]['kind'] === 'personal'): ?>
  window.addEventListener('load', () => nwLink(<?= $nwLink ?>, <?= json_encode(wa_line_label($CLIENT, 'n' . $nwLink, false)) ?>));
  <?php endif; ?>
})();
</script>
<?php endif; ?>

<?php if (channel_is_personal($CLIENT)): $pwState = (string) $CLIENT['personal_status']; ?>
<div class="card" data-sec="whatsapp" id="mynumber">
  <h2>My WhatsApp Number</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    Link your own WhatsApp so campaigns, automations and the Inbox send from your number.
    Messages are sent in small batches with a pause between them to keep your number safe.
  </p>

  <!-- connected -->
  <div id="pw-connected" style="display:<?= $pwState === 'connected' ? 'block' : 'none' ?>">
    <div class="alert success" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <strong>Connected</strong>
      <span id="pw-number" class="text-muted"><?= $CLIENT['personal_msisdn'] ? '+' . e((string) $CLIENT['personal_msisdn']) : '' ?></span>
      <button type="button" class="btn btn-ghost btn-sm" style="margin-inline-start:auto" onclick="pwLogout()">Disconnect</button>
    </div>
    <div style="margin-top:10px;font-size:12.5px" class="text-muted">
      Not seeing customer replies come in? <button type="button" class="btn-link" onclick="pwResync()">Resync connection</button>
      <span id="pw-resync-msg"></span>
    </div>
  </div>

  <!-- not connected -->
  <div id="pw-idle" style="display:<?= $pwState === 'connected' ? 'none' : 'block' ?>">
    <button type="button" class="btn btn-primary" id="pw-start" onclick="pwConnect()">Connect my WhatsApp</button>
    <span id="pw-msg" class="text-muted" style="margin-inline-start:10px;font-size:12.5px"></span>
  </div>

  <!-- linking -->
  <div id="pw-linking" style="display:none;margin-top:14px">
    <div style="display:flex;gap:22px;flex-wrap:wrap;align-items:flex-start">
      <div style="text-align:center">
        <img id="pw-qr" alt="WhatsApp QR code" style="width:230px;height:230px;border:1px solid var(--line);border-radius:10px;background:#fff">
        <div class="text-muted" style="font-size:11.5px;margin-top:6px">The code refreshes automatically</div>
      </div>
      <div style="flex:1;min-width:230px">
        <ol style="padding-inline-start:18px;line-height:1.9;font-size:13.5px;margin:0">
          <li>Open <strong>WhatsApp</strong> on your phone</li>
          <li>Tap <strong>Settings</strong> → <strong>Linked devices</strong></li>
          <li>Tap <strong>Link a device</strong> and scan this code</li>
        </ol>
        <div style="margin-top:14px">
          <button type="button" class="btn-link" onclick="pwTogglePair()">Can't scan? Link with your phone number instead</button>
        </div>
        <div id="pw-pair" style="display:none;margin-top:10px">
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input type="text" id="pw-msisdn" placeholder="201012345678" style="flex:1;min-width:170px">
            <button type="button" class="btn btn-ghost btn-sm" onclick="pwPair()">Get code</button>
          </div>
          <div id="pw-code" style="display:none;margin-top:10px">
            <div class="text-muted" style="font-size:12px">On your phone: Linked devices → Link with phone number, then enter:</div>
            <div style="font-size:26px;letter-spacing:.22em;font-weight:700;margin-top:4px" id="pw-code-val"></div>
          </div>
        </div>
        <div style="margin-top:14px"><button type="button" class="btn btn-ghost btn-sm" onclick="pwCancel()">Cancel</button></div>
      </div>
    </div>
  </div>
</div>

<script>
const PW_CSRF = <?= json_encode(csrf_token()) ?>;
let pwQrTimer = null, pwStatusTimer = null;
const pwEl = id => document.getElementById(id);

async function pwPost(action, extra) {
  const fd = new FormData();
  fd.append('csrf_token', PW_CSRF); fd.append('action', action);
  for (const k in (extra || {})) fd.append(k, extra[k]);
  const r = await fetch('settings.php', { method: 'POST', body: fd });
  return r.json();
}
function pwShow(which) {
  pwEl('pw-idle').style.display      = which === 'idle'      ? 'block' : 'none';
  pwEl('pw-linking').style.display   = which === 'linking'   ? 'block' : 'none';
  pwEl('pw-connected').style.display = which === 'connected' ? 'block' : 'none';
}
function pwStop() { clearInterval(pwQrTimer); clearInterval(pwStatusTimer); pwQrTimer = pwStatusTimer = null; }

async function pwConnect() {
  const b = pwEl('pw-start'); b.disabled = true; pwEl('pw-msg').textContent = 'Preparing…';
  const d = await pwPost('pw_connect');
  b.disabled = false; pwEl('pw-msg').textContent = '';
  if (!d.ok) { pwEl('pw-msg').textContent = d.error || 'Could not start.'; return; }
  if (d.qr) pwEl('pw-qr').src = d.qr;
  pwShow('linking');
  // A stale QR silently stops working, so refresh it and watch for the link to complete.
  pwQrTimer     = setInterval(pwRefreshQr, 20000);
  pwStatusTimer = setInterval(pwPollStatus, 3000);
}
async function pwRefreshQr() {
  const d = await pwPost('pw_qr');
  if (d.ok && d.qr) pwEl('pw-qr').src = d.qr;
}
async function pwPollStatus() {
  const d = await pwPost('pw_status');
  if (d.ok && d.state === 'connected') {
    pwStop();
    pwEl('pw-number').textContent = d.msisdn ? '+' + d.msisdn : '';
    pwShow('connected');
  }
}
function pwTogglePair() { const p = pwEl('pw-pair'); p.style.display = p.style.display === 'none' ? 'block' : 'none'; }
async function pwPair() {
  const d = await pwPost('pw_pair', { msisdn: pwEl('pw-msisdn').value });
  if (!d.ok) { alert(d.error || 'Could not get a code.'); return; }
  pwEl('pw-code-val').textContent = d.code;
  pwEl('pw-code').style.display = 'block';
}
function pwCancel() { pwStop(); pwShow('idle'); }
async function pwLogout() {
  if (!confirm('Disconnect your WhatsApp number? Sending will stop until you link it again.')) return;
  await pwPost('pw_logout');
  pwShow('idle');
}
async function pwResync() {
  const m = pwEl('pw-resync-msg'); m.textContent = ' Resyncing…';
  const d = await pwPost('pw_resync');
  m.textContent = d.ok ? ' Done — replies should arrive now.' : ' Could not resync: ' + (d.error || 'unknown error');
}
</script>
<?php endif; ?>

<?php /* ── WhatsApp API credentials ──────────────────────────────────────────────
   The client's own Meta app details. This used to be admin-only, which meant every
   onboarding and every expired token needed the operator in the loop. Secrets go in
   encrypted and are never rendered back — an empty box means "leave it alone". */
$isPersonal = channel_is_personal($CLIENT); ?>

<?php if (!client_may_edit_credentials($CLIENT)): ?>
  <div class="card" data-sec="whatsapp" id="credentials">
    <h2>WhatsApp Number</h2>
    <p class="text-muted" style="font-size:12.5px;margin:-6px 0 0">
      Your messages go out on <?= e(BRAND_PARENT) ?>'s WhatsApp account, so there is nothing to
      set up here and no Meta bill of your own. To move onto your own number instead, contact
      <?= e(BRAND_PARENT) ?> — it changes how your sending is billed.
    </p>
  </div>
<?php else: ?>
  <div class="card" data-sec="whatsapp" id="credentials" style="<?= $isPersonal ? 'opacity:.6' : '' ?>">
    <h2>WhatsApp API Credentials</h2>
    <?php if ($isPersonal): ?>
      <div class="alert info" style="font-size:12.5px">Not used while you are sending from your
        own number — kept in case you switch back to the WhatsApp Business API.</div>
    <?php endif; ?>
    <p class="text-muted" style="font-size:12.5px;margin:-6px 0 16px">
      From your Meta app at <span class="mono">developers.facebook.com</span>. The token and the
      secret are encrypted before they are stored and are never shown again.
    </p>

    <form method="post">
      <?= csrf_field() ?><input type="hidden" name="action" value="save_credentials">
      <div class="grid2">
        <div class="field"><span class="lbl">App ID</span>
          <input type="text" name="app_id" value="<?= e((string) $CLIENT['app_id']) ?>"></div>
        <div class="field"><span class="lbl">Phone Number ID</span>
          <input type="text" name="phone_number_id" value="<?= e((string) $CLIENT['phone_number_id']) ?>"></div>
        <div class="field"><span class="lbl">WhatsApp Business Account ID</span>
          <input type="text" name="waba_id" value="<?= e((string) $CLIENT['waba_id']) ?>"></div>
        <div class="field"><span class="lbl">Access Token
          <?= $CLIENT['access_token_enc'] ? '<span class="pill green" style="margin-inline-start:6px">••• set</span>' : '' ?></span>
          <input type="password" name="access_token" autocomplete="new-password"
                 placeholder="<?= $CLIENT['access_token_enc'] ? 'Leave blank to keep the current one' : 'Permanent / system-user token' ?>"></div>
        <div class="field"><span class="lbl">App Secret
          <?= $CLIENT['app_secret_enc'] ? '<span class="pill green" style="margin-inline-start:6px">••• set</span>'
                                        : '<span class="pill red" style="margin-inline-start:6px">not set</span>' ?></span>
          <input type="password" name="app_secret" autocomplete="new-password"
                 placeholder="<?= $CLIENT['app_secret_enc'] ? 'Leave blank to keep the current one' : 'Meta app → Settings → Basic' ?>"></div>
      </div>

      <?php /* Every client has their own Meta app, so each callback is signed with THAT app's
               secret — there is no platform-wide value that could verify them all. */ ?>
      <div class="note mt10" style="font-size:13px">
        <?php if (!$CLIENT['app_secret_enc']): ?>
          <strong>Your WhatsApp callbacks are not being verified.</strong>
          Without your App Secret, anyone who finds your webhook URL can forge delivery reports,
          create contacts and set your automations running — which spends your credits. Paste the
          App Secret from your Meta app (Settings → Basic) above.
        <?php else: ?>
          <label class="row" style="gap:8px;align-items:center">
            <input type="checkbox" name="require_signed_webhook" value="1" <?= $CLIENT['require_signed_webhook'] ? 'checked' : '' ?>>
            <span>Reject callbacks that aren't correctly signed by your Meta app.
              <span class="text-muted">Leave this off and unsigned requests are still accepted.</span></span>
          </label>
        <?php endif; ?>
      </div>

      <div class="row-between mt10">
        <button type="button" class="btn btn-ghost" id="btn-test-wa">Test connection</button>
        <button type="submit" class="btn btn-primary">Save credentials</button>
      </div>
      <div id="wa-test-result" class="mt10"></div>
    </form>
  </div>

  <script>
  /* Its own token rather than the CSRF const further down the page: this block is parsed
     before that one, and depending on declaration order across script tags is the kind of
     thing that breaks silently the day someone moves a card. */
  const WA_CSRF = <?= json_encode(csrf_token()) ?>;
  document.getElementById('btn-test-wa').addEventListener('click', async function () {
    const box = document.getElementById('wa-test-result');
    this.disabled = true; this.textContent = 'Testing…'; box.innerHTML = '';
    try {
      const fd = new FormData();
      fd.append('action', 'test_connection');
      fd.append('csrf_token', WA_CSRF);
      const d = await (await fetch('', { method: 'POST', body: fd })).json();
      box.innerHTML = d.ok
        ? '<div class="alert success">Connected — ' + d.count + ' template(s), ' + d.approved + ' approved.</div>'
        : '<div class="alert error">Could not connect: ' + (d.error || 'unknown error') + '</div>';
    } catch (e) { box.innerHTML = '<div class="alert error">Network error.</div>'; }
    this.disabled = false; this.textContent = 'Test connection';
  });
  </script>
<?php endif; ?>

<?php if (function_exists('can_use') && can_use('crm') && is_client_admin()): ?>
<div class="card" data-sec="crm" id="crm-settings">
  <h2>Sales team &amp; CRM</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 12px">Manager settings — salespeople cannot see or change these.</p>
  <div class="settings-links">
    <a href="team.php"><strong>Team</strong><span>Who is on the team, their role, and which number each person sends from — their own phone, the company phone or the Business API.</span></a>
    <?php if (can_crm('messages')): ?>
    <a href="crm_messages.php"><strong>Automatic messages</strong><span>Templates sent by stage, follow-up sequences (e.g. after 3 "No answer" calls), and visit confirmations — always from the Business API number.</span></a>
    <?php endif; ?>
    <?php if (can_crm('rules')): ?>
    <a href="crm_rules.php"><strong>Assignment rules &amp; timers</strong><span>Who gets which leads, response-time alerts, taking leads back, reminders and WhatsApp alerts to salespeople.</span></a>
    <?php endif; ?>
    <?php if (can_crm('setup')): ?>
    <a href="crm_setup.php"><strong>Projects &amp; lists</strong><span>Projects and their addresses, unit types, lost reasons.</span></a>
    <?php endif; ?>
    <?php if (can_crm('forms')): ?>
    <a href="meta_leads.php"><strong>Lead forms</strong><span>Facebook &amp; Instagram lead forms, and sending results back to Meta.</span></a>
    <?php endif; ?>
  </div>
</div>
<?php endif; ?>

<div class="card" data-sec="ai" id="ai">
  <h2>AI Engine (for AI-powered automations)</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 16px">
    Used by AI branch / AI score steps in your automations. You bring your own API key — AI usage is billed by your provider, not by credits.
  </p>
  <form method="post" style="max-width:520px">
    <?= csrf_field() ?>
    <input type="hidden" name="action" value="save_ai">
    <div class="grid2">
      <div class="field">
        <span class="lbl">Provider</span>
        <select name="ai_provider">
          <option value="" <?= ($CLIENT['ai_provider'] ?? '') === '' ? 'selected' : '' ?>>— none —</option>
          <option value="claude" <?= ($CLIENT['ai_provider'] ?? '') === 'claude' ? 'selected' : '' ?>>Claude (Anthropic)</option>
          <option value="openai" <?= ($CLIENT['ai_provider'] ?? '') === 'openai' ? 'selected' : '' ?>>OpenAI</option>
        </select>
      </div>
      <div class="field">
        <span class="lbl">Model <span class="text-muted">(optional)</span></span>
        <input type="text" name="ai_model" value="<?= e((string) ($CLIENT['ai_model'] ?? '')) ?>" placeholder="e.g. claude-haiku-4-5 or gpt-4o-mini">
        <div class="hint">Leave blank for the default. A cheaper model (Claude Haiku / gpt-4o-mini) lowers per-lead cost.</div>
      </div>
    </div>
    <div class="field">
      <span class="lbl">API Key <?= $CLIENT['ai_api_key_enc'] ? '<span class="pill green" style="margin-inline-start:6px">••• set</span>' : '' ?></span>
      <input type="password" name="ai_api_key" autocomplete="new-password" placeholder="<?= $CLIENT['ai_api_key_enc'] ? 'Leave blank to keep current key' : 'Paste your provider API key' ?>">
      <div class="hint">Stored encrypted. Never shown again after saving.</div>
    </div>
    <div class="row-between mt10">
      <button type="button" class="btn btn-ghost" id="btn-test-ai">Test AI key</button>
      <button type="submit" class="btn btn-primary">Save AI Settings</button>
    </div>
    <div id="ai-test-result" class="mt10"></div>
  </form>
</div>

<div class="card" data-sec="general" id="notif-card" style="display:none">
  <h2>Notifications</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    Get an alert on this device when a customer replies, so you can jump into the Inbox and take over.
  </p>
  <div id="notif-body"></div>
</div>

<?php if ($smsHere && is_client_admin()): ?>
<div class="card" data-sec="sms" id="sms-gateway">
  <h2>SMS gateway</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    Where your SMS go out from — campaigns, the API, the CRM and automations all use it. Credits are charged per SMS part as shown on the <a href="sms.php?tab=settings">SMS</a> page.
  </p>
  <?= sms_client_panel(db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: $CLIENT, 'settings.php') ?>
</div>
<?php endif; ?>

<?php $gClient = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: $CLIENT; ?>
<?php if (email_ready()): $ec = email_cfg($CLIENT); ?>
<div class="card" data-sec="email" id="email">
  <h2>Email sending</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 12px">Email campaigns go out from your own mailbox or email service, so people see your address and replies come to you.</p>
  <form method="post" autocomplete="off" id="smtp-form"><?= csrf_field() ?>
    <div class="field"><span class="lbl">Your email provider</span>
      <div class="tb-seg" id="smtp-presets">
        <?php foreach (email_presets() as $k => [$label, $h, $port, $sec, $tip]): ?>
          <button type="button" class="btn btn-ghost btn-sm" data-host="<?= e($h) ?>" data-port="<?= $port ?>" data-sec="<?= $sec ?>" data-tip="<?= e($tip) ?>"><?= e($label) ?></button>
        <?php endforeach; ?>
      </div>
      <div class="text-muted" id="smtp-tip" style="font-size:12px;margin-top:6px"></div></div>
    <div class="grid2">
      <div class="field"><span class="lbl">SMTP server</span><input name="smtp_host" id="smtp-host" value="<?= e($ec['host']) ?>" placeholder="smtp.gmail.com" class="ltr"></div>
      <div class="grid2" style="gap:8px">
        <div class="field"><span class="lbl">Port</span><select name="smtp_port" id="smtp-port"><?php foreach (EMAIL_PORTS as $p): ?><option value="<?= $p ?>" <?= $ec['port'] === $p ? 'selected' : '' ?>><?= $p ?></option><?php endforeach; ?></select></div>
        <div class="field"><span class="lbl">Security</span><select name="smtp_secure" id="smtp-sec"><?php foreach (['tls' => 'STARTTLS', 'ssl' => 'SSL', 'none' => 'None'] as $k => $l): ?><option value="<?= $k ?>" <?= $ec['secure'] === $k ? 'selected' : '' ?>><?= $l ?></option><?php endforeach; ?></select></div>
      </div>
      <div class="field"><span class="lbl">Username</span><input name="smtp_user" value="<?= e($ec['user']) ?>" placeholder="you@yourdomain.com" class="ltr"></div>
      <div class="field"><span class="lbl">Password / app password <?= $ec['pass'] !== '' ? '<span class="pill green">••• saved</span>' : '' ?></span><input type="password" name="smtp_pass" autocomplete="new-password" placeholder="<?= $ec['pass'] !== '' ? 'Leave empty to keep it' : '' ?>"></div>
      <div class="field"><span class="lbl">From address</span><input name="email_from" value="<?= e($ec['from']) ?>" placeholder="offers@yourdomain.com" class="ltr"></div>
      <div class="field"><span class="lbl">From name</span><input name="email_from_name" value="<?= e($ec['from_name']) ?>" placeholder="<?= e((string) $CLIENT['name']) ?>"></div>
      <div class="field"><span class="lbl">Replies go to <span class="text-muted">(optional)</span></span><input name="email_reply_to" value="<?= e($ec['reply_to']) ?>" class="ltr"></div>
      <div class="field"><span class="lbl">Most emails a day <span class="text-muted">(empty = no limit)</span></span><input type="number" min="0" name="email_daily_cap" value="<?= $ec['cap'] ?: '' ?>" placeholder="e.g. 500 for Gmail"></div>
    </div>
    <div class="field"><span class="lbl">Your postal address <span class="text-muted">(shown at the bottom of every email — required by anti-spam laws)</span></span>
      <textarea name="email_address" rows="2"><?= e($ec['address']) ?></textarea></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <button class="btn btn-primary btn-sm" name="action" value="email_save">Save</button>
      <button class="btn btn-ghost btn-sm" name="action" value="email_test">Save &amp; test connection</button>
      <span class="text-muted" style="font-size:12px">or</span>
      <input name="test_to" placeholder="<?= e((string) ($ME['email'] ?? 'you@example.com')) ?>" style="max-width:220px" class="ltr" aria-label="Send a test email to">
      <button class="btn btn-ghost btn-sm" name="action" value="email_test_send">Send a test email</button>
    </div>
  </form>
  <p class="text-muted" style="font-size:12px;margin:10px 0 0">For good delivery, add SPF and DKIM for your domain at your email provider. Unsubscribes and bounced addresses are kept off later campaigns automatically.</p>
</div>
<script>
document.querySelectorAll('#smtp-presets [data-host]').forEach(b => b.addEventListener('click', () => {
  if (b.dataset.host) document.getElementById('smtp-host').value = b.dataset.host;
  document.getElementById('smtp-port').value = b.dataset.port; document.getElementById('smtp-sec').value = b.dataset.sec;
  document.getElementById('smtp-tip').textContent = b.dataset.tip;
  document.querySelectorAll('#smtp-presets [data-host]').forEach(x => x.classList.toggle('btn-primary', x === b));
}));
</script>
<?php endif; ?>

<?php require_once __DIR__ . '/../includes/wa_clicks.php'; if (waclick_ready() && $SEC === 'tracking'):
  $trBase = rtrim((string) config('base_url', '') ?: app_base_url(), '/');
  $trTag = '<script src="' . $trBase . '/wa_track.php?k=' . waclick_key((int) $CLIENT['id']) . '" async></script>';
  $trStats = waclick_stats((int) $CLIENT['id']); ?>
<div class="card" data-sec="tracking" id="tracking">
  <h2>WhatsApp link tracking (UTM)</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 12px">Know which ad, campaign and page each WhatsApp message came from. Put this one line on your landing pages (before <code>&lt;/body&gt;</code>, or in Google Tag Manager as a Custom HTML tag):</p>
  <div class="int-copy"><code id="tr-tag" style="white-space:pre-wrap;overflow-wrap:anywhere"><?= e($trTag) ?></code><button type="button" class="btn btn-primary btn-sm" data-copy="tr-tag" onclick="navigator.clipboard&&navigator.clipboard.writeText(document.getElementById('tr-tag').textContent);this.textContent='Copied'">Copy</button></div>
  <ol style="font-size:13px;line-height:1.7;margin:12px 0;padding-inline-start:20px">
    <li>Your ads link to the landing page with UTMs, e.g. <code class="ltr">…/porto-golf?utm_source=facebook&amp;utm_campaign=Dec-Offer&amp;utm_term=Cairo-25-45&amp;utm_content=Video-A</code> (Meta: use URL parameters <code>{{campaign.name}}</code>, <code>{{adset.name}}</code>, <code>{{ad.name}}</code>).</li>
    <li>The page's WhatsApp buttons stay as they are (<code>wa.me/…</code> links, or an automation's link with its <b>#code</b>). The script remembers the visit's UTMs and, when someone taps a WhatsApp button, adds a short ref to their message — <code>(ref K7M2Q9X)</code>.</li>
    <li>When the message arrives, the person gets the click's <b>Campaign</b> (utm_campaign), <b>Ad set</b> (utm_term), <b>Ad name</b> (utm_content) and source, and every UTM in their saved details — with <b>landing_page</b> (the page the ad led to), <b>click_page</b> (the page they tapped WhatsApp on) and <b>referrer</b> (the site they came from). Automations see them as <code>{{utm_source}}</code>, <code>{{utm_campaign}}</code> …; the sheet step and the exports can write them.</li>
  </ol>
  <p class="text-muted" style="font-size:12px">Works alone on any WhatsApp button, and together with an automation's link trigger (the #code starts the automation, the ref brings the UTMs). Only your own WhatsApp numbers can be opened through it.</p>
  <h3 style="margin:16px 0 6px">Last 30 days</h3>
  <?php if ($trStats): ?>
  <div class="table-wrap"><table class="data"><thead><tr><th>Source</th><th>Campaign</th><th class="num">Clicks</th><th class="num">Messages</th><th class="num">Sent a message</th></tr></thead><tbody>
    <?php foreach ($trStats as $t): ?><tr><td><?= e((string) $t['src']) ?></td><td><?= e((string) $t['camp']) ?></td><td class="num"><?= number_format((int) $t['clicks']) ?></td><td class="num"><?= number_format((int) $t['msgs']) ?></td><td class="num"><?= (int) $t['clicks'] ? round(100 * (int) $t['msgs'] / (int) $t['clicks']) : 0 ?>%</td></tr><?php endforeach; ?>
  </tbody></table></div>
  <?php else: ?><div class="text-muted" style="font-size:13px">No clicks yet — add the line to a page and tap its WhatsApp button to try it.</div><?php endif; ?>
</div>
<?php elseif (!waclick_ready() && $SEC === 'tracking'): ?>
<div class="card" data-sec="tracking"><div class="alert error">Run migration 085 first (the deploy command does it).</div></div>
<?php endif; ?>

<div class="card" data-sec="google" id="google">
  <h2>Google Sheets</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    Connect your Google account once, then any automation can read leads from a sheet and write
    results back to one. You pick which spreadsheet — nothing else in your Drive is reachable.
  </p>

  <?php if (!google_configured()): ?>
    <div class="alert info" style="font-size:12.5px">
      Google isn't set up on this platform yet. Contact <?= e(BRAND_PARENT) ?> to enable it.
    </div>
  <?php elseif (google_connected($gClient)): ?>
    <div class="alert success" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <strong>Connected</strong>
      <span class="text-muted"><?= e((string) ($gClient['google_email'] ?: '')) ?></span>
      <form method="post" style="margin-inline-start:auto" onsubmit="return confirm('Disconnect Google? Automations that read or write sheets will stop until you reconnect.')">
        <?= csrf_field() ?><input type="hidden" name="action" value="google_disconnect">
        <button class="btn btn-ghost btn-sm">Disconnect</button>
      </form>
    </div>
    <p class="text-muted" style="font-size:12.5px;margin:10px 0 0">
      Choose the spreadsheet inside each automation — that way different automations can use
      different sheets.
    </p>
  <?php else: ?>
    <form method="post">
      <?= csrf_field() ?><input type="hidden" name="action" value="google_connect">
      <button class="btn btn-primary" style="display:inline-flex;align-items:center;gap:9px">
        <svg width="17" height="17" viewBox="0 0 18 18" aria-hidden="true"><path fill="#fff" d="M17.6 9.2c0-.6-.05-1.2-.16-1.8H9v3.4h4.8a4.1 4.1 0 01-1.8 2.7v2.2h2.9c1.7-1.6 2.7-3.9 2.7-6.5z" opacity=".95"/><path fill="#fff" d="M9 18c2.4 0 4.5-.8 6-2.2l-2.9-2.2c-.8.5-1.8.9-3.1.9-2.4 0-4.4-1.6-5.1-3.8H.9v2.3A9 9 0 009 18z" opacity=".8"/><path fill="#fff" d="M3.9 10.7a5.4 5.4 0 010-3.4V5H.9a9 9 0 000 8l3-2.3z" opacity=".65"/><path fill="#fff" d="M9 3.6c1.3 0 2.5.5 3.4 1.3l2.6-2.6A9 9 0 00.9 5l3 2.3C4.6 5.2 6.6 3.6 9 3.6z" opacity=".9"/></svg>
        Connect your Google account
      </button>
    </form>
    <p class="text-muted" style="font-size:12px;margin:10px 0 0">
      You'll sign in with Google and approve access. We only ask for the files you choose —
      we can't see the rest of your Drive.
    </p>
  <?php endif; ?>
</div>

<div class="card" data-sec="general" id="profile">
  <h2>Your profile</h2>
  <p class="text-muted" style="font-size:12.5px;margin:0">Your name, picture and password are on
    <a href="profile.php">My profile</a>.</p>
</div>

<script>
const CSRF = <?= json_encode(csrf_token()) ?>;

/* ── push notifications ──
   Permission must be requested from a user gesture (iOS refuses otherwise), so this is
   always behind a button. On iOS push only works once the app is on the Home Screen. */
(function(){
  var card=document.getElementById('notif-card'), box=document.getElementById('notif-body');
  if(!card||!box) return;
  var supported = ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
  var iOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
  var standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  if(!supported){
    if(iOS && !standalone){
      card.style.display='';
      box.innerHTML='<div class="alert info">On iPhone, add this app to your Home Screen first '
        +'(<strong>Share</strong> &#8593; &rarr; <strong>Add to Home Screen</strong>), open it from there, then come back to turn notifications on.</div>';
    }
    return;   // desktop browser without push support: nothing to offer
  }
  card.style.display='';

  function b64ToU8(b64){
    var pad='='.repeat((4 - b64.length % 4) % 4);
    var raw=atob((b64+pad).replace(/-/g,'+').replace(/_/g,'/'));
    return Uint8Array.from([...raw].map(c=>c.charCodeAt(0)));
  }
  function render(on, note){
    box.innerHTML = (note?('<div class="alert '+(note.err?'error':'info')+'">'+note.msg+'</div>'):'')
      + '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">'
      + '<span class="pill '+(on?'green':'gray')+' dot">'+(on?'Enabled on this device':'Off')+'</span>'
      + '<button type="button" class="btn '+(on?'btn-ghost':'btn-primary')+' btn-sm" id="notif-btn">'
      + (on?'Turn off':'Enable notifications on this device')+'</button></div>';
    document.getElementById('notif-btn').addEventListener('click', on?disable:enable);
  }
  async function current(){
    var reg = await navigator.serviceWorker.ready;
    return await reg.pushManager.getSubscription();
  }
  async function enable(){
    var btn=document.getElementById('notif-btn'); btn.disabled=true; btn.textContent='Enabling…';
    try{
      var perm = await Notification.requestPermission();
      if(perm!=='granted'){ render(false,{err:true,msg:'Notifications are blocked for this site. Allow them in your browser settings, then try again.'}); return; }
      var kr = await (await fetch('../push_subscribe.php?key=1')).json();
      if(!kr.ok || !kr.key){ render(false,{err:true,msg:'Notifications are not set up on the server yet — ask Gildana to generate the keys.'}); return; }
      var reg = await navigator.serviceWorker.ready;
      var sub = await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:b64ToU8(kr.key)});
      var fd=new FormData(); fd.append('action','subscribe'); fd.append('csrf_token',CSRF); fd.append('sub',JSON.stringify(sub));
      var res = await (await fetch('../push_subscribe.php',{method:'POST',body:fd})).json();
      if(!res.ok){ render(false,{err:true,msg:res.error||'Could not save the subscription.'}); return; }
      render(true,{msg:'Done — this device will be notified when a customer replies.'});
    }catch(e){ render(false,{err:true,msg:'Could not enable notifications: '+e.message}); }
  }
  async function disable(){
    var btn=document.getElementById('notif-btn'); btn.disabled=true; btn.textContent='Turning off…';
    try{
      var sub = await current();
      if(sub){
        var fd=new FormData(); fd.append('action','unsubscribe'); fd.append('csrf_token',CSRF); fd.append('sub',JSON.stringify(sub));
        await fetch('../push_subscribe.php',{method:'POST',body:fd});
        await sub.unsubscribe();
      }
      render(false,{msg:'Notifications turned off on this device.'});
    }catch(e){ render(false,{err:true,msg:'Could not turn them off: '+e.message}); }
  }
  current().then(function(sub){ render(!!sub, null); }).catch(function(){ render(false,null); });
})();
document.getElementById('btn-test-ai').addEventListener('click', async function(){
  const box = document.getElementById('ai-test-result');
  this.disabled = true; this.textContent = 'Testing…'; box.innerHTML = '';
  try {
    const fd = new FormData(); fd.append('action','test_ai'); fd.append('csrf_token', CSRF);
    const r = await fetch('', { method:'POST', body: fd }); const d = await r.json();
    box.innerHTML = d.ok
      ? '<div class="alert success">AI key works.</div>'
      : '<div class="alert error">AI test failed: '+(d.error||'unknown error')+'. Save your key first, then test.</div>';
  } catch(e){ box.innerHTML = '<div class="alert error">Network error.</div>'; }
  this.disabled = false; this.textContent = 'Test AI key';
});
</script>

<?php layout_footer(); ?>
