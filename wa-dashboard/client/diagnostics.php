<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/ai.php';
require_once __DIR__ . '/../includes/push.php';
require_once __DIR__ . '/../includes/channel.php';
require_once __DIR__ . '/../includes/social_connect.php';
require_once __DIR__ . '/../includes/social_check.php';

$cid = (int) $CLIENT['id'];

/* ── AJAX live tests ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf();
    $a = (string) ($_POST['action'] ?? '');
    if ($a === 'test_wa') {
        $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]);
        $res = wa_fetch_templates($fresh ?: []);
        if ($res['ok']) {
            $approved = count(array_filter($res['templates'], fn($t) => strtoupper((string) ($t['status'] ?? '')) === 'APPROVED'));
            json_out(['ok' => true, 'msg' => count($res['templates']) . ' templates (' . $approved . ' approved)']);
        }
        json_out(['ok' => false, 'msg' => $res['error']]);
    }
    /* Another app answering on one of our numbers: stop it there, or let it back (wa_app_mute). */
    if ($a === 'mute_app' || $a === 'unmute_app') {
        if (!is_client_admin()) json_out(['ok' => false, 'msg' => 'Only an account admin can change this.']);
        @set_time_limit(150);
        require_once __DIR__ . '/../includes/numbers.php';
        $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: [];
        $k = (string) ($_POST['number'] ?? ''); $l = wa_lines($fresh)[$k] ?? null;
        $lc = $l && $l['kind'] === 'cloud' ? wa_line_client($fresh, $k) : null;
        if (!$lc) json_out(['ok' => false, 'msg' => 'Choose the number.']);
        $r = wa_app_mute($lc, (string) ($_POST['other_token'] ?? ''), $a === 'unmute_app');
        $n = $l['phone'] !== '' ? $l['phone'] : $l['label'];
        $msg = !$r['ok'] ? $r['error'] : ($a === 'mute_app'
            ? '"' . $r['app'] . '" no longer receives messages for ' . $n . '. Its other numbers are unchanged. Send yourself a test to confirm there is one reply.'
            : '"' . $r['app'] . '" receives messages for ' . $n . ' again.');
        activity_result($msg);
        json_out(['ok' => $r['ok'], 'msg' => $msg]);
    }
    /* Customers got a reply that is not in the Inbox: who else is connected to each number? */
    if ($a === 'test_others') {
        @set_time_limit(120);
        session_write_close();
        require_once __DIR__ . '/../includes/numbers.php';
        $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: [];
        $lines = []; $found = false; $bad = false;
        foreach (wa_lines($fresh) as $k => $l) {
            if ($l['kind'] !== 'cloud' || !($lc = wa_line_client($fresh, (string) $k))) continue;
            $n = $l['label'] . ($l['phone'] !== '' ? ' (' . $l['phone'] . ')' : '');
            $r = wa_other_apps($lc);
            // Apps silenced on this number from here: still connected to the account, no longer answering on it.
            $muted = wa_muted_apps(wa_phone_id($lc));
            foreach ($r['others'] as $i => $x) if (isset($muted[$x['id']])) { unset($r['others'][$i]); $lines[] = '✓ ' . $n . ': "' . ($x['name'] ?: $x['id']) . '" is connected but stopped on this number.'; }
            if (!$r['ok']) { $bad = true; $lines[] = '✕ ' . $n . ': could not check — ' . $r['error']; continue; }
            if ($r['missing'] !== '') {
                // Replies may still come in through another app whose webhook points here: say when one last did.
                $h = wa_webhook_health(wa_phone_id($lc));
                $found = true;
                $lines[] = '! ' . $n . ': Revenect\'s app "' . $r['missing'] . '" is NOT connected to this number\'s WhatsApp account. Last message received here: ' . ($h['ok_at'] ? date('j M H:i', strtotime((string) $h['ok_at'])) : 'none') . ($h['bad_at'] ? '; last one refused for a wrong app secret: ' . date('j M H:i', strtotime((string) $h['bad_at'])) : '') . '.';
            }
            if ($r['others']) {
                $found = true;
                $names = implode(', ', array_map(fn($x) => '"' . ($x['name'] ?: 'unnamed app') . '" (' . $x['id'] . ')', $r['others']));
                $lines[] = $r['own'] !== ''
                    ? '! ' . $n . ': other apps also receive its messages and can reply: ' . $names . '. Revenect is "' . $r['own'] . '".'
                    : '! ' . $n . ': connected apps: ' . $names . '. Any that is not your Revenect app can reply on its own.';
            }
            if ($r['biz_app']) { $found = true; $lines[] = '! ' . $n . ': also open on the WhatsApp Business app — check its Away message, Greeting message and AI replies (Business tools).'; }
            if (!$r['others'] && !$r['biz_app'] && !$muted) $lines[] = '✓ ' . $n . ': only Revenect is connected.' . ($r['biz_app'] === null ? ' (Meta did not say whether the WhatsApp Business app is in use.)' : '');
        }
        if (!$lines) json_out(['ok' => false, 'msg' => 'No WhatsApp Business API number to check.']);
        if ($found) $lines[] = 'To stop the extra replies: switch off the auto-reply in that system, or use "Stop another app on one number" below.';
        json_out(['ok' => !$bad, 'level' => $bad ? 'error' : ($found ? 'warn' : 'success'), 'lines' => true, 'msg' => implode("\n", $lines)]);
    }
    if ($a === 'test_ai') {
        $fresh = db_row("SELECT * FROM clients WHERE id=?", [$cid]);
        $res = ai_test_key($fresh ?: []);
        json_out(['ok' => $res['ok'], 'msg' => $res['ok'] ? 'AI key works' : $res['error']]);
    }
    /* Facebook & Instagram, asked of Meta now: each Page's webhook subscription (re-subscribed when a field is
       missing) and, where Instagram is on, the Instagram checks. Returned as lines of text. */
    if ($a === 'test_meta') {
        @set_time_limit(150);
        session_write_close();                   // waiting on Meta must not hold the account's other pages
        social_deadline(microtime(true) + 100);
        $lines = []; $allOk = true; $warn = false;
        $pages = db_all("SELECT * FROM meta_pages WHERE client_id=? AND (msg_on=1 OR ig_msg_on=1 OR comments_on=1 OR ig_comments_on=1)", [$cid]);
        if (!$pages) json_out(['ok' => false, 'msg' => 'No Facebook Page is in use yet — connect one in Settings → Facebook & Instagram.']);
        foreach ($pages as $pg) {
            $want = meta_page_fields($pg);
            $r = social_graph('GET', $pg['page_id'] . '/subscribed_apps', [], meta_page_token($pg));
            if (!$r['ok']) { $allOk = false; $lines[] = '✕ ' . $pg['name'] . ': Facebook refused to say what the Page sends — ' . meta_explain_error((string) $r['error']); }
            else {
                $have = [];
                foreach ((array) ($r['json']['data'] ?? []) as $app) if ((string) ($app['id'] ?? '') === (string) meta_cfg()['app_id']) $have = (array) ($app['subscribed_fields'] ?? []);
                $missing = array_values(array_diff($want, $have));
                if ($missing) {
                    $fix = social_page_apply($pg);
                    $allOk = $allOk && $fix['ok'];
                    $lines[] = ($fix['ok'] ? '✓ ' : '✕ ') . $pg['name'] . ': the Page was not sending ' . implode(', ', $missing) . ($fix['ok'] ? ' — subscribed now.' : ' — and Facebook refused to subscribe it: ' . meta_explain_error((string) $fix['error']));
                } else {
                    $lines[] = '✓ ' . $pg['name'] . ': the Page sends ' . implode(', ', $want) . ' to Revenect.';
                }
            }
            if ((int) $pg['ig_msg_on'] || (int) ($pg['ig_comments_on'] ?? 0)) {
                foreach (social_ig_check(db_row("SELECT * FROM meta_pages WHERE id=?", [(int) $pg['id']]) ?: $pg) as $c) {
                    if ($c['ok'] === false) $allOk = false;
                    if ($c['ok'] === null) $warn = true;
                    $lines[] = ($c['ok'] === true ? '✓ ' : ($c['ok'] === false ? '✕ ' : '! ')) . 'Instagram — ' . $c['what'] . ($c['detail'] !== '' ? ': ' . $c['detail'] : '');
                }
            }
        }
        json_out(['ok' => $allOk, 'level' => $allOk ? ($warn ? 'warn' : 'success') : 'error', 'lines' => true, 'msg' => implode("\n", $lines)]);
    }
    json_out(['ok' => false]);
}

/* ── gather checks ── */
$checks = [];
$add = function (string $state, string $title, string $detail, string $fix = '') use (&$checks) {
    $checks[] = compact('state', 'title', 'detail', 'fix');
};

/* 0. Webhook signing. Only meaningful on the Cloud API — a personal number's inbound
      comes through the gateway, which has its own secret. */
if (!channel_is_personal($CLIENT)) {
    if (empty($CLIENT['app_secret_enc'])) {
        $add('fail', 'Incoming messages are not verified',
            'Without your App Secret we cannot prove a callback really came from WhatsApp, '
          . 'so anyone who finds your webhook address could forge delivery reports or trigger your automations.',
            'Ask your administrator to add your Meta App Secret (Meta app → Settings → Basic) to your account.');
    } elseif (empty($CLIENT['require_signed_webhook'])) {
        $add('warn', 'Message verification is not enforced yet',
            'Your App Secret is saved and every callback is being checked against it, but unsigned ones are still accepted.',
            'Ask your administrator to switch on "Reject callbacks that aren\'t correctly signed".');
    } else {
        $add('ok', 'Incoming messages are verified',
            'Every callback is checked against your Meta App Secret, and unsigned ones are rejected.', '');
    }
}

// 1. WhatsApp connection — depends on which channel this account sends through.
if (channel_is_personal($CLIENT)) {
    $st = (string) ($CLIENT['personal_status'] ?? 'disconnected');
    if ($st === 'connected') {
        $num = $CLIENT['personal_msisdn'] ? ' (+' . $CLIENT['personal_msisdn'] . ')' : '';
        $add('ok', 'Your WhatsApp number is linked', 'Sending from your own number' . $num . '.', '');
    } else {
        $add('fail', 'Your WhatsApp number is not linked',
            'Nothing can send until you scan the QR code.',
            'Go to Settings → My WhatsApp Number and tap "Connect my WhatsApp".');
    }
    // Pacing: explain the current state rather than showing it as a problem.
    $size  = (int) ($CLIENT['slot_size'] ?: 15);
    $pause = (int) ($CLIENT['slot_pause_sec'] ?: 180);
    if (slot_cooling($CLIENT)) {
        $wait = max(0, strtotime((string) $CLIENT['next_slot_at']) - time());
        $add('warn', 'Sending is paused between batches',
            "Waiting {$wait}s before the next batch of {$size}.",
            'This is normal — it protects your number from being banned for sending too fast.');
    } else {
        $add('ok', 'Sending pace',
            "Up to {$size} messages at a time, then a " . round($pause / 60, 1) . " minute pause.", '');
    }
} elseif ($CLIENT['access_token_enc'] && $CLIENT['phone_number_id']) {
    $add('ok', 'WhatsApp connected', 'Phone Number ID + access token are set.', '');
} else {
    $add('fail', 'WhatsApp not connected', 'Missing phone number ID or access token — nothing can send.', 'Contact support to add your WhatsApp API credentials.');
}

// 2. Credits
$bal = (int) $CLIENT['credits_balance'];
$add($bal > 0 ? 'ok' : 'fail', 'Credits', $bal . ' credits available.', $bal > 0 ? '' : 'Ask Gildana to top up — every bot/lead message costs 1 credit.');

// 3. AI key (needed for AI branch / lead scoring)
if ($CLIENT['ai_provider'] && $CLIENT['ai_api_key_enc']) {
    $add('ok', 'AI engine', 'Provider: ' . e((string) $CLIENT['ai_provider']) . '. Use "Test AI key".', '');
} else {
    $add('warn', 'AI engine not set', 'AI branch and lead scoring won\'t work without a key.', 'Settings → AI Engine → add your Claude/OpenAI key.');
}

// 4. Inbound receiving — scoped to THIS client's own messages, not a global signal, so it
//    actually tells a personal-channel client whether their replies are arriving.
$lastIn = db_val("SELECT MAX(created_at) FROM messages WHERE client_id=? AND direction='in'", [$cid]);
if (channel_is_personal($CLIENT)) {
    if ($lastIn) {
        $mins = (int) round((time() - strtotime((string) $lastIn)) / 60);
        $add('ok', 'Receiving replies', 'Your last inbound message arrived ' . ($mins <= 1 ? 'just now' : $mins . ' min ago') . '.', '');
    } elseif (($CLIENT['personal_status'] ?? '') === 'connected') {
        $add('warn', 'No inbound messages yet',
            'Your number is linked but no reply has come in yet — either nobody has messaged it, or the gateway\'s webhook needs resyncing.',
            'Ask a friend to message your number as a test, or use "Resync connection" in Settings → My WhatsApp Number.');
    } else {
        $add('warn', 'Not linked yet', 'Nothing can arrive until you connect your number.', 'Go to Settings → My WhatsApp Number.');
    }
} elseif ($lastIn) {
    $mins = (int) round((time() - strtotime((string) $lastIn)) / 60);
    $add('ok', 'WhatsApp webhook', 'WhatsApp last reached your webhook ' . ($mins <= 1 ? 'just now' : $mins . ' min ago') . '.', '');
} else {
    $add('fail', 'WhatsApp webhook never received anything', 'Meta has NOT contacted webhook.php for WhatsApp. Chatbot replies and lead conversations cannot work.',
        'In Meta → WhatsApp → Configuration: set Callback URL to ' . e(app_base_url()) . '/webhook.php, use your verify token, and SUBSCRIBE to the "messages" field.');
}

// 4a. Facebook & Instagram: the app, the Page, permissions, and whether Meta's webhooks reach us.
if (function_exists('client_has_social') && client_has_social($CLIENT)) {
    $ago = function (?string $t): string {
        if (!$t) return '';
        $m = (int) round((time() - strtotime($t)) / 60);
        return $m < 1 ? 'just now' : ($m < 60 ? $m . ' min ago' : ($m < 1440 ? round($m / 60) . ' h ago' : 'on ' . date('j M, H:i', strtotime($t))));
    };
    $hook = rtrim(app_base_url(), '/') . '/webhook_leads.php';
    $soc = social_connect_status($CLIENT);
    if (!meta_configured()) {
        $add('fail', 'Facebook & Instagram: not set up on the platform', 'The platform\'s Facebook app is not configured, so nothing can connect.', 'Ask the Revenect team to add the Facebook app in Admin → Settings.');
    } elseif (!$soc['used']) {
        $add('fail', 'Facebook & Instagram: no Page connected', 'Messenger, Instagram and comments cannot arrive until a Page is in use.', 'Settings → Facebook & Instagram → Connect, then pick your Page.');
    } else {
        if ($soc['perms_missing']) {
            $add('fail', 'Facebook permissions missing', 'Facebook did not allow: ' . implode(', ', array_unique(array_values($soc['perms_missing']))) . '.',
                 'Settings → Facebook & Instagram → Reconnect, choose Edit access and keep every permission on.');
        }
        $stray = json_decode(social_note('ig_unmatched'), true) ?: [];
        foreach ($soc['used'] as $pg) {
            $n = (string) $pg['name'];
            if (trim((string) $pg['last_error']) !== '') $add('fail', $n . ': Facebook refused', meta_explain_error((string) $pg['last_error']), 'Settings → Facebook & Instagram → Reconnect.');
            $fbOn = (int) $pg['msg_on'] || (int) $pg['comments_on'];
            if ($fbOn) {
                if (!empty($pg['last_event_at'])) $add('ok', $n . ': Facebook webhook', 'Messenger / comment events arrive in real time — last one ' . $ago((string) $pg['last_event_at']) . '.', '');
                else $add('warn', $n . ': Facebook webhook — no event yet', 'Nothing has come from Meta for this Page yet (Revenect still fetches every 2 minutes, so messages arrive, just later).',
                          'Meta for Developers → your app → Webhooks → object "Page": callback ' . $hook . ', your verify token; subscribe to messages, messaging_postbacks and feed. The app must be Live. Then press "Test Facebook & Instagram" below.');
            }
            if ((int) $pg['ig_msg_on'] || (int) ($pg['ig_comments_on'] ?? 0)) {
                $last = social_note('ig_event_' . (int) $pg['id']);
                if ($last !== '') $add('ok', $n . ': Instagram webhook', 'Instagram events arrive in real time — last one ' . $ago($last) . '.', '');
                elseif ($stray) $add('fail', $n . ': Instagram webhook — events for another account', 'Meta sends Instagram events for account id ' . implode(', ', array_keys($stray)) . ', which is not @' . $pg['ig_username'] . '.',
                                    'Press "Test Facebook & Instagram" below — it re-reads the Page\'s Instagram account and fixes the link.');
                else $add('warn', $n . ': Instagram webhook — no event yet', 'Nothing has come from Meta for @' . ($pg['ig_username'] ?: 'the Instagram account') . ' yet (fetched every 2 minutes meanwhile).',
                          'Meta for Developers → your app → Webhooks → object "Instagram" (not Page): callback ' . $hook . ', the same verify token; subscribe to messages and comments. App Live; in the Instagram app turn on "Allow access to messages".');
            }
            $errs = [];
            foreach (['messenger' => 'Messenger', 'instagram' => 'Instagram messages', 'ig_comments' => 'Instagram comments'] as $k => $l) {
                $v = social_note('social_err_' . $k . '_' . (int) $pg['id']);
                if ($v !== '') $errs[] = $l . ': ' . social_ig_explain(preg_replace('/\s*\[[^\]]*\]$/', '', $v), preg_match('/\[([^\]]+)\]$/', $v, $cm) ? $cm[1] : '');
            }
            if ($errs) $add('warn', $n . ': fetching refused', implode(' ', $errs), 'Press "Test Facebook & Instagram" below for the exact fix.');
            elseif (!empty($pg['social_synced_at'])) $add('ok', $n . ': fetching', 'Messages and comments last fetched ' . $ago((string) $pg['social_synced_at']) . '.', '');
        }
    }
}

// 4b. Push notifications
$vk = push_vapid_keys(false);
$nSubs = 0;
try { $nSubs = (int) db_val("SELECT COUNT(*) FROM push_subscriptions WHERE client_id=?", [$cid]); } catch (Throwable $e) {}
if (!$vk) {
    $add('warn', 'Push notifications not set up', 'Nobody can be alerted on their phone when a customer replies.',
         'Ask Gildana to open Admin → Settings → Push Notifications and click "Generate keys" (one time).');
} elseif ($nSubs === 0) {
    $add('warn', 'No devices subscribed', 'Push is ready, but no phone has turned notifications on yet.',
         'On your phone: install the app to the Home Screen, then Settings → Notifications → Enable.');
} else {
    $add('ok', 'Push notifications', $nSubs . ' device' . ($nSubs === 1 ? '' : 's') . ' will be alerted on a new reply.', '');
}

// 5. Cron running (heartbeat)
$hb = @filemtime(__DIR__ . '/../cron/.heartbeat');
if ($hb && $hb > time() - 180) {
    $add('ok', 'Background worker (cron)', 'Ran ' . max(0, (int) round((time() - $hb) / 60)) . ' min ago.', '');
} elseif ($hb) {
    $add('fail', 'Cron stalled', 'The worker last ran ' . (int) round((time() - $hb) / 60) . ' min ago (should be every minute).', 'Check your cron job is still enabled in cPanel.');
} else {
    $add('fail', 'Cron never ran', 'The background worker has not run. Lead import & timers won\'t work.', 'Add the per-minute cron for cron/dispatch.php (or the curl URL) in cPanel → Cron Jobs.');
}

// 6. Chatbot automations
$bots = db_all("SELECT * FROM flows WHERE client_id=? AND kind='bot'", [$cid]);
$activeBots = array_filter($bots, fn($f) => $f['status'] === 'active');
if (!$bots) {
    $add('warn', 'Chatbot automations', 'None created yet.', 'Create one in Automations.');
} elseif (!$activeBots) {
    $add('warn', 'Chatbot automations', count($bots) . ' exist but none are Active.', 'Toggle an automation to Active in the Automations list.');
} else {
    $problems = [];
    foreach ($activeBots as $f) {
        if (!$f['first_step_id']) $problems[] = '"' . $f['name'] . '" has no starting step (connect the Trigger node to a step).';
        elseif ((int) db_val("SELECT COUNT(*) FROM flow_steps WHERE flow_id=?", [(int) $f['id']]) === 0) $problems[] = '"' . $f['name'] . '" has no steps.';
    }
    if ($problems) $add('fail', 'Chatbot automations', count($activeBots) . ' active, but some are misconfigured:', implode(' ', $problems));
    else $add('ok', 'Chatbot automations', count($activeBots) . ' active and wired correctly.', '');
}

// 7. Lead qualifiers
$quals = db_all("SELECT * FROM flows WHERE client_id=? AND kind='qualifier'", [$cid]);
$activeQ = array_filter($quals, fn($f) => $f['status'] === 'active');
if (!$quals) {
    $add('warn', 'Lead qualifiers', 'None created yet.', 'Create one in Lead Qualifier.');
} elseif (!$activeQ) {
    $add('warn', 'Lead qualifiers', count($quals) . ' exist but none are Active.', 'Toggle a qualifier to Active.');
} else {
    $problems = [];
    foreach ($activeQ as $f) {
        $sc = json_decode((string) $f['source_config'], true) ?: [];
        // A sheet is optional: leads also come from uploads and contacts lists.
        if (!$f['first_step_id']) { $problems[] = '"' . $f['name'] . '" has no outreach template / steps configured.'; continue; }
        if (!db_val("SELECT 1 FROM flow_steps WHERE flow_id=? AND type='ai_chat' LIMIT 1", [(int) $f['id']]))
            $problems[] = '"' . $f['name'] . '" has no AI conversation — fill in its "AI conversation" section (knowledge, questions or goals) and Save, or nobody answers the lead\'s reply.';
        // Replies that came in but were left unanswered: the AI tried and nothing went out.
        $stuck = 0;
        foreach (db_all("SELECT r.context FROM flow_runs r JOIN flow_steps s ON s.id=r.current_step_id
                          WHERE r.flow_id=? AND r.status='waiting_input' AND s.type='ai_chat' AND r.updated_at > NOW() - INTERVAL 7 DAY
                          ORDER BY r.id DESC LIMIT 300", [(int) $f['id']]) as $wr) {
            $tr = (array) ((json_decode((string) $wr['context'], true) ?: [])['transcript'] ?? []);
            $lastMsg = $tr ? end($tr) : null;
            if (is_array($lastMsg) && ($lastMsg['role'] ?? '') === 'user') $stuck++;   // their message, still unanswered
        }
        if ($stuck) $problems[] = '"' . $f['name'] . '": ' . $stuck . ' lead(s) replied but the AI has not answered yet — see "Why incoming messages were or weren\'t answered" below, and press "Test AI key".';
    }
    // The same person in two active qualifiers gets the first message from each (now skipped when it is the same message).
    if (count($activeQ) > 1) {
        $qIds = implode(',', array_map(fn($f) => (int) $f['id'], $activeQ));
        $shared = (int) db_val("SELECT COUNT(*) FROM (SELECT contact_id FROM flow_runs WHERE flow_id IN ($qIds) GROUP BY contact_id HAVING COUNT(DISTINCT flow_id) > 1) x");
        if ($shared) $problems[] = number_format($shared) . ' contact(s) are in more than one active qualifier, so each one messages them. Switch off copies and tests you no longer need. (The same message is not sent twice in 24 hours — those are skipped.)';
    }
    if (!($CLIENT['ai_provider'] && $CLIENT['ai_api_key_enc'])) $problems[] = 'No AI key set — leads will score 0.';
    if ($problems) $add('fail', 'Lead qualifiers', count($activeQ) . ' active, but:', implode(' ', $problems));
    else $add('ok', 'Lead qualifiers', count($activeQ) . ' active and configured.', '');
}

// 8. Recent activity
$runs24 = (int) db_val("SELECT COUNT(*) FROM flow_runs WHERE client_id=? AND created_at > (NOW() - INTERVAL 24 HOUR)", [$cid]);
$msgs24 = (int) db_val("SELECT COUNT(*) FROM flow_messages WHERE client_id=? AND created_at > (NOW() - INTERVAL 24 HOUR)", [$cid]);
$add($runs24 || $msgs24 ? 'ok' : 'warn', 'Recent automation activity (24h)', "$runs24 flow runs · $msgs24 messages sent by automations.", $runs24 || $msgs24 ? '' : 'No activity yet — expected if nobody has messaged the bot / no leads imported.');

$fails = count(array_filter($checks, fn($c) => $c['state'] === 'fail'));

client_header('Health check', 'settings', $CLIENT);
page_head('Health check');
?>
<div class="alert <?= $fails ? 'error' : 'success' ?>">
  <?= $fails ? "❌ $fails problem(s) found below — fix the red items." : '✅ Everything needed for messages, automations and lead qualifiers looks good.' ?>
</div>

<div class="card card-flush">
  <div class="table-wrap"><table class="data">
    <tbody>
    <?php foreach ($checks as $c):
      $pill = ['ok' => 'green', 'warn' => 'gold', 'fail' => 'red'][$c['state']];
      $icon = ['ok' => '✓', 'warn' => '!', 'fail' => '✕'][$c['state']];
    ?>
      <tr>
        <td style="width:90px"><span class="pill <?= $pill ?>"><?= $icon ?> <?= ucfirst($c['state']) ?></span></td>
        <td>
          <strong><?= e($c['title']) ?></strong><br>
          <span class="text-muted" style="font-size:12.5px"><?= e($c['detail']) ?></span>
          <?php if ($c['fix']): ?><br><span style="font-size:12.5px;color:var(--info)">→ <?= e($c['fix']) ?></span><?php endif; ?>
        </td>
      </tr>
    <?php endforeach; ?>
    </tbody>
  </table></div>
</div>

<?php
/* Why each recent incoming message did or did not get an answer. Silence has several
   legitimate causes and they are indistinguishable from a fault without this. */
$inbound = [];
try {
    $inbound = db_all("SELECT * FROM inbound_log WHERE client_id=? ORDER BY id DESC LIMIT 25", [$cid]);
} catch (Throwable $e) { /* migration 014 not applied yet */ }
$LABEL = [
    'campaign_done' => ['gray',  'Campaign already answered'],
    'campaign_wait' => ['gray',  'Waits, then the campaign\'s automation'],
    'replied'     => ['green', 'Replied'],
    'no_send'     => ['red',   'Tried but nothing sent'],
    'no_flow'     => ['amber', 'No automation matched'],
    'bot_paused'  => ['gray',  'Bot paused — human handling'],
    'no_text'     => ['gray',  'No text to match'],
    'flow_broken' => ['red',   'Flow step missing'],
];
?>
<div class="card">
  <h2>Why incoming messages were or weren't answered</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    The last 25 messages your number received, and what the bot decided for each one.
    <strong>Not every silence is a fault</strong> — but this says which is which.
  </p>
  <?php if (!$inbound): ?>
    <div class="alert info" style="font-size:12.5px">Nothing recorded yet. Send your number a message and refresh this page.</div>
  <?php else: ?>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>When</th><th>Message</th><th>Outcome</th><th>Why</th></tr></thead>
      <tbody>
      <?php foreach ($inbound as $r):
        [$cls, $lbl] = $LABEL[(string) $r['decision']] ?? ['gray', (string) $r['decision']]; ?>
        <tr>
          <td class="text-muted" style="white-space:nowrap"><?= e(date('d M H:i', strtotime((string) $r['created_at']))) ?></td>
          <td><?= e(mb_substr((string) $r['body'], 0, 60)) ?: '<span class="text-muted">—</span>' ?></td>
          <td><span class="pill <?= $cls ?>"><?= e($lbl) ?></span></td>
          <td class="text-muted" style="font-size:12px"><?= e((string) $r['detail']) ?></td>
        </tr>
      <?php endforeach; ?>
      </tbody>
    </table></div>
    <div class="hint" style="margin-top:10px">
      <strong>No automation matched</strong> is the usual reason a follow-up message goes unanswered:
      a new contact's first message starts your <em>welcome</em> flow, but everything after it only
      gets a reply if a keyword matches or you have a <em>default</em> catch-all flow switched on.
      Set one in <a href="automations.php">Automations</a> or use the <a href="agents.php">AI Chat Agent</a>.
    </div>
  <?php endif; ?>
</div>

<div class="card">
  <h2>Live tests</h2>
  <div style="display:flex;gap:10px;flex-wrap:wrap">
    <button class="btn btn-ghost btn-sm" id="btn-wa">Test WhatsApp connection</button>
    <button class="btn btn-ghost btn-sm" id="btn-ai">Test AI key</button>
    <button class="btn btn-ghost btn-sm" id="btn-others" title="A customer got a reply that is not in the Inbox? See what else is connected to your number.">Who else replies on my number?</button>
    <?php if (function_exists('client_has_social') && client_has_social($CLIENT)): ?><button class="btn btn-ghost btn-sm" id="btn-meta">Test Facebook &amp; Instagram</button><?php endif; ?>
  </div>
  <div id="test-out" class="mt10"></div>
  <?php require_once __DIR__ . '/../includes/numbers.php'; $cloudLines = array_filter(wa_lines($CLIENT), fn($l) => $l['kind'] === 'cloud');
  if ($cloudLines && is_client_admin()): ?>
  <details style="margin-top:14px"><summary style="cursor:pointer;font-weight:600">Stop another app on one number</summary>
    <p class="text-muted" style="font-size:12.5px;margin:8px 0">When "Who else replies" shows another app answering on a number you use here. Only that number is affected: the app keeps working on its other numbers, and you can let it back any time.</p>
    <ol style="font-size:12.5px;margin:0 0 12px;padding-inline-start:20px">
      <li>Open <a href="https://developers.facebook.com/tools/explorer/" target="_blank" rel="noopener">Graph API Explorer</a> and pick the <strong>other</strong> app under "Meta App".</li>
      <li>Add the permissions <code>whatsapp_business_management</code> and <code>whatsapp_business_messaging</code>, and press Generate Access Token.</li>
      <li>Paste it here. It is used once and never stored.</li>
    </ol>
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
      <label class="field" style="margin:0"><span class="lbl">Number</span><select id="mute-n"><?php foreach ($cloudLines as $k => $l): ?><option value="<?= e((string) $k) ?>"><?= e($l['label'] . ($l['phone'] !== '' ? ' (' . $l['phone'] . ')' : '')) ?></option><?php endforeach; ?></select></label>
      <label class="field" style="margin:0;flex:1 1 220px"><span class="lbl">The other app's access token</span><input type="password" id="mute-t" autocomplete="off"></label>
      <button class="btn btn-primary btn-sm" type="button" id="btn-mute">Stop it on this number</button>
      <button class="btn btn-ghost btn-sm" type="button" id="btn-unmute">Let it back</button>
    </div>
    <div id="mute-out" class="mt10"></div>
  </details>
  <?php endif; ?>
</div>

<script>
const CSRF = <?= json_encode(csrf_token()) ?>;
async function runTest(action, btn, extra, outId){
  const out=document.getElementById(outId||'test-out'); btn.disabled=true; const t=btn.textContent; btn.textContent='Testing…';
  try{ const fd=new FormData(); fd.append('action',action); fd.append('csrf_token',CSRF); Object.entries(extra||{}).forEach(([k,v])=>fd.append(k,v));
    const r=await fetch('',{method:'POST',body:fd}); const d=await r.json();
    out.innerHTML='<div class="alert '+(d.level||(d.ok?'success':'error'))+'"></div>';
    out.firstChild.textContent=(d.lines?'':(d.ok?'✓ ':'✕ '))+(d.msg||''); out.firstChild.style.whiteSpace='pre-line';   // text, never HTML; a list of checks carries its own ✓ / ✕ per line
  }catch(e){ out.innerHTML='<div class="alert error">Network error.</div>'; }
  btn.disabled=false; btn.textContent=t;
}
document.getElementById('btn-wa').onclick=e=>runTest('test_wa',e.target);
['mute','unmute'].forEach(a=>{ const b=document.getElementById('btn-'+a); if(b) b.onclick=async()=>{ const t=document.getElementById('mute-t');
  await runTest(a+'_app', b, {number:document.getElementById('mute-n').value, other_token:t.value}, 'mute-out'); t.value=''; }; });
document.getElementById('btn-others').onclick=e=>runTest('test_others',e.target);
document.getElementById('btn-ai').onclick=e=>runTest('test_ai',e.target);
const bm=document.getElementById('btn-meta'); if(bm) bm.onclick=e=>runTest('test_meta',e.target);
</script>

<?php layout_footer(); ?>
