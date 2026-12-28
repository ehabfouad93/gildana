<?php
declare(strict_types=1);

/**
 * AI-driven automation flow engine.
 *
 * Entry points:
 *   automation_handle_inbound($client,$contact,$message)  — from webhook.php
 *   automation_tick()                                      — from cron (resume timer waits)
 *   automation_enqueue_lead($client,$flow,$contact)        — from cron/leads.php (Google Sheet)
 *
 * Node types: text | image | template | buttons | ai_branch | question |
 *             ai_score | score | wait | tag | list_add | notify | collect | sheet_export
 *
 * Depends on: db, whatsapp, credits, ai, notify, helpers.
 */

require_once __DIR__ . '/inbox.php';    // unified message log (msg_log)
require_once __DIR__ . '/channel.php';  // cloud vs personal-number dispatch
require_once __DIR__ . '/billing.php'; // per-message pricing (BYO vs platform WABA)
require_once __DIR__ . '/ads.php';     // Click-to-WhatsApp referrals (ad triggers)

const AUTO_MAX_STEPS = 60; // safety cap per run invocation

/* ── loaders ── */
function auto_flow(int $flowId): ?array   { return db_row("SELECT * FROM flows WHERE id=?", [$flowId]); }
function auto_step(int $stepId): ?array    { return $stepId ? db_row("SELECT * FROM flow_steps WHERE id=?", [$stepId]) : null; }
function auto_cfg(array $step): array       { $c = json_decode((string) ($step['config'] ?? ''), true); return is_array($c) ? $c : []; }

/**
 * The automation step whose message carries a tapped button: ['run' => row, 'step' => id], or null
 * when it is not one of ours, the automation is switched off, or the button is no longer on it.
 */
function auto_tapped_step(int $contactId, string $wamid, string $text, string $buttonId): ?array
{
    $fm = db_row("SELECT fm.run_id, fm.step_id FROM flow_messages fm JOIN flow_runs r ON r.id=fm.run_id JOIN flows f ON f.id=r.flow_id
                   WHERE fm.wa_message_id=? AND r.contact_id=? AND f.status NOT IN ('archived','paused') ORDER BY fm.id DESC LIMIT 1", [$wamid, $contactId]);
    $step = $fm ? auto_step((int) $fm['step_id']) : null;
    if (!$step) return null;
    $cfg = auto_cfg($step);
    $ok = match ((string) $step['type']) {
        'buttons'  => preg_match('/^b(\d+)$/', $buttonId, $m) && isset($cfg['buttons'][(int) $m[1]]),
        'list_msg' => preg_match('/^o(\d+)$/', $buttonId, $m) && isset($cfg['options'][(int) $m[1]]),
        'template' => auto_template_route((array) ($cfg['routes'] ?? []), $text, $buttonId) !== null,
        default    => false,
    };
    return $ok ? ['run' => db_row("SELECT * FROM flow_runs WHERE id=?", [(int) $fm['run_id']]), 'step' => (int) $step['id']] : null;
}

/** Most recent non-terminal run for a contact. */
function auto_active_run(int $contactId): ?array
{
    return db_row(
        "SELECT * FROM flow_runs WHERE contact_id=? AND status IN ('active','waiting_input','waiting_timer')
         ORDER BY id DESC LIMIT 1", [$contactId]
    );
}

function auto_ctx(array $run): array
{
    $c = json_decode((string) ($run['context'] ?? ''), true);
    if (!is_array($c)) $c = [];
    $c['fields']     = $c['fields'] ?? [];
    $c['transcript'] = $c['transcript'] ?? [];
    return $c;
}

function auto_save_run(array $run, array $ctx): void
{
    db_run(
        "UPDATE flow_runs SET status=?, current_step_id=?, wait_until=?, score=?, grade=?, context=?, updated_at=NOW() WHERE id=?",
        [
            $run['status'], $run['current_step_id'], $run['wait_until'],
            (int) $run['score'], $run['grade'],
            json_encode($ctx, JSON_UNESCAPED_UNICODE), (int) $run['id'],
        ]
    );
}

/** Within the 24h customer-service window? */
function auto_in_window(array $contact, array $client = []): bool
{
    // Messenger / Instagram: their own 24-hour window, from their last message on that channel.
    if (function_exists('channel_route') && ($r = channel_route()) && function_exists('social_window_open')) {
        return social_window_open($contact, (string) $r['channel']);
    }
    // The 24-hour customer-service window is a Meta Cloud API rule. A personal number
    // sends ordinary messages and has no such window, so it is never gated by it.
    if ($client && function_exists('channel_is_personal') && channel_is_personal($client)) return true;
    $last = $contact['last_inbound_at'] ?? null;
    return $last && strtotime((string) $last) > time() - 86400;
}

/* ── send + log + credit ── */
/**
 * Is the engine answering an inbound message right now, rather than sending cold outbound?
 *
 * The slot throttle exists to stop BULK outbound — campaigns and cold qualifier outreach —
 * from getting a personal number banned. A reply to someone who has just messaged you is the
 * opposite kind of traffic: it is solicited, it is paced by the human on the other end, and
 * it is what WhatsApp expects a real person to do. Throttling it made the bot go silent for
 * three minutes at a time — answering the first message and ignoring the second and third.
 *
 * Set for the duration of an inbound, so auto_send() can tell the two apart. A webhook is one
 * short-lived process handling one delivery, so a static flag is the whole of the state.
 */
function auto_replying(?bool $set = null): bool
{
    static $on = false;
    if ($set !== null) $on = $set;
    return $on;
}

/**
 * Preview mode: run a flow without sending anything.
 *
 * auto_send() is the single funnel every node's outbound message passes through — text,
 * image, template, buttons and the AI reply all end up here — so intercepting this one
 * function is enough to make the whole engine harmless. The preview therefore executes the
 * *real* flow logic and can never drift from what production does; only the delivery is
 * swapped out.
 *
 * Pass true/false to switch it on and off; the collected messages come back from
 * auto_preview_taken().
 */
function auto_dry_run(?bool $set = null): bool
{
    static $on = false;
    if ($set !== null) {
        $on = $set;
        if ($on) { $log = &auto_preview_log(); $log = []; }   // fresh transcript per preview
    }
    return $on;
}

/**
 * Record what happened at one step of one run, for the drop-off figures on the canvas.
 *
 * 'reached' is written as the step starts and upgraded to 'advanced' when it moves on, so a
 * step that is reached and never advances shows up as a stall — which is exactly the silent
 * failure a client needs to see. Never written during a preview.
 */
function auto_step_event(array $run, int $stepId, string $outcome, string $reason = ''): void
{
    if ($stepId <= 0 || auto_dry_run()) return;
    try {
        db_run(
            "INSERT INTO flow_step_events (flow_id,step_id,run_id,client_id,outcome,reason,created_at,updated_at)
             VALUES (?,?,?,?,?,?,NOW(),NOW())
             ON DUPLICATE KEY UPDATE outcome=VALUES(outcome), reason=VALUES(reason), updated_at=NOW()",
            [(int) $run['flow_id'], $stepId, (int) $run['id'], (int) $run['client_id'],
             $outcome, $reason !== '' ? substr($reason, 0, 64) : null]
        );
    } catch (Throwable $e) { /* statistics must never break a live conversation */ }
}

/**
 * What else a previewed message shows besides its words: the buttons or list options to tap,
 * and its picture — so the preview can be walked by tapping, as the customer would.
 */
function auto_preview_extras(array $step, int $clientId): array
{
    $cfg = auto_cfg($step); $x = [];
    switch ((string) ($step['type'] ?? '')) {
        case 'buttons':
            $x['choices'] = array_values(array_filter(array_map(fn($b) => trim((string) ($b['title'] ?? '')), (array) ($cfg['buttons'] ?? [])), 'strlen'));
            if (trim((string) ($cfg['image'] ?? '')) !== '') $x['image'] = (string) $cfg['image'];
            break;
        case 'list_msg':
            $x['choices'] = array_values(array_filter(array_map(fn($o) => trim((string) ($o['title'] ?? '')), (array) ($cfg['options'] ?? ($cfg['rows'] ?? []))), 'strlen'));
            break;
        case 'image':
            if (trim((string) ($cfg['link'] ?? '')) !== '') $x['image'] = (string) $cfg['link'];
            break;
        case 'template':
            if (trim((string) ($cfg['media'] ?? ($cfg['header_media'] ?? ''))) !== '') $x['image'] = (string) ($cfg['media'] ?: $cfg['header_media']);
            $comp = json_decode((string) db_val("SELECT components FROM templates WHERE id=? AND client_id=?", [(int) ($cfg['template_id'] ?? 0), $clientId]), true) ?: [];
            foreach ($comp as $c) if (strtoupper((string) ($c['type'] ?? '')) === 'BUTTONS') {
                foreach ((array) ($c['buttons'] ?? []) as $b) if (strtoupper((string) ($b['type'] ?? '')) === 'QUICK_REPLY') $x['choices'][] = (string) ($b['text'] ?? '');
            }
            break;
    }
    if (empty($x['choices'])) unset($x['choices']);
    return $x;
}

/** The single store for a preview transcript. Returned by reference so callers append to it. */
function &auto_preview_log(): array
{
    static $log = [];
    return $log;
}

function auto_send(array $client, array &$run, array $step, array $contact, string $kind, callable $sender, string $body = ''): bool
{
    /* Preview: record what WOULD go out, charge nothing, send nothing, and report success so
       the flow advances exactly as it would in production. */
    if (auto_dry_run()) {
        $log = &auto_preview_log();
        $log[] = ['step_id' => (int) ($step['id'] ?? 0), 'type' => $kind, 'body' => $body] + auto_preview_extras($step, (int) ($run['client_id'] ?? 0));
        return true;
    }

    // A personal number sends COLD traffic in paced slots shared with campaigns and qualifier
    // outreach. Out of budget → leave the run waiting; the next worker run picks it up rather
    // than burning the slot or dropping the message. Conversational replies are exempt: see
    // auto_replying().
    // Messenger / Instagram (a routed step): one credit, no WhatsApp pacing or Meta pricing.
    $routed = function_exists('channel_route') && channel_route() !== null;
    if (!$routed && channel_is_personal($client) && !auto_replying() && slot_budget($client) <= 0) {
        $run['status'] = 'waiting_timer';
        $run['wait_until'] = date('Y-m-d H:i:s', time() + max(1, (int) ($client['slot_pause_sec'] ?: 180)));
        return false;
    }

    /* Price the message. A client on their own WhatsApp account pays a flat credit; one on
       ours is priced from the rate table. A reply inside the 24-hour window is a service
       message, which Meta does not charge for at all. */
    $category = auto_in_window($contact, $client) && $kind !== 'template' ? 'service' : 'utility';
    $cost = !$routed && function_exists('billing_message_credits')
          ? billing_message_credits($client, (string) $contact['phone_e164'], $category) : 1;

    $bal = credits_adjust((int) $client['id'], -$cost, 'automation', null);
    if ($bal === null) {
        $run['status'] = 'blocked';
        return false;
    }
    $res = $sender();  // ['ok','wamid','error_title']
    if (!$routed) slot_consume($client, 1);
    $status = $res['ok'] ? 'sent' : 'failed';
    if (!$res['ok']) {
        credits_adjust((int) $client['id'], $cost, 'automation_refund', null);
    } elseif (!$routed && function_exists('billing_record_messages')) {
        billing_record_messages($client, (string) $contact['phone_e164'], $category, 1,
            billing_message_cost($client, (string) $contact['phone_e164'], $category), $cost);
    }
    db_run(
        "INSERT INTO flow_messages (flow_id,step_id,run_id,client_id,contact_id,wa_message_id,status,error_title,created_at)
         VALUES (?,?,?,?,?,?,?,?,NOW())",
        [(int) $run['flow_id'], (int) $step['id'], (int) $run['id'], (int) $client['id'],
         (int) $contact['id'], $res['wamid'] ?? null, $status, $res['error_title'] ?? null]
    );
    // Mirror into the unified Inbox log.
    if (function_exists('msg_log')) {
        msg_log((int) $client['id'], (int) $contact['id'], 'out', $body, [
            'type' => $kind, 'source' => 'automation', 'status' => $status,
            'wamid' => $res['wamid'] ?? null, 'error' => $res['error_title'] ?? null,
            'error_code' => (string) ($res['error_code'] ?? ''),
            'ref' => (int) $run['id'],
            // The WhatsApp number it went out on; none when the step went to Messenger / Instagram.
            'line' => function_exists('channel_route') && channel_route() ? null : wa_line_of($client),
            // Only a template step has one; anything else records 0 and is skipped.
            'template_id' => $kind === 'template'
                ? (int) ((json_decode((string) ($step['config'] ?? ''), true) ?: [])['template_id'] ?? 0) : 0,
        ]);
    }
    return (bool) $res['ok'];
}

/** Append to transcript. */
function auto_log(array &$ctx, string $role, string $text): void
{
    $ctx['transcript'][] = ['role' => $role, 'text' => $text];
}

/* ── grade + finalize ── */
function auto_finalize(array &$run, array $flow, array $ctx = []): void
{
    if (!empty($ctx['not_interested']) || $run['grade'] === 'not_interested') {
        $run['grade'] = 'not_interested';       // AI (or a manual mark) flagged disinterest
    } else {
        $score = (int) $run['score'];
        $run['grade'] = $score >= (int) $flow['hot_min'] ? 'hot'
                      : ($score >= (int) $flow['warm_min'] ? 'warm' : 'cold');
    }
    $run['status'] = 'completed';
    $run['current_step_id'] = null;
}

/**
 * One knowledge-grounded chat turn (shared by Lead Qualifier ai_chat + AI Chat Agent):
 * generate a reply to $latest, send it, capture fields, flag disinterest, count the turn.
 * Mutates $run (grade) and $ctx (transcript/fields/chat). Returns true when the conversation
 * should ADVANCE to the next node (AI said done, lead not interested, or turn cap hit).
 */
function auto_chat_turn(array $client, array &$run, array $step, array $contact, array &$ctx, array $cfg, string $latest): bool
{
    $to       = (string) $contact['phone_e164'];
    $turns    = (int) ($ctx['chat']['turns'] ?? 0) + 1;
    $maxTurns = max(1, (int) ($cfg['max_turns'] ?? 6));
    // The client's qualifying questions become conversational goals so the AI asks them
    // naturally and skips any the lead already answered (instead of rigid one-by-one sends).
    $goals = (array) ($cfg['goals'] ?? []);
    foreach ((array) ($cfg['questions'] ?? []) as $q) {
        $q = trim((string) $q);
        if ($q !== '') $goals[] = 'Ask the customer and find out: ' . $q;
    }
    /* The knowledge: the agent's own text plus its live sources (Sheets, Docs, files, pages), cut
       to the parts that match what the customer is asking about when it is all too long. */
    require_once __DIR__ . '/kb_sources.php';
    $recent = implode(' ', array_map(fn($m) => (string) ($m['text'] ?? $m['content'] ?? ''), array_slice((array) ($ctx['transcript'] ?? []), -4)));
    $knowledge = kb_select((string) ($cfg['knowledge'] ?? ''), kb_text_for_flow((int) ($run['flow_id'] ?? 0)), $latest . ' ' . $latest . ' ' . $recent);
    $r = ai_chat_reply($client, $ctx['transcript'], $latest,
            $knowledge, (string) ($cfg['persona'] ?? ''),
            $goals, (array) ($cfg['captures'] ?? []),
            trim((string) ($cfg['instructions'] ?? '') . (!empty($ctx['focus']) ? "\n" . (string) $ctx['focus'] : '')));
    if ($r['ok'] && $r['reply'] !== '') {
        auto_send($client, $run, $step, $contact, 'text', fn() => channel_send_text($client, $to, $r['reply']), $r['reply']);
        auto_log($ctx, 'assistant', $r['reply']);
    } else {
        // Nothing to send: say why, on the step (Problems) and for the inbound log, instead of silence.
        $why = !$r['ok'] ? 'AI error: ' . (string) ($r['error'] ?? 'no response') : 'The AI returned an empty answer';
        auto_step_event($run, (int) $step['id'], 'stalled', $r['ok'] ? 'ai_empty' : 'ai_error');
        $GLOBALS['auto_last_ai_error'] = $why;
        if (!$r['ok']) return false;   // a failed call is not a turn: the next message tries again
    }
    foreach ((array) ($r['captured'] ?? []) as $k => $v) $ctx['fields'][(string) $k] = $v;
    $ctx['chat']['intro_sent'] = 1;
    $ctx['chat']['turns']      = $turns;
    if (empty($r['interested'])) {
        $ctx['not_interested'] = ['reason' => (string) ($r['reason'] ?? '')];
        $ctx['fields']['not_interested_reason'] = (string) ($r['reason'] ?? '');
        $run['grade'] = 'not_interested';
    }
    return !empty($r['done']) || $turns >= $maxTurns;
}

/**
 * Which of the first message's buttons this reply is: the tapped quick reply, its title typed
 * out, or its number ("2") — a personal number sends the choices as a numbered list.
 * $routes: [['title','reply','then','focus','points'], …]. Null when it is none of them.
 */
function auto_template_route(array $routes, string $text, string $buttonId = ''): ?array
{
    $norm = fn($s) => mb_strtolower(trim(preg_replace('/\s+/u', ' ', (string) $s)));
    // A carousel card's button says which card it sits on ("c2|Title", see wa_build_components).
    $card = preg_match('/^c(\d+)\|(.*)$/su', $buttonId, $cm) ? (int) $cm[1] : 0;
    $t = $norm($text !== '' ? $text : ($card ? $cm[2] : $buttonId));
    if ($t === '') return null;
    $any = null;
    foreach ($routes as $r) {
        if (!is_array($r) || $norm($r['title'] ?? '') === '' || $norm($r['title']) !== $t) continue;
        $rc = (int) ($r['card'] ?? 0);
        if ($card && $rc === $card) return $r;          // this card's own button
        if (!$rc || !$card) $any ??= $r;                 // a button not tied to a card
    }
    if ($any) return $any;
    // "2", "2.", "2) …" → the second choice; Arabic-Indic digits too.
    $d = strtr($t, ['٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4', '٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9']);
    if (preg_match('/^([1-9])(?:\s*[.)\-:]|\s*$)/u', $d, $m)) {
        $list = array_values(array_filter($routes, fn($r) => is_array($r) && trim((string) ($r['title'] ?? '')) !== ''));
        if (isset($list[(int) $m[1] - 1])) return $list[(int) $m[1] - 1];
    }
    return null;
}

/**
 * Carry out a tapped button's own conversation: keep which one they chose, send its reply, and
 * decide where the conversation goes next ($next) — the AI conversation (with this button's focus),
 * or straight to the end (recorded, optionally as not interested). Returns 'unreachable' when the
 * reply could not be addressed, else ''.
 */
function auto_template_route_apply(array $client, array &$run, array $step, array $contact, array &$ctx, array $route, &$next): string
{
    $title = trim((string) ($route['title'] ?? ''));
    $ctx['fields']['first_choice'] = $title;
    auto_set_contact_attr($contact, 'first_choice', mb_substr($title, 0, 200));
    $run['score'] = (int) $run['score'] + (int) ($route['points'] ?? 0);
    $then = (string) ($route['then'] ?? 'chat');

    $reply = auto_render(trim((string) ($route['reply'] ?? '')), $contact, $ctx);
    if ($reply !== '') {
        if (function_exists('auto_route_for') && !auto_dry_run() && auto_route_for($client, $run, auto_cfg($step), $contact) === false) return 'unreachable';
        $to = (string) ($contact['phone_e164'] ?? '');
        $was = auto_replying(); auto_replying(true);   // an answer to them, not cold traffic
        $ok = auto_send($client, $run, $step, $contact, 'text', fn() => channel_send_text($client, $to, $reply), $reply);
        auto_replying($was);
        if ($ok) {
            auto_log($ctx, 'assistant', $reply);
            // Their next message is answered by the AI — no extra intro on top of this reply.
            $ctx['chat'] = ['intro_sent' => 1, 'turns' => 0];
        }
    }
    $focus = trim((string) ($route['focus'] ?? ''));
    $cardNo = (int) ($route['card'] ?? 0);
    if ($cardNo) { $ctx['fields']['first_card'] = (string) $cardNo; auto_set_contact_attr($contact, 'first_card', (string) $cardNo); }
    $ctx['focus'] = 'The customer chose "' . $title . '"'
        . ($cardNo ? ' on card ' . $cardNo . (trim((string) ($route['card_text'] ?? '')) !== '' ? ' ("' . mb_substr(trim((string) $route['card_text']), 0, 300) . '")' : '') : '')
        . ' of the first message.' . ($focus !== '' ? ' ' . $focus : '');

    // An automation's template step: this button's own exit on the canvas.
    if (array_key_exists('next_step_id', $route)) { $next = $route['next_step_id'] ?: null; return ''; }
    if ($then === 'end' || $then === 'not_interested') {
        if ($then === 'not_interested') {
            $run['grade'] = 'not_interested';
            $ctx['not_interested'] = ['reason' => 'Chose "' . $title . '"'];
            $ctx['fields']['not_interested_reason'] = 'Chose "' . $title . '"';
        }
        // Skip the conversation and the scoring; still recorded by the collect step, when there is one.
        $id = (int) $next; $guard = 0; $collect = null;
        while ($id && $guard++ < 50) { $st = auto_step($id); if (!$st) break; if ($st['type'] === 'collect') { $collect = $id; break; } $id = (int) $st['next_step_id']; }
        $next = $collect;
    }
    return '';
}

/* ── variable resolution for text bodies: {{name}}, {{phone}}, {{field}} ── */
function auto_render(string $body, array $contact, array $ctx): string
{
    $map = [
        'name'  => (string) ($contact['name'] ?? ''),
        'phone' => (string) ($contact['phone_e164'] ?? ''),
    ];
    foreach ($ctx['fields'] as $k => $v) $map[strtolower((string) $k)] = (string) $v;
    return preg_replace_callback('/\{\{\s*([a-z0-9_]+)\s*\}\}/i', function ($m) use ($map) {
        return $map[strtolower($m[1])] ?? '';
    }, $body);
}

/**
 * Execute steps starting at $run['current_step_id'] until await / blocked / end.
 * $run is mutated + saved. $reply is the latest inbound text (for ai_score context).
 */
function automation_run_steps(array $client, array $contact, array $run, array $ctx): void
{
    $flow = auto_flow((int) $run['flow_id']);
    if (!$flow) return;

    /* Reaching a NEW step is the proof that the previous one handed over, so 'advanced' is
       recorded here rather than in each of the fifteen node branches. A step that is reached
       and never advances is a drop-off — computed as reached-minus-advanced at read time. */
    $prevStep = 0;

    for ($i = 0; $i < AUTO_MAX_STEPS; $i++) {
        $stepId = (int) ($run['current_step_id'] ?? 0);
        if ($prevStep > 0 && $prevStep !== $stepId) { auto_step_event($run, $prevStep, 'advanced'); $prevStep = 0; }
        if (!$stepId) { auto_finalize($run, $flow, $ctx); break; }
        $step = auto_step($stepId);
        if (!$step) { auto_finalize($run, $flow, $ctx); break; }
        $prevStep = $stepId;
        $cfg  = auto_cfg($step);
        $type = (string) $step['type'];
        $to   = (string) ($contact['phone_e164'] ?? '');

        auto_step_event($run, $stepId, 'reached');

        /* Which channel this step talks on: where the conversation started, or the one the step
           names ("Send on"). A person with no address there takes the step's "Not reachable" exit,
           or the run stops — never a message sent to nobody. Comment replies address the comment. */
        if (function_exists('auto_route_for') && !auto_dry_run()) {
            $route = auto_route_for($client, $run, $cfg, $contact);
            if ($route === false && in_array($type, auto_sending_types(), true)) {
                auto_step_event($run, $stepId, 'stalled', 'not_reachable');
                $un = $cfg['unreachable_next'] ?? null;
                if ($un) { $run['current_step_id'] = $un; continue; }
                $run['status'] = 'stopped';
                break;
            }
        }

        // Free-form sends require the 24h window; templates are always allowed.
        $freeForm = in_array($type, ['text', 'image', 'buttons', 'question', 'ai_chat', 'list_msg'], true)
                 || ($type === 'ai_branch' && trim((string) ($cfg['prompt'] ?? '')) !== '');
        if ($freeForm && !auto_in_window($contact, $client)) {
            $run['status'] = 'blocked';
            auto_step_event($run, $stepId, 'stalled', 'outside_24h_window');
            break;
        }

        if ($type === 'text') {
            $body = auto_render((string) ($cfg['body'] ?? ''), $contact, $ctx);
            if (!auto_send($client, $run, $step, $contact, 'text', fn() => channel_send_text($client, $to, $body), $body)) break;
            auto_log($ctx, 'assistant', $body);
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'image') {
            $link = (string) ($cfg['link'] ?? '');
            $cap  = auto_render((string) ($cfg['caption'] ?? ''), $contact, $ctx);
            if (!auto_send($client, $run, $step, $contact, 'image', fn() => channel_send_image($client, $to, $link, $cap), '🖼️ ' . ($cap !== '' ? $cap : 'image'))) break;
            $run['current_step_id'] = $step['next_step_id'];
            /* Meta fetches the picture from its link before delivering it, while a text or buttons
               sent right after go out at once — and arrive first. So on the Business API the next
               step waits until Meta reports the picture sent (webhook.php → automation_media_sent),
               or a minute at most (automation_tick). */
            if ($step['next_step_id'] && !auto_dry_run() && !(function_exists('channel_route') && channel_route())
                && !(function_exists('channel_is_personal') && channel_is_personal($client)) && db_has_column('flow_runs', 'await_wamid')) {
                $wamid = (string) db_val("SELECT wa_message_id FROM flow_messages WHERE run_id=? AND step_id=? ORDER BY id DESC LIMIT 1", [(int) $run['id'], (int) $step['id']]);
                if ($wamid !== '') {
                    db_run("UPDATE flow_runs SET await_wamid=? WHERE id=?", [$wamid, (int) $run['id']]);
                    $run['status'] = 'waiting_timer';
                    $run['wait_until'] = date('Y-m-d H:i:s', time() + 60);
                    break;
                }
            }
        } elseif ($type === 'template') {
            // A personal number has no approved templates, so the outreach node carries its own
            // text (and optional image) instead of a template id. Same node type either way, so
            // the qualifier's outreach sender keeps finding it.
            $plain = trim((string) ($cfg['text'] ?? ''));
            if ($plain !== '') {
                $body  = auto_render($plain, $contact, $ctx);
                $media = trim((string) ($cfg['media'] ?? ''));
                $ok = $media !== ''
                    ? auto_send($client, $run, $step, $contact, 'image', fn() => channel_send_image($client, $to, $media, $body), '🖼️ ' . ($body !== '' ? $body : 'Image'))
                    : auto_send($client, $run, $step, $contact, 'text',  fn() => channel_send_text($client, $to, $body), $body);
                if (!$ok) break;
                if ($body !== '') auto_log($ctx, 'assistant', $body);
                $run['status'] = 'waiting_input';   // cold outreach: wait for the reply
                break;
            }
            $tpl = db_row("SELECT wa_name, language, components, body_text FROM templates WHERE id=? AND client_id=?",
                [(int) ($cfg['template_id'] ?? 0), (int) $client['id']]);
            if (!$tpl) { $run['status'] = 'blocked'; break; }
            // channel_send_template() builds the FULL Cloud payload (header media/text, body
            // vars, dynamic buttons — sending [] used to break image headers with #132012),
            // or renders the template to plain text for a personal number, which has no
            // approved templates.
            // Log the words the customer will read, not the template's internal name — an
            // agent opening the thread needs to see what was said to them.
            $tplText = channel_render_template_text(
                json_decode((string) $tpl['components'], true) ?: [], $cfg, $contact,
                null, (string) ($tpl['body_text'] ?? ''));
            if ($tplText === '') $tplText = '📄 Template: ' . $tpl['wa_name'];
            if (!auto_send($client, $run, $step, $contact, 'template',
                fn() => channel_send_template($client, $to, $tpl, $cfg, $contact),
                $tplText)) break;
            // A template is a message that needs a reply to continue (cold outreach /
            // re-engagement). Pause here; the lead's reply opens the 24h window and
            // resumes at this node's next step.
            $run['status'] = 'waiting_input';
            break;
        } elseif ($type === 'buttons') {
            $body = auto_render((string) ($cfg['body'] ?? ''), $contact, $ctx);
            $btns = [];
            foreach (array_slice((array) ($cfg['buttons'] ?? []), 0, 3) as $bi => $b) {
                $btns[] = ['id' => 'b' . $bi, 'title' => (string) ($b['title'] ?? ('Option ' . ($bi + 1)))];
            }
            $pic  = trim((string) ($cfg['image'] ?? ''));   // a picture on top of the message (optional)
            if (!auto_send($client, $run, $step, $contact, 'buttons', fn() => channel_send_buttons($client, $to, $body, $btns, $pic), ($pic !== '' ? '🖼️ ' : '') . $body)) break;
            auto_log($ctx, 'assistant', $body);
            $run['status'] = 'waiting_input';   // await tap; stay on this step
            break;
        } elseif ($type === 'question') {
            $body = auto_render((string) ($cfg['body'] ?? ''), $contact, $ctx);
            if (!auto_send($client, $run, $step, $contact, 'question', fn() => channel_send_text($client, $to, $body), $body)) break;
            auto_log($ctx, 'assistant', $body);
            $run['status'] = 'waiting_input';
            break;
        } elseif ($type === 'ai_branch') {
            $prompt = auto_render((string) ($cfg['prompt'] ?? ''), $contact, $ctx);
            if ($prompt !== '') {
                if (!auto_send($client, $run, $step, $contact, 'text', fn() => channel_send_text($client, $to, $prompt), $prompt)) break;
                auto_log($ctx, 'assistant', $prompt);
            }
            $run['status'] = 'waiting_input';   // classify on next reply
            break;
        } elseif ($type === 'ai_chat') {
            // Knowledge-grounded human-like conversation.
            $last = $ctx['transcript'] ? end($ctx['transcript']) : null;
            $pendingReply = is_array($last) && ($last['role'] ?? '') === 'user';
            // Smart start: if the lead already replied, answer their message directly — skip the
            // canned intro and don't re-ask what they've already brought up.
            if ($pendingReply) {
                if (empty($ctx['chat']['intro_sent'])) $ctx['chat'] = ['intro_sent' => 1, 'turns' => (int) ($ctx['chat']['turns'] ?? 0)];
                if (auto_chat_turn($client, $run, $step, $contact, $ctx, $cfg, (string) ($last['text'] ?? ''))) {
                    $run['current_step_id'] = $step['next_step_id'];   // done → advance to scoring
                    continue;
                }
                $run['status'] = 'waiting_input';
                break;
            }
            // No reply yet → optionally send a bridging intro, then wait.
            if (empty($ctx['chat']['intro_sent'])) {
                $intro = auto_render((string) ($cfg['intro'] ?? ''), $contact, $ctx);
                if ($intro !== '') {
                    if (!auto_send($client, $run, $step, $contact, 'text', fn() => channel_send_text($client, $to, $intro), $intro)) break;
                    auto_log($ctx, 'assistant', $intro);
                }
                $ctx['chat'] = ['intro_sent' => 1, 'turns' => 0];
            }
            $run['status'] = 'waiting_input';
            break;
        } elseif ($type === 'ai_score') {
            // The qualifier is scoring this chat itself now: drop the provisional Inbox score so it isn't counted twice.
            if (isset($ctx['scored_from_inbox'])) { $run['score'] = max(0, (int) $run['score'] - (int) ($ctx['inbox_score'] ?? 0)); unset($ctx['scored_from_inbox'], $ctx['inbox_score'], $ctx['inbox_transcript_len']); }
            $pts = ai_score_reply($client, $ctx['transcript'], (string) ($cfg['criterion'] ?? ''), (int) ($cfg['max_points'] ?? 0));
            $run['score'] = (int) $run['score'] + $pts;
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'score') {
            $run['score'] = (int) $run['score'] + (int) ($cfg['points'] ?? 0);
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'wait') {
            $secs = max(1, (int) ($cfg['seconds'] ?? 60));
            $run['wait_until'] = date('Y-m-d H:i:s', time() + $secs);
            $run['current_step_id'] = $step['next_step_id'];  // resume here when timer fires
            $run['status'] = 'waiting_timer';
            break;
        } elseif ($type === 'condition') {
            /* Branch on something already known about this contact — a captured answer, a
               tag, their score, or a field on their record. This is what lets one flow serve
               returning customers and new ones without building two flows. */
            $ok   = auto_condition_met($cfg, $contact, $ctx, $run);
            $next = $ok ? ($cfg['yes_next'] ?? null) : ($cfg['no_next'] ?? null);
            $run['current_step_id'] = $next ?: $step['next_step_id'];
        } elseif ($type === 'set_field') {
            // Remember something for later steps, and for {{placeholders}} in messages.
            $key = trim((string) ($cfg['field'] ?? ''));
            if ($key !== '') {
                $ctx['fields'][$key] = auto_render((string) ($cfg['value'] ?? ''), $contact, $ctx);
                if (!empty($cfg['persist'])) auto_set_contact_attr($contact, $key, (string) $ctx['fields'][$key]);
            }
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'split') {
            /* Send people down different paths to compare them. Weights are relative, so
               [3,1] sends three quarters down the first branch. */
            $paths = array_values((array) ($cfg['paths'] ?? []));
            $pick  = auto_weighted_pick($paths);
            $run['current_step_id'] = ($paths[$pick]['next_step_id'] ?? null) ?: $step['next_step_id'];
            if (isset($paths[$pick]['label'])) $ctx['fields']['_split'] = (string) $paths[$pick]['label'];
        } elseif ($type === 'jump') {
            /* Hand this contact to another flow and finish here. Useful for a shared ending —
               one "book a call" flow reached from several places instead of copied into each. */
            $target = db_row("SELECT * FROM flows WHERE id=? AND client_id=? AND status<>'archived'",
                [(int) ($cfg['flow_id'] ?? 0), (int) $client['id']]);
            $run['status'] = 'completed';
            $run['current_step_id'] = null;
            auto_save_run($run, $ctx);
            if ($target && !auto_dry_run()) auto_start($client, $contact, $target);
            return;
        } elseif ($type === 'wait_until') {
            /* Wait for a time of day rather than a duration — "message them at 9am", not
               "message them in 14 hours", which drifts every time the flow runs. */
            $run['wait_until'] = auto_next_occurrence(
                (string) ($cfg['time'] ?? '09:00'),
                $cfg['weekday'] === '' || $cfg['weekday'] === null ? null : (int) $cfg['weekday']
            );
            $run['current_step_id'] = $step['next_step_id'];
            $run['status'] = 'waiting_timer';
            break;
        } elseif ($type === 'http') {
            /* Call an outside system — a CRM, a stock check, a booking API. The response can
               be saved into a field and used in the next message. */
            $url  = auto_render((string) ($cfg['url'] ?? ''), $contact, $ctx);
            $body = auto_render((string) ($cfg['body'] ?? ''), $contact, $ctx);
            $res  = auto_dry_run()
                  ? ['ok' => true, 'json' => null, 'body' => '', 'error' => '']
                  : safe_http_request((string) ($cfg['method'] ?? 'GET'), $url, $body !== '' ? $body : null,
                        ['Content-Type: application/json']);
            $saveAs = trim((string) ($cfg['save_as'] ?? ''));
            if ($saveAs !== '' && !empty($res['ok'])) {
                $pick = trim((string) ($cfg['pick'] ?? ''));
                $val  = $pick !== '' ? auto_json_pick($res['json'] ?? [], $pick) : (string) ($res['body'] ?? '');
                $ctx['fields'][$saveAs] = mb_substr((string) $val, 0, 500);
            }
            if (empty($res['ok'])) {
                auto_step_event($run, $stepId, 'stalled', 'http_failed');
                // A failed call must not silently swallow the contact: take the failure path
                // if one is wired, otherwise carry on so the conversation still finishes.
                $run['current_step_id'] = ($cfg['fail_next'] ?? null) ?: $step['next_step_id'];
            } else {
                $run['current_step_id'] = $step['next_step_id'];
            }
        } elseif ($type === 'list_msg') {
            $body = auto_render((string) ($cfg['body'] ?? ''), $contact, $ctx);
            $rows = [];
            foreach ((array) ($cfg['options'] ?? []) as $oi => $o) {
                $rows[] = ['id' => 'o' . $oi, 'title' => (string) ($o['title'] ?? ''),
                           'description' => (string) ($o['description'] ?? '')];
            }
            if (!auto_send($client, $run, $step, $contact, 'list',
                    fn() => channel_send_list($client, $to, $body, (string) ($cfg['button'] ?? 'Choose'), $rows,
                                              (string) ($cfg['header'] ?? '')), $body)) break;
            auto_log($ctx, 'assistant', $body);
            $run['status'] = 'waiting_input';
            break;
        } elseif ($type === 'tag') {
            auto_add_tag($contact, (string) ($cfg['tag'] ?? ''));
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'list_add') {
            $lid = (int) ($cfg['list_id'] ?? 0);
            if ($lid) db_run("INSERT IGNORE INTO contact_list_members (list_id,contact_id) VALUES (?,?)", [$lid, (int) $contact['id']]);
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'notify') {
            $msg = auto_render((string) ($cfg['message'] ?? ''), $contact, $ctx);
            notify_admin('Automation: ' . $flow['name'],
                "Contact +{$contact['phone_e164']} ({$contact['name']})\nScore: {$run['score']}\n\n{$msg}");
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'collect') {
            auto_collect($client, $run, $step, $contact, $ctx, $cfg);
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'comment_reply' || $type === 'comment_dm') {
            /* Answer the comment this run started from: publicly under it, or privately in their
               inbox (Meta allows one private reply per comment, within 7 days). A private reply can
               wait for their answer, which then opens the normal conversation. */
            $cm = auto_run_comment($run);
            $text = auto_render((string) ($cfg['body'] ?? ''), $contact, $ctx);
            if (!$cm || $text === '') { $run['current_step_id'] = $step['next_step_id']; continue; }
            if (auto_dry_run()) {
                $log = &auto_preview_log();
                $log[] = ['step_id' => (int) $step['id'], 'type' => $type === 'comment_reply' ? 'comment' : 'text', 'body' => ($type === 'comment_reply' ? '💬 ' : '✉️ ') . $text];
                $ok = true;
            } else {
                $ok = $type === 'comment_reply' ? social_comment_reply($client, $cm, $text, 'public', 'flow:' . $flow['id'])['ok']
                                                : social_comment_reply($client, $cm, $text, 'private', 'flow:' . $flow['id'])['ok'];
            }
            auto_log($ctx, 'assistant', $text);
            if (!$ok) { auto_step_event($run, $stepId, 'stalled', $type === 'comment_dm' ? 'private_reply_failed' : 'comment_reply_failed'); }
            if ($ok && $type === 'comment_dm' && !empty($cfg['wait_reply'])) {
                $run['status'] = 'waiting_input';     // their answer resumes at the next step
                break;
            }
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'sms') {
            /* An SMS to their phone. Not reachable — no number, opted out of SMS, or no SMS on the
               account — takes the "Not reachable" exit when wired, else carries on. */
            if (!function_exists('crm_sms_available')) require_once __DIR__ . '/crm_notify.php';
            $text = auto_render((string) ($cfg['body'] ?? ''), $contact, $ctx);
            $reach = $text !== '' && !empty($contact['phone_e164']) && empty($contact['sms_opt_out_at']) && crm_sms_available($client);
            if (!$reach) { $run['current_step_id'] = !empty($cfg['unreachable_next']) ? (int) $cfg['unreachable_next'] : $step['next_step_id']; continue; }
            if (auto_dry_run()) {
                $log = &auto_preview_log();
                $log[] = ['step_id' => (int) $step['id'], 'type' => 'text', 'body' => '📱 SMS: ' . $text];
            } else {
                require_once __DIR__ . '/sms.php';
                $r = sms_send_now($client, (string) $contact['phone_e164'], sms_render($text, $contact),
                                  ['source' => 'automation', 'render' => false, 'sender' => (string) ($cfg['sender'] ?? '')], (int) $contact['id']);
                if (!$r['ok']) auto_step_event($run, $stepId, 'stalled', 'sms_failed');
            }
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'export') {
            auto_export_data($client, $flow, $run, $step, $contact, $ctx, $cfg);
            // Saving to the CRM can give the person a number, or join them to their WhatsApp contact:
            // the steps after this one must see who they are now.
            if (!auto_dry_run()) {
                $nowId = (int) db_val("SELECT contact_id FROM flow_runs WHERE id=?", [(int) $run['id']]);
                if ($nowId) { $run['contact_id'] = $nowId; $contact = db_row("SELECT * FROM contacts WHERE id=?", [$nowId]) ?: $contact; }
            }
            $run['current_step_id'] = $step['next_step_id'];
        } elseif ($type === 'sheet_export') {
            // Write this lead straight into the client's own spreadsheet. A failure here must
            // not strand the conversation — the row is recoverable from Leads, the chat is not.
            auto_sheet_export($client, $run, $step, $contact, $ctx, $cfg);
            $run['current_step_id'] = $step['next_step_id'];
        } else {
            // unknown → skip to next
            $run['current_step_id'] = $step['next_step_id'];
        }
    }

    if (function_exists('channel_route')) channel_route(null, true);
    // Broke out of the loop while still 'active' → a send failed or the step cap
    // was hit; mark blocked rather than completing. Natural End sets 'completed'
    // via the top-of-loop finalize.
    if ($run['status'] === 'active') $run['status'] = 'blocked';
    // A run that finished cleanly means its final step did its job too.
    if ($prevStep > 0 && in_array((string) ($run['status'] ?? ''), ['completed', 'waiting_input', 'waiting_timer'], true)) {
        auto_step_event($run, $prevStep, 'advanced');
    }
    auto_save_run($run, $ctx);
}

/**
 * Append one row to the spreadsheet the client picked for this node.
 *
 * Deliberately non-fatal. Google can be slow, a token can lapse, the sheet can be renamed —
 * none of which is a reason to break a live conversation, and every one of these rows is also
 * held in flow_collected. Failures are recorded on the run so the Leads page can show them.
 */
function auto_sheet_export(array $client, array $run, array $step, array $contact, array &$ctx, array $cfg): void
{
    $sheetId = trim((string) ($cfg['sheet_id'] ?? ''));
    if ($sheetId === '') return;
    $dest = auto_sheet_dest($cfg); $fid = (int) $run['flow_id'];
    $ctx['sheet_reached'][$dest] = date('Y-m-d H:i:s');          // "who reaches this step" — kept even if the write fails
    if (!auto_sheet_wanted($cfg, $ctx)) return;                   // only people who tapped the chosen buttons
    if (!auto_sheet_auto($cfg)) return;                           // "Write automatically" is off: the button writes them

    require_once __DIR__ . '/google.php';
    if (!google_connected($client)) { $ctx['sheet_error'] = 'Google account disconnected.'; $ctx['sheet_failed'][$dest] = $ctx['sheet_error']; auto_sheet_status($fid, $dest, false, $ctx['sheet_error']); return; }

    $fields = auto_sheet_fields($cfg);
    $row = auto_sheet_row($run, $contact, $ctx, $fields);
    $r = google_sheet_append($client, $sheetId, (string) ($cfg['sheet_tab'] ?? ''), $fields, [$row]);
    if (empty($r['ok'])) {
        $ctx['sheet_error'] = (string) $r['error'];
        $ctx['sheet_failed'][$dest] = (string) $r['error'];
        error_log('sheet_export flow ' . (int) $run['flow_id'] . ': ' . $r['error']);
    } else {
        unset($ctx['sheet_error'], $ctx['sheet_failed'][$dest]);
        $ctx['sheet_written'][$dest] = date('Y-m-d H:i:s');   // so "Write past conversations" skips them
        auto_sheet_tag($cfg, (int) ($contact['id'] ?? 0));
    }
    auto_sheet_status($fid, $dest, !empty($r['ok']), (string) ($r['error'] ?? ''));
}

/**
 * Who goes in the sheet (the step's "Who to write"):
 *   reached — the people whose conversation reaches this step (default);
 *   all     — everyone this automation talked to;
 *   button  — only people who tapped one of the chosen buttons, anywhere in the automation.
 */
function auto_sheet_wanted(array $cfg, array $ctx): bool
{
    $dest = auto_sheet_dest($cfg);
    switch ((string) ($cfg['who'] ?? 'reached')) {
        case 'all': return true;
        case 'button':
            $want = array_map(fn($b) => mb_strtolower(trim((string) $b)), (array) ($cfg['buttons'] ?? []));
            if (!$want) return false;
            foreach ((array) ($ctx['transcript'] ?? []) as $t) {
                if (($t['role'] ?? '') === 'user' && in_array(mb_strtolower(trim((string) ($t['text'] ?? ''))), $want, true)) return true;
            }
            return false;
        // Reached it: marked when the step ran (per sheet, so two sheet steps never mix). A conversation
        // from before those marks whose sheet write failed counts too — only when it has no marks at all.
        default: return !empty($ctx['sheet_reached'][$dest]) || !empty($ctx['sheet_written'][$dest]) || !empty($ctx['sheet_failed'][$dest])
                     || (empty($ctx['sheet_reached']) && !empty($ctx['sheet_error']));
    }
}

/** "Write automatically" (on unless switched off): the step and the background check write; off — only the button. */
function auto_sheet_auto(array $cfg): bool
{
    return !array_key_exists('auto', $cfg) || !empty($cfg['auto']);
}

/** Where a sheet step writes (spreadsheet + tab): its marks survive a save, which re-creates the steps. */
function auto_sheet_dest(array $cfg): string
{
    return substr(md5(trim((string) ($cfg['sheet_id'] ?? '')) . '|' . (string) ($cfg['sheet_tab'] ?? '')), 0, 12);
}

/** The columns a sheet step writes, in order. */
function auto_sheet_fields(array $cfg): array
{
    $fields = array_values(array_filter((array) ($cfg['fields'] ?? []), 'is_string'));
    return $fields ?: ['date', 'phone', 'name', 'last_reply', 'score', 'grade'];
}

/** One person's row: the fixed columns, every answer they gave, and anything saved under a name. */
function auto_sheet_row(array $run, array $contact, array $ctx, array $fields, ?string $when = null): array
{
    $last = ''; $all = [];
    foreach ((array) ($ctx['transcript'] ?? []) as $t) {
        if (($t['role'] ?? '') === 'user' && trim((string) ($t['text'] ?? '')) !== '') { $last = (string) $t['text']; $all[] = $last; }
    }
    // Where they came from: the ad, ad set and campaign (only looked up when the sheet asks for them).
    $origin = array_intersect(array_map('strtolower', $fields), ['campaign', 'adset', 'ad_name', 'ad_id']) ? auto_sheet_origin($run, $contact, $ctx) : [];
    $available = $origin + [
        'date'        => $when ?? date('Y-m-d H:i'),
        'phone'       => (string) ($contact['phone_e164'] ?? ''),
        'name'        => (string) ($contact['name'] ?? ''),
        'last_reply'  => $last,
        'all_answers' => implode(' | ', $all),
        'score'       => (string) (int) ($run['score'] ?? 0),
        'grade'       => (string) ($run['grade'] ?? ''),
        'tags'        => (string) ($contact['tags'] ?? ''),
    ];
    // The landing page's UTMs, kept on the contact by a tracked WhatsApp link (includes/wa_clicks.php).
    if (array_intersect(array_map('strtolower', $fields), ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'fbclid', 'landing_page', 'click_page', 'referrer'])) {
        $cidU = (int) ($contact['contact_id'] ?? $run['contact_id'] ?? $contact['id'] ?? 0);
        $at = $cidU ? (json_decode((string) db_val("SELECT attributes FROM contacts WHERE id=?", [$cidU]), true) ?: []) : [];
        foreach (['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'fbclid', 'landing_page', 'click_page', 'referrer'] as $uk) if (isset($at[$uk]) && is_scalar($at[$uk])) $available[$uk] = (string) $at[$uk];
    }
    // Anything captured (a question's "save answer as", the AI) is exportable too, under its own key.
    foreach ((array) ($ctx['fields'] ?? []) as $k => $v) {
        if (is_scalar($v)) $available[strtolower((string) $k)] = (string) $v;
    }
    $row = [];
    foreach ($fields as $f) $row[] = $available[strtolower($f)] ?? '';
    return $row;
}

/**
 * The ad a conversation came from, by name: what the contact already carries (a lead form, a
 * Click-to-WhatsApp ad matched by Campaign labels), else the ad id looked up in the synced ads,
 * else the ad's headline. ['campaign', 'adset', 'ad_name', 'ad_id'] — '' when unknown.
 */
function auto_sheet_origin(array $run, array $contact, array $ctx): array
{
    $cid = (int) ($contact['contact_id'] ?? $run['contact_id'] ?? $contact['id'] ?? 0);
    $c = $cid ? (db_row("SELECT * FROM contacts WHERE id=?", [$cid]) ?: []) : [];
    $f = (array) ($ctx['fields'] ?? []);
    $o = ['campaign' => (string) ($c['campaign'] ?? ''), 'adset' => (string) ($c['adset'] ?? ''), 'ad_name' => (string) ($c['ad_name'] ?? ''),
          'ad_id' => (string) (($c['meta_ad_id'] ?? '') ?: ($f['ad_id'] ?? '') ?: ($c['ad_source_id'] ?? ''))];
    if ($o['ad_id'] !== '' && ($o['campaign'] === '' || $o['adset'] === '' || $o['ad_name'] === '')) {
        static $seen = [];
        $k = (int) ($run['client_id'] ?? $c['client_id'] ?? 0) . '|' . $o['ad_id'];
        if (!array_key_exists($k, $seen)) {
            $seen[$k] = null;
            try { require_once __DIR__ . '/campaign_labels.php'; if (function_exists('cl_ad_for')) $seen[$k] = cl_ad_for((int) explode('|', $k)[0], ['ad_id' => $o['ad_id']]); } catch (Throwable $e) {}
        }
        if ($ad = $seen[$k]) {
            if ($o['campaign'] === '') $o['campaign'] = (string) $ad['campaign_name'];
            if ($o['adset'] === '')    $o['adset'] = (string) $ad['adset_name'];
            if ($o['ad_name'] === '')  $o['ad_name'] = (string) $ad['ad_name'];
        }
    }
    if ($o['ad_name'] === '' && !empty($f['ad_headline']) && $o['ad_id'] !== '') $o['ad_name'] = (string) $f['ad_headline'];
    return $o;
}

/** "Tag them when written": the step's tags, put on the person once their row is in the sheet. */
function auto_sheet_tag(array $cfg, int $contactId): void
{
    $tags = array_values(array_filter(array_map('trim', preg_split('/[,،]+/u', (string) ($cfg['add_tags'] ?? '')) ?: [])));
    if (!$tags || !$contactId) return;
    $c = db_row("SELECT id, tags FROM contacts WHERE id=?", [$contactId]);
    if (!$c) return;
    foreach ($tags as $t) { auto_add_tag($c, $t); $c = db_row("SELECT id, tags FROM contacts WHERE id=?", [$contactId]) ?: $c; }
}

/** The last write of a sheet step, for its panel: ['ok', 'at', 'error']. */
function auto_sheet_status(int $flowId, string $dest, ?bool $ok = null, string $error = '', string $by = 'automation'): array
{
    $k = 'sheet_status_' . $flowId . '_' . $dest;
    if ($ok !== null) {
        try { db_run("INSERT INTO app_settings (k,v,updated_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_at=NOW()",
                     [$k, json_encode(['ok' => $ok, 'at' => date('Y-m-d H:i'), 'error' => mb_substr($error, 0, 400), 'by' => $by])]); } catch (Throwable $e) {}
    }
    $v = json_decode((string) db_val("SELECT v FROM app_settings WHERE k=?", [$k]), true);
    return is_array($v) ? $v : [];
}

/** Google's refusal in words, with what to do. */
function auto_sheet_explain(string $err): string
{
    $e = strtolower($err);
    if (str_contains($e, 'not found') || str_contains($e, '404') || str_contains($e, 'permission') || str_contains($e, 'forbidden') || str_contains($e, '403'))
        return 'Revenect is not allowed to open this spreadsheet. Press "Choose…" and pick it again (that gives Revenect access to it), then Save.';
    if (str_contains($e, 'unable to parse range')) return 'The tab was renamed or removed — choose the tab again, then Save.';
    if (str_contains($e, 'not connected') || str_contains($e, 'disconnected') || str_contains($e, 'invalid_grant'))
        return 'The Google account is no longer connected — reconnect it in Settings → Google Sheets.';
    return '';
}

/**
 * "Write past conversations": everyone this automation talked to who is not in the sheet yet,
 * oldest first, in batches — each marked once written, so pressing it twice adds nobody twice.
 * Returns ['ok', 'written', 'left', 'error'].
 */
function auto_sheet_backfill(array $client, array $flow, array $step, int $max = 2000, ?callable $only = null, string $by = 'button'): array
{
    require_once __DIR__ . '/google.php';
    $cfg = auto_cfg($step);
    $sheetId = trim((string) ($cfg['sheet_id'] ?? ''));
    if ($sheetId === '') return ['ok' => false, 'written' => 0, 'left' => 0, 'error' => 'Choose a spreadsheet in this step first, and Save.'];
    if (!google_connected($client)) return ['ok' => false, 'written' => 0, 'left' => 0, 'error' => 'Connect Google first (Settings → Google Sheets).'];
    $fields = auto_sheet_fields($cfg); $sid = auto_sheet_dest($cfg);
    $runs = db_all("SELECT r.*, c.phone_e164, c.name, c.tags FROM flow_runs r JOIN contacts c ON c.id=r.contact_id
                     WHERE r.flow_id=? AND r.client_id=? ORDER BY r.id", [(int) $flow['id'], (int) $client['id']]);
    $todo = [];
    foreach ($runs as $r) {
        $ctx = json_decode((string) ($r['context'] ?? ''), true) ?: [];
        if (!empty($ctx['sheet_written'][$sid])) continue;
        if (!auto_sheet_wanted($cfg, $ctx)) continue;
        if ($only && !$only($r, $ctx)) continue;
        $todo[] = [$r, $ctx];
    }
    $written = 0;
    foreach (array_chunk(array_slice($todo, 0, $max), 500) as $batch) {
        $rows = array_map(fn($x) => auto_sheet_row($x[0], $x[0], $x[1], $fields, date('Y-m-d H:i', strtotime((string) $x[0]['created_at']) ?: time())), $batch);
        $res = google_sheet_append($client, $sheetId, (string) ($cfg['sheet_tab'] ?? ''), $fields, $rows);
        auto_sheet_status((int) $flow['id'], $sid, !empty($res['ok']), (string) ($res['error'] ?? ''), $by);
        if (empty($res['ok'])) return ['ok' => false, 'written' => $written, 'left' => count($todo) - $written, 'error' => (string) $res['error']];
        foreach ($batch as [$r, $ctx]) {
            auto_sheet_tag($cfg, (int) $r['contact_id']);
            $ctx['sheet_written'][$sid] = date('Y-m-d H:i:s');
            db_run("UPDATE flow_runs SET context=? WHERE id=?", [json_encode($ctx, JSON_UNESCAPED_UNICODE), (int) $r['id']]);
        }
        $written += count($batch);
    }
    return ['ok' => true, 'written' => $written, 'left' => count($todo) - $written, 'error' => ''];
}

/**
 * The worker's safety net: in every active automation with a "Write to Google Sheet" step, any
 * conversation of the last 7 days that belongs in that sheet (the step's "Who to write") and is not
 * there yet — finished, stopped, or quiet for 30 minutes — is written, with the answers it has.
 * A conversation that passes the step is written there and then; this catches the rest (a failed
 * write, a button tapped elsewhere in the automation, or everyone when "everyone" is chosen).
 */
function auto_sheet_tick(int $maxRows = 500): int
{
    $n = 0;
    $steps = db_all("SELECT s.* FROM flow_steps s JOIN flows f ON f.id=s.flow_id AND f.status='active'
                       JOIN clients c ON c.id=f.client_id AND c.status='active'
                      WHERE s.type='sheet_export' AND s.config LIKE '%sheet_id%'");
    $cut = time() - 1800; $since = time() - 7 * 86400;
    foreach ($steps as $st) {
        if ($n >= $maxRows) break;
        $flow = db_row("SELECT * FROM flows WHERE id=?", [(int) $st['flow_id']]);
        $client = db_row("SELECT * FROM clients WHERE id=?", [(int) $st['client_id']]);
        if (!$flow || !$client || trim((string) (auto_cfg($st)['sheet_id'] ?? '')) === '' || !auto_sheet_auto(auto_cfg($st))) continue;
        $r = auto_sheet_backfill($client, $flow, $st, $maxRows - $n, function (array $run) use ($cut, $since): bool {
            $created = strtotime((string) $run['created_at']) ?: 0; $upd = strtotime((string) ($run['updated_at'] ?? $run['created_at'])) ?: 0;
            if ($created < $since) return false;
            return in_array($run['status'], ['completed', 'stopped', 'blocked', 'failed'], true) || $upd < $cut;
        }, 'safety net');
        $n += (int) $r['written'];
    }
    return $n;
}

/**
 * "Sync again": empty the step's tab and write everyone who belongs in it again, from the start,
 * with the current columns. Their "written" marks for this sheet are cleared first, so the rows
 * are the conversations as they are now. Returns ['ok', 'written', 'left', 'error'].
 */
function auto_sheet_resync(array $client, array $flow, array $step): array
{
    require_once __DIR__ . '/google.php';
    $cfg = auto_cfg($step);
    $sheetId = trim((string) ($cfg['sheet_id'] ?? ''));
    if ($sheetId === '') return ['ok' => false, 'written' => 0, 'left' => 0, 'error' => 'Choose a spreadsheet in this step first, and Save.'];
    if (!google_connected($client)) return ['ok' => false, 'written' => 0, 'left' => 0, 'error' => 'Connect Google first (Settings → Google Sheets).'];
    $c = google_sheet_clear($client, $sheetId, (string) ($cfg['sheet_tab'] ?? ''));
    if (!$c['ok']) return ['ok' => false, 'written' => 0, 'left' => 0, 'error' => $c['error']];
    $dest = auto_sheet_dest($cfg);
    foreach (db_all("SELECT id, context FROM flow_runs WHERE flow_id=?", [(int) $flow['id']]) as $r) {
        $ctx = json_decode((string) ($r['context'] ?? ''), true) ?: [];
        if (empty($ctx['sheet_written'][$dest])) continue;
        unset($ctx['sheet_written'][$dest]);
        db_run("UPDATE flow_runs SET context=? WHERE id=?", [json_encode($ctx, JSON_UNESCAPED_UNICODE), (int) $r['id']]);
    }
    $total = 0; $last = ['ok' => true, 'left' => 0, 'error' => ''];
    for ($i = 0; $i < 10; $i++) {                                  // up to 20,000 rows in one press
        $last = auto_sheet_backfill($client, $flow, $step, 2000, null, 'sync again');
        $total += (int) $last['written'];
        if (!$last['ok'] || (int) $last['left'] === 0 || (int) $last['written'] === 0) break;
    }
    return ['ok' => (bool) $last['ok'], 'written' => $total, 'left' => (int) $last['left'], 'error' => (string) $last['error']];
}

/** For the step's panel: how many are in its sheet, and how many belong there but are not yet. */
function auto_sheet_counts(array $flow, array $step): array
{
    $cfg = auto_cfg($step); $dest = auto_sheet_dest($cfg); $w = $p = 0;
    foreach (db_all("SELECT context FROM flow_runs WHERE flow_id=?", [(int) $flow['id']]) as $r) {
        $ctx = json_decode((string) ($r['context'] ?? ''), true) ?: [];
        if (!empty($ctx['sheet_written'][$dest])) $w++;
        elseif (auto_sheet_wanted($cfg, $ctx)) $p++;
    }
    return ['written' => $w, 'pending' => $p];
}

/** How many of this automation's conversations are not in the step's sheet yet. */
function auto_sheet_pending(array $flow, array $step): int
{
    $cfg = auto_cfg($step); $n = 0; $dest = auto_sheet_dest($cfg);
    foreach (db_all("SELECT context FROM flow_runs WHERE flow_id=?", [(int) $flow['id']]) as $r) {
        $ctx = json_decode((string) ($r['context'] ?? ''), true) ?: [];
        if (empty($ctx['sheet_written'][$dest]) && auto_sheet_wanted($cfg, $ctx)) $n++;
    }
    return $n;
}

function auto_add_tag(array $contact, string $tag): void
{
    $tag = trim($tag);
    if ($tag === '') return;
    $cur = array_filter(array_map('trim', explode(',', (string) ($contact['tags'] ?? ''))));
    if (!in_array($tag, $cur, true)) {
        $cur[] = $tag;
        db_run("UPDATE contacts SET tags=? WHERE id=?", [implode(',', $cur), (int) $contact['id']]);
    }
}

function auto_collect(array $client, array $run, array $step, array $contact, array $ctx, array $cfg): void
{
    $fields  = (array) ($cfg['fields'] ?? ['phone', 'name', 'last_reply', 'score', 'tags']);
    $lastReply = '';
    for ($k = count($ctx['transcript']) - 1; $k >= 0; $k--) {
        if (($ctx['transcript'][$k]['role'] ?? '') === 'user') { $lastReply = (string) $ctx['transcript'][$k]['text']; break; }
    }
    $tags = (string) (db_val("SELECT tags FROM contacts WHERE id=?", [(int) $contact['id']]) ?? '');
    // Provisional grade from the running score (grade is only finalized at End).
    $grade = $run['grade'];
    if ($grade === null) {
        $flow = auto_flow((int) $run['flow_id']);
        if ($flow) {
            $s = (int) $run['score'];
            $grade = $s >= (int) $flow['hot_min'] ? 'hot' : ($s >= (int) $flow['warm_min'] ? 'warm' : 'cold');
        }
    }
    db_run(
        "INSERT INTO flow_collected (client_id,flow_id,step_id,run_id,contact_id,sheet_name,phone_e164,name,last_reply,score,grade,tags,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NOW())",
        [
            (int) $client['id'], (int) $run['flow_id'], (int) $step['id'], (int) $run['id'], (int) $contact['id'],
            (string) ($cfg['sheet_name'] ?? 'Leads'),
            in_array('phone', $fields, true) ? (string) $contact['phone_e164'] : null,
            in_array('name', $fields, true) ? (string) $contact['name'] : null,
            in_array('last_reply', $fields, true) ? $lastReply : null,
            in_array('score', $fields, true) ? (int) $run['score'] : null,
            $grade,
            in_array('tags', $fields, true) ? $tags : null,
        ]
    );
}

/* ── trigger matching ── */
/**
 * SQL for "this automation answers messages to this number": one with a "Send from" number set
 * listens only to that number; one without listens to every number. Numbered ones go first.
 */
function auto_line_sql(?string $line): array
{
    if ($line === null || !wa_lines_ready()) return ['', '', []];
    return [" AND (line IS NULL OR line='' OR line=?)", "(line IS NOT NULL AND line<>'') DESC, ", [$line]];
}

function auto_match_keyword(int $clientId, string $text, ?string $line = null): ?array
{
    $text = mb_strtolower(trim($text));
    if ($text === '') return null;
    [$lw, $lo, $lp] = auto_line_sql($line);
    $flows = db_all("SELECT * FROM flows WHERE client_id=? AND status='active' AND trigger_type='keyword'{$lw} ORDER BY {$lo}id", array_merge([$clientId], $lp));
    foreach ($flows as $f) {
        $tc = json_decode((string) $f['trigger_config'], true) ?: [];
        $match = strtolower((string) ($tc['match_type'] ?? 'contains'));
        foreach ((array) ($tc['keywords'] ?? []) as $kw) {
            $kw = mb_strtolower(trim((string) $kw));
            if ($kw === '') continue;
            if (($match === 'exact'    && $text === $kw)
             || ($match === 'starts'   && str_starts_with($text, $kw))
             || ($match === 'contains' && str_contains($text, $kw))) {
                return $f;
            }
        }
    }
    return null;
}

/**
 * The flow that claims a Click-to-WhatsApp conversation from this ad, if any.
 *
 * Two shapes of trigger_config, and the specific one wins:
 *
 *   {"mode":"ads","source_ids":["120…","120…"]}   this ad in particular
 *   {"mode":"any"}                                 anything arriving from an ad
 *
 * Specific beating general is what lets a client keep one catch-all ad flow as a safety net
 * and still add a dedicated flow per campaign without the catch-all swallowing it.
 *
 * The id list is a list because Meta issues a different source_id PER CREATIVE — five images
 * in one campaign is five ids that all want the same flow. A single-value field would force
 * five identical flows.
 */
function auto_match_ad(int $clientId, string $sourceId, ?string $line = null): ?array
{
    $sourceId = trim($sourceId);
    if ($sourceId === '') return null;
    [$lw, $lo, $lp] = auto_line_sql($line);
    $flows = db_all("SELECT * FROM flows WHERE client_id=? AND status='active' AND trigger_type='ad'{$lw}
                     ORDER BY {$lo}(kind='agent') DESC, id", array_merge([$clientId], $lp));
    $any = null; $byCampaign = [];
    foreach ($flows as $f) {
        $tc   = json_decode((string) $f['trigger_config'], true) ?: [];
        $mode = (string) ($tc['mode'] ?? 'any');
        if ($mode === 'ads') {
            foreach ((array) ($tc['source_ids'] ?? []) as $id) {
                if (trim((string) $id) === $sourceId) return $f;      // specific: done
            }
            if (!empty($tc['campaign_ids'])) $byCampaign[] = [$f, array_map('strval', (array) $tc['campaign_ids'])];
            continue;
        }
        if ($any === null) $any = $f;                                  // remember the catch-all
    }
    /* A whole campaign: the message names only the ad, so find the ad's campaign (picked ads are
       known already; a new ad in the campaign is asked of Meta once). Ad beats campaign beats any. */
    if ($byCampaign) {
        require_once __DIR__ . '/ad_picker.php';
        $camp = adp_campaign_of($clientId, $sourceId);
        if ($camp !== '') foreach ($byCampaign as [$f, $ids]) if (in_array($camp, $ids, true)) return $f;
    }
    return $any;
}

/**
 * "Someone clicks a link or scans a QR code": the wa.me link opens WhatsApp with a message already
 * typed that carries the automation's code (#K7Q2M). The message containing that code — or, when
 * the code was taken out of the message, the message exactly — starts the automation.
 */
function auto_match_link(int $clientId, string $text, ?string $line = null): ?array
{
    $t = mb_strtolower(trim($text));
    if ($t === '') return null;
    [$lw, $lo, $lp] = auto_line_sql($line);
    foreach (db_all("SELECT * FROM flows WHERE client_id=? AND status='active' AND trigger_type='link'{$lw} ORDER BY {$lo}id", array_merge([$clientId], $lp)) as $f) {
        $tc = json_decode((string) $f['trigger_config'], true) ?: [];
        $code = mb_strtolower(trim((string) ($tc['code'] ?? '')));
        if ($code !== '' && str_contains($t, '#' . $code)) return $f;
        $pre = mb_strtolower(trim((string) ($tc['text'] ?? '')));
        if ($pre !== '' && $t === $pre) return $f;
    }
    return null;
}

/** "Someone taps a button": a reply button or a template's quick reply, with one of these words (any, when none are set). */
function auto_match_button(int $clientId, string $title, ?string $line = null): ?array
{
    $t = mb_strtolower(trim($title));
    if ($t === '') return null;
    [$lw, $lo, $lp] = auto_line_sql($line);
    $any = null;
    foreach (db_all("SELECT * FROM flows WHERE client_id=? AND status='active' AND trigger_type='button'{$lw} ORDER BY {$lo}id", array_merge([$clientId], $lp)) as $f) {
        $words = array_filter(array_map(fn($w) => mb_strtolower(trim((string) $w)), (array) ((json_decode((string) $f['trigger_config'], true) ?: [])['buttons'] ?? [])), 'strlen');
        if (!$words) { $any ??= $f; continue; }
        if (in_array($t, $words, true)) return $f;                    // the button's own words win over "any button"
    }
    return $any;
}

function auto_welcome_flow(int $clientId, ?string $line = null): ?array
{
    // An AI Chat Agent welcome flow takes precedence over a chatbot welcome flow.
    [$lw, $lo, $lp] = auto_line_sql($line);
    return db_row("SELECT * FROM flows WHERE client_id=? AND status='active' AND trigger_type='welcome'{$lw}
                   ORDER BY {$lo}(kind='agent') DESC, id LIMIT 1", array_merge([$clientId], $lp));
}

/** Catch-all flow: runs when no keyword matched and welcome doesn't apply. */
function auto_default_flow(int $clientId, ?string $line = null): ?array
{
    [$lw, $lo, $lp] = auto_line_sql($line);
    return db_row("SELECT * FROM flows WHERE client_id=? AND status='active' AND trigger_type='default'{$lw}
                   ORDER BY {$lo}(kind='agent') DESC, id LIMIT 1", array_merge([$clientId], $lp));
}

/**
 * Has a human taken this conversation over? While paused the bot stays silent so it can't
 * talk over an agent replying by hand in the Inbox. Tolerates the column not existing yet
 * (migration 009 not applied).
 */
function auto_bot_paused(array $contact): bool
{
    $until = $contact['bot_paused_until'] ?? null;
    return $until !== null && strtotime((string) $until) > time();
}

/**
 * @param array $seedFields values to put in the run's context before the first step runs.
 *        auto_render() builds its {{variable}} map from the contact plus $ctx['fields'], so
 *        seeding here is the whole mechanism behind {{ad_headline}} — the renderer needs no
 *        knowledge of ads at all.
 */
function auto_start(array $client, array $contact, array $flow, string $inboundText = '', array $seedFields = [],
                    string $channel = 'whatsapp', array $extra = []): void
{
    // The number it talks on: the one they wrote to; else the automation's "Send from"; else the
    // number this person last talked to; else the account's usual.
    $client = auto_line_client($client, isset($client['__line']) ? null : (((string) ($flow['line'] ?? '')) ?: (((string) ($contact['last_line'] ?? '')) ?: null)));
    $ctx = ['fields' => $seedFields, 'transcript' => []];
    if ($inboundText !== '') auto_log($ctx, 'user', $inboundText);
    if (db_has_column('flow_runs', 'channel')) {
        $runId = db_insert(
            "INSERT INTO flow_runs (flow_id,client_id,contact_id,current_step_id,status,channel,trigger_kind,comment_id,score,context,created_at)
             VALUES (?,?,?,?, 'active', ?, ?, ?, 0, ?, NOW())",
            [(int) $flow['id'], (int) $client['id'], (int) $contact['id'], $flow['first_step_id'], $channel,
             $extra['trigger_kind'] ?? null, $extra['comment_id'] ?? null, json_encode($ctx, JSON_UNESCAPED_UNICODE)]
        );
    } else {
        $runId = db_insert(
            "INSERT INTO flow_runs (flow_id,client_id,contact_id,current_step_id,status,score,context,created_at)
             VALUES (?,?,?,?, 'active', 0, ?, NOW())",
            [(int) $flow['id'], (int) $client['id'], (int) $contact['id'], $flow['first_step_id'],
             json_encode($ctx, JSON_UNESCAPED_UNICODE)]
        );
    }
    db_run("UPDATE flows SET runs_count=runs_count+1 WHERE id=?", [(int) $flow['id']]);
    if ($channel === 'whatsapp' && wa_lines_ready()) db_run("UPDATE flow_runs SET line=? WHERE id=?", [wa_line_of($client), $runId]);
    $run = db_row("SELECT * FROM flow_runs WHERE id=?", [$runId]);
    automation_run_steps($client, $contact, $run, $ctx);
}

/**
 * The client row on a line ($line, else the one it already carries), for automations. A line the
 * account no longer has falls back to the account's usual number rather than stopping the run.
 */
function auto_line_client(array $client, ?string $line): array
{
    if (!function_exists('wa_line_client') || !wa_lines_ready()) return $client;
    $line = $line ?? ($client['__line'] ?? null);
    // A salesperson's own phone is theirs: automations never speak from it.
    if ($line === null || $line === '' || $line[0] === 'u') return $client + ['__line' => wa_line_default($client)];
    return wa_line_client($client, $line) ?? ($client + ['__line' => wa_line_default($client)]);
}

/* ── inbound (from webhook) ── */
/**
 * Record why an inbound did or did not get an answer.
 *
 * Several exits below are legitimately silent — a human has taken over, the message was a
 * photo with no caption, nothing matched and there is no catch-all flow. From the customer's
 * side they are indistinguishable from a fault, and from the operator's side there was
 * previously nothing at all to inspect. One row per inbound makes the difference visible.
 */
function auto_note_inbound(array $client, array $contact, string $body, string $decision, string $detail = ''): void
{
    try {
        db_run("INSERT INTO inbound_log (client_id,contact_id,body,decision,detail,created_at) VALUES (?,?,?,?,?,NOW())", [
            (int) $client['id'], (int) ($contact['id'] ?? 0) ?: null,
            mb_substr(trim($body), 0, 200), $decision, $detail !== '' ? mb_substr($detail, 0, 255) : null,
        ]);
    } catch (Throwable $e) { /* migration 014 not applied yet — never break a reply over logging */ }
}

function automation_handle_inbound(array $client, array $contact, array $message): void
{
    // Everything from here on is a reply to a message we just received, so it is not subject
    // to the cold-outbound slot throttle.
    auto_replying(true);

    // Count only messages that actually LEFT. A failed send still writes a row, and counting
    // those would report a gateway error as a successful reply — the one thing this must never
    // do, since it is exactly the case being investigated.
    // A click on a landing page's WhatsApp button (includes/wa_clicks.php): the message carries its
    // ref. Give the person the click's UTMs, and match triggers on the message without the ref.
    if (($t = (string) ($message['text'] ?? '')) !== '' && stripos($t, 'ref') !== false) {
        require_once __DIR__ . '/wa_clicks.php';
        if ($utm = waclick_match($client, $contact, $t)) {
            $message['utm'] = $utm;
            $message['text'] = trim(preg_replace('/\s*\(?\bref[\s:#]*[A-HJ-NP-Z2-9]{7}\b\)?\s*$/i', '', $t));
        }
    }
    $sentSql = "SELECT COUNT(*) FROM messages WHERE contact_id=? AND direction='out' AND COALESCE(status,'') <> 'failed'";
    $before = (int) db_val($sentSql, [(int) $contact['id']]);
    $reason = auto_inbound_decide($client, $contact, $message);
    $after  = (int) db_val($sentSql, [(int) $contact['id']]);

    // What was actually sent outranks what was decided: a flow can start and still not manage
    // to send (no credits, gateway error), and that distinction is the whole point here.
    [$decision, $detail] = array_pad(explode('|', $reason, 2), 2, '');
    if ($after > $before) {
        $detail = $decision . ($detail !== '' ? ' ' . $detail : '');
        $decision = 'replied';
    } elseif ($decision === 'started' || $decision === 'resumed') {
        $decision = 'no_send';
        // Prefer the gateway's own words over a generic "nothing sent".
        $err = (string) db_val(
            "SELECT error_title FROM messages WHERE contact_id=? AND direction='out' AND status='failed'
              ORDER BY id DESC LIMIT 1", [(int) $contact['id']]);
        $detail = !empty($GLOBALS['auto_last_ai_error']) ? (string) $GLOBALS['auto_last_ai_error']
                : ($err !== '' ? $err : ($detail !== '' ? $detail : 'The flow ran but no message went out (check credits)'));
    }

    auto_note_inbound($client, $contact, (string) ($message['text'] ?? ''), $decision, $detail);
}

/**
 * Decide what to do with an inbound and do it. Returns a short reason code (optionally
 * "code|detail") so the caller can record why — including for the paths that send nothing.
 */
function auto_inbound_decide(array $client, array $contact, array $message, string $channel = 'whatsapp',
                             string $socialTrigger = 'message', string $socialAd = ''): string
{
    $text     = (string) ($message['text'] ?? '');
    $buttonId = (string) ($message['button_id'] ?? '');

    /* The ad this conversation came from, when it came from one. Present only on the first
       message of a CTWA conversation — every later message arrives without it. */
    $referral    = is_array($message['referral'] ?? null) ? $message['referral'] : [];
    $adSource    = trim((string) ($referral['source_id'] ?? ''));
    $seedFields  = $referral ? ads_seed_fields($referral) : [];
    // The landing page's UTMs, when the message came through a tracked WhatsApp link: {{utm_source}} …
    if (!empty($message['utm'])) $seedFields = array_merge($seedFields, (array) $message['utm']);

    /* It answers a campaign that continues into an automation: that campaign's trigger comes
       first — ahead of a conversation left waiting from before the campaign, and of a takeover
       from the Inbox that happened before the campaign went out (see automation_campaign_claim). */
    if ($channel === 'whatsapp' && ($claim = automation_campaign_claim($client, $contact, $text, $buttonId, (int) ($message['message_id'] ?? 0)))) return $claim;

    // A human is handling this chat (they replied from the Inbox) — stay out of the way.
    // The inbound is still logged by webhook.php, so nothing is lost.
    if (auto_bot_paused($contact)) return 'bot_paused|A human took over this chat from the Inbox';

    /* They came through an automation's link or QR code: that is what they asked for now, even in
       the middle of another conversation — which ends, and the link's automation starts. */
    if ($channel === 'whatsapp' && $buttonId === '' && ($lf = auto_match_link((int) $client['id'], $text, $client['__line'] ?? null))) {
        db_run("UPDATE flow_runs SET status='stopped', updated_at=NOW() WHERE contact_id=? AND status IN ('active','waiting_input','waiting_timer')", [(int) $contact['id']]);
        auto_start($client, $contact, $lf, $text, $seedFields, 'whatsapp', ['trigger_kind' => 'link']);
        return 'started|link: ' . (string) $lf['name'];
    }

    $run = auto_active_run((int) $contact['id']) ?? auto_revive_no_answer($contact);
    /* A tap or a swipe-reply names the message it answers. When that message came from a
       conversation still waiting for its answer, that one resumes — not simply the newest
       one (several qualifiers or automations can be waiting on the same person). */
    $ctxId = (string) ($message['context_id'] ?? '');
    if ($ctxId !== '') {
        $byMsg = db_row("SELECT r.* FROM flow_messages fm JOIN flow_runs r ON r.id=fm.run_id
                          WHERE fm.wa_message_id=? AND r.contact_id=? AND r.status='waiting_input' ORDER BY r.id DESC LIMIT 1",
                        [$ctxId, (int) $contact['id']]);
        if ($byMsg) $run = $byMsg;
        /* A button belongs to the message it is on. Buttons are numbered inside their own step, so
           one tapped on an earlier message was read as the current step's button with that number
           — the wrong answer — and one tapped after the end got none. Go back to its step. */
        if ($buttonId !== '' && ($back = auto_tapped_step((int) $contact['id'], $ctxId, $text, $buttonId))) {
            if (!$run || (int) $run['id'] !== (int) $back['run']['id'] || $run['status'] !== 'waiting_input' || (int) $run['current_step_id'] !== $back['step']) {
                db_run("UPDATE flow_runs SET status='stopped', updated_at=NOW() WHERE contact_id=? AND id<>? AND status IN ('active','waiting_input','waiting_timer')",
                       [(int) $contact['id'], (int) $back['run']['id']]);
                $run = ['status' => 'waiting_input', 'current_step_id' => $back['step'], 'wait_until' => null] + $back['run'];
            }
        }
    }
    // They answered on another channel than the conversation started on: carry on there.
    if ($run && isset($run['channel']) && $run['channel'] !== $channel && $run['status'] === 'waiting_input') {
        db_run("UPDATE flow_runs SET channel=? WHERE id=?", [$channel, (int) $run['id']]);
        $run['channel'] = $channel;
    }
    if ($run && $run['status'] === 'waiting_input') {
        $ctx  = auto_ctx($run);
        auto_log($ctx, 'user', $text !== '' ? $text : $buttonId);
        $step = auto_step((int) $run['current_step_id']);
        if (!$step) { $run['status'] = 'stopped'; auto_save_run($run, $ctx); return 'flow_broken|The step this conversation was waiting on no longer exists'; }
        // What they answered at this step, for the automation's report (includes/replies.php).
        if (function_exists('reply_record_step')) reply_record_step($run, (int) $step['id'], $text !== '' ? $text : $buttonId, $buttonId !== '');
        $cfg  = auto_cfg($step);
        $type = (string) $step['type'];
        $next = $step['next_step_id'];

        // Knowledge-grounded conversation: answer from the KB, keep chatting until the AI
        // says we're done or the turn cap is reached, then hand off to the next node (scoring).
        if ($type === 'ai_chat') {
            $latest = $text !== '' ? $text : $buttonId;
            /* The answer goes where the conversation is (Messenger, Instagram, the website) — the
               route is otherwise only set inside automation_run_steps(), so without this every
               reply after the first went out on WhatsApp. */
            if (function_exists('auto_route_for') && !auto_dry_run() && auto_route_for($client, $run, $cfg, $contact) === false) {
                $run['status'] = 'stopped'; auto_save_run($run, $ctx);
                return 'not_reachable|This person cannot be reached on ' . ($run['channel'] ?? 'whatsapp');
            }
            if (auto_chat_turn($client, $run, $step, $contact, $ctx, $cfg, $latest)) {
                $run['status'] = 'active';
                $run['current_step_id'] = $next;     // done → advance to scoring / collect
                automation_run_steps($client, $contact, $run, $ctx);
            } else {
                $run['status'] = 'waiting_input';     // keep chatting on this node
                auto_save_run($run, $ctx);
            }
            return 'resumed|AI conversation';
        }

        if ($type === 'question') {
            $saveAs = trim((string) ($cfg['save_as'] ?? ''));
            // Kept for the rest of the conversation, and on the contact (so it is there afterwards too).
            if ($saveAs !== '') { $ctx['fields'][$saveAs] = $text; if ($text !== '') auto_set_contact_attr($contact, $saveAs, mb_substr($text, 0, 500)); }
        } elseif ($type === 'comment_dm') {
            // The answer to a private reply: kept, and the conversation carries on at the next step.
            $saveAs = trim((string) ($cfg['save_as'] ?? '')) ?: 'dm_reply';
            $ctx['fields'][$saveAs] = $text;
        } elseif ($type === 'buttons') {
            $btns = (array) ($cfg['buttons'] ?? []);
            $idx  = ($buttonId !== '' && preg_match('/^b(\d+)$/', $buttonId, $m)) ? (int) $m[1] : -1;
            if ($idx < 0) { // free-text fallback: match by title
                foreach ($btns as $bi => $b) {
                    if (mb_strtolower(trim((string) ($b['title'] ?? ''))) === mb_strtolower(trim($text))) { $idx = $bi; break; }
                }
            }
            if ($idx < 0 && preg_match('/^\s*([1-9])\b/u', $text, $nm)) {
                // A personal number can't send interactive buttons, so they go out as a
                // numbered list — "2" means the second option. Harmless on Cloud too,
                // where someone may type the number instead of tapping.
                $n = (int) $nm[1] - 1;
                if (isset($btns[$n])) $idx = $n;
            }
            if ($idx >= 0 && isset($btns[$idx])) {
                $run['score'] = (int) $run['score'] + (int) ($btns[$idx]['points'] ?? 0);
                $next = $btns[$idx]['next_step_id'] ?? $next;
                // "Save their choice as": the button they tapped, kept like a question's answer.
                $saveAs = trim((string) ($cfg['save_as'] ?? ''));
                if ($saveAs !== '') { $ctx['fields'][$saveAs] = (string) ($btns[$idx]['title'] ?? ''); auto_set_contact_attr($contact, $saveAs, (string) ($btns[$idx]['title'] ?? '')); }
            }
        } elseif ($type === 'template' && !empty($cfg['routes'])) {
            // The first message's buttons: each one opens its own conversation (Lead Qualifier).
            $route = auto_template_route((array) $cfg['routes'], $text, $buttonId);
            if ($route !== null) {
                $what = auto_template_route_apply($client, $run, $step, $contact, $ctx, $route, $next);
                if ($what === 'unreachable') { $run['status'] = 'stopped'; auto_save_run($run, $ctx); return 'not_reachable|This person cannot be reached on ' . ($run['channel'] ?? 'whatsapp'); }
            }
        } elseif ($type === 'ai_branch') {
            $branches = (array) ($cfg['branches'] ?? []);
            $idx = ai_classify($client, $ctx['transcript'], $branches);
            if ($idx >= 0 && isset($branches[$idx])) {
                $run['score'] = (int) $run['score'] + (int) ($branches[$idx]['points'] ?? 0);
                $next = $branches[$idx]['next_step_id'] ?? ($cfg['fallback_next'] ?? $next);
            } else {
                $next = $cfg['fallback_next'] ?? $next;
            }
        }

        $run['status'] = 'active';
        $run['current_step_id'] = $next;
        automation_run_steps($client, $contact, $run, $ctx);
        return 'resumed|step type: ' . $type;
    }

    // Messenger / Instagram: their own triggers, from flow_triggers.
    if ($channel !== 'whatsapp') {
        $prior = (int) db_val("SELECT COUNT(*) FROM flow_runs WHERE contact_id=?", [(int) $contact['id']]);
        $flow = auto_match_social((int) $client['id'], $channel, $text !== '' ? $text : $buttonId, $socialTrigger, $socialAd, $prior === 0);
        if (!$flow) return 'no_flow|No ' . $channel . ' trigger matched this message';
        auto_start($client, $contact, $flow, $text, [], $channel, ['trigger_kind' => (string) ($flow['trig_kind'] ?? '')]);
        return 'started|' . ($flow['trig_kind'] ?? $channel) . ': ' . (string) $flow['name'];
    }

    // No waiting run → try to start one (text triggers only).
    if ($text === '') {
        return 'no_text|Nothing to match on: a photo or voice note with no caption';
    }
    // A tapped button (a reply button or a template's quick reply) with no conversation waiting on it.
    $flow = $buttonId !== '' ? auto_match_button((int) $client['id'], $text, $client['__line'] ?? null) : null;
    $how  = $flow ? 'button' : '';
    if (!$flow) { $flow = auto_match_keyword((int) $client['id'], $text, $client['__line'] ?? null); $how = $flow ? 'keyword' : ''; }
    // A flow can also have WhatsApp keywords as an extra trigger ("also start when…").
    if (!$flow && function_exists('auto_trigger_flow')) {
        $flow = auto_trigger_flow((int) $client['id'], ['wa_keyword'], fn($k, $c) => !empty($c['keywords']) && auto_keywords_match($c, $text));
        if ($flow) $how = 'keyword';
    }

    /* Click-to-WhatsApp, below keyword and above welcome.
         below keyword — a keyword is what the person actually TYPED; the referral is only
           where they came from. Someone who taps a New Cairo ad but rewrites the prefilled
           text to "anything in Zayed?" should get the Zayed flow. When the prefill is sent
           unchanged, which is the common case, no keyword matches it and the ad flow wins.
         above welcome — the ad trigger is strictly more specific: it knows WHY they are here,
           welcome only knows they are new. Same reasoning that already puts keyword first.
       Only the opening message of a conversation carries a referral, so this rung can only
       ever fire once per conversation. */
    if (!$flow && $adSource !== '') {
        $flow = auto_match_ad((int) $client['id'], $adSource, $client['__line'] ?? null);
        if (!$flow && function_exists('auto_trigger_flow')) {
            $flow = auto_trigger_flow((int) $client['id'], ['wa_ad'], fn($k, $c) => empty($c['ad_ids']) || in_array($adSource, (array) $c['ad_ids'], true));
        }
        if ($flow) $how = 'ad';
    }

    if (!$flow) {
        // welcome: first inbound and no prior run for this contact
        $prior = (int) db_val("SELECT COUNT(*) FROM flow_runs WHERE contact_id=?", [(int) $contact['id']]);
        if ($prior === 0) {
            $flow = auto_welcome_flow((int) $client['id'], $client['__line'] ?? null);
            if (!$flow && function_exists('auto_trigger_flow')) $flow = auto_trigger_flow((int) $client['id'], ['wa_welcome'], fn() => true);
            if ($flow) $how = 'welcome';
        }
        // Catch-all: nothing matched and they're not new → answer anyway (e.g. an AI agent
        // acting as an always-on FAQ) instead of leaving the message unanswered.
        if (!$flow) {
            $flow = auto_default_flow((int) $client['id'], $client['__line'] ?? null);
            if (!$flow && function_exists('auto_trigger_flow')) $flow = auto_trigger_flow((int) $client['id'], ['wa_any'], fn() => true);
            if ($flow) $how = 'default';
        }
    }
    if (!$flow) {
        // The commonest silent case by far, and the one that looks most like a bug: the first
        // message from someone gets the welcome flow, and every message after it matches
        // nothing. Only a default (catch-all) flow answers those.
        return $run
            ? 'no_flow|A conversation is already open (' . $run['status'] . ') but nothing matched this message, and there is no default flow'
            : 'no_flow|No keyword matched and no default (catch-all) flow is active';
    }
    auto_start($client, $contact, $flow, $text, $seedFields);
    return 'started|' . $how . ': ' . (string) $flow['name'];
}

/* ── cron: resume due timer waits ── */
function automation_tick(int $limit = 100): int
{
    $due = db_all(
        "SELECT * FROM flow_runs WHERE status='waiting_timer' AND wait_until IS NOT NULL AND wait_until <= NOW()
         ORDER BY id ASC LIMIT " . (int) $limit
    );
    $n = 0;
    foreach ($due as $run) {
        $client  = db_row("SELECT * FROM clients WHERE id=?", [(int) $run['client_id']]);
        $contact = db_row("SELECT * FROM contacts WHERE id=?", [(int) $run['contact_id']]);
        if (!$client || !$contact) { db_run("UPDATE flow_runs SET status='stopped' WHERE id=?", [(int) $run['id']]); continue; }
        $client = auto_line_client($client, (string) ($run['line'] ?? '') ?: null);   // on the number the run started on
        $run['status'] = 'active';
        $run['wait_until'] = null;
        if (!empty($run['await_wamid'])) db_run("UPDATE flow_runs SET await_wamid=NULL WHERE id=?", [(int) $run['id']]);
        automation_run_steps($client, $contact, $run, auto_ctx($run));
        $n++;
    }
    return $n;
}

/**
 * Meta reported a message sent (or delivered, read, failed). An automation that was holding its
 * next step until this picture went out carries on now — so the picture arrives first.
 */
function automation_media_sent(string $wamid): bool
{
    if ($wamid === '' || !db_has_column('flow_runs', 'await_wamid')) return false;
    $run = db_row("SELECT * FROM flow_runs WHERE await_wamid=? AND status='waiting_timer' LIMIT 1", [$wamid]);
    if (!$run) return false;
    // Claim it, so the worker (or a second status for the same message) does not run it too.
    if (db_run("UPDATE flow_runs SET await_wamid=NULL, wait_until=NULL, status='active' WHERE id=? AND await_wamid=? AND status='waiting_timer'", [(int) $run['id'], $wamid]) === 0) return false;
    $client  = db_row("SELECT * FROM clients WHERE id=?", [(int) $run['client_id']]);
    $contact = db_row("SELECT * FROM contacts WHERE id=?", [(int) $run['contact_id']]);
    if (!$client || !$contact) return false;
    $client = auto_line_client($client, (string) ($run['line'] ?? '') ?: null);
    $run['status'] = 'active'; $run['wait_until'] = null; $run['await_wamid'] = null;
    auto_replying(true);   // a conversation in progress, not cold outreach
    try { automation_run_steps($client, $contact, $run, auto_ctx($run)); } finally { auto_replying(false); }
    return true;
}

/**
 * Mark cold-outreach runs that never got a reply as 'no_answer'. A run counts as "no answer"
 * when it is still waiting on the first inbound (its transcript has no 'user' line — the
 * outreach template was sent but the lead never replied) and it was created more than
 * $hours ago. Returns the number of runs marked.
 */
function automation_sweep_no_answer(int $hours = 24): int
{
    $hours = max(0, $hours);
    $rows = db_all(
        "SELECT r.id, r.context FROM flow_runs r
          WHERE r.status='waiting_input' AND r.grade IS NULL
            AND r.created_at < (NOW() - INTERVAL " . (int) $hours . " HOUR)
            -- They wrote back (maybe to a person in the Inbox): that's an answer, scored from the Inbox instead.
            AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.contact_id=r.contact_id AND m.direction='in' AND m.created_at > r.created_at)"
    );
    $n = 0;
    foreach ($rows as $row) {
        $ctx = json_decode((string) $row['context'], true) ?: [];
        $replied = false;
        foreach ((array) ($ctx['transcript'] ?? []) as $m) {
            if (($m['role'] ?? '') === 'user') { $replied = true; break; }
        }
        if ($replied) continue; // they did reply → not a "no answer"
        db_run("UPDATE flow_runs SET grade='no_answer', status='stopped', updated_at=NOW() WHERE id=?", [(int) $row['id']]);
        $n++;
    }
    return $n;
}

/**
 * A qualifier lead marked "No answer" who writes back later: the conversation picks up where it
 * stopped (within 30 days, while the qualifier is still on), so late replies get qualified too.
 */
function auto_revive_no_answer(array $contact): ?array
{
    $run = db_row("SELECT r.* FROM flow_runs r JOIN flows f ON f.id=r.flow_id
                    WHERE r.contact_id=? AND r.status='stopped' AND r.grade='no_answer' AND f.kind='qualifier' AND f.status='active'
                      AND r.created_at > NOW() - INTERVAL 30 DAY ORDER BY r.id DESC LIMIT 1", [(int) $contact['id']]);
    if (!$run || !$run['current_step_id']) return null;
    db_run("UPDATE flow_runs SET status='waiting_input', grade=NULL, updated_at=NOW() WHERE id=?", [(int) $run['id']]);
    $run['status'] = 'waiting_input'; $run['grade'] = null;
    return $run;
}

/**
 * Score qualifier leads from their real conversation in the Inbox — for leads who replied but whose
 * qualifier could not carry on: marked "No answer" before they wrote, or a person took the chat over
 * from the Inbox. Uses the qualifier's own scoring (its AI score steps and Hot/Warm thresholds),
 * sends nothing, and scores again when new messages arrive. Returns how many were scored.
 */
function automation_rescore_from_inbox(int $limit = 20, ?int $flowId = null, ?int $clientId = null): int
{
    if (!function_exists('ai_score_reply')) return 0;
    $w = "f.kind='qualifier' AND r.status IN ('stopped','waiting_input','completed') AND (r.grade='no_answer' OR r.grade IS NULL OR r.grade='' OR JSON_EXTRACT(r.context, '$.scored_from_inbox') IS NOT NULL)";
    $p = [];
    if ($flowId) { $w .= " AND r.flow_id=?"; $p[] = $flowId; }
    if ($clientId) { $w .= " AND r.client_id=?"; $p[] = $clientId; }
    // Only runs with a reply newer than their last scoring.
    $rows = db_all("SELECT r.* FROM flow_runs r JOIN flows f ON f.id=r.flow_id
                     WHERE $w AND NOT (r.grade <=> 'not_interested')
                       AND EXISTS (SELECT 1 FROM messages m WHERE m.contact_id=r.contact_id AND m.direction='in' AND m.created_at > r.created_at
                                     AND m.created_at > COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.context, '$.scored_from_inbox')), '2000-01-01'))
                       AND (r.status <> 'waiting_input' OR EXISTS (SELECT 1 FROM contacts c WHERE c.id=r.contact_id AND c.bot_paused_until > NOW())
                            OR r.updated_at < NOW() - INTERVAL 30 MINUTE)
                     ORDER BY r.updated_at LIMIT " . (int) $limit, $p);
    $n = 0;
    foreach ($rows as $run) {
        $flow = auto_flow((int) $run['flow_id']);
        $client = db_row("SELECT * FROM clients WHERE id=?", [(int) $run['client_id']]);
        if (!$flow || !$client || ($client['status'] ?? '') !== 'active') continue;
        // The conversation as the Inbox has it, from the qualifier's first message on.
        $msgs = db_all("SELECT direction, body FROM messages WHERE contact_id=? AND created_at >= ? ORDER BY id LIMIT 80", [(int) $run['contact_id'], $run['created_at']]);
        $transcript = array_map(fn($m) => ['role' => $m['direction'] === 'in' ? 'user' : 'assistant', 'text' => (string) $m['body']], $msgs);
        if (!array_filter($transcript, fn($t) => $t['role'] === 'user')) continue;
        $score = 0; $any = false;
        foreach (db_all("SELECT config FROM flow_steps WHERE flow_id=? AND type='ai_score' ORDER BY sort, id", [(int) $flow['id']]) as $st) {
            $cfg = json_decode((string) $st['config'], true) ?: [];
            $score += ai_score_reply($client, $transcript, (string) ($cfg['criterion'] ?? ''), (int) ($cfg['max_points'] ?? 0));
            $any = true;
        }
        foreach (db_all("SELECT config FROM flow_steps WHERE flow_id=? AND type='score'", [(int) $flow['id']]) as $st) $score += (int) ((json_decode((string) $st['config'], true) ?: [])['points'] ?? 0);
        if (!$any) continue;                                  // a qualifier with no AI scoring step: nothing to judge with
        $grade = $score >= (int) $flow['hot_min'] ? 'hot' : ($score >= (int) $flow['warm_min'] ? 'warm' : 'cold');
        $ctx = auto_ctx($run);
        $ctx['scored_from_inbox'] = date('Y-m-d H:i:s');
        $ctx['inbox_score'] = $score;
        $ctx['inbox_transcript_len'] = count($transcript);
        // A conversation a person is handling stays open; a "No answer" that replied is now finished and graded.
        $status = $run['status'] === 'waiting_input' ? 'waiting_input' : 'completed';
        db_run("UPDATE flow_runs SET score=?, grade=?, status=?, context=?, updated_at=NOW() WHERE id=?",
               [$score, $grade, $status, json_encode($ctx, JSON_UNESCAPED_UNICODE), (int) $run['id']]);
        $n++;
    }
    return $n;
}

/* ── Lead entry (sheet/upload): QUEUE the outreach; the background worker sends it in
      throttled parallel batches (see automation_send_outreach). Never sends synchronously
      here — that made bulk imports hang and hit WhatsApp rate limits. ── */
function automation_enqueue_lead(array $client, array $flow, array $contact, string $enrolKey = ''): bool
{
    $ctx = ['fields' => [], 'transcript' => []];

    /* enrol_key makes "this person enters once" a database rule rather than a hope, so two
       imports running at the same time can't both enrol them.
       It is set ONLY on this path: a chatbot contact legitimately re-enters a keyword flow
       every time they message, and auto_start() leaves the column NULL so those never collide.

       Sheet/CSV imports key on flow+contact — one lead, one run, ever.
       Campaign follow-ups pass their own key scoped to the campaign, because the same
       contact may legitimately be followed up into the same flow by a later campaign. */
    $key = $enrolKey !== '' ? $enrolKey : ((int) $flow['id'] . ':' . (int) $contact['id']);
    $inserted = db_run(
        "INSERT IGNORE INTO flow_runs (flow_id,client_id,contact_id,current_step_id,status,score,context,enrol_key,created_at)
         VALUES (?,?,?,?, 'queued', 0, ?, ?, NOW())",
        [(int) $flow['id'], (int) $client['id'], (int) $contact['id'], $flow['first_step_id'],
         json_encode($ctx, JSON_UNESCAPED_UNICODE), $key]
    );
    if ($inserted === 0) return false;   // already enrolled — a concurrent import won
    db_run("UPDATE flows SET runs_count=runs_count+1 WHERE id=?", [(int) $flow['id']]);
    return true;
}

/**
 * Per-step figures for the canvas: how many people reached each step, how many got past it,
 * and how many stopped there.
 *
 * "Stalled" is deliberately derived (reached minus advanced) rather than stored, so it is
 * correct even for failure modes nobody thought to record explicitly.
 */
function automation_step_stats(int $flowId): array
{
    $rows = db_all(
        "SELECT step_id,
                SUM(outcome IN ('reached','advanced','stalled')) AS reached,
                SUM(outcome = 'advanced')                        AS advanced
           FROM flow_step_events WHERE flow_id = ? GROUP BY step_id", [$flowId]
    );
    $out = [];
    foreach ($rows as $r) {
        $reached  = (int) $r['reached'];
        $advanced = (int) $r['advanced'];
        $out[(int) $r['step_id']] = [
            'reached'  => $reached,
            'advanced' => $advanced,
            'stalled'  => max(0, $reached - $advanced),
        ];
    }
    return $out;
}

/**
 * What is going wrong in this flow right now — the Problems list.
 *
 * Two sources, because a step can fail in two different ways: the send itself was rejected
 * by WhatsApp (flow_messages carries the error), or the step never managed to send at all
 * (flow_step_events records why). Both were previously invisible.
 */
function automation_problems(int $flowId, int $limit = 50): array
{
    $out = [];

    foreach (db_all(
        "SELECT step_id, error_title, COUNT(*) n, MAX(created_at) last_at
           FROM flow_messages
          WHERE flow_id = ? AND status = 'failed'
          GROUP BY step_id, error_title
          ORDER BY n DESC LIMIT " . (int) $limit, [$flowId]) as $r) {
        $out[] = [
            'step_id' => (int) $r['step_id'],
            'count'   => (int) $r['n'],
            'last_at' => (string) $r['last_at'],
            'title'   => 'WhatsApp rejected the message',
            'detail'  => (string) ($r['error_title'] ?: 'No reason given.'),
        ];
    }

    $reasons = [
        'outside_24h_window' => ['Blocked by the 24-hour rule',
            'The customer had not messaged recently, so WhatsApp would not allow a free-form message.'],
    ];
    foreach (db_all(
        "SELECT step_id, reason, COUNT(*) n, MAX(updated_at) last_at
           FROM flow_step_events
          WHERE flow_id = ? AND outcome = 'stalled' AND reason IS NOT NULL
          GROUP BY step_id, reason
          ORDER BY n DESC LIMIT " . (int) $limit, [$flowId]) as $r) {
        [$t, $d] = $reasons[(string) $r['reason']] ?? ['This step could not run', (string) $r['reason']];
        $out[] = [
            'step_id' => (int) $r['step_id'],
            'count'   => (int) $r['n'],
            'last_at' => (string) $r['last_at'],
            'title'   => $t,
            'detail'  => $d,
        ];
    }

    usort($out, fn($a, $b) => $b['count'] <=> $a['count']);
    return $out;
}

/**
 * Install a ready-made automation for a client.
 *
 * Clones the template's steps into their own flow, so what they get is theirs to edit and the
 * template is never touched. The graph uses its own keys ("greet", "ask") rather than step ids,
 * which are only known after insertion — so this inserts first, then wires the links.
 *
 * Returns the new flow id, or 0 if the template is gone.
 */
function automation_install_template(array $client, string $code, string $name = ''): int
{
    $tpl = db_row("SELECT * FROM flow_templates WHERE code=? AND is_active=1", [$code]);
    if (!$tpl) return 0;

    $graph = json_decode((string) $tpl['graph'], true);
    $steps = is_array($graph['steps'] ?? null) ? $graph['steps'] : [];
    if (!$steps) return 0;

    $cid = (int) $client['id'];
    $pdo = db();
    $pdo->beginTransaction();
    try {
        $flowId = db_insert(
            "INSERT INTO flows (client_id,name,kind,status,trigger_type,hot_min,warm_min,created_at)
             VALUES (?,?, 'bot', 'paused', ?, 70, 40, NOW())",
            [$cid, $name !== '' ? $name : (string) $tpl['name'], (string) $tpl['trigger_type']]
        );

        // Insert every step first so each has an id, laid out left to right on the canvas.
        $ids = [];
        foreach ($steps as $i => $st) {
            $ids[(string) $st['k']] = db_insert(
                "INSERT INTO flow_steps (flow_id,client_id,sort,pos_x,pos_y,type,config,created_at)
                 VALUES (?,?,?,?,?,?,?,NOW())",
                [$flowId, $cid, $i, 80 + ($i % 4) * 250, 120 + intdiv($i, 4) * 170,
                 (string) $st['type'], json_encode((array) ($st['cfg'] ?? []), JSON_UNESCAPED_UNICODE)]
            );
        }
        // Now that every key has an id, join them up.
        foreach ($steps as $st) {
            $next = $st['next'] ?? null;
            if ($next !== null && isset($ids[(string) $next])) {
                db_run("UPDATE flow_steps SET next_step_id=? WHERE id=?",
                    [$ids[(string) $next], $ids[(string) $st['k']]]);
            }
        }
        db_run("UPDATE flows SET first_step_id=? WHERE id=?", [$ids[(string) $steps[0]['k']], $flowId]);
        $pdo->commit();
        return $flowId;
    } catch (Throwable $e) {
        $pdo->rollBack();
        return 0;
    }
}

/**
 * Copy a flow — automation, qualifier or agent — into a fresh draft owned by the same client.
 *
 * The copy is a real second flow, not a reference: its own steps, its own runs, its own
 * history. Nothing is shared with the original, so editing or deleting one cannot affect
 * the other.
 *
 * Three things are deliberately NOT copied:
 *   - status  — the copy always lands as a draft. Duplicating a live automation and having
 *               the copy start messaging people the same second would be indefensible.
 *   - runs, leads, chats and sends — they belong to the original's history, not the copy's.
 *   - runs_count — for the same reason; the copy starts at zero.
 *
 * Step ids are the hard part. A step points at the next one through `next_step_id`, and
 * branching steps hold further ids *inside* their JSON config (a button's target, an AI
 * branch's target, a condition's yes/no, an A/B path, an HTTP failure route). Every one of
 * those has to be rewritten to the copy's ids, or the duplicate would quietly wire itself
 * back into the original's steps. `jump.flow_id` is left alone on purpose — it points at
 * another flow, which the copy should still hand over to.
 *
 * Returns the new flow id, or 0 if the source is missing or does not belong to the client.
 */
function flow_duplicate(int $flowId, int $clientId, string $kind = ''): int
{
    $sql = "SELECT * FROM flows WHERE id=? AND client_id=?";
    $args = [$flowId, $clientId];
    if ($kind !== '') { $sql .= " AND kind=?"; $args[] = $kind; }
    $flow = db_row($sql, $args);
    if (!$flow) return 0;

    $steps = db_all("SELECT * FROM flow_steps WHERE flow_id=? ORDER BY id", [$flowId]);

    $pdo = db();
    $pdo->beginTransaction();
    try {
        $newId = db_insert(
            "INSERT INTO flows (client_id,name,kind,status,trigger_type,trigger_config,source_config,
                                hot_min,warm_min,runs_count,created_at)
             VALUES (?,?,?, 'draft', ?,?,?,?,?, 0, NOW())",
            [$clientId, flow_copy_name((string) $flow['name'], $clientId, (string) $flow['kind']),
             (string) $flow['kind'], (string) $flow['trigger_type'],
             $flow['trigger_config'], $flow['source_config'],
             (int) $flow['hot_min'], (int) $flow['warm_min']]
        );

        // Insert every step first, so each old id has a new one to be rewritten to.
        $map = [];
        foreach ($steps as $st) {
            $map[(int) $st['id']] = db_insert(
                "INSERT INTO flow_steps (flow_id,client_id,sort,pos_x,pos_y,type,config,created_at)
                 VALUES (?,?,?,?,?,?,?,NOW())",
                [$newId, $clientId, (int) $st['sort'], (int) $st['pos_x'], (int) $st['pos_y'],
                 (string) $st['type'], (string) $st['config']]
            );
        }
        // Now rewrite every link — the column and the ones buried in the config.
        foreach ($steps as $st) {
            $cfg = json_decode((string) $st['config'], true);
            $cfg = is_array($cfg) ? flow_remap_step_config($cfg, $map) : [];
            db_run("UPDATE flow_steps SET next_step_id=?, config=? WHERE id=?", [
                $map[(int) $st['next_step_id']] ?? null,
                json_encode($cfg, JSON_UNESCAPED_UNICODE),
                $map[(int) $st['id']],
            ]);
        }
        db_run("UPDATE flows SET first_step_id=? WHERE id=?",
            [$map[(int) $flow['first_step_id']] ?? null, $newId]);

        $pdo->commit();
        if (function_exists('activity_log')) {
            $srcName = (string) db_val("SELECT name FROM flows WHERE id=?", [$flowId]);
            activity_log(basename((string) ($_SERVER['SCRIPT_NAME'] ?? 'automations.php')), 'created_as_copy', [
                'client_id' => $clientId, 'target_type' => (($fk = (string) db_val("SELECT kind FROM flows WHERE id=?", [$newId])) === 'qualifier' ? 'qualifier' : ($fk === 'agent' ? 'agent' : 'automation')),
                'target_id' => $newId, 'target_name' => (string) db_val("SELECT name FROM flows WHERE id=?", [$newId]),
                'result' => 'Copy of "' . $srcName . '" (#' . $flowId . ')']);
        }
        return $newId;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('flow duplicate failed: ' . $e->getMessage());
        return 0;
    }
}

/** Rewrite every step id a config holds. Unknown ids become null rather than pointing out. */
function flow_remap_step_config(array $cfg, array $map): array
{
    $to = fn($old) => $old ? ($map[(int) $old] ?? null) : null;

    foreach (['yes_next', 'no_next', 'fail_next', 'fallback_next'] as $k) {
        if (array_key_exists($k, $cfg)) $cfg[$k] = $to($cfg[$k]);
    }
    foreach (['buttons', 'branches', 'paths', 'routes'] as $list) {
        if (!isset($cfg[$list]) || !is_array($cfg[$list])) continue;
        foreach ($cfg[$list] as $i => $row) {
            if (is_array($row) && array_key_exists('next_step_id', $row)) {
                $cfg[$list][$i]['next_step_id'] = $to($row['next_step_id']);
            }
        }
    }
    return $cfg;
}

/**
 * "Welcome bot" → "Welcome bot (copy)", then "(copy 2)" and so on. Duplicating three times
 * should give three tellable-apart names, not three identical ones.
 */
function flow_copy_name(string $name, int $clientId, string $kind): string
{
    $base = preg_replace('/\s*\(copy(?:\s+\d+)?\)$/u', '', trim($name));
    if ($base === '') $base = 'Untitled';
    $taken = array_column(
        db_all("SELECT name FROM flows WHERE client_id=? AND kind=?", [$clientId, $kind]), 'name');

    // 190 is the column width; leave room for the suffix rather than have MySQL truncate it.
    $fit = fn(string $suffix) => mb_substr($base, 0, 190 - mb_strlen($suffix)) . $suffix;

    $try = $fit(' (copy)');
    for ($n = 2; in_array($try, $taken, true) && $n < 200; $n++) $try = $fit(" (copy {$n})");
    return $try;
}

/** The ready-made automations on offer. */
function automation_templates(): array
{
    return db_all("SELECT code, name, summary, trigger_type FROM flow_templates WHERE is_active=1 ORDER BY sort, name");
}

/**
 * Check a flow for the mistakes that make it stop dead without telling anyone.
 *
 * Every one of these is a real failure mode of the engine: a node with no outgoing edge
 * silently ends the conversation, a deleted template fails every send, a free-form node on
 * the Cloud API is refused outside the 24-hour window. None of them are visible on the
 * canvas today — the flow just stops.
 *
 * Returns ['level'=>'error'|'warn', 'step_id'=>int, 'title'=>string, 'detail'=>string][].
 */
function automation_validate(array $flow, array $client = []): array
{
    $issues = [];
    $flowId = (int) $flow['id'];
    $steps  = db_all("SELECT * FROM flow_steps WHERE flow_id=? ORDER BY sort, id", [$flowId]);
    $byId   = [];
    foreach ($steps as $st) $byId[(int) $st['id']] = $st;

    $add = function (string $level, int $stepId, string $title, string $detail) use (&$issues) {
        $issues[] = ['level' => $level, 'step_id' => $stepId, 'title' => $title, 'detail' => $detail];
    };

    if (!$steps) {
        $add('error', 0, 'This flow is empty', 'Add at least one step before turning it on.');
        return $issues;
    }
    $first = (int) ($flow['first_step_id'] ?? 0);
    if ($first <= 0 || !isset($byId[$first])) {
        $add('error', 0, 'No starting step', 'Nothing is connected to the trigger, so the flow can never begin.');
    }

    /* Which nodes can actually be reached from the trigger? Walk forward through next_step_id
       and every branch target; anything left over is dead weight the customer never sees. */
    $reached = [];
    $queue   = $first > 0 ? [$first] : [];
    while ($queue) {
        $id = (int) array_shift($queue);
        if ($id <= 0 || isset($reached[$id]) || !isset($byId[$id])) continue;
        $reached[$id] = true;
        foreach (auto_step_targets($byId[$id]) as $t) $queue[] = $t;
    }

    $isPersonal = $client && function_exists('channel_is_personal') && channel_is_personal($client);

    /* ── trigger-level problems ──
       Everything below this walks the steps INSIDE the flow. These two are about the flow's
       relationship to the outside world, which is exactly why they were invisible: the graph
       can be perfect and the flow still never run. */

    $trigger = (string) ($flow['trigger_type'] ?? '');

    // An ad trigger needs Meta's referral, which only exists on the Cloud API. On a personal
    // number this flow can never fire at all — not "rarely", never.
    if ($trigger === 'ad' && $isPersonal) {
        $add('error', 0, 'This trigger needs the WhatsApp Business API',
             'Ads tell us which ad someone tapped through Meta\'s own callback, and a personal '
           . 'number never receives that. This automation will not run while you send from your '
           . 'own number.');
    }

    // A Messenger / Instagram / comment / lead form / CRM stage flow starts only from its flow_triggers row.
    if ($trigger === 'channel' && function_exists('auto_flow_triggers')
        && !array_filter(auto_flow_triggers($flowId), fn($t) => (int) $t['active'] === 1)) {
        $add('error', 0, 'This automation has no trigger',
             'Choose what starts it in Trigger, or add one under "Also start this automation when…".');
    }
    if ($trigger === 'channel' && function_exists('auto_flow_triggers')) {
        foreach (auto_flow_triggers($flowId) as $t) {
            if ($t['kind'] === 'crm_stage' && empty($t['config']['stage_id'])) {
                $add('error', 0, 'Choose the CRM stage', 'The trigger "a lead reaches a stage" needs a stage.');
            }
        }
    }

    /* Two Live flows on the same trigger: only one can ever win, and the loser sits there
       marked Live looking healthy. auto_welcome_flow() / auto_default_flow() / auto_match_ad()
       all resolve with `ORDER BY (kind='agent') DESC, id` and LIMIT 1, so the OLDER flow wins
       and the newer one is silently dead. Keyword flows are exempt: several can coexist because
       they are distinguished by their words, not by the trigger alone. */
    if (in_array($trigger, ['welcome', 'default'], true)
        || ($trigger === 'ad' && (string) ((json_decode((string) ($flow['trigger_config'] ?? ''), true) ?: [])['mode'] ?? 'any') === 'any')) {
        try {
            $rivals = db_all(
                "SELECT id, name, trigger_config FROM flows
                  WHERE client_id=? AND id<>? AND status='active' AND trigger_type=?
                  ORDER BY (kind='agent') DESC, id",
                [(int) ($flow['client_id'] ?? 0), $flowId, $trigger]);

            // An "any ad" flow only competes with other "any ad" flows, not with ones pinned
            // to specific ads — those are more specific and win on their own ads regardless.
            if ($trigger === 'ad') {
                $rivals = array_values(array_filter($rivals, function ($r) {
                    $m = (json_decode((string) ($r['trigger_config'] ?? ''), true) ?: [])['mode'] ?? 'any';
                    return $m !== 'ads';
                }));
            }

            if ($rivals) {
                $names = implode(', ', array_map(fn($r) => (string) $r['name'], array_slice($rivals, 0, 3)));
                $add('warn', 0, 'Another Live automation already uses this trigger',
                     'Only one can run: ' . $names . '. Whichever was created first wins, so this '
                   . 'one may never fire. Switch the other off, or give one of them a different trigger.');
            }
        } catch (Throwable $e) { /* never block validation on this */ }
    }

    foreach ($steps as $st) {
        $sid  = (int) $st['id'];
        $type = (string) $st['type'];
        $cfg  = auto_cfg($st);
        $next = (int) ($st['next_step_id'] ?? 0);

        if (!isset($reached[$sid])) {
            $add('warn', $sid, 'Nothing leads here', 'This step is not connected to the flow, so it never runs.');
        }

        // A node that waits for an answer but has nowhere to go leaves the customer hanging.
        if (in_array($type, ['question', 'buttons', 'list_msg'], true) && !auto_step_targets($st)) {
            $add('error', $sid, 'Asks a question with no next step',
                 'The customer answers and the conversation stops with no reply.');
        }
        if ($type === 'buttons' && !array_filter((array) ($cfg['buttons'] ?? []))) {
            $add('error', $sid, 'Buttons step has no buttons', 'Add at least one option for the customer to choose.');
        }
        if ($type === 'list_msg' && !array_filter((array) ($cfg['options'] ?? []))) {
            $add('error', $sid, 'List step has no options', 'Add at least one option for the customer to pick from.');
        }
        if ($type === 'condition' && trim((string) ($cfg['field'] ?? '')) === '') {
            $add('error', $sid, 'Condition checks nothing', 'Choose what this step should look at before it branches.');
        }
        if ($type === 'http' && !safe_http_url_ok((string) ($cfg['url'] ?? ''))) {
            $add('error', $sid, 'That web address will be refused',
                 'Use a public https:// address. Private and local addresses are blocked for security.');
        }
        if ($type === 'jump') {
            $t = (int) ($cfg['flow_id'] ?? 0);
            if ($t <= 0 || !db_row("SELECT id FROM flows WHERE id=? AND status<>'archived'", [$t])) {
                $add('error', $sid, 'Jumps to an automation that is gone', 'Pick the automation to continue into.');
            } elseif ($t === $flowId) {
                $add('error', $sid, 'Jumps to itself', 'That would loop forever. Point it at a different automation.');
            }
        }

        // A template that no longer exists fails on every single send.
        if ($type === 'template' && trim((string) ($cfg['text'] ?? '')) === '') {
            $tid = (int) ($cfg['template_id'] ?? 0);
            if ($tid <= 0) {
                $add('error', $sid, 'No template chosen', 'Pick an approved template, or write the message text.');
            } elseif (!db_row("SELECT id FROM templates WHERE id=?", [$tid])) {
                $add('error', $sid, 'The template was deleted', 'This step fails for every contact until you pick another.');
            }
        }

        if (in_array($type, ['ai_chat', 'ai_branch', 'ai_score'], true)) {
            if ($client && function_exists('ai_configured') && !ai_configured($client)) {
                $add('error', $sid, 'AI step with no AI configured',
                     'Add an AI key in Settings, or this step stops the flow.');
            }
            if ($type === 'ai_chat' && trim((string) ($cfg['fallback'] ?? '')) === '') {
                $add('warn', $sid, 'AI step has no fallback message',
                     'If the AI is unavailable the customer gets nothing. Add a message to send instead.');
            }
        }

        // Both send cfg['body']; a blank one is a blank WhatsApp message either way.
        if (in_array($type, ['text', 'question'], true) && trim((string) ($cfg['body'] ?? '')) === '') {
            $add('error', $sid, 'Empty message',
                 $type === 'question' ? 'This step would ask the customer nothing.' : 'This step would send a blank message.');
        }
        // WhatsApp refuses buttons with no words — with or without a picture on top.
        if ($type === 'buttons' && trim((string) ($cfg['body'] ?? '')) === '') {
            $add('error', $sid, 'Buttons step has no message', 'Write the words that go with the buttons' . (trim((string) ($cfg['image'] ?? '')) !== '' ? ' (under the picture)' : '') . ' — WhatsApp does not send buttons without them.');
        }
        if ($type === 'image' && trim((string) ($cfg['link'] ?? '')) === '') {
            $add('error', $sid, 'Image step has no image', 'Add the image to send.');
        }
        if ($next > 0 && !isset($byId[$next])) {
            $add('error', $sid, 'Points at a step that no longer exists', 'The flow ends here instead of continuing.');
        }
    }

    /* The 24-hour rule only bites on the Cloud API, and only when the flow can start before
       the customer has said anything. A keyword or default-reply flow is always a response to
       an inbound message, so its window is open by definition. */
    $coldStart = in_array((string) ($flow['trigger_type'] ?? ''), ['google_sheet', 'csv', 'campaign'], true);
    if (!$isPersonal && $coldStart) {
        foreach ($steps as $st) {
            if (!isset($reached[(int) $st['id']])) continue;
            if (in_array((string) $st['type'], ['text', 'image', 'buttons', 'question'], true)) {
                $add('warn', (int) $st['id'], 'May be blocked by the 24-hour rule',
                     'This flow can start before the customer has messaged you. Until they reply, WhatsApp only allows template steps out.');
                break;   // one warning per flow — the rule is the same for every step
            }
        }
    }
    return $issues;
}

/** Every step this one can hand control to: its next step plus any branch targets. */
function auto_step_targets(array $step): array
{
    $cfg = auto_cfg($step);
    $out = [(int) ($step['next_step_id'] ?? 0)];
    foreach (['buttons', 'branches', 'options', 'paths', 'routes'] as $k) {
        foreach ((array) ($cfg[$k] ?? []) as $b) {
            if (!is_array($b)) continue;
            foreach (['next', 'next_step_id'] as $nk) {
                if (isset($b[$nk])) $out[] = (int) $b[$nk];
            }
        }
    }
    foreach (['yes_step_id', 'no_step_id', 'next_step_id',
              'yes_next', 'no_next', 'fail_next', 'fallback_next'] as $k) {
        if (isset($cfg[$k])) $out[] = (int) $cfg[$k];
    }
    return array_values(array_filter(array_unique($out)));
}

/**
 * Walk a flow as a preview: what would this send, and where would it stop?
 *
 * Runs the real engine with sending disabled, against a throwaway run that is deleted
 * afterwards — so nothing is charged, nothing is delivered, no contact state changes, and
 * no run is left behind. Because it is the same engine, a flow that works in preview works
 * in production; there is no second implementation to fall out of step.
 *
 * $answers lets the caller script replies to Ask nodes so a whole branch can be walked.
 * Returns ['messages'=>[], 'stopped'=>string, 'detail'=>string].
 */
function automation_preview(array $client, array $flow, array $contact, array $answers = []): array
{
    $out = ['messages' => [], 'stopped' => 'end', 'detail' => ''];
    if (empty($flow['first_step_id'])) {
        return ['messages' => [], 'stopped' => 'empty', 'detail' => 'This flow has no first step yet.'];
    }

    $pdo = db();
    // A preview must never be gated by the pacing that protects a real number.
    $wasReplying = auto_replying();
    $pdo->beginTransaction();
    try {
        auto_dry_run(true);
        auto_replying(true);

        /* An account with no contacts yet previews with a stand-in customer. The run needs a real
           contact row, so the stand-in is made inside this transaction — and goes with it. */
        if ((int) ($contact['id'] ?? 0) === 0) {
            $sid = db_insert("INSERT INTO contacts (client_id,phone_e164,name,opt_in_status,last_inbound_at,created_at) VALUES (?,?,?,'in',NOW(),NOW())",
                             [(int) $client['id'], '000000000000', (string) ($contact['name'] ?? 'Sample Customer')]);
            $contact = db_row("SELECT * FROM contacts WHERE id=?", [$sid]) ?: $contact;
        }

        $ctx = ['fields' => [], 'transcript' => [], 'preview' => true];
        $runId = db_insert(
            "INSERT INTO flow_runs (flow_id,client_id,contact_id,current_step_id,status,score,context,created_at)
             VALUES (?,?,?,?, 'active', 0, ?, NOW())",
            [(int) $flow['id'], (int) $client['id'], (int) $contact['id'], (int) $flow['first_step_id'],
             json_encode($ctx, JSON_UNESCAPED_UNICODE)]
        );
        $run = db_row("SELECT * FROM flow_runs WHERE id=?", [$runId]);

        /* Walk, feeding scripted answers to each node that waits for one. The customer's
           replies go into the SAME transcript as the sends, so the preview reads in the
           order the conversation would actually happen. */
        automation_run_steps($client, $contact, $run, $ctx);
        $run = db_row("SELECT * FROM flow_runs WHERE id=?", [$runId]);

        $guard = 0;
        while ($run && $run['status'] === 'waiting_input' && $guard++ < 10) {
            if (!$answers) break;                            // nothing scripted — stop here
            $answer = (string) array_shift($answers);
            $log = &auto_preview_log();
            $log[] = ['step_id' => (int) ($run['current_step_id'] ?? 0), 'type' => 'reply', 'body' => $answer];
            unset($log);
            automation_handle_inbound($client, $contact, ['type' => 'text', 'text' => $answer]);
            $run = db_row("SELECT * FROM flow_runs WHERE id=?", [$runId]);
        }

        $out['messages'] = auto_preview_log();
        $status = (string) ($run['status'] ?? 'completed');
        [$out['stopped'], $out['detail']] = match ($status) {
            'waiting_input' => ['waiting_input', 'Waits here for the customer to answer.'],
            'waiting_timer' => ['waiting_timer', 'Waits here, then continues on a timer.'],
            'blocked'       => ['blocked', 'Stops here — the next message could not be sent.'],
            'stopped'       => ['stopped', 'Ends here.'],
            default         => ['end', 'Reaches the end of the flow.'],
        };
    } finally {
        auto_dry_run(false);
        auto_replying($wasReplying);
        // Roll the whole thing back: the throwaway run, any tags, scores or captured fields.
        $pdo->rollBack();
    }
    return $out;
}

/**
 * Hand campaign recipients to a follow-up automation once their message has landed.
 *
 * Runs from the worker. For every campaign that names a follow-up flow, finds the recipients
 * whose trigger condition is now met and enrols them. Enrolment is QUEUED rather than run
 * inline, so the existing outreach sender paces it — a 5,000-recipient campaign must not try
 * to start 5,000 conversations inside one worker pass, and on a personal number it has to
 * respect the slot budget like everything else.
 *
 * Returns how many contacts were enrolled.
 */
function automation_campaign_followups(int $cap = 500): int
{
    $campaigns = db_all(
        "SELECT c.*, cl.name AS client_name FROM campaigns c
           JOIN clients cl ON cl.id = c.client_id AND cl.status='active'
          WHERE c.follow_flow_id IS NOT NULL
            AND c.status IN ('sending','completed')"
    );
    if (!$campaigns) return 0;

    /* One campaign can have several rules: an automation per button. Each rule is run as the
       same campaign with that button and that automation in place. */
    $rules = [];
    foreach ($campaigns as $camp) {
        $map = (string) $camp['follow_trigger'] === 'button' ? automation_campaign_buttons($camp) : [];
        if ($map) { foreach ($map as $btn => $fidv) $rules[] = ['follow_flow_id' => $fidv, 'follow_button' => $btn] + $camp; }
        else $rules[] = $camp;
    }

    $total = 0;
    foreach ($rules as $camp) {
        if ($total >= $cap) break;
        /* A carousel card's own button ("c2|text") with no wait: the tap starts it at once
           (automation_campaign_claim), and only the tap knows which card it was — here every card
           with that text would match. */
        if (preg_match('/^c\d+\|/', (string) ($camp['follow_button'] ?? '')) && (int) $camp['follow_delay_minutes'] === 0) continue;
        $client = db_row("SELECT * FROM clients WHERE id=?", [(int) $camp['client_id']]);
        $flow   = db_row("SELECT * FROM flows WHERE id=? AND client_id=? AND status NOT IN ('archived','paused')", [(int) $camp['follow_flow_id'], (int) $camp['client_id']]);
        if (!$client || !$flow) continue;

        $delay = max(0, (int) $camp['follow_delay_minutes']);

        /* WHEN does a recipient become due?
           Each trigger hangs off a timestamp the send path already records, so "has it
           happened yet" is simply "is that column set, and has the delay elapsed". */
        $replied = "EXISTS (SELECT 1 FROM messages m
                             WHERE m.client_id = cm.client_id AND m.contact_id = cm.contact_id
                               AND m.direction = 'in' AND m.created_at > cm.sent_at)";
        // Tapped one of the template's quick-reply buttons (reply_events) — a named one, or any.
        $btn = trim((string) ($camp['follow_button'] ?? ''));
        $tapped = "EXISTS (SELECT 1 FROM reply_events re WHERE re.campaign_message_id = cm.id AND re.kind = 'button'"
                // A card's own button ("c2|text"): the reply records only its text.
                . ($btn !== '' ? " AND re.body = " . db()->quote((string) preg_replace('/^c\d+\|/', '', $btn)) : '') . ")";
        $due = match ((string) $camp['follow_trigger']) {
            'button'    => (function_exists('replies_ready') && replies_ready() ? $tapped : '0') . " AND cm.sent_at <= (NOW() - INTERVAL {$delay} MINUTE)",
            'delivered' => "cm.delivered_at IS NOT NULL AND cm.delivered_at <= (NOW() - INTERVAL {$delay} MINUTE)",
            'read'      => "cm.read_at IS NOT NULL AND cm.read_at <= (NOW() - INTERVAL {$delay} MINUTE)",
            'replied'   => "{$replied} AND cm.sent_at <= (NOW() - INTERVAL {$delay} MINUTE)",
            // The delay is the point of this one: wait, then take everyone still silent.
            'no_reply'  => "cm.sent_at <= (NOW() - INTERVAL {$delay} MINUTE) AND NOT {$replied}",
            default     => "cm.sent_at IS NOT NULL AND cm.sent_at <= (NOW() - INTERVAL {$delay} MINUTE)",
        };

        /* WHO is eligible, independently of when. */
        $audience = match ((string) $camp['follow_audience']) {
            'delivered'   => "cm.delivered_at IS NOT NULL",
            'replied'     => $replied,
            'not_replied' => "NOT {$replied}",
            default       => "1",
        };

        /* A message that never reached the customer must never trigger a follow-up — there
           is nothing to follow up on. Same for anything still in flight or parked for review. */
        $rows = db_all(
            "SELECT cm.* FROM campaign_messages cm
              WHERE cm.campaign_id = ? AND cm.follow_enrolled_at IS NULL
                AND cm.contact_id IS NOT NULL
                AND cm.status IN ('sent','delivered','read')
                AND {$due} AND {$audience}
              ORDER BY cm.id ASC LIMIT " . (int) min(200, $cap - $total),
            [(int) $camp['id']]
        );

        foreach ($rows as $cm) {
            $contact = db_row("SELECT * FROM contacts WHERE id=?", [(int) $cm['contact_id']]);
            // Always stamp, even when we skip: otherwise a contact who can't be enrolled is
            // re-examined by every worker run forever. Stamped only if nobody did meanwhile — the
            // tap itself (automation_campaign_claim) may have just started this person's automation,
            // and a second one on top of it is the "extra message".
            if (db_run("UPDATE campaign_messages SET follow_enrolled_at=NOW() WHERE id=? AND follow_enrolled_at IS NULL", [(int) $cm['id']]) === 0) continue;
            if (!$contact || ($contact['opt_in_status'] ?? 'in') === 'out') continue;

            // Scoped to the campaign, not just the flow: the same contact may legitimately be
            // followed up into the same flow by a later campaign. Unique, so a re-run enrols
            // nobody twice.
            $key = 'camp:' . (int) $camp['id'] . ':' . (int) $contact['id'];
            if (automation_campaign_enrol($client, $flow, $contact, $key, (string) ($camp['line'] ?? ''))) $total++;
        }
    }
    return $total;
}

/**
 * Enrol one campaign recipient into the campaign's automation, on the campaign's own number.
 *
 * An automation that opens with a template (a Lead Qualifier) is queued for the paced outreach
 * sender, as before. Any other (a chatbot: a message, buttons, a question…) starts here and now —
 * the outreach sender only knows templates, so such runs used to stop as "No outreach template
 * configured" and nothing after the campaign ever went out.
 */
function automation_campaign_enrol(array $client, array $flow, array $contact, string $key, string $line = ''): bool
{
    if (!$flow['first_step_id']) return false;
    $first = auto_step((int) $flow['first_step_id']);
    $line = $line !== '' ? $line : (string) ($flow['line'] ?? '');
    if ($first && $first['type'] === 'template') {
        if (!automation_enqueue_lead($client, $flow, $contact, $key)) return false;
        if ($line !== '' && wa_lines_ready()) db_run("UPDATE flow_runs SET line=? WHERE enrol_key=? AND line IS NULL", [$line, $key]);
        return true;
    }
    $lc = auto_line_client($client, $line !== '' ? $line : null);
    $ctx = ['fields' => [], 'transcript' => []];
    $ok = db_run("INSERT IGNORE INTO flow_runs (flow_id,client_id,contact_id,current_step_id,status,score,context,enrol_key,created_at)
                  VALUES (?,?,?,?, 'active', 0, ?, ?, NOW())",
                 [(int) $flow['id'], (int) $client['id'], (int) $contact['id'], $flow['first_step_id'], json_encode($ctx), $key]);
    if ($ok === 0) return false;                                   // already enrolled
    $runId = (int) db_val("SELECT id FROM flow_runs WHERE enrol_key=?", [$key]);
    if (db_has_column('flow_runs', 'trigger_kind')) db_run("UPDATE flow_runs SET trigger_kind='campaign' WHERE id=?", [$runId]);
    if (wa_lines_ready()) db_run("UPDATE flow_runs SET line=? WHERE id=?", [wa_line_of($lc), $runId]);
    // A conversation still waiting from before (another automation's question) gives way.
    db_run("UPDATE flow_runs SET status='stopped', updated_at=NOW() WHERE contact_id=? AND id<>? AND status IN ('active','waiting_input','waiting_timer')", [(int) $contact['id'], $runId]);
    db_run("UPDATE flows SET runs_count=runs_count+1 WHERE id=?", [(int) $flow['id']]);
    automation_run_steps($lc, $contact, db_row("SELECT * FROM flow_runs WHERE id=?", [$runId]), $ctx);
    return true;
}

/** A campaign's "automation for each button": [button text => automation id], or [] when it has one automation. */
function automation_campaign_buttons(array $camp): array
{
    $m = json_decode((string) ($camp['follow_buttons'] ?? ''), true);
    if (!is_array($m)) return [];
    $out = [];
    foreach ($m as $btn => $fid) if ((string) $btn !== '' && (int) $fid > 0) $out[(string) $btn] = (int) $fid;
    return $out;
}

/**
 * An inbound message that answers a campaign with a follow-up automation: the campaign's own
 * trigger decides, ahead of the account's keyword / welcome / default automations.
 *
 * Called from automation_handle_inbound() when no conversation is waiting. Looks at the newest
 * campaign message this person's answer was matched to (reply_events, a moment ago) and, when the
 * campaign continues into an automation "when they reply" or "when they tap a button" and this
 * answer fits, starts that automation at once — the person has just written, so the 24-hour
 * window is open. With a wait set, it leaves the start to the worker but still keeps the other
 * automations out of it.
 *
 * Returns the decision string for the inbound log, or null when the campaign has no claim.
 */
function automation_campaign_claim(array $client, array $contact, string $text, string $buttonId, int $messageId = 0): ?string
{
    if (!function_exists('replies_ready') || !replies_ready()) return null;
    /* The answer recorded for THIS message. Taking the newest of the last two minutes made a tap
       on the campaign stand in for whatever they sent next — a button of the automation it had
       just started was read as the campaign's again, and never answered. */
    $ev = db_row("SELECT re.kind, re.body, re.campaign_id, re.campaign_message_id FROM reply_events re
                   WHERE re.client_id=? AND re.contact_id=? AND re.campaign_id IS NOT NULL AND re.created_at >= NOW() - INTERVAL 2 MINUTE"
                  . ($messageId > 0 ? " AND re.message_id=" . $messageId : '') . "
                   ORDER BY re.id DESC LIMIT 1", [(int) $client['id'], (int) $contact['id']]);
    if (!$ev || $ev['kind'] === 'stop') return null;
    $camp = db_row("SELECT * FROM campaigns WHERE id=? AND client_id=? AND follow_flow_id IS NOT NULL", [(int) $ev['campaign_id'], (int) $client['id']]);
    if (!$camp) return null;
    $trig = (string) $camp['follow_trigger'];
    $flowId = (int) $camp['follow_flow_id'];
    if ($trig === 'button') {
        if ($ev['kind'] !== 'button') return null;
        $tapped = mb_strtolower(trim((string) $ev['body']));
        if ($map = automation_campaign_buttons($camp)) {
            // An automation for each button: the one for the button they tapped, if it has one.
            $flowId = 0; $how = '';
            // A card's own button first ("c2|text" — the card is in the tap's payload), then by its text.
            if (preg_match('/^c(\d+)\|/', $buttonId, $cardM)) foreach ($map as $btn => $fidv) if (mb_strtolower(trim($btn)) === mb_strtolower(trim($buttonId))) { $flowId = $fidv; $how = 'card ' . $cardM[1]; break; }
            if (!$flowId) {
                $byText = [];
                foreach ($map as $btn => $fidv) if (mb_strtolower(trim(preg_replace('/^c\d+\|/', '', $btn))) === $tapped) $byText[$btn] = $fidv;
                if ($byText) {
                    $flowId = reset($byText);
                    /* The same text on several cards, and the tap does not say which: a message sent
                       before taps carried their card. Say so in the log instead of guessing quietly. */
                    $how = count(array_unique($byText)) > 1 ? 'card unknown — sent before the update, so card 1\'s automation was used' : '';
                }
            }
            if (!$flowId) return null;
        } else {
            $want = trim((string) ($camp['follow_button'] ?? ''));
            if ($want !== '' && mb_strtolower($want) !== $tapped) return null;
        }
    } elseif ($trig !== 'replied') {
        return null;                                   // read / delivered / timed / no-reply: the worker's business
    }
    if ((string) $camp['follow_audience'] === 'not_replied') return null;
    $cm = db_row("SELECT * FROM campaign_messages WHERE id=?", [(int) $ev['campaign_message_id']]);
    if (!$cm) return null;
    /* Already followed up by itself, which happens once per person and campaign. A person tapping
       again is asking: another button (or card) starts its own automation, the same one see below. */
    $again = false;
    if (!empty($cm['follow_enrolled_at'])) {
        if ($ev['kind'] !== 'button') return null;      // typed: the conversation under way, or a keyword, answers it
        $lastRun = db_val("SELECT MAX(created_at) FROM flow_runs WHERE flow_id=? AND contact_id=? AND created_at >= ?",
                          [$flowId, (int) $contact['id'], (string) ($cm['sent_at'] ?? $cm['follow_enrolled_at'])]);
        if ($lastRun) {
            /* The same button again. While its conversation waits for an answer it is left waiting.
               Once that ended, the tap starts it afresh, like any button tapped again — but not
               within a minute, when it is a double tap or the worker has just started it. */
            if (auto_active_run((int) $contact['id'])) return 'campaign_done|The same button of the campaign "' . $camp['name'] . '" again — its automation already started for this person and is waiting for their answer';
            if (strtotime((string) $lastRun) > time() - 60) return 'campaign_done|The same button of the campaign "' . $camp['name'] . '" twice within a minute — answered once';
        }
        $again = true;
    }
    $flow = db_row("SELECT * FROM flows WHERE id=? AND client_id=? AND status NOT IN ('archived','paused')", [$flowId, (int) $client['id']]);
    if (!$flow) return null;
    if (!$flow['first_step_id']) {
        // Said plainly in Settings → Diagnostics (inbound log) and in the campaign report, not silently skipped.
        return 'flow_broken|The campaign\'s automation "' . $flow['name'] . '" has no first step connected to its trigger, so it cannot start';
    }
    $sentAt = strtotime((string) ($cm['sent_at'] ?? '')) ?: 0;
    /* Someone took the chat over from the Inbox: that wins — unless it was before this campaign
       went out and nobody has written by hand since. A new campaign is a new conversation. */
    if (auto_bot_paused($contact)) {
        $lastHand = strtotime((string) db_val("SELECT MAX(created_at) FROM messages WHERE client_id=? AND contact_id=? AND direction='out' AND source='manual'",
                                              [(int) $client['id'], (int) $contact['id']])) ?: 0;
        if ($lastHand >= $sentAt) return null;
        db_run("UPDATE contacts SET bot_paused_until=NULL WHERE id=?", [(int) $contact['id']]);
        $contact['bot_paused_until'] = null;
    }
    /* A conversation still waiting from before the campaign (another automation's question) is
       closed: the answer is to the campaign. One that started after it keeps the answer. */
    $open = auto_active_run((int) $contact['id']);
    if ($open) {
        // Another card's tap: they moved on from the first card's conversation.
        if (!$again && (strtotime((string) ($open['updated_at'] ?? $open['created_at'])) ?: 0) > $sentAt) return null;
        db_run("UPDATE flow_runs SET status='stopped', updated_at=NOW() WHERE id=?", [(int) $open['id']]);
    }
    if ((int) $camp['follow_delay_minutes'] > 0) {
        return 'campaign_wait|Answers the campaign "' . $camp['name'] . '": its automation starts after the wait set there';
    }
    // Once per campaign and person, whichever of this and the worker gets there first.
    if (!$again && db_run("UPDATE campaign_messages SET follow_enrolled_at=NOW() WHERE id=? AND follow_enrolled_at IS NULL", [(int) $cm['id']]) === 0) return null;
    auto_start($client, $contact, $flow, $text !== '' ? $text : $buttonId, [], 'whatsapp', ['trigger_kind' => 'campaign']);
    try {      // the same mark the worker's enrolment carries, so the run shows where it came from
        db_run("UPDATE flow_runs SET enrol_key=? WHERE flow_id=? AND contact_id=? AND enrol_key IS NULL ORDER BY id DESC LIMIT 1",
               ['camp:' . (int) $camp['id'] . ':' . (int) $contact['id'], (int) $flow['id'], (int) $contact['id']]);
    } catch (Throwable $e) {}
    return 'started|campaign: ' . (string) $flow['name'] . (!empty($how) ? ' (' . $how . ')' : '');
}

/**
 * Is a condition step's test true for this contact right now?
 *
 * Looks in the places a client would expect, in order: a value captured earlier in this
 * conversation, then their tags, their score, and finally their contact record. That ordering
 * matters — an answer given a minute ago should win over a stale value on the record.
 */
function auto_condition_met(array $cfg, array $contact, array $ctx, array $run): bool
{
    $field = strtolower(trim((string) ($cfg['field'] ?? '')));
    $op    = (string) ($cfg['op'] ?? 'eq');
    $want  = trim((string) ($cfg['value'] ?? ''));

    if ($field === 'tag') {
        $tags = array_map('trim', explode(',', strtolower((string) ($contact['tags'] ?? ''))));
        $has  = in_array(strtolower($want), $tags, true);
        return $op === 'not_has' ? !$has : $has;
    }
    if ($field === 'score') {
        $have = (float) ($run['score'] ?? 0);
        $n    = (float) $want;
        return match ($op) { 'gt' => $have > $n, 'lt' => $have < $n, 'gte' => $have >= $n,
                             'lte' => $have <= $n, 'ne' => $have != $n, default => $have == $n };
    }

    $have = null;
    foreach ($ctx['fields'] ?? [] as $k => $v) {
        if (strtolower((string) $k) === $field) { $have = (string) $v; break; }
    }
    if ($have === null && array_key_exists($field, $contact)) $have = (string) $contact[$field];
    if ($have === null) {
        $attrs = json_decode((string) ($contact['attributes'] ?? ''), true);
        if (is_array($attrs)) {
            foreach ($attrs as $k => $v) {
                if (strtolower((string) $k) === $field) { $have = (string) $v; break; }
            }
        }
    }
    $have = (string) ($have ?? '');

    return match ($op) {
        'ne'       => mb_strtolower($have) !== mb_strtolower($want),
        'contains' => $want !== '' && mb_stripos($have, $want) !== false,
        'empty'    => trim($have) === '',
        'not_empty'=> trim($have) !== '',
        'gt'       => (float) $have >  (float) $want,
        'lt'       => (float) $have <  (float) $want,
        'gte'      => (float) $have >= (float) $want,
        'lte'      => (float) $have <= (float) $want,
        default    => mb_strtolower($have) === mb_strtolower($want),
    };
}

/** Store a value on the contact record itself, so it survives beyond this conversation. */
function auto_set_contact_attr(array &$contact, string $key, string $value): void
{
    $attrs = json_decode((string) ($contact['attributes'] ?? ''), true);
    if (!is_array($attrs)) $attrs = [];
    $attrs[$key] = $value;
    $contact['attributes'] = json_encode($attrs, JSON_UNESCAPED_UNICODE);
    db_run("UPDATE contacts SET attributes=? WHERE id=?", [$contact['attributes'], (int) $contact['id']]);
}

/** Pick one path by relative weight. [3,1] sends three quarters down the first. */
function auto_weighted_pick(array $paths): int
{
    if (!$paths) return 0;
    $total = 0;
    foreach ($paths as $p) $total += max(0, (int) ($p['weight'] ?? 1));
    if ($total <= 0) return random_int(0, count($paths) - 1);
    $roll = random_int(1, $total);
    foreach ($paths as $i => $p) {
        $roll -= max(0, (int) ($p['weight'] ?? 1));
        if ($roll <= 0) return (int) $i;
    }
    return count($paths) - 1;
}

/**
 * The next time it will be $time (HH:MM), optionally only on $weekday (0 = Sunday).
 *
 * Always in the future: if today's slot has already passed, it rolls to the next day (or the
 * next matching weekday), so a flow resumed at 10am for a 9am step waits until tomorrow
 * rather than firing immediately.
 */
function auto_next_occurrence(string $time, ?int $weekday = null): string
{
    [$h, $m] = array_pad(array_map('intval', explode(':', $time)), 2, 0);
    $h = max(0, min(23, $h)); $m = max(0, min(59, $m));

    $ts = mktime($h, $m, 0);
    if ($ts <= time()) $ts = strtotime('+1 day', $ts);
    if ($weekday !== null) {
        $weekday = ((int) $weekday % 7 + 7) % 7;
        $guard = 0;
        while ((int) date('w', $ts) !== $weekday && $guard++ < 8) $ts = strtotime('+1 day', $ts);
    }
    return date('Y-m-d H:i:s', $ts);
}

/** Read a value out of a JSON response by dotted path, e.g. "data.customer.name". */
function auto_json_pick(array $json, string $path): string
{
    $cur = $json;
    foreach (explode('.', $path) as $part) {
        $part = trim($part);
        if ($part === '') continue;
        if (is_array($cur) && array_key_exists($part, $cur)) { $cur = $cur[$part]; continue; }
        return '';
    }
    if (is_scalar($cur)) return (string) $cur;
    return is_array($cur) ? json_encode($cur, JSON_UNESCAPED_UNICODE) : '';
}

/** Resolve one template variable spec ({source:name|static, value, fallback}) to a text value. */
function auto_resolve_var(array $spec, array $contact): string
{
    $src = (string) ($spec['source'] ?? 'static');
    $val = $src === 'name' ? trim((string) ($contact['name'] ?? '')) : (string) ($spec['value'] ?? '');
    if ($val === '') $val = (string) ($spec['fallback'] ?? '');
    if ($val === '') $val = '-';   // WhatsApp rejects empty params
    return (string) preg_replace('/[\r\n\t]+/', ' ', $val);
}

/**
 * Build the full template `components` payload for a flow step.
 * Thin alias over the shared builder in whatsapp.php (which Campaigns and the Qualifier
 * also use, so all three send identical payloads). Passing $client lets the header media
 * be uploaded once and sent by media id instead of a per-message link.
 */
function auto_build_components(array $tplComponents, array $cfg, array $contact, array $client = []): array
{
    return wa_build_components($tplComponents, $cfg, $contact, $client);
}

/** Mark a queued run as failed with a reason shown on the leads page. */
function auto_mark_run_error(int $runId, string $err): void
{
    $row = db_row("SELECT context FROM flow_runs WHERE id=?", [$runId]);
    $ctx = $row ? (json_decode((string) $row['context'], true) ?: []) : [];
    $ctx['send_error'] = $err;
    db_run("UPDATE flow_runs SET status='blocked', context=?, updated_at=NOW() WHERE id=?",
        [json_encode($ctx, JSON_UNESCAPED_UNICODE), $runId]);
}

/**
 * The message a resend asked for instead of the qualifier's own: another approved template with
 * its own field values, or (personal number) a written message. Null when it can't be used, in
 * which case the qualifier's own message goes out.
 */
function auto_outreach_override(array $ov, int $clientId, int $stepId): ?array
{
    static $cache = [];
    $text = trim((string) ($ov['text'] ?? ''));
    if ($text !== '') return ['plain' => $text, 'media' => '', 'name' => 'Message', 'lang' => 'en', 'components' => [], 'body_text' => '', 'cfg' => [], 'stepId' => $stepId];
    $tid = (int) ($ov['template_id'] ?? 0);
    if ($tid <= 0) return null;
    $tpl = $cache[$clientId . ':' . $tid] ??= db_row("SELECT id, wa_name, language, components, body_text FROM templates WHERE id=? AND client_id=?", [$tid, $clientId]) ?: null;
    if (!$tpl) return null;
    return ['name' => (string) $tpl['wa_name'], 'lang' => (string) $tpl['language'], 'template_id' => (int) $tpl['id'],
            'components' => json_decode((string) $tpl['components'], true) ?: [], 'body_text' => (string) ($tpl['body_text'] ?? ''),
            'cfg' => (array) ($ov['cfg'] ?? []), 'stepId' => $stepId];
}

/**
 * Send the outreach template for QUEUED qualifier runs in throttled parallel batches
 * (reuses wa_send_template_batch, like campaigns). Success → waiting_input (awaits the reply);
 * failure → blocked with the Meta error stored in context.send_error. Returns messages sent.
 */
function automation_send_outreach(int $maxPerRun = 0, int $onlyFlowId = 0): int
{
    $cap      = $maxPerRun > 0 ? $maxPerRun : (int) config('send_batch_per_run', 300);
    $parallel = max(1, (int) config('send_parallel', 30));

    // Fair scheduling: give every qualifier with queued leads a slice each run, so a big
    // backlog in one qualifier can't starve a small one. (Optionally target a single flow.)
    $fwhere = $onlyFlowId > 0 ? " AND r.flow_id = " . (int) $onlyFlowId : '';
    /* wait_until gates outreach as well as timers. A lead whose first message was capped by
       WhatsApp is re-queued with the time the cap lifts, so it waits here instead of being
       retried immediately into the same rejection. NULL means "now", which is every other run. */
    $flowsQ = db_all(
        "SELECT r.flow_id, COUNT(*) c FROM flow_runs r
           JOIN flows f ON f.id = r.flow_id AND f.status NOT IN ('archived','paused')
          WHERE r.status='queued' AND (r.wait_until IS NULL OR r.wait_until <= NOW()){$fwhere}
          GROUP BY r.flow_id"
    );
    if (!$flowsQ) return 0;
    $perFlow = max(20, intdiv($cap, count($flowsQ)));
    $ids = [];
    foreach ($flowsQ as $fq) {
        $rows = db_all("SELECT id FROM flow_runs WHERE flow_id=? AND status='queued'
                          AND (wait_until IS NULL OR wait_until <= NOW())
                        ORDER BY id ASC LIMIT " . (int) $perFlow, [(int) $fq['flow_id']]);
        foreach ($rows as $rr) $ids[] = (int) $rr['id'];
        if (count($ids) >= $cap) break;
    }
    $ids = array_slice($ids, 0, $cap);
    if (!$ids) return 0;
    $ph = implode(',', array_fill(0, count($ids), '?'));
    $runs = db_all(
        "SELECT r.id, r.flow_id, r.client_id, r.contact_id, r.context, c.phone_e164, c.name AS contact_name, COALESCE(r.line, (SELECT f2.line FROM flows f2 WHERE f2.id=r.flow_id)) run_line
           FROM flow_runs r JOIN contacts c ON c.id = r.contact_id
          WHERE r.id IN ($ph)
          ORDER BY r.id ASC", $ids
    );
    if (!$runs) return 0;

    // Grouped by account AND the number each lead is messaged from (the qualifier's "Send from").
    $byClient = [];
    foreach ($runs as $r) $byClient[(int) $r['client_id'] . '|' . (string) ($r['run_line'] ?? '')][] = $r;

    $sent = 0;
    foreach ($byClient as $key => $cruns) {
        [$cid, $line] = explode('|', $key, 2);
        $cid = (int) $cid;
        $client = db_row("SELECT * FROM clients WHERE id=?", [$cid]);
        if (!$client || ($client['status'] ?? '') !== 'active') continue;
        $client = auto_line_client($client, $line !== '' ? $line : null);

        // Personal numbers share ONE paced slot across every module, and campaigns have
        // already taken their share this run — send only what is left, or nothing while
        // the client is cooling down.
        $budget = slot_budget($client);
        if ($budget <= 0) continue;
        $cruns  = array_slice($cruns, 0, $budget);

        $tplCache = [];  // flowId => ['name','lang','varCount','vars','stepId'] | null
        $batchSeen = []; // "contact|template" → run id: one copy per person in this batch
        $items = [];     // runId => item for wa_send_template_batch
        $meta  = [];     // runId => ['flow_id','contact_id','stepId']
        foreach ($cruns as $r) {
            $fid = (int) $r['flow_id'];
            if (!array_key_exists($fid, $tplCache)) {
                $step = db_row("SELECT * FROM flow_steps WHERE flow_id=? AND type='template' ORDER BY sort, id LIMIT 1", [$fid]);
                if (!$step) { $tplCache[$fid] = null; }
                else {
                    $cfg = json_decode((string) $step['config'], true) ?: [];
                    // Personal channel: the node carries the message itself, with no template row.
                    $plain = trim((string) ($cfg['text'] ?? ''));
                    $pmed  = trim((string) ($cfg['media'] ?? ''));
                    if ($plain !== '' || $pmed !== '') {
                        $tplCache[$fid] = ['plain' => $plain, 'media' => $pmed,
                                           'name' => 'Message', 'lang' => 'en', 'components' => [], 'body_text' => '',
                                           'cfg' => $cfg, 'stepId' => (int) $step['id']];
                    } else {
                        $tpl = db_row("SELECT id, wa_name, language, variable_count, components, body_text FROM templates WHERE id=? AND client_id=?",
                            [(int) ($cfg['template_id'] ?? 0), $cid]);
                        $tplCache[$fid] = $tpl
                            ? ['name' => (string) $tpl['wa_name'], 'lang' => (string) $tpl['language'],
                               'template_id' => (int) $tpl['id'],
                               'components' => json_decode((string) $tpl['components'], true) ?: [],
                               'body_text' => (string) ($tpl['body_text'] ?? ''),
                               'cfg' => $cfg, 'stepId' => (int) $step['id']]
                            : null;
                    }
                }
            }
            $t = $tplCache[$fid];
            // A resend can carry its own message (Lead Qualifier → Resend failed → another template).
            $ov = (array) ((json_decode((string) $r['context'], true) ?: [])['outreach'] ?? []);
            if ($ov) $t = auto_outreach_override($ov, $cid, $t ? $t['stepId'] : 0) ?? $t;
            if (!$t) { auto_mark_run_error((int) $r['id'], 'No outreach template configured.'); continue; }

            /* The same first message to the same person twice in a day — two qualifiers (a copy, a
               test) holding the same lead, or a campaign that just sent it — is skipped, not sent
               again. Within this batch too, where the sends go out in parallel. */
            $tplId = (int) ($t['template_id'] ?? 0);
            $plainBody = ($t['plain'] ?? '') !== '' ? auto_render((string) $t['plain'], ['name' => $r['contact_name'], 'phone_e164' => $r['phone_e164']], ['fields' => []]) : '';
            $dupKey = (int) $r['contact_id'] . '|' . ($tplId ?: 'p' . md5($plainBody . '|' . ($t['media'] ?? '')));
            $prev = isset($batchSeen[$dupKey]) ? ['source' => 'qualifier', 'source_ref_id' => $batchSeen[$dupKey], 'created_at' => date('Y-m-d H:i:s')] : null;
            if (!$prev && ($tplId || $plainBody !== '')) {
                try {
                    $prev = $tplId
                        ? db_row("SELECT source, source_ref_id, created_at FROM messages WHERE client_id=? AND contact_id=? AND direction='out' AND template_id=?
                                    AND COALESCE(status,'') <> 'failed' AND created_at > NOW() - INTERVAL 24 HOUR ORDER BY id DESC LIMIT 1", [$cid, (int) $r['contact_id'], $tplId])
                        : db_row("SELECT source, source_ref_id, created_at FROM messages WHERE client_id=? AND contact_id=? AND direction='out' AND body IN (?,?)
                                    AND COALESCE(status,'') <> 'failed' AND created_at > NOW() - INTERVAL 24 HOUR ORDER BY id DESC LIMIT 1", [$cid, (int) $r['contact_id'], $plainBody, '🖼️ ' . $plainBody]);
                } catch (Throwable $e) { $prev = null; }
            }
            if ($prev) {
                $who = function_exists('inbox_message_origin') ? inbox_message_origin($cid, $prev) : null;
                $why = 'Skipped: this person already got the same message' . ($who ? ' from ' . $who['label'] . ($who['name'] !== '' ? ' "' . $who['name'] . '"' : '') : '')
                     . ' at ' . date('H:i', strtotime((string) $prev['created_at']) ?: time()) . ' — not sent twice.';
                $ctx = json_decode((string) $r['context'], true) ?: [];
                $ctx['skipped_duplicate'] = $why;
                db_run("UPDATE flow_runs SET status='stopped', context=?, updated_at=NOW() WHERE id=?", [json_encode($ctx, JSON_UNESCAPED_UNICODE), (int) $r['id']]);
                continue;
            }
            $batchSeen[$dupKey] = (int) $r['id'];

            if (credits_adjust($cid, -1, 'automation', null) === null) {
                auto_mark_run_error((int) $r['id'], 'Insufficient credits.'); continue;
            }
            $items[(int) $r['id']] = [
                'to'   => (string) $r['phone_e164'], 'name' => $t['name'], 'lang' => $t['lang'],
                // $client → header media is uploaded once and reused as a media id across
                // the whole batch (wa_resolve_media caches on the file hash).
                // $client → header media is uploaded once and reused as a media id (Cloud only;
                // a personal client has no Meta account, so pass none and keep the link).
                'components' => auto_build_components($t['components'], $t['cfg'], ['name' => $r['contact_name']],
                                                      channel_is_personal($client) ? [] : $client),
                // Used only by the personal channel, which renders the template to text.
                'tpl' => ['wa_name' => $t['name'], 'language' => $t['lang'],
                          'template_id' => (int) ($t['template_id'] ?? 0),
                          'components' => json_encode($t['components']), 'body_text' => (string) ($t['body_text'] ?? '')],
                'cfg' => $t['cfg'],
                'contact_row' => ['name' => (string) $r['contact_name'], 'phone_e164' => (string) $r['phone_e164']],
                // Personal channel with a written outreach message (no template row at all).
                'plain' => (string) ($t['plain'] ?? ''),
                'media' => (string) ($t['media'] ?? ''),
            ];
            $meta[(int) $r['id']] = ['flow_id' => $fid, 'contact_id' => (int) $r['contact_id'], 'stepId' => $t['stepId'], 'context' => $r['context']];
        }

        $isPersonal = channel_is_personal($client);
        $chunkSize  = $isPersonal ? 1 : $parallel;
        $firstChunk = true;
        foreach (array_chunk($items, $chunkSize, true) as $chunk) {
            if ($isPersonal) {
                if (!$firstChunk) slot_pace_sleep();
                $firstChunk = false;
                $res = [];
                foreach ($chunk as $runId => $it) {
                    // Either a written outreach message (personal channel, no template row)
                    // or a template rendered down to text.
                    if ($it['plain'] !== '' || $it['media'] !== '') {
                        $body = auto_render($it['plain'], $it['contact_row'], ['fields' => []]);
                        $res[$runId] = $it['media'] !== ''
                            ? channel_send_image($client, (string) $it['to'], $it['media'], $body)
                            : channel_send_text($client, (string) $it['to'], $body);
                    } else {
                        $res[$runId] = channel_send_template(
                            $client, (string) $it['to'], $it['tpl'], $it['cfg'], $it['contact_row']
                        );
                    }
                    slot_consume($client, 1);
                }
            } else {
                $res = wa_send_template_batch($client, $chunk);
            }
            foreach ($res as $runId => $rr) {
                $m = $meta[$runId];
                // What the Inbox thread shows for this outreach.
                $it     = $chunk[$runId];
                $plain  = auto_render((string) $it['plain'], $it['contact_row'], ['fields' => []]);
                // Same reason as the template step above: a thread showing only the template
                // name cannot be followed by the person who has to take the conversation over.
                $tplText = $plain !== '' ? $plain : channel_render_template_text(
                    json_decode((string) ($it['tpl']['components'] ?? ''), true) ?: [],
                    (array) ($it['cfg'] ?? []), $it['contact_row'],
                    null, (string) ($it['tpl']['body_text'] ?? ''));
                $logTxt = $it['media'] !== '' ? '🖼️ ' . ($tplText !== '' ? $tplText : 'Image')
                        : ($tplText !== '' ? $tplText : '📄 Template: ' . $it['name']);
                $logTyp = $it['media'] !== '' ? 'image' : ($plain !== '' ? 'text' : 'template');
                if (!empty($rr['ok'])) {
                    db_run("UPDATE flow_runs SET status='waiting_input', current_step_id=?, updated_at=NOW() WHERE id=?", [$m['stepId'], $runId]);
                    db_run("INSERT INTO flow_messages (flow_id,step_id,run_id,client_id,contact_id,wa_message_id,status,created_at) VALUES (?,?,?,?,?,?, 'sent', NOW())",
                        [$m['flow_id'], $m['stepId'], $runId, $cid, $m['contact_id'], $rr['wamid'] ?? null]);
                    if (function_exists('msg_log')) msg_log($cid, $m['contact_id'], 'out', $logTxt, ['type' => $logTyp, 'source' => 'qualifier', 'status' => 'sent', 'wamid' => $rr['wamid'] ?? null, 'ref' => (int) $runId, 'line' => wa_line_of($client), 'template_id' => (int) ($it['tpl']['template_id'] ?? 0)]);
                    $sent++;
                } else {
                    credits_adjust($cid, 1, 'automation_refund', null);
                    $err  = (string) ($rr['error_title'] ?? 'Send failed');
                    $ecode = (string) ($rr['error_code'] ?? '');
                    $ctx = json_decode((string) $m['context'], true) ?: [];
                    $ctx['send_error'] = $err;
                    // Kept alongside the wording so the Lead Qualifier page can group failures
                    // by cause and say which of them are worth resending.
                    $ctx['send_error_code'] = $ecode;
                    db_run("UPDATE flow_runs SET status='blocked', context=?, updated_at=NOW() WHERE id=?", [json_encode($ctx, JSON_UNESCAPED_UNICODE), $runId]);
                    db_run("INSERT INTO flow_messages (flow_id,step_id,run_id,client_id,contact_id,wa_message_id,status,error_code,error_title,created_at) VALUES (?,?,?,?,?,?, 'failed', ?, ?, NOW())",
                        [$m['flow_id'], $m['stepId'], $runId, $cid, $m['contact_id'], $rr['wamid'] ?? null,
                         $ecode !== '' ? substr($ecode, 0, 32) : null, mb_substr($err, 0, 255)]);
                    if (function_exists('msg_log')) msg_log($cid, $m['contact_id'], 'out', $logTxt, ['type' => $logTyp, 'source' => 'qualifier', 'status' => 'failed', 'error' => $err, 'error_code' => $ecode, 'ref' => (int) $runId, 'line' => wa_line_of($client), 'template_id' => (int) ($it['tpl']['template_id'] ?? 0)]);
                }
            }
        }
    }
    return $sent;
}

/**
 * Turn any Google Sheets link the user pastes into a direct CSV URL.
 * - "…/spreadsheets/d/<ID>/edit#gid=0"  → "…/spreadsheets/d/<ID>/export?format=csv&gid=0"
 * - already a CSV/publish-to-web link → left untouched.
 * Works for sheets shared "Anyone with the link → Viewer" (no Publish-to-web needed).
 */
/** Rows from the Sheets API back into CSV text, so one importer serves both sources. */
function auto_rows_to_csv(array $rows): string
{
    $fh = fopen('php://temp', 'r+');
    foreach ($rows as $r) fputcsv($fh, array_map(fn($v) => (string) $v, (array) $r));
    rewind($fh);
    $csv = (string) stream_get_contents($fh);
    fclose($fh);
    return $csv;
}

function auto_normalize_sheet_url(string $url): string
{
    $url = trim($url);
    if ($url === '') return $url;
    // already CSV, or a Publish-to-web link (/d/e/…): leave as-is.
    if (stripos($url, 'output=csv') !== false || stripos($url, 'format=csv') !== false) return $url;
    if (strpos($url, '/spreadsheets/d/e/') !== false) return $url;
    if (preg_match('~docs\.google\.com/spreadsheets/d/([a-zA-Z0-9_-]+)~', $url, $m)) {
        $id  = $m[1];
        $gid = '0';
        if (preg_match('~[#?&]gid=([0-9]+)~', $url, $g)) $gid = $g[1];
        return "https://docs.google.com/spreadsheets/d/{$id}/export?format=csv&gid={$gid}";
    }
    return $url;
}

function auto_fetch_url(string $url): ?string
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_TIMEOUT        => 30,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_USERAGENT      => 'RevenectWA/1.0',
    ]);
    $r = curl_exec($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return ($r !== false && $code >= 200 && $code < 300) ? (string) $r : null;
}

function auto_col_index(array $cols, array $map, string $key, array $aliases): ?int
{
    if (!empty($map[$key])) {
        $target = strtolower(trim((string) $map[$key]));
        $i = array_search($target, $cols, true);
        if ($i !== false) return (int) $i;
        if (is_numeric($map[$key])) return (int) $map[$key];
    }
    foreach ($cols as $i => $h) if (in_array($h, $aliases, true)) return (int) $i;
    return null;
}

/**
 * Import one qualifier flow's leads from its published CSV and start a run each
 * (whose first step is the outreach template). Returns a result array:
 *   ['imported'=>int, 'skipped'=>int, 'rows'=>int, 'error'=>string]
 * Idempotent: a contact that already exists is skipped. Ignores the fetch interval
 * (the caller decides when to run — used by both the cron and the "Import now" button).
 */
function automation_ingest_flow(array $client, array $flow, int $maxRows = 500): array
{
    /* Leads come from a sheet/link, from a contacts list, or both. The list is read first
       (cheap, local); the sheet after, and their counts add up in one result. */
    $sc     = json_decode((string) $flow['source_config'], true) ?: [];
    $listIds = auto_source_list_ids($sc);
    $res    = automation_ingest_sheet_source($client, $flow, $maxRows);
    if (!$listIds) return $res;
    $l = automation_ingest_list($client, $flow, $listIds, $maxRows);
    foreach (['imported', 'skipped', 'invalid', 'rows', 'over'] as $k) $res[$k] = (int) ($res[$k] ?? 0) + (int) ($l[$k] ?? 0);
    $res['list'] = $l;
    if (!empty($res['no_sheet'])) { unset($res['no_sheet']); $res['list_only'] = true; }
    if ($l['error'] !== '') $res['error'] = trim($res['error'] . ' ' . $l['error']);
    return $res;
}

/**
 * Enrol a contacts list's members into a qualifier: those with a phone number who haven't opted
 * out and aren't in it yet. Read again on every fetch, so people added to the list later are
 * picked up by themselves. One person, one run — the same flow:contact key as a sheet import.
 */
function automation_ingest_list(array $client, array $flow, int|array $listIds, int $maxRows = 500): array
{
    $res = ['imported' => 0, 'skipped' => 0, 'invalid' => 0, 'over' => 0, 'rows' => 0, 'error' => '', 'name' => ''];
    $cid = (int) $client['id'];
    $want = array_values(array_unique(array_filter(array_map('intval', (array) $listIds))));
    // Only this account's lists that still exist.
    $found = $want ? db_all("SELECT id, name FROM contact_lists WHERE client_id=? AND id IN (" . implode(',', $want) . ") ORDER BY name", [$cid]) : [];
    if (!$found) { $res['error'] = 'The contacts list' . (count($want) > 1 ? 's' : '') . ' this qualifier reads ' . (count($want) > 1 ? 'were' : 'was') . ' deleted — pick another one.'; return $res; }
    $res['name'] = implode('", "', array_column($found, 'name'));
    $in = implode(',', array_map('intval', array_column($found, 'id')));
    // Someone on two of the lists is one lead.
    $res['rows'] = (int) db_val("SELECT COUNT(DISTINCT contact_id) FROM contact_list_members WHERE list_id IN ($in)");
    // Members not reachable on WhatsApp: no number (email-only) or opted out.
    $res['invalid'] = (int) db_val(
        "SELECT COUNT(DISTINCT c.id) FROM contact_list_members lm JOIN contacts c ON c.id=lm.contact_id
          WHERE lm.list_id IN ($in) AND (c.phone_e164='' OR c.opt_in_status='out' OR c.opted_out_at IS NOT NULL)");
    $todo = db_all(
        "SELECT c.* FROM contacts c
          WHERE c.client_id=? AND EXISTS (SELECT 1 FROM contact_list_members lm WHERE lm.contact_id=c.id AND lm.list_id IN ($in))
            AND c.phone_e164<>'' AND c.opt_in_status<>'out' AND c.opted_out_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM flow_runs r WHERE r.flow_id=? AND r.contact_id=c.id)
          ORDER BY c.id LIMIT " . ((int) $maxRows + 1), [$cid, (int) $flow['id']]);
    foreach ($todo as $i => $contact) {
        if ($i >= $maxRows) { $res['over']++; continue; }
        if (automation_enqueue_lead($client, $flow, $contact)) $res['imported']++; else $res['skipped']++;
    }
    $res['skipped'] += max(0, $res['rows'] - $res['invalid'] - count($todo));
    return $res;
}

/**
 * Note when a source was last read — that one key only. Writing the whole settings back here
 * undid whatever was saved while the sheet was being fetched (a list just ticked, for one).
 */
function auto_source_fetched(int $flowId, string $at): void
{
    db_run("UPDATE flows SET source_config=JSON_SET(COALESCE(NULLIF(source_config,''),'{}'), '$.last_fetched_at', ?) WHERE id=?", [$at, $flowId]);
}

/**
 * Where a qualifier's leads seem to have come from when no source is selected: the contacts lists
 * that hold (nearly) all of them. [['name','n','total'], …], best first.
 */
function auto_guess_lists(int $flowId, int $clientId): array
{
    $total = (int) db_val("SELECT COUNT(DISTINCT contact_id) FROM flow_runs WHERE flow_id=?", [$flowId]);
    if ($total < 1) return [];
    return array_map(fn($r) => ['name' => (string) $r['name'], 'n' => (int) $r['n'], 'total' => $total],
        db_all("SELECT l.name, COUNT(DISTINCT m.contact_id) n FROM contact_lists l JOIN contact_list_members m ON m.list_id=l.id
                  JOIN flow_runs r ON r.contact_id=m.contact_id AND r.flow_id=?
                 WHERE l.client_id=? GROUP BY l.id, l.name HAVING n >= ? ORDER BY n DESC, l.name LIMIT 3", [$flowId, $clientId, (int) ceil($total * 0.8)]));
}

/** The contacts lists a qualifier reads: list_ids, or the older single list_id. */
function auto_source_list_ids(array $sc): array
{
    $ids = (array) ($sc['list_ids'] ?? []);
    if (!$ids && !empty($sc['list_id'])) $ids = [$sc['list_id']];
    return array_values(array_unique(array_filter(array_map('intval', $ids))));
}

/** The sheet / link half of a qualifier's sources. */
function automation_ingest_sheet_source(array $client, array $flow, int $maxRows = 500): array
{
    $res = ['imported' => 0, 'skipped' => 0, 'invalid' => 0, 'repeated' => 0, 'over' => 0, 'rows' => 0, 'error' => '', 'notes' => []];
    $seen = [];
    $line = 1;
    $sc  = json_decode((string) $flow['source_config'], true) ?: [];

    // Preferred path: the client connected their Google account and picked this sheet, so we
    // read it through the API. Nothing has to be published to the web, and a private sheet
    // works — which the CSV route below can never do.
    $sheetId = trim((string) ($sc['sheet_id'] ?? ''));
    if ($sheetId !== '') {
        require_once __DIR__ . '/google.php';
        if (!google_connected($client)) {
            $res['error'] = 'This automation reads a Google Sheet, but the Google account is disconnected. Reconnect it in Settings → Google Sheets.';
            return $res;
        }
        $data = google_sheet_rows($client, $sheetId, (string) ($sc['sheet_tab'] ?? ''), $maxRows + 1);
        $sc['last_fetched_at'] = date('Y-m-d H:i:s');
        auto_source_fetched((int) $flow['id'], (string) $sc['last_fetched_at']);
        if (empty($data['ok'])) { $res['error'] = $data['error'] ?: 'Could not read the sheet.'; return $res; }

        // Reuse the CSV importer wholesale rather than duplicating the phone normalisation,
        // column mapping and per-flow dedupe that already work.
        $csv = auto_rows_to_csv(array_merge([$data['header']], $data['rows']));
        $country = trim((string) ($sc['country'] ?? '')) ?: (string) $client['default_country'];
        return automation_ingest_rows($client, $flow, $csv, $maxRows, $country);
    }

    $url = trim((string) ($sc['csv_url'] ?? ''));
    // No sheet is fine: the leads come from uploaded files (or are added by hand) — nothing to read.
    if ($url === '') { $res['no_sheet'] = true; return $res; }

    /* A Google Sheet, a CSV or Excel file in Google Drive or Dropbox, or any public link to one
       (includes/sheets_io.php — https only, every redirect checked against private addresses). */
    require_once __DIR__ . '/sheets_io.php';
    $got = sheet_fetch_link($url);
    $sc['last_fetched_at'] = date('Y-m-d H:i:s');
    auto_source_fetched((int) $flow['id'], (string) $sc['last_fetched_at']);
    if (!$got['ok']) { $res['error'] = $got['error']; return $res; }
    $conv = sheet_to_csv($got['bytes'], parse_url($url, PHP_URL_PATH) ?: '');
    if (!$conv['ok']) { $res['error'] = $conv['error']; return $res; }
    $csv = $conv['csv'];
    // Per-qualifier country overrides the account default; empty = auto-detect / account default.
    $country = trim((string) ($sc['country'] ?? '')) ?: (string) $client['default_country'];
    return automation_ingest_rows($client, $flow, $csv, $maxRows, $country);
}

/**
 * Parse a CSV string and import its rows as leads into $flow. Shared by the Google-Sheet
 * import and the manual "Upload CSV" button. Dedupe is per-flow (a number already known to
 * the client but not yet a lead in THIS qualifier still imports). Returns
 *   ['imported'=>int, 'skipped'=>int (already in this qualifier), 'invalid'=>int (bad phone),
 *    'rows'=>int, 'error'=>string].
 */
function automation_ingest_rows(array $client, array $flow, string $csv, int $maxRows = 500, string $country = ''): array
{
    $res = ['imported' => 0, 'skipped' => 0, 'invalid' => 0, 'repeated' => 0, 'over' => 0, 'rows' => 0, 'error' => '', 'notes' => []];
    $seen = [];
    $line = 1;
    $sc  = json_decode((string) $flow['source_config'], true) ?: [];

    /* Parse as a real CSV stream. Splitting on newlines first silently destroyed any row
       with a quoted field containing a line break — an address or a multi-line note — because
       the fragments were then fed to str_getcsv separately. fgetcsv tracks quoting across
       lines, the same way client/contacts.php already imports contacts. */
    $fh = fopen('php://temp', 'r+');
    fwrite($fh, $csv);
    rewind($fh);

    $header = fgetcsv($fh);
    if (!$header) { fclose($fh); $res['error'] = 'The file has no data rows.'; return $res; }
    $cols   = array_map(fn($h) => strtolower(trim((string) $h)), $header);
    $map    = (array) ($sc['column_map'] ?? []);
    $phoneIdx = auto_col_index($cols, $map, 'phone', ['phone', 'number', 'mobile', 'msisdn', 'whatsapp', 'tel']);
    $nameIdx  = auto_col_index($cols, $map, 'name',  ['name', 'full_name', 'fullname', 'contact']);
    if ($phoneIdx === null) $phoneIdx = 0;
    if ($country === '') $country = (string) $client['default_country'];
    /* No country anywhere: the file's own numbers say which (the most common code among them),
       for the ones written the local way. Read ahead, then back to the first row. */
    $hint = '';
    if ($country === '') {
        $pos = ftell($fh); $sample = [];
        for ($i = 0; $i < 500 && ($row = fgetcsv($fh)) !== false; $i++) $sample[] = (string) ($row[$phoneIdx] ?? '');
        fseek($fh, $pos);
        $hint = phone_guess_country($sample);
    }
    $cid = (int) $client['id'];

    @set_time_limit(300);
    while (($row = fgetcsv($fh)) !== false) {
        $line++;
        // fgetcsv yields [null] for a blank line.
        if ($row === [null] || (count($row) === 1 && trim((string) $row[0]) === '')) continue;
        // Past the cap: counted, so the summary says how many were left for next time.
        if ($res['imported'] >= $maxRows) { $res['over']++; continue; }
        $res['rows']++;
        $rawPh = trim((string) ($row[$phoneIdx] ?? ''));
        $phone = normalize_phone($rawPh, $country, $hint);
        if ($phone === '') {
            $res['invalid']++;
            if (count($res['notes']) < 15) $res['notes'][] = "Row {$line}: " . ($rawPh === '' ? 'no phone number' : "\"{$rawPh}\" is not a number we can place");
            continue;
        }
        // The same number twice in the file is one lead.
        if (isset($seen[$phone])) { $res['repeated']++; continue; }
        $seen[$phone] = true;
        $name  = $nameIdx !== null ? trim((string) ($row[$nameIdx] ?? '')) : '';

        // Find-or-create the contact (don't skip just because it exists elsewhere).
        $contact = db_row("SELECT * FROM contacts WHERE client_id=? AND phone_e164=?", [$cid, $phone]);
        if (!$contact) {
            db_run("INSERT INTO contacts (client_id,phone_e164,name,opt_in_status,source,created_at) VALUES (?,?,?, 'in','sheet',NOW())",
                [$cid, $phone, $name]);
            $contact = db_row("SELECT * FROM contacts WHERE client_id=? AND phone_e164=?", [$cid, $phone]);
        }
        if (!$contact) { $res['invalid']++; continue; }

        // Per-flow dedupe. The check-then-insert below is backed by a unique index on
        // flow_runs.enrol_key, so two imports racing each other cannot both win.
        if (db_row("SELECT id FROM flow_runs WHERE flow_id=? AND contact_id=?", [(int) $flow['id'], (int) $contact['id']])) {
            $res['skipped']++; continue;
        }
        if (automation_enqueue_lead($client, $flow, $contact)) {
            $res['imported']++;
        } else {
            $res['skipped']++;   // lost the race to a concurrent import
        }
    }
    $res['rows'] += $res['over'];
    fclose($fh);
    return $res;
}

/** What an upload of leads did, adding up to every row in the file. */
function automation_ingest_summary(array $r): string
{
    $f = fn($n) => number_format((int) $n);
    $parts = [$f($r['imported']) . ' new'];
    if ($r['skipped'])            $parts[] = $f($r['skipped']) . ' already in this qualifier';
    if ($r['repeated'] ?? 0)      $parts[] = $f($r['repeated']) . ' repeated a number from an earlier row';
    if ($r['invalid'])            $parts[] = $f($r['invalid']) . ' with no usable phone number';
    if ($r['over'] ?? 0)          $parts[] = $f($r['over']) . ' not imported — over the limit for one upload, upload the rest as another file';
    $s = 'All ' . $f($r['rows']) . ' rows: ' . implode(', ', $parts) . '.';
    if (!empty($r['notes'])) $s .= ' ' . implode('; ', $r['notes']) . (count($r['notes']) < (int) $r['invalid'] ? '; …' : '') . '.';
    return $s;
}

/**
 * A qualifier's stuck outreach, split by whether sending it again can actually succeed.
 *
 * "Blocked with no grade" means the first message never reached the lead, which is the whole
 * set a client wants to act on. But that set mixes two very different things: a WhatsApp cap
 * that lifts by itself (resend tomorrow and it works) and a number that cannot receive the
 * message at all (resend and buy the identical error, minus a credit).
 *
 * Splitting them here keeps the page honest with itself — it would otherwise print "this
 * number cannot receive messages, skip it" directly above a button that resends it.
 *
 * A run with no recorded error is treated as retryable: it blocked for a reason we never
 * captured (out of credits is the common one), and those clear once the cause is fixed.
 *
 * @return array{retry:int[], never:int[]}
 */
function qualifier_stuck_runs(int $flowId, int $clientId): array
{
    $runs = db_all(
        "SELECT r.id,
                (SELECT fm.error_code  FROM flow_messages fm
                  WHERE fm.run_id=r.id AND fm.status='failed' ORDER BY fm.id DESC LIMIT 1) AS code,
                (SELECT fm.error_title FROM flow_messages fm
                  WHERE fm.run_id=r.id AND fm.status='failed' ORDER BY fm.id DESC LIMIT 1) AS title
           FROM flow_runs r
          WHERE r.flow_id=? AND r.client_id=? AND r.status='blocked' AND r.grade IS NULL",
        [$flowId, $clientId]);

    $out = ['retry' => [], 'never' => []];
    foreach ($runs as $r) {
        $code = (string) ($r['code'] ?? '');
        $ttl  = (string) ($r['title'] ?? '');
        // No error recorded at all → retryable, per the note above.
        $act  = ($code === '' && $ttl === '') ? 'later' : wa_error_explain($code, $ttl)['action'];
        $out[$act === 'never' ? 'never' : 'retry'][] = (int) $r['id'];
    }
    return $out;
}

/**
 * "Send now" for one qualifier: import any new leads from the sheet (which sends their
 * outreach immediately) AND retry every run that got stuck (blocked = outreach send failed
 * earlier, e.g. out of credits, or a free-form step outside the 24h window). Returns:
 *   ['imported'=>int,'skipped'=>int,'rows'=>int,'retried'=>int,'error'=>string]
 */
function automation_send_now(array $client, array $flow): array
{
    $r = automation_ingest_flow($client, $flow);
    // Re-queue stuck outreach (blocked before the lead ever replied, e.g. failed send /
    // no credits earlier) so the background worker resends it in throttled batches.
    $r['retried'] = (int) db_val(
        "SELECT COUNT(*) FROM flow_runs WHERE flow_id=? AND status='blocked' AND grade IS NULL", [(int) $flow['id']]
    );
    db_run("UPDATE flow_runs SET status='queued', updated_at=NOW() WHERE flow_id=? AND status='blocked' AND grade IS NULL",
        [(int) $flow['id']]);
    // Everyone now waiting to be sent: the new rows, the uploaded leads not sent yet, the retried ones.
    $r['queued'] = (int) db_val("SELECT COUNT(*) FROM flow_runs WHERE flow_id=? AND status='queued'", [(int) $flow['id']]);
    trigger_worker();   // start sending immediately in the background
    return $r;
}

/** What "Send now" did, in words, for the Lead Qualifier pages. */
function automation_send_now_message(array $r): string
{
    $q = (int) ($r['queued'] ?? 0);
    $l = $r['list'] ?? null;
    if (!empty($r['list_only'])) {
        return (strpos($l['name'], '", "') !== false ? 'Lists "' : 'List "') . $l['name'] . '": ' . number_format((int) $l['imported']) . ' new' . ((int) $l['skipped'] ? ' · ' . number_format((int) $l['skipped']) . ' already in this qualifier' : '')
             . ((int) $l['invalid'] ? ' · ' . number_format((int) $l['invalid']) . ' with no number or opted out' : '')
             . ((int) $r['retried'] ? ' · ' . (int) $r['retried'] . ' retried' : '') . '.'
             . ($q ? ' ' . number_format($q) . ' sending now.' : ' Nothing new to send.');
    }
    if (!empty($r['no_sheet'])) {
        return $q ? 'Sending now to ' . number_format($q) . ' waiting lead' . ($q === 1 ? '' : 's') . ((int) $r['retried'] ? ' (' . (int) $r['retried'] . ' retried)' : '') . ' — no sheet to read; the leads come from your uploads.'
                  : 'Nothing to send: every lead was already sent. Upload a file (or add a sheet) to add new leads.';
    }
    return ($l ? 'Sheet + list "' . $l['name'] . '" — ' : '') . "Sent now: {$r['imported']} new · {$r['retried']} retried · {$r['skipped']} already in this qualifier · {$r['invalid']} invalid of {$r['rows']} rows."
         . ($q ? ' ' . number_format($q) . ' sending now.' : '');
}

/**
 * Poll all active Google-Sheet qualifiers whose fetch interval has elapsed.
 * Returns total leads started.
 */
function automation_ingest_sheets(int $maxRowsPerFlow = 500): int
{
    $flows = db_all("SELECT * FROM flows WHERE status='active' AND trigger_type='google_sheet'");
    $total = 0;
    foreach ($flows as $flow) {
        $sc = json_decode((string) $flow['source_config'], true) ?: [];
        if (trim((string) ($sc['csv_url'] ?? '')) === '' && trim((string) ($sc['sheet_id'] ?? '')) === '' && !auto_source_list_ids($sc)) continue;
        $interval = max(1, (int) ($sc['fetch_interval_min'] ?? 15));
        if (!empty($sc['last_fetched_at']) && strtotime((string) $sc['last_fetched_at']) > time() - $interval * 60) continue;
        $client = db_row("SELECT * FROM clients WHERE id=?", [(int) $flow['client_id']]);
        if (!$client || $client['status'] !== 'active') continue;
        $r = automation_ingest_flow($client, $flow, $maxRowsPerFlow);
        $total += $r['imported'];
    }
    return $total;
}

// One workflow, many triggers, on WhatsApp, Messenger and Instagram.
require_once __DIR__ . '/automation_channels.php';

/**
 * A conversation's answers, per step: [stepId => [answer, …]]. $steps: the automation's steps that
 * send or ask, in order. $answers: [['step_id', 'body'], …] oldest first.
 * Answers recorded before steps kept their ids point at steps that no longer exist: a button's
 * title goes to the step that has that button; any other answer to the next asking step not yet
 * answered — so older conversations still fill the report's Step columns.
 */
function auto_answers_by_step(array $steps, array $answers): array
{
    $ids = []; $asks = []; $titles = [];
    foreach ($steps as $st) {
        $sid = (int) $st['id']; $ids[$sid] = true;
        if (in_array($st['type'], ['buttons', 'question', 'list_msg', 'ai_chat', 'ai_branch', 'comment_dm', 'template'], true)) $asks[] = $sid;
        $c = json_decode((string) ($st['config'] ?? ''), true) ?: [];
        foreach (array_merge((array) ($c['buttons'] ?? []), (array) ($c['options'] ?? [])) as $b) {
            $t = mb_strtolower(trim((string) ($b['title'] ?? '')));
            if ($t !== '') $titles[$t][] = $sid;
        }
    }
    $out = [];
    foreach ($answers as $a) {
        $sid = (int) ($a['step_id'] ?? 0); $body = (string) ($a['body'] ?? '');
        if (!isset($ids[$sid])) {
            $sid = 0;
            foreach ($titles[mb_strtolower(trim($body))] ?? [] as $cand) if (empty($out[$cand])) { $sid = $cand; break; }
            if (!$sid) foreach ($asks as $cand) if (empty($out[$cand]) && !in_array($cand, array_merge(...array_values($titles ?: [[]])), true)) { $sid = $cand; break; }
            if (!$sid) foreach ($asks as $cand) if (empty($out[$cand])) { $sid = $cand; break; }
        }
        if ($sid) $out[$sid][] = $body;
    }
    return $out;
}
