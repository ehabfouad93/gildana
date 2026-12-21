<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
// The engine itself — the flow check and the preview run the real code, not a copy of it.
require_once __DIR__ . '/../includes/campaign.php';
require_once __DIR__ . '/../includes/inbox.php';
require_once __DIR__ . '/../includes/ai.php';
require_once __DIR__ . '/../includes/automation.php';
require_once __DIR__ . '/../includes/crm_notify.php';   // crm_sms_available: the Send SMS step

$cid = (int) $CLIENT['id'];
$id  = (int) ($_GET['id'] ?? 0);
$flow = db_row("SELECT * FROM flows WHERE id=? AND client_id=? AND kind='bot'", [$id, $cid]);
if (!$flow) { http_response_code(404); exit('Automation not found.'); }

$err = '';

/* ── AJAX: the ad picker — ad accounts, their campaigns, a campaign's ads (includes/ad_picker.php) ── */
if (($_GET['adp'] ?? '') !== '') {
    require_once __DIR__ . '/../includes/ad_picker.php';
    $what = (string) $_GET['adp'];
    if ($what === 'accounts') {
        $accs = array_values(array_filter(meta_ads_accounts($cid), fn($a) => !empty($a['token_enc'])));
        json_out(['ok' => true, 'accounts' => array_map(fn($a) => ['id' => (string) $a['account_id'], 'name' => (string) ($a['name'] ?: $a['account_id'])], $accs)]);
    }
    $acc = adp_account($cid, (string) ($_GET['account'] ?? ''));
    if (!$acc) json_out(['ok' => false, 'error' => 'That ad account is not connected to this account.']);
    if ($what === 'campaigns') json_out(adp_campaigns($acc));
    if ($what === 'ads') {
        $camp = preg_replace('/\D/', '', (string) ($_GET['campaign'] ?? ''));
        if ($camp === '') json_out(['ok' => false, 'error' => 'Choose a campaign.']);
        json_out(adp_ads($cid, $acc, $camp, mb_substr((string) ($_GET['campaign_name'] ?? ''), 0, 190)));
    }
    json_out(['ok' => false, 'error' => 'Unknown request.']);
}

/* ── AJAX: a "Write to Google Sheet" step — its last write, and writing past conversations ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && in_array(($_POST['action'] ?? ''), ['sheet_status', 'sheet_backfill', 'sheet_resync'], true)) {
    verify_csrf();
    $st = db_row("SELECT * FROM flow_steps WHERE id=? AND flow_id=? AND type='sheet_export'", [(int) ($_POST['step'] ?? 0), $id]);
    if (!$st) json_out(['ok' => false, 'error' => 'Save the automation first, then try again.']);
    if ($_POST['action'] === 'sheet_resync') {
        if (!can_write()) json_out(['ok' => false, 'error' => 'You can only view automations.']);
        @set_time_limit(600);
        $r = auto_sheet_resync($CLIENT, $flow, $st);
        $r['hint'] = $r['ok'] ? '' : auto_sheet_explain($r['error']);
        json_out($r + auto_sheet_counts($flow, $st));
    }
    if ($_POST['action'] === 'sheet_backfill') {
        if (!can_write()) json_out(['ok' => false, 'error' => 'You can only view automations.']);
        @set_time_limit(300);
        $r = auto_sheet_backfill($CLIENT, $flow, $st);
        $r['hint'] = $r['ok'] ? '' : auto_sheet_explain($r['error']);
        json_out($r + auto_sheet_counts($flow, $st));
    }
    $last = auto_sheet_status($id, auto_sheet_dest(auto_cfg($st)));
    json_out(['ok' => true, 'last' => $last, 'hint' => !empty($last) && empty($last['ok']) ? auto_sheet_explain((string) ($last['error'] ?? '')) : '',
              'auto' => auto_sheet_auto(auto_cfg($st))] + auto_sheet_counts($flow, $st));
}

/* ── AJAX: what does this flow do, and what's wrong with it? ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && in_array(($_POST['action'] ?? ''), ['preview', 'check'], true)) {
    verify_csrf();

    if ($_POST['action'] === 'check') {
        json_out(['ok' => true, 'issues' => automation_validate($flow, $CLIENT)]);
    }

    /* Preview runs the real engine with sending switched off. It needs a contact to
       personalise against — the one they picked, or any real contact, or a stand-in so an
       empty account can still see what the flow looks like. */
    $contact = null;
    $pick = (int) ($_POST['contact_id'] ?? 0);
    if ($pick > 0) $contact = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [$pick, $cid]);
    if (!$contact)  $contact = db_row("SELECT * FROM contacts WHERE client_id=? ORDER BY id DESC LIMIT 1", [$cid]);
    if (!$contact) {
        $contact = ['id' => 0, 'client_id' => $cid, 'phone_e164' => '000000000000',
                    'name' => 'Sample Customer', 'attributes' => null,
                    'last_inbound_at' => date('Y-m-d H:i:s'), 'opt_in_status' => 'in'];
    }
    // The preview is a conversation the customer started, so the 24h window is open.
    $contact['last_inbound_at'] = date('Y-m-d H:i:s');

    $answers = array_values(array_filter(array_map('trim', (array) ($_POST['answers'] ?? []))));
    $res = automation_preview($CLIENT, $flow, $contact, $answers);
    json_out(['ok' => true] + $res + ['contact' => (string) $contact['name']]);
}

/* ── Save (canvas graph) ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'save') {
    verify_csrf();
    $name    = trim((string) ($_POST['name'] ?? $flow['name']));
    // WhatsApp triggers live on the flow; any other kind (Messenger, Instagram, comments, lead form,
    // CRM stage) is stored as trigger_type 'channel' plus that trigger as the flow's first flow_triggers row.
    [$trigger, $mainKind] = auto_main_trigger_resolve($CLIENT, (string) ($_POST['trigger_type'] ?? auto_main_trigger_value($flow)));
    $hotMin  = max(0, (int) ($_POST['hot_min'] ?? 70));
    $warmMin = max(0, (int) ($_POST['warm_min'] ?? 40));

    $tc = null;
    if ($trigger === 'link') {
        /* A wa.me link that opens WhatsApp with this message typed, carrying the automation's code.
           The code stays the same across saves, so links already printed keep working. */
        $old = json_decode((string) ($flow['trigger_config'] ?? ''), true) ?: [];
        $code = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', (string) (($old['code'] ?? '') ?: ($_POST['link_code'] ?? ''))));
        if ($code !== '' && empty($old['code']) && db_val("SELECT 1 FROM flows WHERE client_id=? AND id<>? AND trigger_type='link' AND trigger_config LIKE ?", [$cid, $id, '%"code":"' . $code . '"%'])) $code = '';
        if ($code === '') {
            do { $code = substr(str_shuffle('ABCDEFGHJKLMNPQRSTUVWXYZ23456789'), 0, 5); }
            while (db_val("SELECT 1 FROM flows WHERE client_id=? AND trigger_type='link' AND trigger_config LIKE ?", [$cid, '%"code":"' . $code . '"%']));
        }
        $txt = trim(mb_substr((string) ($_POST['link_text'] ?? ''), 0, 300));
        if ($txt === '') $txt = 'Hi! I would like to know more #' . $code;
        $tc = ['code' => $code, 'text' => $txt, 'line' => preg_replace('/[^a-z0-9]/', '', (string) ($_POST['link_line'] ?? ''))];
    } elseif ($trigger === 'button') {
        $words = array_values(array_filter(array_map(fn($w) => mb_substr(trim($w), 0, 25), preg_split('/[\n,]+/', (string) ($_POST['button_words'] ?? '')))));
        $tc = ['buttons' => $words];
    } elseif ($trigger === 'keyword') {
        $kws = array_values(array_filter(array_map('trim', preg_split('/[\n,]+/', (string) ($_POST['keywords'] ?? '')))));
        $tc  = ['keywords' => $kws, 'match_type' => (string) ($_POST['match_type'] ?? 'contains')];
    } elseif ($trigger === 'ad') {
        /* "Any ad" unless specific ones were ticked. The typed-in box is the escape hatch for
           an ad that has had no clicks yet, so it is merged with the ticked list rather than
           replacing it. */
        $picked = array_map('trim', (array) ($_POST['ad_ids'] ?? []));
        $typed  = array_filter(array_map('trim', preg_split('/[\s,]+/', (string) ($_POST['ad_id_manual'] ?? ''))));
        // …and what was chosen from Ads Manager: single ads, whole campaigns, and their names.
        $fromMeta = json_decode((string) ($_POST['ad_pick'] ?? ''), true) ?: [];
        $digits = fn($v) => preg_replace('/\D/', '', (string) $v);
        $ids    = array_values(array_unique(array_filter(array_map($digits, array_merge($picked, $typed, (array) ($fromMeta['ads'] ?? []))))));
        $camps  = array_values(array_unique(array_filter(array_map($digits, (array) ($fromMeta['campaigns'] ?? [])))));
        $labels = [];
        foreach ((array) ($fromMeta['labels'] ?? []) as $lid => $lname) {
            $lid = $digits($lid);
            if ($lid !== '' && (in_array($lid, $ids, true) || in_array($lid, $camps, true))) $labels[$lid] = mb_substr(strip_tags((string) $lname), 0, 160);
        }
        $tc = (($_POST['ad_mode'] ?? 'any') === 'ads' && ($ids || $camps))
            ? array_filter(['mode' => 'ads', 'source_ids' => $ids, 'campaign_ids' => $camps, 'labels' => $labels], fn($v) => $v !== [])
            : ['mode' => 'any'];
        if (!isset($tc['source_ids']) && $tc['mode'] === 'ads') $tc['source_ids'] = [];
    }

    $graph = json_decode((string) ($_POST['flow_json'] ?? '{}'), true);
    $nodes = is_array($graph['nodes'] ?? null) ? $graph['nodes'] : [];
    $start = is_array($graph['start'] ?? null) ? $graph['start'] : [];

    $pdo = db();
    $pdo->beginTransaction();
    try {
        /* A step that already existed keeps its id. Everything that points at it — a conversation
           waiting on it, the answers given there, its sends and figures — stays attached; with new
           ids every save cut off conversations mid-flow ("a step that was removed") and emptied the
           reports' per-step columns. Only a step added now gets a new id. */
        $oldIds = array_map('intval', array_column(db_all("SELECT id FROM flow_steps WHERE flow_id=?", [$id]), 'id'));
        db_run("DELETE FROM flow_steps WHERE flow_id=?", [$id]);

        // Pass 1: insert nodes → tempid map.
        $map = []; $reused = [];
        foreach ($nodes as $i => $nd) {
            $tid = (string) ($nd['id'] ?? '');
            if ($tid === '') continue;
            $keep = preg_match('/^s(\d+)$/', $tid, $km) && in_array((int) $km[1], $oldIds, true) && !isset($reused[(int) $km[1]]) ? (int) $km[1] : 0;
            if ($keep) {
                $reused[$keep] = true;
                db_run("INSERT INTO flow_steps (id,flow_id,client_id,sort,pos_x,pos_y,type,config,created_at) VALUES (?,?,?,?,?,?,?, '{}', NOW())",
                       [$keep, $id, $cid, $i, (int) ($nd['x'] ?? 0), (int) ($nd['y'] ?? 0), (string) ($nd['type'] ?? 'text')]);
                $map[$tid] = $keep;
                continue;
            }
            $map[$tid] = db_insert(
                "INSERT INTO flow_steps (flow_id,client_id,sort,pos_x,pos_y,type,config,created_at) VALUES (?,?,?,?,?,?, '{}', NOW())",
                [$id, $cid, $i, (int) ($nd['x'] ?? 0), (int) ($nd['y'] ?? 0), (string) ($nd['type'] ?? 'text')]
            );
        }
        $R = fn($tid) => ($tid && isset($map[$tid])) ? $map[$tid] : null;

        // Pass 2: config + routing from outputs.
        foreach ($nodes as $nd) {
            $tid = (string) ($nd['id'] ?? '');
            if ($tid === '' || !isset($map[$tid])) continue;
            $type = (string) ($nd['type'] ?? 'text');
            $c    = (array) ($nd['config'] ?? []);
            $out  = (array) ($nd['outputs'] ?? []);
            $cfg  = []; $next = null;
            switch ($type) {
                case 'text':     $cfg = ['body' => (string) ($c['body'] ?? '')]; $next = $R($out['next'] ?? null); break;
                case 'image':    $cfg = ['link' => (string) ($c['link'] ?? ''), 'caption' => (string) ($c['caption'] ?? '')]; $next = $R($out['next'] ?? null); break;
                case 'template':
                    // Full parameter set — a template with an image header needs its header
                    // component or Meta rejects every send (#132012).
                    $cfg = [
                        'template_id'  => (int) ($c['template_id'] ?? 0),
                        'lang'         => 'en',
                        'header_media' => (string) ($c['header_media'] ?? ''),
                        'header_vars'  => (array) ($c['header_vars'] ?? []),
                        'header_loc'   => (array) ($c['header_loc'] ?? []),
                        'vars'         => (array) ($c['vars'] ?? []),
                        'buttons'      => (array) ($c['buttons'] ?? []),
                    ];
                    $next = $R($out['next'] ?? null);
                    /* Each quick-reply button (carousel cards' too) with its own exit: q0, q1, … in
                       wa_template_quick_replies() order. A button left unconnected takes "Other reply". */
                    $tComp = json_decode((string) db_val("SELECT components FROM templates WHERE id=? AND client_id=?", [$cfg['template_id'], $cid]), true) ?: [];
                    $routes = [];
                    foreach (wa_template_quick_replies(wa_template_spec($tComp)) as $qi => $q) {
                        if (empty($out['q' . $qi])) continue;
                        $routes[] = ['title' => $q['title'], 'card' => $q['card'], 'card_text' => $q['card_text'], 'next_step_id' => $R($out['q' . $qi])];
                    }
                    if ($routes) $cfg['routes'] = $routes;
                    break;
                case 'question': $cfg = ['body' => (string) ($c['body'] ?? ''), 'save_as' => (string) ($c['save_as'] ?? '')]; $next = $R($out['next'] ?? null); break;
                case 'ai_chat':
                    // Same config the AI Chat Agent compiles — the engine already runs this node.
                    $caps = []; $usedKeys = [];
                    foreach ((array) ($c['captures'] ?? []) as $ci => $cap) {
                        $lab = trim((string) (is_array($cap) ? ($cap['label'] ?? '') : $cap));
                        if ($lab === '') continue;
                        // Derive a stable field key from the label (same rule as agent_edit.php).
                        $key = trim((string) preg_replace('/[^a-z0-9]+/', '_', strtolower($lab)), '_');
                        if ($key === '') $key = 'field_' . ($ci + 1);
                        $base = $key; $k = 2;
                        while (in_array($key, $usedKeys, true)) { $key = $base . '_' . $k; $k++; }
                        $usedKeys[] = $key;
                        $caps[] = ['key' => $key, 'label' => $lab];
                    }
                    $cfg = [
                        'knowledge'    => (string) ($c['knowledge'] ?? ''),
                        'intro'        => (string) ($c['intro'] ?? ''),
                        'persona'      => (string) ($c['persona'] ?? ''),
                        'instructions' => (string) ($c['instructions'] ?? ''),
                        'goals'        => array_values(array_filter(array_map('trim', (array) ($c['goals'] ?? [])))),
                        'captures'     => $caps,
                        'max_turns'    => max(1, min(30, (int) ($c['max_turns'] ?? 8))),
                    ];
                    $next = $R($out['next'] ?? null);
                    break;
                case 'ai_score': $cfg = ['criterion' => (string) ($c['criterion'] ?? ''), 'max_points' => (int) ($c['max_points'] ?? 10)]; $next = $R($out['next'] ?? null); break;
                case 'score':    $cfg = ['points' => (int) ($c['points'] ?? 0)]; $next = $R($out['next'] ?? null); break;
                case 'wait':     $cfg = ['seconds' => max(1, (int) ($c['seconds'] ?? 3600))]; $next = $R($out['next'] ?? null); break;
                case 'tag':      $cfg = ['tag' => (string) ($c['tag'] ?? '')]; $next = $R($out['next'] ?? null); break;
                case 'list_add': $cfg = ['list_id' => (int) ($c['list_id'] ?? 0)]; $next = $R($out['next'] ?? null); break;
                case 'condition':
                    $cfg = [
                        'field'    => (string) ($c['field'] ?? ''),
                        'op'       => (string) ($c['op'] ?? 'eq'),
                        'value'    => (string) ($c['value'] ?? ''),
                        'yes_next' => $R($out['yes'] ?? null),
                        'no_next'  => $R($out['no'] ?? null),
                    ];
                    $next = $R($out['no'] ?? null);
                    break;
                case 'set_field':
                    $cfg = ['field' => (string) ($c['field'] ?? ''), 'value' => (string) ($c['value'] ?? ''),
                            'persist' => !empty($c['persist'])];
                    $next = $R($out['next'] ?? null);
                    break;
                case 'split':
                    $paths = [];
                    foreach ((array) ($c['paths'] ?? []) as $pi => $pp) {
                        $paths[] = [
                            'label'        => (string) ($pp['label'] ?? ('Path ' . ($pi + 1))),
                            'weight'       => max(1, (int) ($pp['weight'] ?? 1)),
                            'next_step_id' => $R($out['p' . $pi] ?? null),
                        ];
                    }
                    $cfg  = ['paths' => $paths];
                    $next = $paths[0]['next_step_id'] ?? null;
                    break;
                case 'jump':
                    $cfg  = ['flow_id' => (int) ($c['flow_id'] ?? 0)];
                    $next = null;   // a jump ends this flow
                    break;
                case 'wait_until':
                    $cfg = ['time' => (string) ($c['time'] ?? '09:00'),
                            'weekday' => ($c['weekday'] ?? '') === '' ? null : (int) $c['weekday']];
                    $next = $R($out['next'] ?? null);
                    break;
                case 'http':
                    $cfg = [
                        'method'    => strtoupper((string) ($c['method'] ?? 'GET')) === 'POST' ? 'POST' : 'GET',
                        'url'       => (string) ($c['url'] ?? ''),
                        'body'      => (string) ($c['body'] ?? ''),
                        'save_as'   => (string) ($c['save_as'] ?? ''),
                        'pick'      => (string) ($c['pick'] ?? ''),
                        'fail_next' => $R($out['fail'] ?? null),
                    ];
                    $next = $R($out['next'] ?? null);
                    break;
                case 'list_msg':
                    $opts = [];
                    foreach ((array) ($c['options'] ?? []) as $o) {
                        $t = trim((string) ($o['title'] ?? ''));
                        if ($t === '') continue;
                        $opts[] = ['title' => mb_substr($t, 0, 24),
                                   'description' => mb_substr((string) ($o['description'] ?? ''), 0, 72)];
                    }
                    $cfg  = ['body' => (string) ($c['body'] ?? ''), 'button' => (string) ($c['button'] ?? 'Choose'),
                             'header' => (string) ($c['header'] ?? ''), 'options' => array_slice($opts, 0, 10)];
                    $next = $R($out['next'] ?? null);
                    break;
                case 'notify':   $cfg = ['message' => (string) ($c['message'] ?? '')]; $next = $R($out['next'] ?? null); break;
                case 'collect':  $cfg = ['sheet_name' => (string) ($c['sheet_name'] ?? 'Leads'), 'fields' => array_values((array) ($c['fields'] ?? []))]; $next = $R($out['next'] ?? null); break;
                case 'comment_reply':
                case 'comment_dm':
                    $cfg = ['body' => (string) ($c['body'] ?? ''), 'wait_reply' => !empty($c['wait_reply']), 'save_as' => (string) ($c['save_as'] ?? '')];
                    $next = $R($out['next'] ?? null); break;
                case 'sms':
                    // An SMS to their phone; "Not reachable" when they have no number, opted out of SMS, or the account has no SMS.
                    $cfg = ['body' => mb_substr((string) ($c['body'] ?? ''), 0, 1530), 'sender' => (string) ($c['sender'] ?? '')];
                    if (($u = $R($out['unreachable'] ?? null)) !== null) $cfg['unreachable_next'] = $u;
                    $next = $R($out['next'] ?? null); break;
                case 'export':
                    $cfg = ['fields' => array_values(array_map('strval', (array) ($c['fields'] ?? []))),
                            'to_sheet' => !empty($c['to_sheet']), 'sheet_id' => trim((string) ($c['sheet_id'] ?? '')), 'sheet_name' => (string) ($c['sheet_name'] ?? ''),
                            'sheet_tab' => (string) ($c['sheet_tab'] ?? ''), 'to_crm' => !empty($c['to_crm']),
                            'webhook_url' => trim((string) ($c['webhook_url'] ?? '')), 'emails' => trim((string) ($c['emails'] ?? '')),
                            // The webhook's signing secret: made once, kept across saves, shown in the panel.
                            'secret' => (string) ($c['secret'] ?? '') !== '' ? (string) $c['secret'] : bin2hex(random_bytes(16))];
                    $next = $R($out['next'] ?? null); break;
                case 'sheet_export':
                    $cfg = ['sheet_id' => trim((string) ($c['sheet_id'] ?? '')), 'sheet_name' => (string) ($c['sheet_name'] ?? ''),
                            'sheet_tab' => (string) ($c['sheet_tab'] ?? ''), 'fields' => array_values(array_unique(array_filter(array_map(fn($f) => is_string($f) ? mb_substr(trim($f), 0, 60) : '', (array) ($c['fields'] ?? []))))),
                            'who' => in_array(($c['who'] ?? ''), ['reached', 'all', 'button'], true) ? $c['who'] : 'reached',
                            'buttons' => array_values(array_unique(array_filter(array_map(fn($b) => is_string($b) ? mb_substr(trim($b), 0, 60) : '', (array) ($c['buttons'] ?? []))))),
                            'auto' => !array_key_exists('auto', $c) || !empty($c['auto']),
                            'add_tags' => mb_substr(trim((string) ($c['add_tags'] ?? '')), 0, 200)];
                    $next = $R($out['next'] ?? null); break;
                case 'buttons':
                    $btns = [];
                    foreach ((array) ($c['buttons'] ?? []) as $bi => $b) {
                        $btns[] = ['title' => (string) ($b['title'] ?? ''), 'points' => (int) ($b['points'] ?? 0), 'next_step_id' => $R($out['b' . $bi] ?? null)];
                    }
                    $cfg = ['body' => (string) ($c['body'] ?? ''), 'buttons' => $btns, 'save_as' => (string) ($c['save_as'] ?? '')];
                    $pic = trim((string) ($c['image'] ?? ''));
                    if ($pic !== '' && preg_match('#^https?://#i', $pic)) $cfg['image'] = $pic;   // a picture on top (optional)
                    break;
                case 'ai_branch':
                    $brs = [];
                    foreach ((array) ($c['branches'] ?? []) as $ri => $b) {
                        $brs[] = ['label' => (string) ($b['label'] ?? ''), 'description' => (string) ($b['description'] ?? ''), 'points' => (int) ($b['points'] ?? 0), 'next_step_id' => $R($out['r' . $ri] ?? null)];
                    }
                    $cfg = ['prompt' => (string) ($c['prompt'] ?? ''), 'branches' => $brs, 'fallback_next' => $R($out['fallback'] ?? null)];
                    break;
            }
            // Any sending step: which channel it sends on, and where to go if the person is not reachable there.
            if (in_array($type, auto_sending_types(), true)) {
                $so = (string) ($c['send_on'] ?? '');
                if (in_array($so, ['whatsapp', 'messenger', 'instagram'], true)) $cfg['send_on'] = $so;
                if (($u = $R($out['unreachable'] ?? null)) !== null) $cfg['unreachable_next'] = $u;
            }
            db_run("UPDATE flow_steps SET config=?, next_step_id=? WHERE id=?",
                [json_encode($cfg, JSON_UNESCAPED_UNICODE), $next, $map[$tid]]);
        }

        $firstStep = $R($start['next'] ?? null);
        // Keep the canvas position, and the sheet source when this flow is fed by one. Merged
        // onto what was already stored so last_fetched_at survives a save — losing it would
        // make the next worker run re-read the whole sheet.
        $prevSc = json_decode((string) $flow['source_config'], true) ?: [];
        $sc = array_merge($prevSc, ['start' => ['x' => (int) ($start['x'] ?? 60), 'y' => (int) ($start['y'] ?? 220)]]);
        if ($trigger === 'google_sheet') {
            $sc['sheet_id']           = trim((string) ($_POST['src_sheet_id'] ?? ''));
            $sc['sheet_name']         = trim((string) ($_POST['src_sheet_name'] ?? ''));
            $sc['sheet_tab']          = trim((string) ($_POST['src_sheet_tab'] ?? ''));
            $sc['fetch_interval_min'] = max(1, (int) ($_POST['src_interval'] ?? 15));
            $sc['country']            = preg_replace('/\D+/', '', (string) ($_POST['src_country'] ?? '')) ?? '';
            $sc['column_map']         = ['phone' => trim((string) ($_POST['src_map_phone'] ?? '')),
                                         'name'  => trim((string) ($_POST['src_map_name'] ?? ''))];
            // A newly chosen sheet should be read on the next tick, not held back by the
            // timestamp from whatever sheet was configured before.
            if (($prevSc['sheet_id'] ?? '') !== $sc['sheet_id']) unset($sc['last_fetched_at']);
        }
        $sourceConfig = json_encode($sc, JSON_UNESCAPED_UNICODE);

        db_run("UPDATE flows SET name=?, trigger_type=?, trigger_config=?, source_config=?, hot_min=?, warm_min=?, first_step_id=?, updated_at=NOW() WHERE id=?",
            [$name, $trigger, $tc ? json_encode($tc, JSON_UNESCAPED_UNICODE) : null, $sourceConfig, $hotMin, $warmMin, $firstStep, $id]);
        // Send from: '' = the number they wrote to (or last talked to); otherwise always this number.
        if (wa_lines_ready()) { $ln = (string) ($_POST['line'] ?? ''); db_run("UPDATE flows SET line=? WHERE id=?", [$ln !== '' && isset(wa_lines($CLIENT)[$ln]) ? $ln : null, $id]); }
        // "Also start when…" — the flow's extra triggers, on any channel.
        $extra = isset($_POST['extra_triggers']) ? (array) (json_decode((string) $_POST['extra_triggers'], true) ?: []) : null;
        if ($mainKind !== '') {
            // The main trigger is the first row, so the select shows it again on the next visit.
            $extra ??= auto_flow_triggers($id);
            $at = array_search($mainKind, array_column($extra, 'kind'), true);
            $row = $at !== false ? $extra[$at] : ['kind' => $mainKind, 'config' => [], 'active' => 1];
            if ($at !== false) array_splice($extra, (int) $at, 1);
            $row['active'] = 1;
            array_unshift($extra, $row);
        }
        if ($extra !== null) auto_save_triggers($CLIENT, $id, $extra);
        $pdo->commit();

        /* The auto-save posts the same form with ajax=1 and stays on the page. Saving rewrites
           every step, so the new ids go back with the response — otherwise the next save would
           insert everything a second time. */
        if (!empty($_POST['ajax'])) {
            $g = automation_graph_for_editor($id);
            json_out(['ok' => true, 'nodes' => $g['nodes'], 'start' => $g['start']]);
        }
        flash('Automation saved.');
        redirect('automation_edit.php?id=' . $id);
    } catch (Throwable $ex) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('flow save: ' . $ex->getMessage());
        if (!empty($_POST['ajax'])) json_out(['ok' => false, 'error' => 'Could not save.']);
        $err = 'Could not save the automation. Please try again.';
    }
    $flow = db_row("SELECT * FROM flows WHERE id=? AND client_id=?", [$id, $cid]);
}

/* ── data for builder ── */
$templates = db_all("SELECT id, wa_name, language, components FROM templates WHERE client_id=? AND status='APPROVED' ORDER BY wa_name", [$cid]);
$lists     = db_all("SELECT id, name FROM contact_lists WHERE client_id=? ORDER BY name", [$cid]);
$tc        = json_decode((string) $flow['trigger_config'], true) ?: [];
$scfg      = json_decode((string) $flow['source_config'], true) ?: [];

// Built by the same function the auto-save answers with, so the two never disagree.
$graphNow  = automation_graph_for_editor($id);
$nodes     = $graphNow['nodes'];
$startNode = $graphNow['start'] ?? ['x' => 60, 'y' => 220, 'next' => null];
$stepsRaw  = $graphNow['steps'] ?? [];
$problems  = $graphNow['problems'] ?? [];

/**
 * The flow as the canvas needs it: every step as a node with its position, config and wires.
 *
 * Used both to render the page and to answer an auto-save — saving rewrites every step, so the
 * browser has to adopt the new ids or its next save would insert everything a second time.
 * One builder for both means those two views can never drift apart.
 */
function automation_graph_for_editor(int $id): array
{
    $cid  = (int) $GLOBALS['CLIENT']['id'];
    $flow = db_row("SELECT * FROM flows WHERE id=? AND client_id=?", [$id, $cid]);
    if (!$flow) return ['nodes' => [], 'start' => null];
    $scfg = json_decode((string) ($flow['canvas'] ?? ''), true) ?: [];

    $stepsRaw = db_all("SELECT * FROM flow_steps WHERE flow_id=? ORDER BY sort, id", [$id]);
    // How each step has actually performed, and anything currently going wrong in this flow.
    $stepStats = automation_step_stats($id);
    $problems  = automation_problems($id);
    $tid = fn($sid) => ($sid !== null) ? ('s' . (int) $sid) : null;
    $nodes = [];
    foreach ($stepsRaw as $k => $s) {
        $c = json_decode((string) $s['config'], true) ?: [];
        $x = (int) $s['pos_x'] ?: (80 + ($k % 4) * 250);
        $y = (int) $s['pos_y'] ?: (120 + intdiv($k, 4) * 170);
        $node = ['id' => 's' . (int) $s['id'], 'type' => $s['type'], 'x' => $x, 'y' => $y, 'config' => [], 'outputs' => []];
        switch ($s['type']) {
            case 'text':     $node['config'] = ['body' => $c['body'] ?? '']; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'image':    $node['config'] = ['link' => $c['link'] ?? '', 'caption' => $c['caption'] ?? '']; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'template': $node['config'] = [
                    'template_id'  => (int) ($c['template_id'] ?? 0),
                    'header_media' => (string) ($c['header_media'] ?? ''),
                    'header_vars'  => (object) ((array) ($c['header_vars'] ?? [])),
                    'header_loc'   => (object) ((array) ($c['header_loc'] ?? [])),
                    'vars'         => (object) ((array) ($c['vars'] ?? [])),
                    'buttons'      => (object) ((array) ($c['buttons'] ?? [])),
                ]; $node['outputs']['next'] = $tid($s['next_step_id']);
                if (!empty($c['routes'])) {
                    $tComp = json_decode((string) db_val("SELECT components FROM templates WHERE id=? AND client_id=?", [(int) ($c['template_id'] ?? 0), $cid]), true) ?: [];
                    foreach (wa_template_quick_replies(wa_template_spec($tComp)) as $qi => $q)
                        foreach ((array) $c['routes'] as $rt)
                            if (is_array($rt) && mb_strtolower(trim((string) ($rt['title'] ?? ''))) === mb_strtolower(trim($q['title'])) && (int) ($rt['card'] ?? 0) === $q['card'])
                                { $node['outputs']['q' . $qi] = $tid($rt['next_step_id'] ?? null); break; }
                }
                break;
            case 'question': $node['config'] = ['body' => $c['body'] ?? '', 'save_as' => $c['save_as'] ?? '']; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'ai_chat': $node['config'] = [
                    'knowledge'    => (string) ($c['knowledge'] ?? ''),
                    'intro'        => (string) ($c['intro'] ?? ''),
                    'persona'      => (string) ($c['persona'] ?? ''),
                    'instructions' => (string) ($c['instructions'] ?? ''),
                    'goals'        => array_values((array) ($c['goals'] ?? [])),
                    // Panel edits labels; keys are re-derived on save.
                    'captures'     => array_values(array_map(
                        fn($x) => ['label' => (string) (is_array($x) ? ($x['label'] ?? '') : $x)],
                        (array) ($c['captures'] ?? [])
                    )),
                    'max_turns'    => (int) ($c['max_turns'] ?? 8),
                ]; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'ai_score': $node['config'] = ['criterion' => $c['criterion'] ?? '', 'max_points' => (int) ($c['max_points'] ?? 10)]; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'score':    $node['config'] = ['points' => (int) ($c['points'] ?? 0)]; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'wait':     $node['config'] = ['seconds' => (int) ($c['seconds'] ?? 3600)]; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'tag':      $node['config'] = ['tag' => $c['tag'] ?? '']; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'list_add': $node['config'] = ['list_id' => (int) ($c['list_id'] ?? 0)]; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'condition':
                $node['config'] = ['field' => $c['field'] ?? '', 'op' => $c['op'] ?? 'eq', 'value' => $c['value'] ?? ''];
                $node['outputs']['yes'] = $tid($c['yes_next'] ?? null);
                $node['outputs']['no']  = $tid($c['no_next'] ?? $s['next_step_id']);
                break;
            case 'set_field':
                $node['config'] = ['field' => $c['field'] ?? '', 'value' => $c['value'] ?? '', 'persist' => !empty($c['persist'])];
                $node['outputs']['next'] = $tid($s['next_step_id']);
                break;
            case 'split':
                $paths = (array) ($c['paths'] ?? []);
                if (!$paths) $paths = [['label' => 'A', 'weight' => 1], ['label' => 'B', 'weight' => 1]];
                $node['config'] = ['paths' => array_map(fn($p) => [
                    'label' => $p['label'] ?? '', 'weight' => (int) ($p['weight'] ?? 1)], $paths)];
                foreach ($paths as $pi => $p) $node['outputs']['p' . $pi] = $tid($p['next_step_id'] ?? null);
                break;
            case 'jump':
                $node['config'] = ['flow_id' => (int) ($c['flow_id'] ?? 0)];
                break;
            case 'wait_until':
                $node['config'] = ['time' => $c['time'] ?? '09:00',
                                   'weekday' => $c['weekday'] === null ? '' : (string) ($c['weekday'] ?? '')];
                $node['outputs']['next'] = $tid($s['next_step_id']);
                break;
            case 'http':
                $node['config'] = ['method' => $c['method'] ?? 'GET', 'url' => $c['url'] ?? '',
                                   'body' => $c['body'] ?? '', 'save_as' => $c['save_as'] ?? '', 'pick' => $c['pick'] ?? ''];
                $node['outputs']['next'] = $tid($s['next_step_id']);
                $node['outputs']['fail'] = $tid($c['fail_next'] ?? null);
                break;
            case 'list_msg':
                $node['config'] = ['body' => $c['body'] ?? '', 'button' => $c['button'] ?? 'Choose',
                                   'header' => $c['header'] ?? '', 'options' => (array) ($c['options'] ?? [])];
                $node['outputs']['next'] = $tid($s['next_step_id']);
                break;
            case 'notify':   $node['config'] = ['message' => $c['message'] ?? '']; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'collect':  $node['config'] = ['sheet_name' => $c['sheet_name'] ?? 'Leads', 'fields' => $c['fields'] ?? ['phone','name','last_reply','score','tags']]; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'comment_reply':
            case 'comment_dm': $node['config'] = ['body' => $c['body'] ?? '', 'wait_reply' => !empty($c['wait_reply']), 'save_as' => $c['save_as'] ?? '']; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'sms': $node['config'] = ['body' => $c['body'] ?? '', 'sender' => $c['sender'] ?? '']; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'export': $node['config'] = ['fields' => $c['fields'] ?? ['date','name','phone','channel','last_reply','all_answers'], 'to_sheet' => !empty($c['to_sheet']),
                    'sheet_id' => $c['sheet_id'] ?? '', 'sheet_name' => $c['sheet_name'] ?? '', 'sheet_tab' => $c['sheet_tab'] ?? '', 'to_crm' => !empty($c['to_crm']),
                    'webhook_url' => $c['webhook_url'] ?? '', 'emails' => $c['emails'] ?? '', 'secret' => $c['secret'] ?? ''];
                $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'sheet_export': $node['config'] = ['sheet_id' => $c['sheet_id'] ?? '', 'sheet_name' => $c['sheet_name'] ?? '', 'sheet_tab' => $c['sheet_tab'] ?? '', 'fields' => $c['fields'] ?? ['date','phone','name','last_reply','score','grade'], 'who' => $c['who'] ?? 'reached', 'buttons' => $c['buttons'] ?? [], 'auto' => !array_key_exists('auto', $c) || !empty($c['auto']), 'add_tags' => (string) ($c['add_tags'] ?? '')]; $node['outputs']['next'] = $tid($s['next_step_id']); break;
            case 'buttons':
                $node['config'] = ['body' => $c['body'] ?? '', 'image' => $c['image'] ?? '', 'save_as' => $c['save_as'] ?? '', 'buttons' => array_map(fn($b) => ['title' => $b['title'] ?? '', 'points' => (int) ($b['points'] ?? 0)], (array) ($c['buttons'] ?? []))];
                foreach ((array) ($c['buttons'] ?? []) as $bi => $b) $node['outputs']['b' . $bi] = $tid($b['next_step_id'] ?? null);
                break;
            case 'ai_branch':
                $node['config'] = ['prompt' => $c['prompt'] ?? '', 'branches' => array_map(fn($b) => ['label' => $b['label'] ?? '', 'description' => $b['description'] ?? '', 'points' => (int) ($b['points'] ?? 0)], (array) ($c['branches'] ?? []))];
                foreach ((array) ($c['branches'] ?? []) as $ri => $b) $node['outputs']['r' . $ri] = $tid($b['next_step_id'] ?? null);
                $node['outputs']['fallback'] = $tid($c['fallback_next'] ?? null);
                break;
        }
        if (in_array($s['type'], auto_sending_types(), true)) {
            $node['config']['send_on'] = (string) ($c['send_on'] ?? '');
            if (!empty($c['unreachable_next'])) $node['outputs']['unreachable'] = $tid($c['unreachable_next']);
        }
        // Real numbers for this step, so the canvas shows where people actually drop out.
        $node['stats'] = $stepStats[(int) $s['id']] ?? null;
        $nodes[] = $node;
    }
    $startNode = [
        'x'    => (int) ($scfg['start']['x'] ?? 60),
        'y'    => (int) ($scfg['start']['y'] ?? 220),
        'next' => $tid($flow['first_step_id']),
    ];

    // $steps and $problems come back too: the page lists current problems and offers the
    // fields captured elsewhere in this flow as suggestions.
    return ['nodes' => $nodes, 'start' => $startNode, 'steps' => $stepsRaw, 'problems' => $problems];
}

client_header('Edit · ' . $flow['name'], 'automations', $CLIENT);
?>
<div class="page-head">
  <h1><?= e((string) $flow['name']) ?></h1>
  <div class="page-actions">
    <?= guide_button('automations') ?>
    <a class="btn btn-ghost btn-sm" href="automation_data.php?id=<?= (int) $id ?>">Data</a>
    <a class="btn btn-ghost btn-sm" href="automations.php">← All</a>
    <button type="submit" form="flow-form" class="btn btn-primary btn-sm">Save</button>
  </div>
</div>
<?php if ($err): ?><div class="alert error"><?= e($err) ?></div><?php endif; ?>

<form method="post" id="flow-form">
  <?= csrf_field() ?>
  <input type="hidden" name="action" value="save">
  <input type="hidden" name="flow_json" id="flow_json">

  <div class="card">
    <div class="grid3">
      <div class="field"><span class="lbl">Name</span><input type="text" name="name" value="<?= e((string) $flow['name']) ?>" required></div>
      <div class="field"><span class="lbl">Trigger</span>
        <button type="button" class="trig-card" id="trig-card" onclick="tpOpen()" aria-haspopup="dialog">
          <span class="tc-ico" id="tc-ico"></span><span class="tc-txt"><small id="tc-grp"></small><b id="tc-lbl"></b></span><span class="tc-chg">Change</span></button>
        <select name="trigger_type" id="trigger_type" onchange="onTrig()" class="trig-select" tabindex="-1" aria-hidden="true">
          <?php $mainVal = auto_main_trigger_value($flow);
                foreach (auto_main_trigger_options($CLIENT) as $grp => $opts): ?>
            <optgroup label="<?= e($grp) ?>">
              <?php foreach ($opts as $v => $l): ?><option value="<?= e($v) ?>" <?= $mainVal === $v ? 'selected' : '' ?>><?= e($l) ?></option><?php endforeach; ?>
            </optgroup>
          <?php endforeach; ?>
        </select>
        <div class="hint" id="trig-x-hint" <?= str_starts_with($mainVal, 'x:') ? '' : 'hidden' ?>>Set its keywords, posts, form or stage under <a href="#more-triggers">Also start this automation when…</a> below.</div>
      </div>
      <?php $flLines = wa_lines_ready() ? array_filter(wa_lines($CLIENT), fn($l) => true) : []; if (count($flLines) > 1): ?>
      <div class="field"><span class="lbl">Send from</span>
        <select name="line">
          <option value="">Any number — replies from the one they wrote to</option>
          <?php foreach ($flLines as $k => $l): ?><option value="<?= e($k) ?>" <?= ($flow['line'] ?? '') === $k ? 'selected' : '' ?>>Only <?= e($l['label'] . ($l['phone'] !== '' ? ' (' . $l['phone'] . ')' : '')) ?></option><?php endforeach; ?>
        </select>
        <div class="hint">"Only" a number: it answers messages to that number, and starts conversations from it.</div></div>
      <?php endif; ?>
      <div class="field" id="kw-wrap"><span class="lbl">Keywords</span><input type="text" name="keywords" value="<?= e(implode(', ', (array) ($tc['keywords'] ?? []))) ?>" placeholder="price, info"></div>
    </div>
    <div class="grid3">
      <div class="field" id="mt-wrap"><span class="lbl">Match</span>
        <select name="match_type">
          <?php foreach (['contains'=>'Contains','exact'=>'Exact','starts'=>'Starts with'] as $v=>$l): ?>
            <option value="<?= $v ?>" <?= ($tc['match_type'] ?? 'contains')===$v?'selected':'' ?>><?= $l ?></option>
          <?php endforeach; ?>
        </select>
      </div>
      <div class="field"><span class="lbl">Hot score ≥</span><input type="number" name="hot_min" value="<?= (int) $flow['hot_min'] ?>"></div>
      <div class="field"><span class="lbl">Warm score ≥</span><input type="number" name="warm_min" value="<?= (int) $flow['warm_min'] ?>"></div>
    </div>

    <?php
      /* ── the ad picker ──
         Clients do not know their ad ids — source_id looks like 120210453847320123 — but the
         referral payload carries each ad's OWN headline, so the app learns the list from real
         clicks and can show words. The id box stays collapsed as the escape hatch for an ad
         that has not been clicked yet. */
      require_once __DIR__ . '/../includes/ads.php';
      $adsKnown = ads_list($cid);
      $adMode   = (string) ($tc['mode'] ?? 'any');
      $adPicked = array_map('strval', (array) ($tc['source_ids'] ?? []));
      $adIsPersonal = function_exists('channel_is_personal') && channel_is_personal($CLIENT);
    ?>
    <?php
      /* ── "Someone clicks a link or scans a QR code" ── */
      $lk = $flow['trigger_type'] === 'link' ? ($tc ?: []) : [];
      $lkCode = (string) ($lk['code'] ?? '') ?: substr(str_shuffle('ABCDEFGHJKLMNPQRSTUVWXYZ23456789'), 0, 5);
      $lkText = (string) ($lk['text'] ?? '') ?: 'Hi! I would like to know more #' . $lkCode;
      $lkLines = [];
      {   // the main number is asked of Meta once, then remembered (wa_main_phone_digits)
        $lkCl = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: $CLIENT;
        foreach ((wa_lines_ready() ? wa_lines($lkCl) : []) as $k => $l) {
          $d = preg_replace('/\D/', '', (string) $l['phone']);
          if ($d === '' && $k === 'api') $d = wa_main_phone_digits($lkCl);
          if ($d !== '') $lkLines[$k] = ['label' => $l['label'] . ' (+' . $d . ')', 'digits' => $d];
        }
        if (!$lkLines) {
          $d = wa_main_phone_digits($lkCl) ?: preg_replace('/\D/', '', (string) ($lkCl['personal_msisdn'] ?? ''));
          if ($d !== '') $lkLines['api'] = ['label' => '+' . $d, 'digits' => $d];
        }
      }
      $lkLine = isset($lkLines[$lk['line'] ?? '']) ? (string) $lk['line'] : (string) array_key_first($lkLines);
      /* ── "Someone taps a button" ── */
      $bwWords = implode(', ', (array) ($flow['trigger_type'] === 'button' ? ($tc['buttons'] ?? []) : []));
    ?>
    <div id="link-wrap" class="trig-box" style="display:<?= $flow['trigger_type'] === 'link' ? 'block' : 'none' ?>">
      <p class="text-muted" style="font-size:12.5px;margin:0 0 10px">Put this link on your website, in a post, an email or an ad — or print the QR code. It opens WhatsApp with the message below already typed; when they send it, this automation starts (even in the middle of another conversation).</p>
      <input type="hidden" name="link_code" id="lk-code" value="<?= e($lkCode) ?>">
      <div class="grid3">
        <?php if (count($lkLines) > 1): ?>
        <div class="field"><span class="lbl">WhatsApp number</span><select name="link_line" id="lk-line" onchange="lkSync()">
          <?php foreach ($lkLines as $k => $l): ?><option value="<?= e($k) ?>" data-d="<?= e($l['digits']) ?>" <?= $k === $lkLine ? 'selected' : '' ?>><?= e($l['label']) ?></option><?php endforeach; ?>
        </select></div>
        <?php else: ?><input type="hidden" name="link_line" id="lk-line" value="<?= e($lkLine) ?>" data-d="<?= e($lkLines[$lkLine]['digits'] ?? '') ?>"><?php endif; ?>
        <div class="field" style="grid-column:span 2"><span class="lbl">The message they send <span class="text-muted">(keep <b>#<?= e($lkCode) ?></b> in it — that is how it is recognised)</span></span>
          <input name="link_text" id="lk-text" maxlength="300" value="<?= e($lkText) ?>" oninput="lkSync()"></div>
      </div>
      <?php if (!$lkLines): ?><div class="alert error" style="font-size:12.5px">No WhatsApp number with a phone number is connected yet, so there is no link to make.</div><?php endif; ?>
      <div class="lk-out" <?= $lkLines ? '' : 'hidden' ?>>
        <img id="lk-qr" alt="QR code" width="132" height="132">
        <div style="flex:1;min-width:220px">
          <div class="lbl">Your link</div>
          <div class="lk-url"><code id="lk-url"></code></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
            <button type="button" class="btn btn-primary btn-sm" onclick="lkCopy(this)">Copy link</button>
            <a class="btn btn-ghost btn-sm" id="lk-dl" target="_blank" rel="noopener">Download QR code</a>
            <a class="btn btn-ghost btn-sm" id="lk-try" target="_blank" rel="noopener">Try it</a>
          </div>
          <div class="hint" id="lk-warn" style="color:var(--danger)" hidden>The message no longer has #<?= e($lkCode) ?> — it is then recognised only when sent exactly as typed here.</div>
        </div>
      </div>
    </div>
    <div id="btn-wrap" class="trig-box" style="display:<?= $flow['trigger_type'] === 'button' ? 'block' : 'none' ?>">
      <p class="text-muted" style="font-size:12.5px;margin:0 0 10px">Starts when someone taps a button — a quick-reply button on a template you sent (from a campaign, the Inbox or another automation), or a reply button — and no conversation is waiting for that tap.</p>
      <div class="field"><span class="lbl">Button text <span class="text-muted">(comma separated; empty = any button)</span></span>
        <input name="button_words" value="<?= e($bwWords) ?>" placeholder="عايز اعرف اكتر, احجز زيارة"></div>
    </div>
    <div id="ad-wrap" style="display:<?= $flow['trigger_type'] === 'ad' ? 'block' : 'none' ?>">
      <?php if ($adIsPersonal): ?>
        <div class="alert error" style="font-size:12.5px">
          This trigger needs the WhatsApp Business API. Ads tell us which ad someone tapped
          through Meta's own callback, and that does not exist on a personal number — an
          automation on this trigger would never run for your account.
        </div>
      <?php endif; ?>

      <label class="ad-opt">
        <input type="radio" name="ad_mode" value="any" <?= $adMode !== 'ads' ? 'checked' : '' ?> onchange="onAdMode()">
        <span><strong>Any ad</strong><br>
          <span class="text-muted">Anyone who messages you by tapping any Facebook or Instagram ad.</span></span>
      </label>

      <label class="ad-opt">
        <input type="radio" name="ad_mode" value="ads" <?= $adMode === 'ads' ? 'checked' : '' ?> onchange="onAdMode()">
        <span><strong>Specific ads</strong><br>
          <span class="text-muted">Only the campaigns and ads you choose below.</span></span>
      </label>

      <div id="ad-list" style="display:<?= $adMode === 'ads' ? 'block' : 'none' ?>">
        <?php
          // What was chosen from Ads Manager: whole campaigns, and ads not in the clicked-ads list below.
          $knownIds = array_map(fn($a) => (string) $a['source_id'], $adsKnown);
          $adPick = ['campaigns' => array_values(array_map('strval', (array) ($tc['campaign_ids'] ?? []))),
                     'ads' => array_values(array_diff($adPicked, $knownIds)), 'labels' => (object) ((array) ($tc['labels'] ?? []))];
        ?>
        <input type="hidden" name="ad_pick" id="ad-pick" value="<?= e(json_encode($adPick, JSON_UNESCAPED_UNICODE)) ?>">
        <div class="adp-bar">
          <button type="button" class="btn btn-primary btn-sm" onclick="adpOpen()">Choose from Ads Manager</button>
          <span class="text-muted" style="font-size:12px">Pick an ad account, then whole campaigns or single ads.</span>
        </div>
        <div id="adp-chosen" class="adp-chosen"></div>
        <?php if (!$adsKnown): ?>
          <p class="text-muted" style="font-size:12.5px;margin:8px 0">
            Ads people already came from show here after their first message. Use
            <strong>Choose from Ads Manager</strong> above to pick any ad or campaign now.
          </p>
        <?php else: foreach ($adsKnown as $a): ?>
          <label class="ad-row">
            <input type="checkbox" name="ad_ids[]" value="<?= e((string) $a['source_id']) ?>"
                   <?= in_array((string) $a['source_id'], $adPicked, true) ? 'checked' : '' ?>>
            <span class="ad-name"><?= e(ads_label($a['headline'], (string) $a['source_id'])) ?></span>
            <span class="ad-meta"><?= (int) $a['leads'] ?> lead<?= (int) $a['leads'] === 1 ? '' : 's' ?>
              · last click <?= e(date('j M', strtotime((string) $a['last_seen_at']))) ?></span>
          </label>
        <?php endforeach; endif; ?>

        <details class="ad-manual">
          <summary>Don't see your ad?</summary>
          <p class="text-muted" style="font-size:12.5px;margin:6px 0">
            It appears above after its first click. To get ahead of that, paste the ad ID from
            Meta Ads Manager — separate several with commas.
          </p>
          <input type="text" name="ad_id_manual" placeholder="120210453847320123">
        </details>
      </div>
    </div>

    <?php
      require_once __DIR__ . '/../includes/google.php';
      $gClient = db_row("SELECT * FROM clients WHERE id=?", [$cid]) ?: $CLIENT;
      $scNow   = json_decode((string) $flow['source_config'], true) ?: [];
    ?>
    <div id="sheet-wrap" style="display:<?= $flow['trigger_type'] === 'google_sheet' ? 'block' : 'none' ?>">
      <?php if (!google_connected($gClient)): ?>
        <div class="alert info" style="font-size:12.5px">
          To read leads from a spreadsheet, connect your Google account first —
          <a href="settings.php?s=google#google">Settings → Google Sheets</a>. It takes one click.
        </div>
      <?php else: ?>
        <div class="grid3">
          <div class="field"><span class="lbl">Spreadsheet</span>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
              <input type="text" id="src-name" name="src_sheet_name" value="<?= e((string) ($scNow['sheet_name'] ?? '')) ?>" placeholder="No sheet chosen" readonly style="flex:1;min-width:130px">
              <button type="button" class="btn btn-ghost btn-sm" onclick="pickSourceSheet()">Choose…</button>
            </div>
            <input type="hidden" id="src-id" name="src_sheet_id" value="<?= e((string) ($scNow['sheet_id'] ?? '')) ?>">
          </div>
          <div class="field"><span class="lbl">Tab</span>
            <select id="src-tab" name="src_sheet_tab"><option value="<?= e((string) ($scNow['sheet_tab'] ?? '')) ?>"><?= e((string) ($scNow['sheet_tab'] ?? '— choose a sheet first —')) ?></option></select>
          </div>
          <div class="field"><span class="lbl">Check every (min)</span>
            <input type="number" name="src_interval" min="1" value="<?= (int) ($scNow['fetch_interval_min'] ?? 15) ?>"></div>
        </div>
        <div class="grid3">
          <div class="field"><span class="lbl">Phone column</span>
            <select id="src-map-phone" name="src_map_phone"><option value="<?= e((string) ($scNow['column_map']['phone'] ?? '')) ?>"><?= e((string) ($scNow['column_map']['phone'] ?? '— pick a sheet —')) ?></option></select></div>
          <div class="field"><span class="lbl">Name column</span>
            <select id="src-map-name" name="src_map_name"><option value="<?= e((string) ($scNow['column_map']['name'] ?? '')) ?>"><?= e((string) ($scNow['column_map']['name'] ?? '— optional —')) ?></option></select></div>
          <div class="field"><span class="lbl">Country <span class="text-muted">(for local numbers)</span></span>
            <?= function_exists('country_picker_html')
                  ? country_picker_html('src_country', (string) ($scNow['country'] ?? ''))
                  : '<input type="text" name="src_country" value="' . e((string) ($scNow['country'] ?? '')) . '" placeholder="20">' ?>
          </div>
        </div>
        <div class="hint" id="src-status">Rows already imported are skipped, so the same sheet can keep growing.</div>
      <?php endif; ?>
    </div>
  </div>

  <?php /* ── More triggers, on any channel ── */
    $trigKinds = auto_trigger_kinds_for($CLIENT);
    $extraTrig = auto_flow_triggers($id);
    $metaForms = [];
    try { $metaForms = db_all("SELECT form_id, name FROM meta_forms WHERE client_id=? ORDER BY name", [$cid]); } catch (Throwable $e) {}
    $recentPosts = [];
    try { $recentPosts = db_all("SELECT post_id, platform, MAX(COALESCE(post_text,'')) txt, MAX(created_at) at FROM social_comments WHERE client_id=? GROUP BY post_id, platform ORDER BY at DESC LIMIT 30", [$cid]); } catch (Throwable $e) {}
  ?>
  <div class="card" id="more-triggers">
    <h2 style="margin-bottom:4px">Also start this automation when…</h2>
    <p class="text-muted" style="font-size:12.5px;margin:0 0 10px">One automation can answer every channel: add a Messenger keyword, an Instagram comment on
      a reel, a Meta lead form, a CRM stage… Each step sends where the conversation started unless you choose otherwise in the step.</p>
    <input type="hidden" name="extra_triggers" id="extra_triggers" value="<?= e(json_encode($extraTrig, JSON_UNESCAPED_UNICODE)) ?>">
    <div id="trig-list"></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
      <select id="trig-add"><?php foreach ($trigKinds as $k => $t): ?><option value="<?= e($k) ?>"><?= e($t[0]) ?></option><?php endforeach; ?></select>
      <button type="button" class="btn btn-ghost btn-sm" onclick="trigAdd()">+ Add trigger</button>
    </div>
  </div>

  <?php /* ── What's wrong with this flow, and what does it actually do ── */ ?>
  <div class="card" id="health-card">
    <div class="row-between" style="flex-wrap:wrap;gap:10px">
      <h2 style="margin:0">Check &amp; preview</h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn btn-ghost btn-sm" onclick="checkFlow()">Check for problems</button>
        <button type="button" class="btn btn-primary btn-sm" onclick="openPreview()">Preview this flow</button>
      </div>
    </div>
    <p class="text-muted" style="margin:6px 0 0">Preview runs the flow for real but sends nothing — no messages, no credits.</p>
    <div id="check-out" style="margin-top:10px"></div>

    <?php if ($problems): ?>
      <h3 style="margin:16px 0 6px;font-size:14px">Going wrong right now</h3>
      <table class="table">
        <thead><tr><th>Step</th><th>Problem</th><th>Times</th><th>Last seen</th></tr></thead>
        <tbody>
        <?php foreach (array_slice($problems, 0, 12) as $pr): ?>
          <tr>
            <td><span class="pill">#<?= (int) $pr['step_id'] ?></span></td>
            <td><strong><?= e((string) $pr['title']) ?></strong>
                <span class="text-muted d-block"><?= e((string) $pr['detail']) ?></span></td>
            <td><?= (int) $pr['count'] ?></td>
            <td class="text-muted"><?= e((string) $pr['last_at']) ?></td>
          </tr>
        <?php endforeach; ?>
        </tbody>
      </table>
    <?php endif; ?>
  </div>

  <?php /* Preview drawer — a WhatsApp-shaped transcript of what would be sent. */ ?>
  <div id="preview-back" class="pv-back" onclick="if(event.target===this)closePreview()">
    <div class="pv-panel">
      <div class="row-between">
        <h2 style="margin:0;font-size:16px">Preview</h2>
        <button type="button" class="btn-link" onclick="closePreview()">Close</button>
      </div>
      <p class="text-muted" style="font-size:12px;margin:4px 0 10px">
        Nothing is sent and nothing is charged. Type answers below to walk further into the flow.
      </p>
      <div id="pv-thread" class="pv-thread"></div>
      <div id="pv-stop" class="pv-stop"></div>
      <div style="display:flex;gap:8px;margin-top:10px">
        <input type="text" id="pv-answer" placeholder="Reply as the customer…" style="flex:1"
               onkeydown="if(event.key==='Enter'){event.preventDefault();sendPreviewAnswer();}">
        <button type="button" class="btn btn-sm" onclick="sendPreviewAnswer()">Send</button>
      </div>
    </div>
  </div>

  <div class="card canvas-card">
    <div class="canvas-toolbar">
      <span class="save-state" id="save-state" title="Changes are saved automatically">Saved</span>
      <span class="sel-count" id="sel-count"></span>
      <span class="pill <?= $flow['status'] === 'active' ? 'green' : '' ?>" id="live-pill"><?= $flow['status'] === 'active' ? 'Live' : 'Draft' ?></span>
      <button type="button" class="btn btn-ghost btn-sm" id="btn-undo" onclick="undo()" title="Undo (Ctrl+Z)" disabled>↶</button>
      <button type="button" class="btn btn-ghost btn-sm" id="btn-redo" onclick="redo()" title="Redo (Ctrl+Shift+Z)" disabled>↷</button>
      <button type="button" class="btn btn-ghost btn-sm canvas-only" onclick="autoLayout()" title="Tidy the layout">Tidy up</button>
      <button type="button" class="btn btn-ghost btn-sm canvas-only" onclick="toggleFocus()" id="btn-focus" title="Full screen (Esc to leave)">⤢ Full screen</button>
      <button type="button" class="btn btn-ghost btn-sm" onclick="toggleOutline()" id="btn-outline" title="See the flow as an ordered list">List view</button>
      <select id="add-type">
        <optgroup label="Send">
          <option value="text">Send text</option>
          <option value="image">Send image</option>
          <option value="sheet_export">Write to Google Sheet</option>
          <option value="template">Send template</option>
          <option value="buttons">Reply buttons</option>
          <option value="buttons_pic">Picture + text + buttons</option>
          <option value="list_msg">Menu list (up to 10)</option>
        </optgroup>
        <?php if (function_exists('crm_sms_available') && crm_sms_available($CLIENT)): ?><optgroup label="SMS"><option value="sms">Send SMS</option></optgroup><?php endif; ?>
        <optgroup label="Comments (Facebook / Instagram)">
          <option value="comment_reply">Reply to the comment</option>
          <option value="comment_dm">Reply privately (message)</option>
        </optgroup>
        <optgroup label="Data">
          <option value="export">Export data (sheet, CRM, webhook, email)</option>
        </optgroup>
        <optgroup label="Ask / branch">
          <option value="question">Ask &amp; capture</option>
          <option value="ai_chat">AI conversation</option>
          <option value="ai_branch">AI branch</option>
        </optgroup>
        <optgroup label="Logic">
          <option value="condition">If / then</option>
          <option value="split">Split test (A/B)</option>
          <option value="jump">Go to another automation</option>
          <option value="wait_until">Wait until a time</option>
        </optgroup>
        <optgroup label="Score / act">
          <option value="ai_score">AI score</option>
          <option value="score">Add points</option>
          <option value="wait">Wait</option>
          <option value="tag">Tag contact</option>
          <option value="list_add">Add to list</option>
          <option value="notify">Notify me</option>
          <option value="collect">Collect to sheet</option>
          <option value="set_field">Remember a value</option>
          <option value="http">Call a web service</option>
        </optgroup>
      </select>
      <button type="button" class="btn btn-ghost btn-sm" onclick="addNode(document.getElementById('add-type').value)">+ Add node</button>
      <span class="canvas-hint canvas-hint-desk">Drag a step by its header to move it · drag the dot on its right onto another step to connect · click a step to edit · <strong>click a connection to delete it</strong> · drag on the empty board to select several (or Ctrl / Shift + click) · scroll the mouse wheel (or the +/− buttons) to zoom · middle-drag, space-drag or Shift+scroll to move around · hover a connection and press 🗑 to delete it · shift-click to select several, then Ctrl/⌘+C and V to copy them.</span>
    </div>
    <!-- The ordered list. On a phone this is where editing happens: no dragging, no wires. -->
    <div class="canvas-outline" id="outline">
      <div class="outline-head">
        <strong>Steps in order</strong>
        <span>Tap a step to edit it · ↑ ↓ to reorder · pick a kind above, then + to add it.</span>
      </div>
      <div class="outline-list" id="outline-list"></div>
    </div>
    <div class="canvas-stage">
      <!-- Zoom control lives outside the scroller so it stays pinned while the board scrolls. -->
      <div class="canvas-zoom">
        <button type="button" onclick="zoomBy(0.1)" title="Zoom in">＋</button>
        <div class="zlevel" id="zlevel">100%</div>
        <button type="button" onclick="zoomBy(-0.1)" title="Zoom out">−</button>
        <button type="button" class="zfit" onclick="zoomFit()" title="Fit the whole flow">Fit</button>
      </div>
      <div class="canvas-wrap" id="cwrap">
        <div class="canvas" id="canvas"><svg class="edges" id="edges"></svg></div>
      </div>
    </div>
  </div>
</form>

<div class="cfg-panel" id="cfg"><h3><span id="cfg-title">Step</span><span class="cfg-acts">
  <button type="button" class="cfg-btn" onclick="minCfg(true)" title="Minimize — keep it to the side" aria-label="Minimize">&#x2212;</button>
  <button type="button" class="cfg-btn" onclick="closeCfg()" title="Close (Esc)" aria-label="Close">&#x2715;</button></span></h3><div id="cfg-body"></div>
  <div class="mt16"><button type="button" class="btn btn-danger btn-sm" onclick="deleteCurrent()">Delete node</button></div>
</div>
<button type="button" class="cfg-tab" id="cfg-tab" onclick="minCfg(false)" hidden><span>&#x2039;</span> <b id="cfg-tab-t">Step</b></button>

<script>
const TEMPLATES = <?= json_encode(array_map(fn($t)=>['id'=>(int)$t['id'],'label'=>$t['wa_name'].' ('.$t['language'].')'],$templates)) ?>;
const CSRF = <?= json_encode(csrf_token()) ?>;
// Full parameter spec per template — drives the template node's field panel.
const TPL_SPECS = <?= json_encode(array_reduce($templates, function ($acc, $t) {
    $comp = json_decode((string) $t['components'], true) ?: [];
    $s = wa_template_spec($comp);
    $s['header_example'] = wa_template_header_example($comp);
    $acc[(int) $t['id']] = $s;
    return $acc;
}, [])) ?>;
const LISTS = <?= json_encode(array_map(fn($l)=>['id'=>(int)$l['id'],'name'=>$l['name']],$lists)) ?>;
// Other automations this one can hand a contact to. Itself excluded — that would loop forever.
const FLOWS = <?= json_encode(array_map(fn($f)=>['id'=>(int)$f['id'],'name'=>$f['name']],
    db_all("SELECT id,name FROM flows WHERE client_id=? AND kind='bot' AND id<>? AND status<>'archived' ORDER BY name", [$cid, $id]))) ?>;
// Fields already captured elsewhere in this flow, offered as suggestions for If/then.
const KNOWN_FIELDS = <?= json_encode(array_values(array_unique(array_filter(array_merge(
    ['name','phone','score','tag'],
    array_map(fn($st) => (string) (json_decode((string) $st['config'], true)['save_as'] ?? ''), $stepsRaw)
))))) ?>;
const INIT_NODES = <?= json_encode($nodes) ?>;
const TRIG_KINDS = <?= json_encode(array_map(fn($t) => ['label' => $t[0], 'cfg' => $t[2]], $trigKinds), JSON_UNESCAPED_UNICODE) ?>;
const META_FORMS = <?= json_encode(array_map(fn($f) => ['id' => (string) $f['form_id'], 'name' => (string) $f['name']], $metaForms), JSON_UNESCAPED_UNICODE) ?>;
const CRM_STAGES = <?= json_encode(function_exists('crm_enabled') && crm_enabled($CLIENT) ? array_map(fn($st) => ['id' => (int) $st['id'], 'name' => $st['name']], crm_stages($cid)) : [], JSON_UNESCAPED_UNICODE) ?>;
const RECENT_POSTS = <?= json_encode(array_map(fn($p) => ['id' => (string) $p['post_id'], 'pl' => $p['platform'], 'txt' => mb_substr((string) $p['txt'], 0, 60)], $recentPosts), JSON_UNESCAPED_UNICODE) ?>;
// Channels this account sends on, for each step's "Send on".
const SEND_CHANNELS = <?= json_encode(array_values(array_intersect(['whatsapp', 'messenger', 'instagram'], client_channels($CLIENT)))) ?>;
const SENDING_TYPES = <?= json_encode(auto_sending_types()) ?>;
const EXPORT_FIELDS = <?= json_encode(auto_export_fields(), JSON_UNESCAPED_UNICODE) ?>;
const SMS_SENDERS = <?= json_encode(function_exists('crm_sms_available') && crm_sms_available($CLIENT) ? (function () use ($CLIENT) { require_once __DIR__ . '/../includes/sms.php'; return sms_client_senders($CLIENT); })() : []) ?>;
const INIT_START = <?= json_encode($startNode) ?>;
const esc = s => (s==null?'':String(s)).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

/* Live figures under a node: how many got here, and how many stopped here.
   Only rendered once a step has actually been used, so a new flow stays clean. */
function statsRow(n){
  const st = n.stats;
  if(!st || !st.reached) return '';
  const drop = st.stalled > 0
    ? `<span class="drop" title="Reached this step and went no further">${st.stalled} stopped</span>` : '';
  return `<div class="node-stats"><span title="People who reached this step">${st.reached} reached</span>${drop}</div>`;
}

/* ── Undo / redo ──────────────────────────────────────────────────────────────────
   A flow is small enough that snapshotting the whole graph is simpler and more reliable
   than tracking individual edits — and it can never drift out of step with the real state. */
let HISTORY = [], FUTURE = [], SUPPRESS = false;

function snapshot(){ return JSON.stringify({nodes, start}); }
function restore(snap){
  const d = JSON.parse(snap);
  Object.keys(nodes).forEach(k => delete nodes[k]);
  Object.entries(d.nodes).forEach(([k,v]) => nodes[k] = v);
  Object.assign(start, d.start);
  closeCfg(); render();
}
/* Typing is one change, not thirty. Records a single history entry for a burst of edits. */
let TYPING_T = null;
function markTyping(){
  if(TYPING_T){ clearTimeout(TYPING_T); TYPING_T = setTimeout(() => TYPING_T = null, 900); return; }
  mark();
  TYPING_T = setTimeout(() => TYPING_T = null, 900);
}

/** Call BEFORE a change, so undo returns to how things were. */
function mark(){ pushSnap(snapshot()); }
/* A drag may end where it started, so gestures take their snapshot up front and only
   commit it here if something actually moved — otherwise undo fills with no-ops. */
function pushSnap(snap){
  if(SUPPRESS) return;
  HISTORY.push(snap);
  if(HISTORY.length > 60) HISTORY.shift();
  FUTURE = [];
  updateUndoButtons();
}
function undo(){
  if(!HISTORY.length) return;
  FUTURE.push(snapshot());
  SUPPRESS = true; restore(HISTORY.pop()); SUPPRESS = false;
  updateUndoButtons(); scheduleSave();
}
function redo(){
  if(!FUTURE.length) return;
  HISTORY.push(snapshot());
  SUPPRESS = true; restore(FUTURE.pop()); SUPPRESS = false;
  updateUndoButtons(); scheduleSave();
}
function updateUndoButtons(){
  const u = document.getElementById('btn-undo'), r = document.getElementById('btn-redo');
  if(u) u.disabled = !HISTORY.length;
  if(r) r.disabled = !FUTURE.length;
}

/* ── Auto-save ────────────────────────────────────────────────────────────────────
   Losing a flow because someone navigated away without pressing Save is the kind of thing
   people never forgive, so changes save themselves a moment after they stop editing. */
let SAVE_T = null, SAVING = false, DIRTY = false;

function setSaveState(txt, cls){
  const el = document.getElementById('save-state');
  if(!el) return;
  el.textContent = txt;
  el.className = 'save-state' + (cls ? ' ' + cls : '');
}
function scheduleSave(){
  DIRTY = true;
  setSaveState('Unsaved changes', 'dirty');
  clearTimeout(SAVE_T);
  SAVE_T = setTimeout(saveNow, 1200);
}
async function saveNow(){
  if(SAVING) { scheduleSave(); return; }
  SAVING = true;
  setSaveState('Saving…');
  try {
    const form = document.getElementById('flow-form');
    document.getElementById('flow_json').value = serialize();
    const fd = new FormData(form);
    fd.append('ajax', '1');
    const r = await fetch('', {method:'POST', body: fd});
    const d = await r.json().catch(() => ({ok:false}));
    if(d.ok){
      DIRTY = false;
      setSaveState('Saved', 'ok');
      // Ids change on save (steps are rewritten), so adopt the server's graph.
      if(d.nodes){ SUPPRESS = true; adoptServerGraph(d.nodes, d.start); SUPPRESS = false; }
    } else {
      setSaveState('Not saved — retrying', 'err');
      clearTimeout(SAVE_T); SAVE_T = setTimeout(saveNow, 4000);
    }
  } catch(e){
    setSaveState('Not saved — retrying', 'err');
    clearTimeout(SAVE_T); SAVE_T = setTimeout(saveNow, 4000);
  }
  SAVING = false;
}
/* After a save the server has renumbered every step, so the canvas must adopt those ids or
   the next save would create duplicates. Positions are kept from what is on screen. */
function adoptServerGraph(srvNodes, srvStart){
  // The open step is found again by where it sits (positions survive the save; ids do not) —
  // not by its type, which reopened another step of the same kind when there were several.
  const open = current ? {type: current.type, x: current.x, y: current.y} : null;
  const fe = document.activeElement, inPanel = fe && fe.closest && fe.closest('#cfg-body');
  const focus = inPanel ? {k: fe.getAttribute('data-k'), cls: fe.className, idx: [...document.querySelectorAll('#cfg-body input,#cfg-body textarea,#cfg-body select')].indexOf(fe),
                           s: fe.selectionStart, e: fe.selectionEnd} : null;
  Object.keys(nodes).forEach(k => delete nodes[k]);
  (srvNodes || []).forEach(n => nodes[n.id] = n);
  if(srvStart){ start.x = srvStart.x; start.y = srvStart.y; start.outputs = {next: srvStart.next || null}; }
  render();
  if(open){
    const all = Object.values(nodes).filter(n => n.type === open.type);
    const again = all.find(n => n.x === open.x && n.y === open.y)
               || all.sort((a, b) => Math.hypot(a.x-open.x, a.y-open.y) - Math.hypot(b.x-open.x, b.y-open.y))[0];
    if(again){
      openCfg(again.id);
      if(focus){   // put the cursor back where it was
        const els = [...document.querySelectorAll('#cfg-body input,#cfg-body textarea,#cfg-body select')];
        const el = (focus.k && document.querySelector('#cfg-body [data-k="'+focus.k+'"]')) || els[focus.idx];
        if(el){ el.focus(); try{ if(focus.s != null) el.setSelectionRange(focus.s, focus.e); }catch(e){} }
      }
    }
  }
}
window.addEventListener('beforeunload', e => {
  if(DIRTY){ e.preventDefault(); e.returnValue = ''; }
});

/* ── Add the next step straight from a node ───────────────────────────────────────
   The single biggest thing missing: you had to add a node from the menu and then drag a
   wire to it. Now the + on a node's port creates the next step already connected. */
function addAfter(nodeId, portKey){
  mark();
  const from = nodeId === 'start' ? start : nodes[nodeId];
  if(!from) return;
  const type = document.getElementById('add-type').value || 'text';
  const w = document.getElementById('cwrap');
  const n = {
    id: nid(), type,
    x: (from.x || 0) + 260,
    y: (from.y || 0) + ((Object.keys(from.outputs||{}).indexOf(portKey)) * 150),
    config: defaultConfig(type), outputs: {}
  };
  nodes[n.id] = n;
  from.outputs = from.outputs || {};
  from.outputs[portKey] = n.id;
  render(); openCfg(n.id); scheduleSave();
}

/* ── Tidy up ──────────────────────────────────────────────────────────────────────
   Lay the flow out left to right by how far each step is from the trigger, so a graph
   people have dragged into a tangle becomes readable again in one click. */
function autoLayout(){
  mark();
  const depth = {}, seen = {};
  let frontier = [start.outputs && start.outputs.next].filter(Boolean);
  let d = 0;
  while(frontier.length && d < 40){
    const next = [];
    frontier.forEach(id => {
      if(!id || seen[id] || !nodes[id]) return;
      seen[id] = true; depth[id] = d;
      Object.values(nodes[id].outputs || {}).forEach(t => { if(t) next.push(t); });
    });
    frontier = next; d++;
  }
  // Anything unreachable goes in a column of its own at the end, rather than vanishing.
  const orphans = Object.keys(nodes).filter(id => !seen[id]);
  orphans.forEach(id => depth[id] = d + 1);

  const byCol = {};
  Object.keys(depth).forEach(id => { (byCol[depth[id]] = byCol[depth[id]] || []).push(id); });
  start.x = 40; start.y = 40;
  Object.keys(byCol).forEach(col => {
    byCol[col].forEach((id, row) => {
      nodes[id].x = 60 + (Number(col) + 1) * 260;
      nodes[id].y = 40 + row * 160;
    });
  });
  render(); scheduleSave();
}

/* ── Full screen ──────────────────────────────────────────────────────────────── */
function toggleFocus(){
  const on = document.body.classList.toggle('canvas-focus');
  const b = document.getElementById('btn-focus');
  if(b) b.textContent = on ? '⤡ Exit full screen' : '⤢ Full screen';
  window.dispatchEvent(new Event('resize'));
}
document.addEventListener('keydown', e => {
  if(e.key === 'Escape' && document.body.classList.contains('canvas-focus')) toggleFocus();
  const meta = e.ctrlKey || e.metaKey;
  if(meta && e.key.toLowerCase() === 'z'){
    if(document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    e.preventDefault();
    e.shiftKey ? redo() : undo();
  }
  if(meta && e.key.toLowerCase() === 's'){ e.preventDefault(); clearTimeout(SAVE_T); saveNow(); }
  // Everything below would otherwise fire while someone is typing into the step panel.
  if(document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  if(meta && e.key.toLowerCase() === 'c') copySel();
  if(meta && e.key.toLowerCase() === 'v'){ e.preventDefault(); pasteClip(); }
  if(meta && e.key.toLowerCase() === 'a'){ e.preventDefault(); SEL = new Set(Object.keys(nodes)); paintSel(); }
  if((e.key === 'Delete' || e.key === 'Backspace') && SEL.size){ e.preventDefault(); deleteSel(); }
  if(e.key === 'Escape') selClear();
});

/* ── Check for problems ───────────────────────────────────────────────────────── */
async function checkFlow(){
  const out = document.getElementById('check-out');
  out.innerHTML = '<span class="text-muted">Checking…</span>';
  const fd = new FormData(); fd.append('action','check'); fd.append('csrf_token',CSRF);
  try{
    const r = await fetch('', {method:'POST', body:fd}); const d = await r.json();
    const issues = d.issues || [];
    if(!issues.length){ out.innerHTML = '<div class="alert ok">No problems found — this flow is ready.</div>'; return; }
    const errs = issues.filter(i=>i.level==='error').length;
    out.innerHTML =
      (errs ? '<div class="alert error">'+errs+' problem'+(errs>1?'s':'')+' that will stop this flow working.</div>' : '') +
      '<ul class="issue-list">' + issues.map(i =>
        '<li class="issue '+esc(i.level)+'">' +
          (i.step_id ? '<span class="pill">#'+i.step_id+'</span> ' : '') +
          '<strong>'+esc(i.title)+'</strong>' +
          '<span class="text-muted d-block">'+esc(i.detail)+'</span>' +
        '</li>').join('') + '</ul>';
    // Mark the offending nodes on the canvas so the list and the picture agree.
    document.querySelectorAll('.node.has-issue').forEach(n=>n.classList.remove('has-issue'));
    issues.forEach(i=>{ if(!i.step_id) return;
      const n = document.querySelector('.node[data-id="s'+i.step_id+'"]'); if(n) n.classList.add('has-issue'); });
  }catch(e){ out.innerHTML = '<div class="alert error">Could not run the check.</div>'; }
}

/* ── Preview ──────────────────────────────────────────────────────────────────── */
let PV_ANSWERS = [];

function openPreview(){ PV_ANSWERS = []; document.getElementById('preview-back').classList.add('open'); runPreview(); }
function closePreview(){ document.getElementById('preview-back').classList.remove('open'); }
function sendPreviewAnswer(v){
  const box = document.getElementById('pv-answer');
  v = (typeof v === 'string' ? v : box.value).trim(); if(!v) return;
  PV_ANSWERS.push(v); box.value = '';
  runPreview();
}

async function runPreview(){
  const thread = document.getElementById('pv-thread');
  thread.innerHTML = '<div class="text-muted">Running…</div>';
  const fd = new FormData();
  fd.append('action','preview'); fd.append('csrf_token',CSRF);
  PV_ANSWERS.forEach(a => fd.append('answers[]', a));
  try{
    const r = await fetch('', {method:'POST', body:fd}); const d = await r.json();
    const msgs = d.messages || [];
    thread.innerHTML = msgs.length
      ? msgs.map((m, i) => {
          // The last message's buttons can be tapped, as the customer would; earlier ones show what was offered.
          const live = d.stopped === 'waiting_input' && i === msgs.length - 1;
          const ch = (m.choices || []).length ? '<div class="pv-choices">' + m.choices.map(c => `<button type="button" class="pv-choice" ${live ? '' : 'disabled'} data-v="${esc(c)}">${esc(c)}</button>`).join('') + '</div>' : '';
          const im = m.image ? `<img class="pv-img" src="${esc(m.image)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'pv-noimg',textContent:'🖼 Picture'}))">` : '';
          const words = m.body ? esc(m.body).replace(/^🖼️ /, '') : (im ? '' : '(no text)');
          return '<div class="pv-msg '+(m.type==='reply'?'them':'us')+'">'+im+words+ch+'</div>';
        }).join('')
      : '<div class="text-muted">This flow sends nothing.</div>';
    const stop = document.getElementById('pv-stop');
    const label = {
      waiting_input:'⏸ Waits here for the customer to answer.',
      waiting_timer:'⏱ Waits here, then continues on a timer.',
      blocked:'⛔ Stops here — the next message could not be sent.',
      empty:'This flow has no steps yet.',
      stopped:'Ends here.', end:'✓ Reaches the end of the flow.'
    }[d.stopped] || '';
    stop.textContent = label;
    document.getElementById('pv-answer').disabled = (d.stopped !== 'waiting_input');
    thread.querySelectorAll('.pv-choice:not([disabled])').forEach(b => b.addEventListener('click', () => sendPreviewAnswer(b.dataset.v)));
    thread.scrollTop = thread.scrollHeight;
  }catch(e){ thread.innerHTML = '<div class="alert error">Preview failed.</div>'; }
}

const TYPE_LABEL = {start:'Trigger',text:'Send text',image:'Send image',template:'Template',buttons:'Buttons',question:'Ask',ai_chat:'AI conversation',ai_branch:'AI branch',ai_score:'AI score',score:'Add points',wait:'Wait',tag:'Tag',list_add:'Add to list',notify:'Notify',collect:'Collect',sheet_export:'Write to Sheet',
  condition:'If / then',split:'Split test',jump:'Go to automation',wait_until:'Wait until',set_field:'Remember',http:'Web service',list_msg:'Menu list',
  comment_reply:'Reply to comment',comment_dm:'Private reply',export:'Export data',sms:'Send SMS'};
const CH_NAME = {whatsapp:'WhatsApp', messenger:'Messenger', instagram:'Instagram'};
/* What kind of step it is — its colour and mark on the canvas. */
const NODE_CAT = t => t==='start' ? 'start'
  : ['text','image','template','buttons','list_msg','question','comment_reply','comment_dm'].includes(t) ? 'send'
  : t==='sms' ? 'sms'
  : ['ai_chat','ai_branch','ai_score'].includes(t) ? 'ai'
  : ['condition','split','wait','wait_until','jump'].includes(t) ? 'logic' : 'action';
const NODE_ICON = {
  start:'<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  send:'<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  sms:'<rect x="3" y="5" width="18" height="13" rx="2"/><path d="M3 7l9 6 9-6"/>',
  ai:'<path d="M12 3l1.8 4.6L18 9.4l-4.2 1.8L12 16l-1.8-4.8L6 9.4l4.2-1.8z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  logic:'<path d="M6 3v6a3 3 0 0 0 3 3h6a3 3 0 0 1 3 3v6"/><path d="M15 18l3 3 3-3"/>',
  action:'<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>'};
const nodeIcon = c => `<svg class="nico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NODE_ICON[c]||''}</svg>`;

let nodes = {};        // id -> {id,type,x,y,config,outputs}
let start = {id:'start', type:'start', x:INIT_START.x, y:INIT_START.y, outputs:{next:INIT_START.next||null}};
let seq = 1;
const canvas = document.getElementById('canvas');
const edges = document.getElementById('edges');
let current = null;    // node being configured

function nid(){ return 't'+(seq++); }

/* ── summaries ── */
function summary(n){
  const c=n.config||{};
  switch(n.type){
    case 'start': { const ts=document.getElementById('trigger_type'); return '<span class="muted">When: '+esc(ts && ts.selectedIndex>=0 ? ts.options[ts.selectedIndex].text : 'Keyword reply')+'</span>'; }
    case 'text': return esc(c.body)||'<span class="muted">(empty message)</span>';
    case 'image': return '🖼 '+(esc(c.caption)||esc(c.link)||'<span class="muted">image</span>');
    case 'template': {
      const t=TEMPLATES.find(x=>x.id==c.template_id);
      if(!t) return '<span class="muted">choose template</span>';
      const sp=TPL_SPECS[c.template_id], fmt=(sp&&sp.header&&sp.header.format||'').toUpperCase();
      // Flag the exact thing that used to make these sends fail silently.
      const needMedia=['IMAGE','VIDEO','DOCUMENT'].includes(fmt) && !(c.header_media||'').trim();
      return esc(t.label)+(needMedia?'<div class="muted" style="margin-top:4px;color:#c0392b">⚠ '+fmt.toLowerCase()+' header missing</div>':'');
    }
    case 'buttons': return (c.image?'🖼 ':'')+(esc(c.body)||'<span class="muted">(no message)</span>');   // the buttons show as the step's exits
    case 'question': return '❓ '+(esc(c.body)||'<span class="muted">question</span>')+(c.save_as?' <span class="muted">→ '+esc(c.save_as)+'</span>':'');
    case 'ai_chat': {
      const kb=(c.knowledge||'').trim();
      const g=(c.goals||[]).filter(x=>(x||'').trim());
      return '💬 AI conversation'+(kb?'':'<div class="muted" style="margin-top:4px;color:#c0392b">⚠ add a knowledge base</div>')
        +(g.length?'<div class="muted" style="margin-top:4px">'+g.map(x=>'▸ '+esc(x)).join('<br>')+'</div>':'')
        +'<div class="muted" style="margin-top:4px">max '+(c.max_turns||8)+' replies</div>';
    }
    case 'ai_branch': return '🤖 AI branch<div class="muted" style="margin-top:4px">'+((c.branches||[]).map(b=>'▸ '+esc(b.label||'?')+(b.points?' +'+b.points:'')).join('<br>'))+'<br>▸ (else)</div>';
    case 'ai_score': return '🎯 AI score: '+(esc(c.criterion).slice(0,40)||'<span class="muted">criterion</span>')+' <span class="muted">(max '+(c.max_points||10)+')</span>';
    case 'score': return '➕ '+(c.points||0)+' points';
    case 'wait': { let s=c.seconds||0; let t=s%86400===0?(s/86400+'d'):s%3600===0?(s/3600+'h'):Math.round(s/60)+'m'; return '⏱ wait '+t; }
    case 'tag': return '🏷 tag: '+esc(c.tag);
    case 'list_add': { const l=LISTS.find(x=>x.id==c.list_id); return '📋 add to '+(l?esc(l.name):'list'); }
    case 'condition': {
      const ops = {eq:'is',ne:'is not',contains:'contains',empty:'is empty',not_empty:'is filled',
                   gt:'>',lt:'<',gte:'≥',lte:'≤',has:'has tag',not_has:"doesn't have tag"};
      if(!c.field) return '<span class="muted">choose what to check</span>';
      const needsVal = !['empty','not_empty'].includes(c.op);
      return '🔀 if <b>'+esc(c.field)+'</b> '+(ops[c.op]||c.op)+(needsVal?' <b>'+esc(c.value||'…')+'</b>':'');
    }
    case 'split': { const p=c.paths||[]; return '🎲 '+p.map(x=>esc(x.label||'?')+' '+(x.weight||1)).join(' / '); }
    case 'jump': { const f=(FLOWS||[]).find(x=>Number(x.id)===Number(c.flow_id));
                   return f ? '➡️ '+esc(f.name) : '<span class="muted">choose an automation</span>'; }
    case 'wait_until': { const d=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
                         return '⏰ '+esc(c.time||'09:00')+(c.weekday===''||c.weekday==null?' daily':' on '+d[Number(c.weekday)]); }
    case 'set_field': return c.field ? '💾 '+esc(c.field)+' = '+esc(c.value||'') : '<span class="muted">name the value</span>';
    case 'http': return c.url ? '🌐 '+esc(c.method||'GET')+' '+esc(String(c.url).slice(0,40)) : '<span class="muted">add the address</span>';
    case 'list_msg': { const o=c.options||[];
      return (esc(c.body||'') || '<span class="muted">write the message</span>') +
             (o.length ? '<div class="muted" style="margin-top:4px">'+o.length+' option'+(o.length>1?'s':'')+'</div>' : ''); }
    case 'notify': return '🔔 notify me';
    case 'collect': return '📥 sheet: '+esc(c.sheet_name||'Leads');
    case 'sms': return '📱 '+(esc(c.body)||'<span class="muted">write the SMS</span>');
    case 'comment_reply': return '💬 '+(esc(c.body)||'<span class="muted">write the public reply</span>');
    case 'comment_dm': return '✉️ '+(esc(c.body)||'<span class="muted">write the private message</span>')+(c.wait_reply?'<div class="muted" style="margin-top:4px">waits for their answer</div>':'');
    case 'export': { const to=[c.to_sheet&&'Sheet',c.to_crm&&'CRM',c.webhook_url&&'webhook',c.emails&&'email'].filter(Boolean);
      return '📤 '+(to.length?to.join(' · '):'<span class="muted">choose where it goes</span>')+'<div class="muted" style="margin-top:4px">'+(c.fields||[]).length+' fields</div>'; }
    case 'sheet_export': return '📊 '+(c.sheet_id?esc(c.sheet_name||'sheet')+(c.sheet_tab?' → '+esc(c.sheet_tab):''):'<span class="muted">choose a sheet</span>')
      +(c.who==='all'?'<div class="muted" style="margin-top:4px">everyone</div>':c.who==='button'?'<div class="muted" style="margin-top:4px">tapped: '+esc((c.buttons||[]).join(', ')||'—')+'</div>':'')
      +(c.auto===false?'<div class="muted" style="margin-top:4px">⏸ by hand only</div>':'');
  }
  return '';
}
/* Same order as wa_template_quick_replies() in PHP: the message's buttons, then each card's. */
function tplQuickReplies(sp){
  if(!sp) return [];
  const isQR=b=>String(b.type||'').toUpperCase()==='QUICK_REPLY' && String(b.text||'').trim()!=='';
  const out=(sp.buttons||[]).filter(isQR).map(b=>({title:b.text,card:0}));
  (sp.cards||[]).forEach(cd=>(cd.buttons||[]).filter(isQR).forEach(b=>out.push({title:b.text,card:(parseInt(cd.index)||0)+1})));
  return out;
}
function outPorts(n){
  if(n.type==='start') return [{key:'next',label:''}];
  if(n.type==='buttons') return (n.config.buttons||[]).map((b,i)=>({key:'b'+i,label:b.title||('Button '+(i+1))})).concat(n.config.send_on?[{key:'unreachable',label:'Not reachable'}]:[]);
  if(n.type==='ai_branch'){ const a=(n.config.branches||[]).map((b,i)=>({key:'r'+i,label:b.label||('Branch '+(i+1))})); a.push({key:'fallback',label:'(else)'}); return a; }
  if(n.type==='condition') return [{key:'yes',label:'Yes'},{key:'no',label:'No'}];
  if(n.type==='split') return (n.config.paths||[]).map((p,i)=>({key:'p'+i,label:(p.label||String.fromCharCode(65+i))+' ('+(p.weight||1)+')'}));
  if(n.type==='http') return [{key:'next',label:'OK'},{key:'fail',label:'Failed'}];
  if(n.type==='sms') return [{key:'next',label:''},{key:'unreachable',label:'Not reachable'}];
  if(n.type==='template'){
    // Each quick reply (carousel cards' too) gets its own exit; "Other reply" for anything else.
    const sp=TPL_SPECS[n.config.template_id]; const q=tplQuickReplies(sp);
    if(q.length){
      const a=q.map((b,i)=>({key:'q'+i,label:(b.card?'Card '+b.card+' · ':'')+b.title}));
      a.push({key:'next',label:'Other reply'});
      if(n.config.send_on) a.push({key:'unreachable',label:'Not reachable'});
      return a;
    }
  }
  if(n.type==='jump') return [];   // a jump hands over and ends this flow
  // A step sending on a named channel: where to go when the person is not reachable there.
  if(SENDING_TYPES.includes(n.type) && n.config && n.config.send_on){
    const base = n.type==='buttons'||n.type==='ai_branch' ? [] : [{key:'next',label:''}];
    return base.concat([{key:'unreachable',label:'Not reachable'}]);
  }
  return [{key:'next',label:''}];
}

/* ── render ── */
function nodeEl(n){
  const el=document.createElement('div');
  const cat=NODE_CAT(n.type);
  el.className='node cat-'+cat+(n.type==='start'?' start':''); el.dataset.id=n.id;
  el.style.left=n.x+'px'; el.style.top=n.y+'px';
  const ports=outPorts(n);
  el.innerHTML =
    (n.type==='start'?'':`<span class="port port-in" data-node="${n.id}" data-port="in"></span>`) +
    `<div class="node-head" data-drag="1"><span class="nh-t">${nodeIcon(cat)}<span>${cat==='send'?'<small>'+esc(CH_NAME[(n.config&&n.config.send_on)||'']||'WhatsApp')+'</small>':''}${TYPE_LABEL[n.type]||n.type}</span></span>${n.type==='start'?'':'<span class="del" title="Delete">✕</span>'}</div>`+
    `<div class="node-body">${summary(n)}${SENDING_TYPES.includes(n.type)&&n.config&&n.config.send_on?`<div class="muted" style="margin-top:4px">on ${esc(CH_NAME[n.config.send_on]||n.config.send_on)}</div>`:''}</div>`+
    statsRow(n)+
    `<div class="node-ports">`+ports.map(p=>
        `<div class="prow"><span class="plabel">${esc(p.label)}</span>`+
        ((n.outputs||{})[p.key] ? '' :
          `<button type="button" class="addnext" title="Add the next step here" data-add="${n.id}|${p.key}">+</button>`)+
        `<span class="port port-out" data-node="${n.id}" data-port="${p.key}"></span></div>`).join('')+`</div>`;
  return el;
}
function render(){
  [...canvas.querySelectorAll('.node')].forEach(e=>e.remove());
  canvas.appendChild(nodeEl(start));
  Object.values(nodes).forEach(n=>canvas.appendChild(nodeEl(n)));
  // The panel stays open across a re-render, so its node must stay highlighted too.
  if(current){ const el=canvas.querySelector(`.node[data-id="${current.id}"]`); if(el) el.classList.add('sel'); }
  paintSel();
  renderOutline();
  redraw();
}

/* ── Multi-select, copy and paste ─────────────────────────────────────────────────
   Shift-click gathers steps; a copied group keeps the wires between its own members, so
   duplicating a three-step sequence gives you a working three-step sequence, not three
   loose steps. */
let SEL = new Set(), CLIP = [];

function paintSel(){
  canvas.querySelectorAll('.node').forEach(el => el.classList.toggle('multi', SEL.size > 1 && SEL.has(el.dataset.id)));
  const n = document.getElementById('sel-count');
  if(n) n.textContent = SEL.size > 1 ? SEL.size + ' selected' : '';
}
function selToggle(id){ SEL.has(id) ? SEL.delete(id) : SEL.add(id); paintSel(); }
function selClear(){ if(SEL.size){ SEL.clear(); paintSel(); } }

function copySel(){
  const ids = [...SEL].filter(id => nodes[id]);
  if(!ids.length) return;
  CLIP = ids.map(id => JSON.parse(JSON.stringify(nodes[id])));
}
function pasteClip(){
  if(!CLIP.length) return;
  mark();
  const map = {};
  CLIP.forEach(n => map[n.id] = nid());
  const fresh = [];
  CLIP.forEach(src => {
    const c = JSON.parse(JSON.stringify(src));
    c.id = map[src.id];
    c.x = (c.x || 0) + 40; c.y = (c.y || 0) + 40;
    c.stats = null;                                  // the copy has its own history to make
    // Wires that pointed inside the copied group follow the copy; the rest are dropped,
    // because a pasted step joining the original flow at a random point is never wanted.
    Object.keys(c.outputs || {}).forEach(k => { c.outputs[k] = map[c.outputs[k]] || null; });
    nodes[c.id] = c; fresh.push(c.id);
  });
  SEL = new Set(fresh);
  render(); scheduleSave();
}
function deleteSel(){
  const ids = [...SEL].filter(id => nodes[id]);
  if(!ids.length) return;
  mark();
  ids.forEach(id => { delete nodes[id]; if(current && current.id === id) closeCfg(); });
  [start, ...Object.values(nodes)].forEach(n =>
    Object.keys(n.outputs || {}).forEach(k => { if(ids.includes(n.outputs[k])) n.outputs[k] = null; }));
  SEL.clear();
  render(); scheduleSave();
}

/* ── The ordered outline ──────────────────────────────────────────────────────────
   The canvas needs a mouse and a big screen. This is the same flow as a list: every step
   in the order a contact meets it, editable and reorderable with taps alone. On a phone it
   is the editing surface and the canvas is only there to look at. */

function isPhone(){ return window.matchMedia('(max-width: 760px)').matches; }

/** Walks the graph in the order a contact travels it. Branches nest under their node. */
function outlineRows(){
  const rows = [], seen = {};
  const walk = (id, depth) => {
    if(!id || !nodes[id]) return;
    if(seen[id]){ rows.push({loop: id, depth}); return; }   // a jump back — shown, not re-walked
    seen[id] = true;
    rows.push({id, depth});
    const n = nodes[id], ports = outPorts(n), single = ports.length === 1;
    ports.forEach(p => {
      const target = (n.outputs || {})[p.key] || null;
      const d = single ? depth : depth + 1;
      if(!single) rows.push({branch: p.label || p.key, depth: d, from: id, port: p.key});
      if(target) walk(target, d);
      else if(!single) rows.push({gap: true, depth: d + 1, from: id, port: p.key});
    });
    if(single && !((n.outputs || {})[ports[0] ? ports[0].key : 'next'])) {
      rows.push({gap: true, depth, from: id, port: ports[0] ? ports[0].key : 'next'});
    }
  };
  walk((start.outputs || {}).next, 0);
  if(!rows.length) rows.push({gap: true, depth: 0, from: 'start', port: 'next'});
  // Steps nothing leads to would otherwise be invisible here — and invisible is how they
  // stay broken. They get their own section instead.
  const loose = Object.keys(nodes).filter(k => !seen[k]);
  if(loose.length){
    rows.push({head: 'Not connected to anything'});
    loose.forEach(id => { if(!seen[id]) walk(id, 0); });
  }
  return rows;
}

/** A step can only swap places when both it and the next step have exactly one exit. */
function outlineSwappable(id){
  const n = nodes[id]; if(!n) return null;
  const po = outPorts(n); if(po.length !== 1) return null;
  const m = nodes[(n.outputs || {})[po[0].key]]; if(!m) return null;
  const mo = outPorts(m); if(mo.length !== 1) return null;
  return {n, m, nk: po[0].key, mk: mo[0].key};
}
function outlineParent(id){
  for(const n of [start, ...Object.values(nodes)]){
    for(const k of Object.keys(n.outputs || {})) if(n.outputs[k] === id) return {n, k};
  }
  return null;
}
/** A → B → C becomes A → C → B. Reordering without a single drag. */
function moveDown(id){
  const sw = outlineSwappable(id), p = outlineParent(id);
  if(!sw || !p) return;
  mark();
  const after = (sw.m.outputs || {})[sw.mk] || null;
  p.n.outputs[p.k]        = sw.m.id;
  sw.m.outputs[sw.mk]     = sw.n.id;
  sw.n.outputs[sw.nk]     = after;
  // The canvas should agree with the list, so the two trade places there too.
  const x = sw.n.x, y = sw.n.y; sw.n.x = sw.m.x; sw.n.y = sw.m.y; sw.m.x = x; sw.m.y = y;
  render(); scheduleSave();
}
function moveUp(id){
  const p = outlineParent(id);
  if(p && p.n.id !== 'start') moveDown(p.n.id);
}
function outlineDelete(id){
  if(!nodes[id]) return;
  mark();
  // Close the gap rather than leaving a hole: whatever followed takes this step's place.
  const p = outlineParent(id), po = outPorts(nodes[id]);
  const after = po.length === 1 ? ((nodes[id].outputs || {})[po[0].key] || null) : null;
  const selfLoop = !!p && p.n.id === id;
  delete nodes[id];
  [start, ...Object.values(nodes)].forEach(n =>
    Object.keys(n.outputs || {}).forEach(k => { if(n.outputs[k] === id) n.outputs[k] = null; }));
  if(p && after && !selfLoop) p.n.outputs[p.k] = after;
  if(current && current.id === id) closeCfg();
  render(); scheduleSave();
}

/** What the step picker is currently set to, in words. */
function addLabel(){
  const sel = document.getElementById('add-type');
  const opt = sel && sel.selectedOptions[0];
  return opt ? opt.textContent : 'Send text';
}
function renderOutline(){
  const box = document.getElementById('outline-list');
  if(!box) return;
  let num = 0;
  box.innerHTML = outlineRows().map(r => {
    const pad = `style="--d:${r.depth || 0}"`;
    if(r.head)   return `<div class="ol-head">${esc(r.head)}</div>`;
    if(r.branch) return `<div class="ol-branch" ${pad}>${esc(r.branch)}</div>`;
    if(r.loop){
      const n = nodes[r.loop];
      return `<div class="ol-loop" ${pad}>↺ back to ${esc(TYPE_LABEL[n.type] || n.type)}</div>`;
    }
    if(r.gap) return `<div class="ol-gap" ${pad}>`+
      `<button type="button" class="ol-add" data-add="${r.from}|${r.port}">+ Add a step here: ${esc(addLabel())}</button></div>`;
    const n = nodes[r.id];
    num++;
    const swap = outlineSwappable(r.id) ? '' : 'disabled';
    const up   = (outlineParent(r.id) || {n: start}).n.id === 'start' ? 'disabled' : '';
    return `<div class="ol-row${current && current.id === r.id ? ' on' : ''}" ${pad} data-id="${r.id}">`+
      `<button type="button" class="ol-main" data-open="${r.id}">`+
        `<span class="ol-num">${num}</span>`+
        `<span class="ol-txt"><span class="ol-type">${esc(TYPE_LABEL[n.type] || n.type)}</span>`+
        `<span class="ol-sum">${summary(n)}</span></span>`+
      `</button>`+
      `<span class="ol-acts">`+
        `<button type="button" data-up="${r.id}" title="Move up" ${up}>↑</button>`+
        `<button type="button" data-down="${r.id}" title="Move down" ${swap}>↓</button>`+
        `<button type="button" data-del="${r.id}" title="Delete step" class="ol-del">✕</button>`+
      `</span></div>`;
  }).join('');
}
document.addEventListener('click', e => {
  const b = e.target.closest('#outline-list button');
  if(!b) return;
  const d = b.dataset;
  if(d.open) openCfg(d.open);
  else if(d.up)   moveUp(d.up);
  else if(d.down) moveDown(d.down);
  else if(d.del)  outlineDelete(d.del);
  else if(d.add){ const [id, port] = d.add.split('|'); addAfter(id, port); }
});
document.addEventListener('change', e => { if(e.target && e.target.id === 'add-type') renderOutline(); });

/** List view on demand — and always on a phone, where dragging wires is not realistic. */
function toggleOutline(){
  const on = document.body.classList.toggle('outline-only');
  const b = document.getElementById('btn-outline');
  if(b) b.textContent = on ? 'Canvas view' : 'List view';
  renderOutline();
}

/* ── zoom ──
   The canvas is CSS-scaled, so every getBoundingClientRect() value comes back already
   multiplied by the zoom while the SVG edge layer still draws in unscaled units. Every
   screen→canvas conversion must therefore divide by Z, or nodes jump away from the cursor
   and edges detach from their ports. toCanvas() is the single place that does it. */
let Z = 1;
const wrap = document.getElementById('cwrap');
function setZoom(z, anchor){
  const nz = Math.min(1.5, Math.max(0.3, Math.round(z*100)/100));
  if(nz===Z) return;
  // Keep the anchor point (cursor, or viewport centre) visually fixed while scaling.
  const a = anchor || {x:wrap.clientWidth/2, y:wrap.clientHeight/2};
  const cx = (wrap.scrollLeft + a.x) / Z, cy = (wrap.scrollTop + a.y) / Z;
  Z = nz;
  canvas.style.setProperty('--z', Z);
  wrap.scrollLeft = cx*Z - a.x;
  wrap.scrollTop  = cy*Z - a.y;
  document.getElementById('zlevel').textContent = Math.round(Z*100)+'%';
  redraw();
}
// The buttons zoom around the top-left corner of the view, so zooming out and back in lands
// exactly where it started (the centre cannot: the board stops scrolling at its edge).
function zoomBy(d){ setZoom(Z+d, {x:0, y:0}); }
function zoomFit(){
  const all=[start,...Object.values(nodes)];
  if(!all.length) return setZoom(1);
  let maxX=0,maxY=0;
  all.forEach(n=>{ maxX=Math.max(maxX,n.x+240); maxY=Math.max(maxY,n.y+200); });
  const z=Math.min(1, (wrap.clientWidth-24)/maxX, (wrap.clientHeight-24)/maxY);
  setZoom(Math.max(0.4, z));
  wrap.scrollLeft=0; wrap.scrollTop=0;
}
/** Screen coords → unscaled canvas coords. */
/* Nodes land on a 20px grid so a flow looks deliberate without anyone aligning anything.
   Hold Alt while dragging for free placement. */
const GRID = 20;
function gsnap(v, free){ return free ? Math.max(0, Math.round(v)) : Math.max(0, Math.round(v / GRID) * GRID); }
function toCanvas(clientX, clientY){
  const cr=canvas.getBoundingClientRect();
  return {x:(clientX-cr.left)/Z, y:(clientY-cr.top)/Z};
}

function portCenter(nid,port,kind){
  const sel = kind==='in' ? `.port-in[data-node="${nid}"]` : `.port-out[data-node="${nid}"][data-port="${port}"]`;
  const el=canvas.querySelector(sel); if(!el) return null;
  const cr=canvas.getBoundingClientRect(), r=el.getBoundingClientRect();
  // Divide by Z: both rects are scaled, but the SVG draws unscaled.
  return {x:(r.left-cr.left+r.width/2)/Z, y:(r.top-cr.top+r.height/2)/Z};
}
function pathD(a,b){ const dx=Math.max(40,Math.abs(b.x-a.x)/2); return `M${a.x},${a.y} C${a.x+dx},${a.y} ${b.x-dx},${b.y} ${b.x},${b.y}`; }
function redraw(tmp){
  let h='';
  const all=[start,...Object.values(nodes)];
  all.forEach(n=>{ Object.entries(n.outputs||{}).forEach(([port,tgt])=>{
    if(!tgt || (tgt!=='start' && !nodes[tgt])) return;
    const a=portCenter(n.id,port,'out'), b=portCenter(tgt,null,'in'); if(!a||!b) return;
    const d=pathD(a,b);
    // Each edge is identifiable (data-node/data-port) and gets a fat transparent
    // hit path so it can be right-clicked.
    h+=`<path class="edge" data-node="${n.id}" data-port="${port}" d="${d}"/>`
      +`<path class="hit" data-node="${n.id}" data-port="${port}" d="${d}"/>`;
  }); });
  if(tmp) h+=`<path class="temp" d="${pathD(tmp.a,tmp.b)}"/>`;
  edges.innerHTML=h;
}
/* ── right-click a connection → delete it ── */
function edgeLabel(nodeId, port){
  const n = nodeId==='start'?start:nodes[nodeId];
  if(!n) return 'connection';
  const from = TYPE_LABEL[n.type]||n.type;
  const p = outPorts(n).find(p=>p.key===port);
  return from + (p && p.label ? ' › '+p.label : '');
}
function closeEdgeMenu(){ const m=document.getElementById('edge-menu'); if(m) m.remove(); }
function openEdgeMenu(x,y,nodeId,port){
  closeEdgeMenu();
  const m=document.createElement('div');
  m.className='edge-menu'; m.id='edge-menu';
  m.style.left=Math.min(x,window.innerWidth-190)+'px';
  m.style.top=Math.min(y,window.innerHeight-90)+'px';
  m.innerHTML=`<div style="padding:6px 10px;font-size:11px;color:var(--muted);border-bottom:1px solid var(--line,#e5e2dc);margin-bottom:4px">${esc(edgeLabel(nodeId,port))}</div>`
    +`<button type="button" class="danger" id="em-del">✕ Delete connection</button>`;
  document.body.appendChild(m);
  document.getElementById('em-del').onclick=()=>{
    const src = nodeId==='start'?start:nodes[nodeId];
    // Undoable and saved like every other change; render() brings the "+" back on the freed port.
    if(src && src.outputs && src.outputs[port]){ mark(); src.outputs[port]=null; render(); scheduleSave(); }
    closeEdgeMenu();
  };
}
// A plain click on a connection opens the same menu — not everyone thinks of right-clicking.
edges.addEventListener('click', e=>{
  const p=e.target.closest('path.hit'); if(!p) return;
  e.stopPropagation();
  openEdgeMenu(e.clientX, e.clientY, p.dataset.node, p.dataset.port);
});
edges.addEventListener('contextmenu', e=>{
  const p=e.target.closest('path.hit'); if(!p) return;   // only over an edge
  e.preventDefault();
  openEdgeMenu(e.clientX, e.clientY, p.dataset.node, p.dataset.port);
});
/* Hovering a connection shows a 🗑 at its middle: one click deletes it (undoable). */
const edgeDel = document.createElement('button');
edgeDel.type = 'button'; edgeDel.className = 'edge-del'; edgeDel.hidden = true; edgeDel.title = 'Delete this connection';
edgeDel.setAttribute('aria-label', 'Delete this connection');
edgeDel.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';
canvas.appendChild(edgeDel);
let edgeDelT = null, edgeDelFor = null;
const edgeHot = (node, port, on) => { const v = edges.querySelector(`path.edge[data-node="${node}"][data-port="${port}"]`); if(v) v.classList.toggle('hot', on); };
function edgeDelHide(){ edgeDelT = setTimeout(() => { edgeDel.hidden = true; if(edgeDelFor) edgeHot(edgeDelFor[0], edgeDelFor[1], false); edgeDelFor = null; }, 250); }
edges.addEventListener('mouseover', e=>{
  const p=e.target.closest('path.hit'); if(!p) return;
  clearTimeout(edgeDelT);
  if(edgeDelFor) edgeHot(edgeDelFor[0], edgeDelFor[1], false);
  edgeDelFor = [p.dataset.node, p.dataset.port]; edgeHot(p.dataset.node, p.dataset.port, true);
  const len = p.getTotalLength(), mid = p.getPointAtLength(len / 2);
  edgeDel.style.left = mid.x + 'px'; edgeDel.style.top = mid.y + 'px'; edgeDel.hidden = false;
});
edges.addEventListener('mouseout', e=>{ if(e.target.closest('path.hit')) edgeDelHide(); });
edgeDel.addEventListener('mouseenter', () => clearTimeout(edgeDelT));
edgeDel.addEventListener('mouseleave', edgeDelHide);
edgeDel.addEventListener('pointerdown', e => e.stopPropagation());   // not the start of a drag or a box
edgeDel.addEventListener('click', e => {
  e.stopPropagation();
  if(!edgeDelFor) return;
  const [node, port] = edgeDelFor, src = node === 'start' ? start : nodes[node];
  if(src && src.outputs && src.outputs[port]){ mark(); src.outputs[port] = null; render(); scheduleSave(); }
  edgeDel.hidden = true; edgeDelFor = null;
});
document.addEventListener('pointerdown', e=>{ if(!e.target.closest('.edge-menu')) closeEdgeMenu(); });
/* Touch has no right-click: long-press an edge opens the same menu. */
(function(){
  var lp=null;
  edges.addEventListener('pointerdown', e=>{
    if(e.pointerType==='mouse') return;
    const p=e.target.closest('path.hit'); if(!p) return;
    lp=setTimeout(()=>{ openEdgeMenu(e.clientX,e.clientY,p.dataset.node,p.dataset.port); lp=null; }, 500);
  });
  const cancel=()=>{ if(lp){ clearTimeout(lp); lp=null; } };
  edges.addEventListener('pointerup',cancel);
  edges.addEventListener('pointermove',cancel);
  edges.addEventListener('pointercancel',cancel);
})();
document.addEventListener('keydown', e=>{ if(e.key==='Escape') closeEdgeMenu(); });

/* ── add / delete ── */
function defaultConfig(type){
  return {text:{body:''},image:{link:'',caption:''},template:{template_id:0,header_media:'',header_vars:{},header_loc:{},vars:{},buttons:{}},buttons:{body:'',buttons:[{title:'Yes',points:0},{title:'No',points:0}]},question:{body:'',save_as:''},ai_chat:{knowledge:'',intro:'',persona:'',instructions:'',goals:[],captures:[],max_turns:8},ai_branch:{prompt:'',branches:[{label:'Interested',description:'',points:0}]},ai_score:{criterion:'',max_points:10},score:{points:0},wait:{seconds:3600},tag:{tag:''},list_add:{list_id:0},notify:{message:''},collect:{sheet_name:'Leads',fields:['phone','name','last_reply','score','tags']},sheet_export:{sheet_id:'',sheet_name:'',sheet_tab:'',fields:['date','phone','name','last_reply','score','grade']},
    condition:{field:'',op:'eq',value:''},
    set_field:{field:'',value:'',persist:false},
    // Two paths from the start, or the node has no outputs to wire anything to.
    split:{paths:[{label:'A',weight:1},{label:'B',weight:1}]},
    jump:{flow_id:0},
    wait_until:{time:'09:00',weekday:''},
    http:{method:'GET',url:'',body:'',save_as:'',pick:''},
    list_msg:{body:'',button:'Choose',header:'',options:[{title:'',description:''}]},
    comment_reply:{body:''}, comment_dm:{body:'',wait_reply:true,save_as:''}, sms:{body:'',sender:''},
    export:{fields:['date','name','phone','channel','last_reply','all_answers'],to_sheet:false,sheet_id:'',sheet_name:'',sheet_tab:'',to_crm:true,webhook_url:'',emails:'',secret:''}}[type]||{};
}
function addNode(type,data){
  // "Picture + text + buttons" is a Buttons step with its picture field filled in.
  if(type==='buttons_pic'){ type='buttons'; data=data||{config:Object.assign(defaultConfig('buttons'),{image:'',_pic:1}),outputs:{}}; }
  mark();
  const w=document.getElementById('cwrap');
  // Drop it into the visible area — scroll offsets are in scaled px, so divide by Z.
  // …and never on top of another step (or half over one): go down the column, then start the
  // next column, until there is a clear space the size of a step.
  const x0=gsnap((w.scrollLeft+120)/Z), y0=gsnap((w.scrollTop+40)/Z), rows=Math.max(2, Math.floor((w.clientHeight/Z-80)/160));
  const taken=(x,y)=>[start,...Object.values(nodes)].some(o=>Math.abs((o.x||0)-x)<240 && Math.abs((o.y||0)-y)<150);
  let px=x0, py=y0;
  for(let i=0;i<200 && taken(px,py);i++){ const col=Math.floor((i+1)/rows), row=(i+1)%rows; px=x0+col*260; py=y0+row*160; }
  const n={id:nid(),type,x:px,y:py,config:data?JSON.parse(JSON.stringify(data.config||defaultConfig(type))):defaultConfig(type),outputs:data?(data.outputs||{}):{}};
  nodes[n.id]=n; render(); openCfg(n.id); scheduleSave();
}
function deleteCurrent(){ if(!current) return; mark(); const id=current.id; delete nodes[id];
  [start,...Object.values(nodes)].forEach(n=>Object.keys(n.outputs||{}).forEach(k=>{ if(n.outputs[k]===id) n.outputs[k]=null; }));
  closeCfg(); render(); scheduleSave();
}

/* ── config panel ── */
function openCfg(id){ current = id==='start'?start:nodes[id]; if(!current) return;
  document.querySelectorAll('.node').forEach(e=>e.classList.toggle('sel',e.dataset.id===id));
  document.getElementById('cfg-title').textContent=TYPE_LABEL[current.type]||current.type;
  document.getElementById('cfg-body').innerHTML=current.type==='start'?'<p class="text-muted" style="font-size:13px">This is the entry point. Connect its port to the first step. Trigger settings are at the top of the page.</p>':cfgForm(current)+sendOnForm(current);
  document.querySelector('#cfg [onclick="deleteCurrent()"]').parentElement.style.display=current.type==='start'?'none':'';
  document.getElementById('cfg').classList.add('open');
  const tb = document.getElementById('cfg-tab'); if(tb) tb.hidden = true;
  bindCfg();
  renderOutline();   // keep the list's highlight in step with the drawer
}
/* The panel closes with ✕, Escape or a click anywhere outside it; minimize keeps the step open in a tab at the side. */
function minCfg(on){
  const p = document.getElementById('cfg'), t = document.getElementById('cfg-tab');
  if(on){ p.classList.remove('open'); t.hidden = false; document.getElementById('cfg-tab-t').textContent = document.getElementById('cfg-title').textContent; }
  else { t.hidden = true; if(current) p.classList.add('open'); }
}
document.addEventListener('keydown', e => {
  if(e.key === 'Escape' && document.getElementById('cfg').classList.contains('open') && !document.querySelector('.modal-back.open')){ e.stopImmediatePropagation(); closeCfg(); }
}, true);
document.addEventListener('mousedown', e => {
  const p = document.getElementById('cfg');
  if(!p.classList.contains('open') || e.button !== 0) return;
  // Inside the panel, on a step (that opens it), in a pop-up or a menu: stay open.
  if(e.target.closest('#cfg, .node, .modal-back, #cfg-tab, .edge-menu, .edge-del, .addnext, .mlc-tip, .toast')) return;
  closeCfg();
});
function closeCfg(){ const tb = document.getElementById('cfg-tab'); if(tb) tb.hidden = true; document.getElementById('cfg').classList.remove('open'); document.querySelectorAll('.node.sel').forEach(e=>e.classList.remove('sel')); current=null; renderOutline(); }
function cfgForm(n){ const c=n.config;
  switch(n.type){
    case 'text': return `<label><span class="lbl">Message</span><textarea data-k="body" rows="3">${esc(c.body)}</textarea></label><div class="hint">Use {{name}}, {{phone}} or a saved field.</div>`;
    case 'image': return `<label><span class="lbl">Image</span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <input data-k="link" id="img-url" value="${esc(c.link)}" placeholder="https://… or Upload" style="flex:1;min-width:150px">
          <input type="file" id="img-file" style="display:none" accept=".jpg,.jpeg,.png,.webp" onchange="uploadNodeImage(this)">
          <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('img-file').click()">Upload</button>
        </div><div class="hint" id="img-status"></div></label>
      <label><span class="lbl">Caption</span><input data-k="caption" value="${esc(c.caption)}"></label>`;
    case 'sms': return `<label><span class="lbl">SMS text</span><textarea data-k="body" rows="4" maxlength="1530" placeholder="Hi {{name}}, your visit is confirmed for…">${esc(c.body)}</textarea></label>
        ${SMS_SENDERS.length>1?`<label><span class="lbl">Sender</span><select data-k="sender">${SMS_SENDERS.map(x=>`<option ${c.sender===x?'selected':''}>${esc(x)}</option>`).join('')}</select></label>`:''}
        <div class="hint">Goes to their phone number by SMS (credits per part). <b>Not reachable</b> when they have no number or asked not to get SMS. Answers and fields: {{name}}, {{first_name}}, your saved answers.</div>`;
    case 'comment_reply': return `<label><span class="lbl">Public reply, under their comment</span><textarea data-k="body" rows="3" placeholder="Thanks {{name}}! We sent you the details in a message 📩">${esc(c.body)}</textarea></label>
        <div class="hint">For automations started by a Facebook or Instagram comment. Everyone can see it.</div>`;
    case 'comment_dm': return `<label><span class="lbl">Private message to the person who commented</span><textarea data-k="body" rows="3" placeholder="Hi {{name}}, here are the prices you asked about…">${esc(c.body)}</textarea></label>
        <label style="display:flex;gap:8px;align-items:center;font-weight:normal"><input type="checkbox" data-k="wait_reply" ${c.wait_reply?'checked':''} style="width:auto"> Wait for their answer, then continue</label>
        <label><span class="lbl">Save their answer as</span><input data-k="save_as" value="${esc(c.save_as)}" placeholder="dm_reply"></label>
        <div class="hint">Meta allows one private reply per comment, within 7 days. Once they answer, the normal conversation opens and the next steps can send freely for 24 hours.</div>`;
    case 'export': { const f=c.fields||[];
      const known=[...Object.entries(EXPORT_FIELDS), ...(KNOWN_FIELDS||[]).filter(k=>!['name','phone','score','tag'].includes(k)).map(k=>['f:'+k,'Answer: '+k])];
      return `<div class="lbl">What to send</div>`
        + known.map(([k,l])=>`<label style="display:flex;gap:6px;font-weight:normal;align-items:center"><input type="checkbox" class="exf" value="${esc(k)}" ${f.includes(k)?'checked':''} style="width:auto">${esc(l)}</label>`).join('')
        + `<div class="lbl mt10">Where to send it</div>
        <label style="display:flex;gap:6px;font-weight:normal;align-items:center"><input type="checkbox" data-k="to_crm" ${c.to_crm?'checked':''} style="width:auto"> The CRM lead — creates it if needed; answers named like a lead field (email, budget, your own fields) fill it; everything goes in a note</label>
        <label style="display:flex;gap:6px;font-weight:normal;align-items:center"><input type="checkbox" data-k="to_sheet" ${c.to_sheet?'checked':''} style="width:auto"> A Google Sheet</label>
        <div style="${c.to_sheet?'':'display:none'}"><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <input id="sx-name" value="${esc(c.sheet_name||'')}" placeholder="No sheet chosen" readonly style="flex:1;min-width:140px">
            <button type="button" class="btn btn-ghost btn-sm" onclick="pickSheet()">Choose…</button></div>
          <div class="hint" id="sx-status"></div>
          <label><span class="lbl">Tab</span><select id="sx-tab" data-k="sheet_tab"><option value="${esc(c.sheet_tab||'')}">${esc(c.sheet_tab||'— choose a sheet first —')}</option></select></label></div>
        <label><span class="lbl">Another system (webhook address)</span><input data-k="webhook_url" value="${esc(c.webhook_url)}" placeholder="https://…"></label>
        ${c.webhook_url?`<div class="hint">Signed: X-Revenect-Signature = sha256 HMAC of "timestamp.body" with the secret <code>${esc(c.secret||'(made when saved)')}</code>.</div>`:''}
        <label><span class="lbl">Email to</span><input data-k="emails" value="${esc(c.emails)}" placeholder="sales@company.com, manager@company.com"></label>
        <div class="hint">Every export is also kept on this automation's <a href="automation_data.php?id=<?= (int) $id ?>" target="_blank">Data</a> page, ready to download.</div>`; }
    case 'sheet_export': { const f=c.fields||[];
      return `<label><span class="lbl">Spreadsheet</span>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <input id="sx-name" value="${esc(c.sheet_name||'')}" placeholder="No sheet chosen" readonly style="flex:1;min-width:140px">
            <button type="button" class="btn btn-ghost btn-sm" onclick="pickSheet()">Choose…</button>
          </div><div class="hint" id="sx-status"></div></label>
        <label><span class="lbl">Tab</span><select id="sx-tab" data-k="sheet_tab"><option value="${esc(c.sheet_tab||'')}">${esc(c.sheet_tab||'— choose a sheet first —')}</option></select></label>
        <div class="lbl mt10">Columns to write</div>`
        + SX_COLS.concat(f.filter(k=>!SX_COLS.includes(k))).map(k=>`<label style="display:flex;gap:6px;font-weight:normal;align-items:center"><input type="checkbox" class="sxf" value="${esc(k)}" ${f.includes(k)?'checked':''} style="width:auto">${esc(k)}${SX_HINT[k]?' <span class="muted" style="font-size:11.5px">— '+SX_HINT[k]+'</span>':''}</label>`).join('')
        + `<div class="lbl mt10">Who to write</div>
           <label style="display:flex;gap:6px;font-weight:normal;align-items:center"><input type="radio" name="sx-who" value="reached" ${(c.who||'reached')==='reached'?'checked':''} style="width:auto">Everyone who reaches this step</label>
           <label style="display:flex;gap:6px;font-weight:normal;align-items:center"><input type="radio" name="sx-who" value="button" ${c.who==='button'?'checked':''} style="width:auto">Only people who tapped a button I choose</label>
           <div id="sx-btns" style="margin:2px 0 4px 22px" ${c.who==='button'?'':'hidden'}>${sxButtonChoices(c)}</div>
           <label style="display:flex;gap:6px;font-weight:normal;align-items:center"><input type="radio" name="sx-who" value="all" ${c.who==='all'?'checked':''} style="width:auto">Everyone this automation talks to</label>`
        + `<label style="margin-top:10px"><span class="lbl">Tag them when written <span class="muted">(optional)</span></span><input id="sx-tags" value="${esc(c.add_tags||'')}" placeholder="e.g. sent-to-sales, hot"><div class="hint" style="margin-top:2px">One or more tags, separated by commas — added to the contact once their row is in the sheet.</div></label>`
        + `<label style="display:flex;gap:6px;align-items:center;margin-top:10px;font-weight:600"><input type="checkbox" id="sx-auto" ${c.auto===false?'':'checked'} style="width:auto">Write automatically</label>
           <div class="hint" style="margin-top:0">On: each person is written when they reach this step, and the background check adds anyone missed. Off: nothing is written until you press “Write past conversations”.</div>`
        + `<label style="margin-top:6px"><span class="lbl">Also write a saved answer</span><div style="display:flex;gap:6px"><input id="sx-extra" placeholder="e.g. budget — a question's “Save answer as”" style="flex:1"><button type="button" class="btn btn-ghost btn-sm" onclick="sxAddField()">Add</button></div></label>`
        + `<div class="hint">Written in this order. The header row is created automatically if the tab is empty.</div>`
        + `<div id="sx-live" class="sx-live" data-step="${esc(String(current&&current.id||''))}"><span class="muted">Checking the last write…</span></div>`; }
    case 'template': return `<label><span class="lbl">Template</span><select id="tpl-sel" onchange="onTplChange(this.value)">${'<option value="0">— choose —</option>'+TEMPLATES.map(t=>`<option value="${t.id}" ${t.id==c.template_id?'selected':''}>${esc(t.label)}</option>`).join('')}</select></label><div id="tpl-fields"></div>`;
    case 'question': return `<label><span class="lbl">Question</span><textarea data-k="body" rows="2">${esc(c.body)}</textarea></label><label><span class="lbl">Save answer as</span><input data-k="save_as" value="${esc(c.save_as)}" placeholder="e.g. budget"></label><div class="muted" style="font-size:11.5px;margin-top:4px">The answer is kept on the contact under this name, shows in this automation's report and export, and can be used later as {{budget}}.</div>`;
    case 'ai_score': return `<label><span class="lbl">Scoring criterion</span><textarea data-k="criterion" rows="3">${esc(c.criterion)}</textarea></label><label><span class="lbl">Max points</span><input type="number" data-k="max_points" value="${c.max_points}"></label>`;
    case 'score': return `<label><span class="lbl">Points to add</span><input type="number" data-k="points" value="${c.points}"></label>`;
    case 'wait': { let s=c.seconds||3600,u='m',v=Math.round(s/60); if(s%86400===0){u='d';v=s/86400;}else if(s%3600===0){u='h';v=s/3600;} return `<div class="grid2"><label><span class="lbl">Wait</span><input type="number" id="wv" value="${v}" min="1"></label><label><span class="lbl">Unit</span><select id="wu"><option value="m" ${u==='m'?'selected':''}>Minutes</option><option value="h" ${u==='h'?'selected':''}>Hours</option><option value="d" ${u==='d'?'selected':''}>Days</option></select></label></div><div class="hint">After 24h only template steps can send.</div>`; }
    case 'tag': return `<label><span class="lbl">Tag</span><input data-k="tag" value="${esc(c.tag)}"></label>`;
    case 'list_add': return `<label><span class="lbl">Add to list</span><select data-k="list_id">${'<option value="0">— choose —</option>'+LISTS.map(l=>`<option value="${l.id}" ${l.id==c.list_id?'selected':''}>${esc(l.name)}</option>`).join('')}</select></label>`;
    case 'condition': {
      const ops = [['eq','is'],['ne','is not'],['contains','contains'],['not_empty','is filled in'],
                   ['empty','is empty'],['gt','is more than'],['lt','is less than'],
                   ['gte','is at least'],['lte','is at most'],['has','has tag'],['not_has',"doesn't have tag"]];
      const needsVal = !['empty','not_empty'].includes(c.op||'eq');
      return `<label><span class="lbl">Check</span>
          <input data-k="field" value="${esc(c.field)}" list="known-fields" placeholder="city">
          <datalist id="known-fields">${(KNOWN_FIELDS||[]).map(f=>`<option value="${esc(f)}">`).join('')}</datalist></label>
        <div class="hint">A value you saved earlier, a field on the contact, <b>score</b>, or <b>tag</b>.</div>
        <label><span class="lbl">Condition</span><select data-k="op">
          ${ops.map(([v,l])=>`<option value="${v}" ${(c.op||'eq')===v?'selected':''}>${l}</option>`).join('')}
        </select></label>
        <label id="cond-val" style="${needsVal?'':'display:none'}"><span class="lbl">Value</span>
          <input data-k="value" value="${esc(c.value)}"></label>
        <div class="hint">Wire the <b>Yes</b> and <b>No</b> ports on the node to where each answer should go.</div>`;
    }
    case 'set_field':
      return `<label><span class="lbl">Call it</span><input data-k="field" value="${esc(c.field)}" placeholder="plan"></label>
        <label><span class="lbl">Set it to</span><input data-k="value" value="${esc(c.value)}" placeholder="premium"></label>
        <div class="hint">Use it later as <b>{{${esc(c.field||'plan')}}}</b> in any message.</div>
        <label style="display:flex;gap:8px;align-items:center;font-weight:normal;margin-top:8px">
          <input type="checkbox" data-k="persist" ${c.persist?'checked':''} style="width:auto">
          Keep it on the contact after this conversation ends</label>`;
    case 'split': {
      const paths = c.paths && c.paths.length ? c.paths : [{label:'A',weight:1},{label:'B',weight:1}];
      const total = paths.reduce((t,p)=>t+Math.max(1,Number(p.weight)||1),0);
      return `<div class="hint">Send people down different paths to see which works better.
                Weights are relative — 3 and 1 sends three quarters down the first.</div>` +
        paths.map((p,i)=>`<div style="display:flex;gap:6px;margin-bottom:6px;align-items:center">
            <input data-k="paths.${i}.label" value="${esc(p.label)}" placeholder="Path ${String.fromCharCode(65+i)}" style="flex:1">
            <input data-k="paths.${i}.weight" type="number" min="1" value="${Number(p.weight)||1}" style="width:70px">
            <span class="muted" style="width:44px;text-align: end">${Math.round((Math.max(1,Number(p.weight)||1)/total)*100)}%</span>
            ${paths.length>2?`<button type="button" class="btn-link" onclick="splitDel(${i})">✕</button>`:''}
          </div>`).join('') +
        `<button type="button" class="btn-link" onclick="splitAdd()">+ path</button>`;
    }
    case 'jump':
      return `<label><span class="lbl">Continue into</span><select data-k="flow_id">
          <option value="0">— choose —</option>
          ${(FLOWS||[]).map(f=>`<option value="${f.id}" ${Number(c.flow_id)===Number(f.id)?'selected':''}>${esc(f.name)}</option>`).join('')}
        </select></label>
        <div class="hint">${(FLOWS||[]).length ? 'This conversation ends here and the other automation takes over — useful for an ending shared by several flows.' : 'You have no other automations yet.'}</div>`;
    case 'wait_until': {
      const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
      return `<label><span class="lbl">Wait until</span><input type="time" data-k="time" value="${esc(c.time||'09:00')}"></label>
        <label><span class="lbl">On</span><select data-k="weekday">
          <option value="" ${c.weekday===''||c.weekday==null?'selected':''}>Any day</option>
          ${days.map((d,i)=>`<option value="${i}" ${String(c.weekday)===String(i)?'selected':''}>${d}</option>`).join('')}
        </select></label>
        <div class="hint">Waits for the next time it is that hour — so "9:00" always means 9am,
          rather than drifting a little further each run.</div>`;
    }
    case 'http':
      return `<label><span class="lbl">Method</span><select data-k="method">
          <option value="GET" ${(c.method||'GET')==='GET'?'selected':''}>GET</option>
          <option value="POST" ${c.method==='POST'?'selected':''}>POST</option>
        </select></label>
        <label><span class="lbl">Address</span><input data-k="url" value="${esc(c.url)}" placeholder="https://example.com/api"></label>
        <div class="hint">Must be a public https:// address. Private and local addresses are blocked.</div>
        <label><span class="lbl">Send (for POST)</span><textarea data-k="body" rows="3" placeholder='{"phone":"{{phone}}"}'>${esc(c.body)}</textarea></label>
        <label><span class="lbl">Save the answer as</span><input data-k="save_as" value="${esc(c.save_as)}" placeholder="balance"></label>
        <label><span class="lbl">Take this part of it</span><input data-k="pick" value="${esc(c.pick)}" placeholder="data.balance"></label>
        <div class="hint">Leave blank to keep the whole response. Wire <b>Failed</b> to handle a service being down.</div>`;
    case 'list_msg': {
      const opts = c.options && c.options.length ? c.options : [{title:'',description:''}];
      return `<label><span class="lbl">Message</span><textarea data-k="body" rows="2">${esc(c.body)}</textarea></label>
        <label><span class="lbl">Button text</span><input data-k="button" value="${esc(c.button||'Choose')}" maxlength="20" data-limit></label>
        <label><span class="lbl">List title</span><input data-k="header" value="${esc(c.header)}" maxlength="24" data-limit placeholder="Options"></label>
        <div class="lbl" style="margin-top:10px">Options (up to 10)</div>` +
        opts.map((o,i)=>`<div style="display:flex;gap:6px;margin-bottom:6px">
            <input data-k="options.${i}.title" value="${esc(o.title)}" placeholder="Title" maxlength="24" data-limit style="flex:1">
            <input data-k="options.${i}.description" value="${esc(o.description)}" placeholder="Description (optional)" maxlength="72" style="flex:1.4">
            ${opts.length>1?`<button type="button" class="btn-link" onclick="listDel(${i})">✕</button>`:''}
          </div>`).join('') +
        (opts.length<10?`<button type="button" class="btn-link" onclick="listAdd()">+ option</button>`:'') +
        `<div class="hint">Tappable on the WhatsApp Business API. On a personal number it is sent
           as a numbered list — WhatsApp does not allow tappable menus from personal numbers.</div>`;
    }
    case 'notify': return `<label><span class="lbl">Message (emailed to Gildana)</span><textarea data-k="message" rows="2">${esc(c.message)}</textarea></label>`;
    case 'collect': { const f=c.fields||[]; return `<label><span class="lbl">Sheet name</span><input data-k="sheet_name" value="${esc(c.sheet_name)}"></label><div class="lbl mt10">Capture fields</div>`+['phone','name','last_reply','score','grade','tags'].map(k=>`<label style="display:flex;gap:6px;font-weight:normal;align-items:center"><input type="checkbox" class="cf" value="${k}" ${f.includes(k)?'checked':''} style="width:auto">${k}</label>`).join(''); }
    case 'buttons': return `<label><span class="lbl">Picture on top <span class="text-muted">(optional — one message: picture, text, buttons)</span></span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <input data-k="image" id="img-url" value="${esc(c.image||'')}" placeholder="https://… or Upload" style="flex:1;min-width:150px">
          <input type="file" id="img-file" style="display:none" accept=".jpg,.jpeg,.png" onchange="uploadNodeImage(this,'image')">
          <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('img-file').click()">Upload</button>
        </div><div class="hint" id="img-status"></div>${c.image?`<img src="${esc(c.image)}" alt="" style="max-width:100%;max-height:120px;border-radius:8px;margin-top:6px;display:block">`:''}</label>
      <label><span class="lbl">Message</span><textarea data-k="body" rows="2" placeholder="${c.image||c._pic?'The words under the picture (required by WhatsApp)':''}">${esc(c.body)}</textarea></label><div class="lbl mt10">Buttons (max 3) — wire each on the canvas</div><div id="rows">${(c.buttons||[]).map((b,i)=>btnRow(b,i)).join('')}</div><button type="button" class="btn-link" onclick="addRow('buttons')">+ button</button><label class="mt10" style="display:block"><span class="lbl">Save their choice as (optional)</span><input data-k="save_as" value="${esc(c.save_as||'')}" placeholder="e.g. interest"></label>`;
    case 'ai_chat': return `
      <label><span class="lbl">Knowledge base <span class="text-muted">(the AI answers ONLY from this)</span></span><textarea data-k="knowledge" rows="7" placeholder="Company, products, prices, offers, working hours, FAQs…">${esc(c.knowledge)}</textarea></label>
      <label><span class="lbl">Instructions <span class="text-muted">(language, dialect, tone)</span></span><textarea data-k="instructions" rows="3" placeholder="مثال: رد دايماً باللهجة المصرية العامية. كن مختصر ومهذب.">${esc(c.instructions)}</textarea></label>
      <label><span class="lbl">Greeting <span class="text-muted">(optional, sent before the first reply)</span></span><input data-k="intro" value="${esc(c.intro)}" placeholder="أهلاً! اسأل عن أي حاجة 🙂"></label>
      <label><span class="lbl">Who is the AI? <span class="text-muted">(persona)</span></span><input data-k="persona" value="${esc(c.persona)}" placeholder="a support agent"></label>
      <label><span class="lbl">Max AI replies</span><input type="number" data-k="max_turns" value="${c.max_turns||8}" min="1" max="30"></label>
      <label><span class="lbl">Goals <span class="text-muted">(one per line)</span></span><textarea id="ac-goals" rows="3" placeholder="book an appointment&#10;get their budget">${esc((c.goals||[]).join('\n'))}</textarea></label>
      <label><span class="lbl">Capture from chat <span class="text-muted">(one per line)</span></span><textarea id="ac-caps" rows="3" placeholder="Mobile number&#10;Final request">${esc((c.captures||[]).map(x=>(x&&x.label)||x||'').join('\n'))}</textarea></label>
      <div class="hint">Answers only from the knowledge base — anything else gets "a colleague will follow up". Free-form AI replies need the 24h window; each reply costs 1 credit.</div>`;
    case 'ai_branch': return `<label><span class="lbl">Prompt (optional, asked before classifying)</span><textarea data-k="prompt" rows="2">${esc(c.prompt)}</textarea></label><div class="lbl mt10">Branches — wire each (and “else”) on the canvas</div><div id="rows">${(c.branches||[]).map((b,i)=>brRow(b,i)).join('')}</div><button type="button" class="btn-link" onclick="addRow('ai_branch')">+ branch</button>`;
  }
  return '';
}
function btnRow(b,i){ return `<div class="rowitem" style="display:grid;grid-template-columns:1fr .5fr auto;gap:6px;margin-bottom:6px"><input class="ri-title" placeholder="Label" maxlength="20" data-limit value="${esc(b.title)}"><input class="ri-points" type="number" placeholder="pts" value="${b.points||0}"><button type="button" class="icon-btn" onclick="this.closest('.rowitem').remove();syncRows()">✕</button></div>`; }
function brRow(b,i){ return `<div class="rowitem" style="display:grid;grid-template-columns:1fr 1.3fr .5fr auto;gap:6px;margin-bottom:6px"><input class="ri-label" placeholder="Label" value="${esc(b.label)}"><input class="ri-desc" placeholder="When reply means…" value="${esc(b.description)}"><input class="ri-points" type="number" placeholder="pts" value="${b.points||0}"><button type="button" class="icon-btn" onclick="this.closest('.rowitem').remove();syncRows()">✕</button></div>`; }
function addRow(kind){ const wrap=document.getElementById('rows'); if(!wrap) return; const max=kind==='buttons'?3:5; if(wrap.children.length>=max) return; wrap.insertAdjacentHTML('beforeend', kind==='buttons'?btnRow({},wrap.children.length):brRow({},wrap.children.length)); syncRows(); }
function syncRows(){ // rebuild config buttons/branches from panel, re-render node (ports may change)
  if(!current) return; const wrap=document.getElementById('rows'); if(!wrap) return;
  if(current.type==='buttons'){ current.config.buttons=[...wrap.children].map(r=>({title:r.querySelector('.ri-title').value,points:+r.querySelector('.ri-points').value})); }
  else if(current.type==='ai_branch'){ current.config.branches=[...wrap.children].map(r=>({label:r.querySelector('.ri-label').value,description:r.querySelector('.ri-desc').value,points:+r.querySelector('.ri-points').value})); }
  renderKeepPanel();
}
/* ── template node: full parameter fields (header media/text/location, body vars, buttons) ── */
function onTplChange(v){
  if(!current) return;
  current.config.template_id = +v;
  // Different template = different parameter shape; clear stale values.
  current.config.header_media=''; current.config.header_vars={}; current.config.header_loc={};
  current.config.vars={}; current.config.buttons={};
  // Its buttons' exits belonged to the old template.
  Object.keys(current.outputs||{}).forEach(k=>{ if(/^q\d+$/.test(k)) delete current.outputs[k]; });
  renderTplFields(); renderKeepPanel(false);
}
function tplVarRow(i, prefix, label, cur){
  const c = cur||{};
  const src = c.source||'static';
  return `<div style="margin-bottom:10px" data-vrow="${prefix}" data-i="${i}">
    <div class="lbl" style="margin-bottom:4px">${label} {{${i}}}</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
      <select class="tv-src"><option value="static" ${src==='static'?'selected':''}>Fixed text</option><option value="name" ${src==='name'?'selected':''}>Contact name</option></select>
      <input class="tv-val" placeholder="Value" value="${esc(c.value||'')}" ${src==='name'?'style="display:none"':''}>
      <input class="tv-fb" placeholder="Fallback if empty" value="${esc(c.fallback||'')}" ${src==='name'?'':'style="display:none"'}>
    </div></div>`;
}
function renderTplFields(){
  const box=document.getElementById('tpl-fields'); if(!box||!current) return;
  const c=current.config, spec=TPL_SPECS[c.template_id];
  if(!spec){ box.innerHTML=''; return; }
  const fmt=(spec.header&&spec.header.format||'').toUpperCase();
  const dyn=(spec.buttons||[]).filter(b=>b.dynamic);
  let h='';
  if(['IMAGE','VIDEO','DOCUMENT'].includes(fmt)){
    const kind=fmt.toLowerCase();
    const cur=(c.header_media!=null&&c.header_media!=='')?c.header_media:(spec.header_example||'');
    h+=`<div class="lbl mt10">Header ${kind}</div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        <input id="tf-media" value="${esc(cur)}" placeholder="https://… or Upload" style="flex:1;min-width:150px">
        <input type="file" id="tf-file" style="display:none" accept="${kind==='image'?'.jpg,.jpeg,.png,.webp':kind==='video'?'.mp4,.3gp':'.pdf'}">
        <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('tf-file').click()">Upload</button>
      </div><div class="hint" id="tf-status">Uploaded once to WhatsApp, then reused for every send.</div>`;
  } else if(fmt==='LOCATION'){
    const L=c.header_loc||{};
    h+=`<div class="lbl mt10">Header location</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
        <input id="tf-lat" placeholder="Latitude" value="${esc(L.lat||'')}">
        <input id="tf-lng" placeholder="Longitude" value="${esc(L.lng||'')}">
        <input id="tf-locname" placeholder="Name" value="${esc(L.name||'')}">
        <input id="tf-address" placeholder="Address" value="${esc(L.address||'')}">
      </div>`;
  } else if(fmt==='TEXT' && (spec.header.text_vars||0)>0){
    h+=`<div class="lbl mt10">Header variables</div>`;
    for(let i=1;i<=spec.header.text_vars;i++) h+=tplVarRow(i,'h','Header',(c.header_vars||{})[i]);
  }
  if((spec.body_vars||0)>0){
    h+=`<div class="lbl mt10">Message variables</div>`;
    for(let i=1;i<=spec.body_vars;i++) h+=tplVarRow(i,'b','Variable',(c.vars||{})[i]);
  }
  if(dyn.length){
    h+=`<div class="lbl mt10">Dynamic buttons</div>`;
    dyn.forEach(b=>{
      const isCode=b.type==='COPY_CODE';
      h+=`<label style="display:block;margin-bottom:8px"><span class="lbl">${esc(b.text||('Button '+(b.index+1)))} — ${isCode?'coupon code':'URL suffix'}</span>
        <input class="tv-btn" data-i="${b.index}" value="${esc((c.buttons||{})[b.index]||'')}" placeholder="${isCode?'EID20':'summer-sale'}"></label>`;
    });
  }
  box.innerHTML=h;
  bindTplFields();
}
function syncTplFields(){
  if(!current) return; const c=current.config;
  const m=document.getElementById('tf-media'); if(m) c.header_media=m.value.trim();
  const lat=document.getElementById('tf-lat');
  if(lat) c.header_loc={lat:lat.value.trim(),lng:(document.getElementById('tf-lng')||{}).value?.trim()||'',
    name:(document.getElementById('tf-locname')||{}).value?.trim()||'',address:(document.getElementById('tf-address')||{}).value?.trim()||''};
  const hv={}, bv={};
  document.querySelectorAll('#tpl-fields [data-vrow]').forEach(row=>{
    const i=row.dataset.i, spec={source:row.querySelector('.tv-src').value,
      value:row.querySelector('.tv-val').value, fallback:row.querySelector('.tv-fb').value};
    (row.dataset.vrow==='h'?hv:bv)[i]=spec;
  });
  c.header_vars=hv; c.vars=bv;
  const btns={};
  document.querySelectorAll('#tpl-fields .tv-btn').forEach(el=>{ btns[el.dataset.i]=el.value.trim(); });
  c.buttons=btns;
}
function bindTplFields(){
  document.querySelectorAll('#tpl-fields input, #tpl-fields select').forEach(el=>{
    el.addEventListener('input',syncTplFields);
    el.addEventListener('change',()=>{
      syncTplFields();
      // Source switch toggles Value vs Fallback — re-render that row set.
      if(el.classList.contains('tv-src')) renderTplFields();
    });
  });
  const f=document.getElementById('tf-file');
  if(f) f.addEventListener('change', async ()=>{
    if(!f.files||!f.files[0]) return;
    const st=document.getElementById('tf-status'); st.textContent='Uploading…';
    const fd=new FormData(); fd.append('csrf_token',CSRF); fd.append('media',f.files[0]);
    try{
      const r=await fetch('upload_media.php',{method:'POST',body:fd}); const d=await r.json();
      if(d.ok){ document.getElementById('tf-media').value=d.url; syncTplFields(); st.textContent='✓ Uploaded'; }
      else st.textContent='⚠ '+(d.error||'Upload failed');
    }catch(e){ st.textContent='⚠ Upload failed'; }
  });
}

/* Write a value into the node's config, supporting dotted paths like "options.2.title" so a
   repeated row can bind straight to its own slot instead of needing bespoke handlers. */
function setCfgPath(obj, path, value){
  const parts = String(path).split('.');
  let cur = obj;
  for(let i = 0; i < parts.length - 1; i++){
    const k = parts[i], nextIsIndex = /^\d+$/.test(parts[i+1]);
    if(cur[k] === undefined || cur[k] === null || typeof cur[k] !== 'object') cur[k] = nextIsIndex ? [] : {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
}

/* Repeated rows: split-test paths and menu options. Each edits the current node then
   re-renders, so the ports on the canvas follow along. */
function splitAdd(){
  const p = current.config.paths || (current.config.paths = [{label:'A',weight:1},{label:'B',weight:1}]);
  if(p.length >= 6) return;
  p.push({label:String.fromCharCode(65+p.length), weight:1});
  reopenCfg();
}
function splitDel(i){
  const p = current.config.paths || [];
  if(p.length <= 2) return;
  p.splice(i,1);
  delete current.config['_'];
  reopenCfg();
}
function listAdd(){
  const o = current.config.options || (current.config.options = []);
  if(o.length >= 10) return;
  o.push({title:'',description:''});
  reopenCfg();
}
function listDel(i){
  const o = current.config.options || [];
  if(o.length <= 1) return;
  o.splice(i,1);
  reopenCfg();
}

/* Redraw the open panel so a row added or removed above shows immediately, and the node's
   ports on the canvas follow (a split test grows an output per path). */
function reopenCfg(){
  const id = current ? current.id : null;
  render();
  if(id) openCfg(id);
}

function bindCfg(){
  if(current && current.type==='template') renderTplFields();
  document.querySelectorAll('#cfg-body [data-k]').forEach(el=>{
    const ev = (el.type==='checkbox') ? 'change' : 'input';
    el.addEventListener(ev,()=>{
      let v = el.type==='checkbox' ? el.checked : el.value;
      if(el.type==='number') v = +v;
      markTyping();
      setCfgPath(current.config, el.dataset.k, v);
      renderKeepPanel(false);
      scheduleSave();
    });
  });
  document.querySelectorAll('#cfg-body .exf').forEach(cb=>cb.addEventListener('change',()=>{
    current.config.fields=[...document.querySelectorAll('#cfg-body .exf:checked')].map(x=>x.value); renderKeepPanel(false); scheduleSave();
  }));
  // Choosing a channel adds or removes the "Not reachable" exit, and showing the sheet picker needs a redraw.
  document.querySelectorAll('#cfg-body [data-k="send_on"], #cfg-body [data-k="to_sheet"]').forEach(el=>el.addEventListener('change',()=>{ if(el.dataset.k==='send_on' && !el.value && current.outputs) current.outputs.unreachable=null; reopenCfg(); }));
  document.querySelectorAll('#cfg-body .cf').forEach(cb=>cb.addEventListener('change',()=>{ current.config.fields=[...document.querySelectorAll('#cfg-body .cf:checked')].map(x=>x.value); }));
  // Export columns are written in the order shown, so read them in DOM order.
  document.querySelectorAll('#cfg-body .sxf').forEach(cb=>cb.addEventListener('change',()=>{
    current.config.fields=[...document.querySelectorAll('#cfg-body .sxf:checked')].map(x=>x.value);
    renderKeepPanel(false);
  }));
  if((current.type==='sheet_export' || (current.type==='export' && current.config.to_sheet)) && current.config.sheet_id) loadSheetTabs(current.config.sheet_id, current.config.sheet_tab);
  if(current.type==='sheet_export') {
    document.querySelectorAll('#cfg-body input[name=sx-who]').forEach(r=>r.addEventListener('change',()=>{
      current.config.who=r.value; const b=document.getElementById('sx-btns'); if(b) b.hidden=r.value!=='button'; renderKeepPanel(false);
    }));
    const sxt=document.getElementById('sx-tags');
    if(sxt) sxt.addEventListener('input',()=>{ current.config.add_tags=sxt.value; });
    const sxa=document.getElementById('sx-auto');
    if(sxa) sxa.addEventListener('change',()=>{ current.config.auto=sxa.checked; renderKeepPanel(false); });
    document.querySelectorAll('#cfg-body .sxb').forEach(cb=>cb.addEventListener('change',()=>{
      current.config.buttons=[...document.querySelectorAll('#cfg-body .sxb:checked')].map(x=>x.value); renderKeepPanel(false);
    }));
    sxLive();
  }
  // AI conversation: line-based lists → arrays (labels only; keys are derived on save).
  const ag=document.getElementById('ac-goals'), ac=document.getElementById('ac-caps');
  if(ag) ag.addEventListener('input',()=>{ current.config.goals=ag.value.split('\n').map(s=>s.trim()).filter(Boolean); renderKeepPanel(false); });
  if(ac) ac.addEventListener('input',()=>{ current.config.captures=ac.value.split('\n').map(s=>s.trim()).filter(Boolean).map(l=>({label:l})); });
  const wv=document.getElementById('wv'),wu=document.getElementById('wu');
  if(wv&&wu){ const upd=()=>{ current.config.seconds=(+wv.value)*(wu.value==='d'?86400:wu.value==='h'?3600:60); }; wv.addEventListener('input',upd); wu.addEventListener('change',upd); }
  document.querySelectorAll('#cfg-body .ri-title,#cfg-body .ri-label,#cfg-body .ri-desc,#cfg-body .ri-points').forEach(el=>el.addEventListener('input',syncRows));
}
function renderKeepPanel(rebind=true){ const id=current?current.id:null; render(); if(id){ // update just the summary text without reopening
    // keep panel open; refresh node summary already done by render()
  } }

/* The + on a port. Delegated from the canvas so it keeps working after every re-render. */
canvas.addEventListener('click', e => {
  const b = e.target.closest('.addnext');
  if(!b) return;
  e.stopPropagation();
  const [id, port] = b.dataset.add.split('|');
  addAfter(id, port);
});

/* ── interactions: drag + connect + select + pan ── */
let drag=null, conn=null, pan=null, box=null, spaceDown=false, skipClick=false;
const multiKey = e => e.shiftKey || e.ctrlKey || e.metaKey;      // Ctrl on Windows, ⌘ on a Mac, Shift on both

/* Where a wire being dragged would land: the step under the pointer, or — because the input dot
   sticks out of its step — the step whose input dot is nearest, within reach. Never the step
   it starts from, never the trigger. Looked up from the pointer position, not the event's
   target: on touch and pen the target stays the dot the drag began on. */
function connTarget(clientX, clientY){
  if(!conn) return null;
  const ok = id => id && id !== conn.node && id !== 'start' && nodes[id];
  const hit = document.elementFromPoint(clientX, clientY);
  const el = hit && hit.closest ? hit.closest('.node') : null;
  if(el && ok(el.dataset.id)) return el.dataset.id;
  if(el) return null;                                   // over its own step or the trigger: nothing
  let best=null, bd=34;                                 // px on screen
  canvas.querySelectorAll('.port-in').forEach(p=>{
    if(!ok(p.dataset.node)) return;
    const r=p.getBoundingClientRect(), d=Math.hypot(r.left+r.width/2-clientX, r.top+r.height/2-clientY);
    if(d<bd){ bd=d; best=p.dataset.node; }
  });
  return best;
}
function paintConnTarget(id){
  canvas.querySelectorAll('.node.conn-target').forEach(e=>e.classList.remove('conn-target'));
  if(id){ const el=canvas.querySelector(`.node[data-id="${id}"]`); if(el) el.classList.add('conn-target'); }
}

canvas.addEventListener('pointerdown',e=>{
  // On a phone the board is for looking at. Editing happens in the list and the drawer.
  if(isPhone() && !e.target.classList.contains('del')) return;
  if(e.button !== 0 || spaceDown) return;               // left button only: right-click is for menus, middle pans
  const port=e.target.closest('.port-out');
  if(port){ e.preventDefault(); const nidv=port.dataset.node, pv=port.dataset.port; conn={node:nidv,port:pv,snap:snapshot(),sx:e.clientX,sy:e.clientY,moved:false}; return; }
  const head=e.target.closest('.node-head');
  if(e.target.classList.contains('del')){ const el=e.target.closest('.node'); const id=el.dataset.id; if(id!=='start'){ mark(); if(current&&current.id===id)closeCfg(); delete nodes[id]; SEL.delete(id); [start,...Object.values(nodes)].forEach(n=>Object.keys(n.outputs).forEach(k=>{if(n.outputs[k]===id)n.outputs[k]=null;})); render(); scheduleSave(); } e.stopPropagation(); return; }
  if(head){ const el=head.closest('.node'); const id=el.dataset.id; const n=id==='start'?start:nodes[id];
    const p=toCanvas(e.clientX,e.clientY);
    // Drag one of a selected group and the whole group comes with it, keeping its shape.
    const group = (SEL.has(id) && SEL.size > 1)
      ? [...SEL].filter(k => nodes[k] && k !== id).map(k => ({n: nodes[k], ox: nodes[k].x - n.x, oy: nodes[k].y - n.y}))
      : [];
    drag={n,dx:p.x-n.x,dy:p.y-n.y,ox:n.x,oy:n.y,group,snap:snapshot()}; return; }
  // Empty board: drag a box around steps to select them (with Shift / Ctrl it adds to the selection).
  if(!e.target.closest('.node') && !e.target.closest('path.hit') && !e.target.closest('.edge-del')){
    const p=toCanvas(e.clientX,e.clientY);
    box={x0:p.x,y0:p.y,x1:p.x,y1:p.y,add:multiKey(e),base:new Set(SEL),el:null};
  }
});
// Middle-drag, or space+drag, pans the board.
wrap.addEventListener('pointerdown',e=>{
  if(e.button===1 || (spaceDown && !e.target.closest('.node'))){
    e.preventDefault();
    pan={x:e.clientX,y:e.clientY,sl:wrap.scrollLeft,st:wrap.scrollTop};
    wrap.classList.add('panning');
  }
});
document.addEventListener('keydown',e=>{ if(e.code==='Space' && !/INPUT|TEXTAREA|SELECT/.test((e.target.tagName||''))) spaceDown=true; });
document.addEventListener('keyup',  e=>{ if(e.code==='Space') spaceDown=false; });
document.addEventListener('pointermove',e=>{
  if(pan){ wrap.scrollLeft=pan.sl-(e.clientX-pan.x); wrap.scrollTop=pan.st-(e.clientY-pan.y); return; }
  if(drag){
    const p=toCanvas(e.clientX,e.clientY);
    drag.n.x=gsnap(p.x-drag.dx, e.altKey); drag.n.y=gsnap(p.y-drag.dy, e.altKey);
    const el=canvas.querySelector(`.node[data-id="${drag.n.id}"]`);
    if(el){el.style.left=drag.n.x+'px';el.style.top=drag.n.y+'px';}
    (drag.group||[]).forEach(g => {
      g.n.x = Math.max(0, drag.n.x + g.ox); g.n.y = Math.max(0, drag.n.y + g.oy);
      const ge = canvas.querySelector(`.node[data-id="${g.n.id}"]`);
      if(ge){ ge.style.left = g.n.x+'px'; ge.style.top = g.n.y+'px'; }
    });
    redraw();
  }
  else if(conn){
    if(!conn.moved && Math.hypot(e.clientX-conn.sx, e.clientY-conn.sy) > 5) conn.moved=true;
    if(!conn.moved) return;
    const a=portCenter(conn.node,conn.port,'out');
    // The loose end snaps to the input dot of the step it would connect to, which lights up.
    const t=connTarget(e.clientX,e.clientY); paintConnTarget(t);
    redraw({a:a||{x:0,y:0}, b:(t && portCenter(t,null,'in')) || toCanvas(e.clientX,e.clientY)});
  }
  else if(box){
    const p=toCanvas(e.clientX,e.clientY); box.x1=p.x; box.y1=p.y;
    const x=Math.min(box.x0,box.x1), y=Math.min(box.y0,box.y1), w=Math.abs(box.x1-box.x0), h=Math.abs(box.y1-box.y0);
    if(!box.el && (w>4 || h>4)){ box.el=document.createElement('div'); box.el.className='marquee'; canvas.appendChild(box.el); }
    if(box.el){
      box.el.style.cssText=`left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
      // A step is in when the box touches it.
      const inside=new Set(box.add ? box.base : []);
      Object.values(nodes).forEach(n=>{ const el=canvas.querySelector(`.node[data-id="${n.id}"]`); if(!el) return;
        if(n.x < x+w && n.x+el.offsetWidth > x && n.y < y+h && n.y+el.offsetHeight > y) inside.add(n.id); });
      SEL=inside; paintSel();
    }
  }
});
document.addEventListener('pointerup',e=>{
  if(pan){ pan=null; wrap.classList.remove('panning'); }
  if(conn){
    const src=conn.node==='start'?start:nodes[conn.node];
    const was=src ? (src.outputs[conn.port]||null) : null;
    // Dropped on a step (or right beside its input dot): connect. Dropped anywhere else: nothing
    // changes — a slip of the hand must not delete a connection. To remove one, click it.
    const t = conn.moved ? connTarget(e.clientX,e.clientY) : null;
    if(src && t && t!==was){ src.outputs[conn.port]=t; pushSnap(conn.snap); scheduleSave(); }
    conn=null; paintConnTarget(null); render();
  }
  if(drag){
    if(drag.n.x!==drag.ox || drag.n.y!==drag.oy){ pushSnap(drag.snap); scheduleSave(); skipClick=true; }   // it was a move, not a click
    drag=null;
  }
  if(box){
    if(box.el){ box.el.remove(); skipClick=true; }      // a box was drawn: the click that follows must not clear it
    box=null;
  }
  if(skipClick) setTimeout(()=>{ skipClick=false; }, 0);
});
/* The mouse wheel zooms at the cursor (a pinch on a trackpad too). Shift + wheel, and a
   trackpad's sideways swipe, move the board; so does middle-drag or space-drag. */
wrap.addEventListener('wheel',e=>{
  if(e.shiftKey && !e.ctrlKey && !e.metaKey) return;              // sideways scroll
  if(!e.ctrlKey && !e.metaKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;   // trackpad swipe sideways
  e.preventDefault();
  const r=wrap.getBoundingClientRect();
  const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;          // Firefox counts lines
  setZoom(Z * Math.exp(-Math.max(-300, Math.min(300, dy)) * (e.ctrlKey ? 0.01 : 0.0018)), {x:e.clientX-r.left, y:e.clientY-r.top});
},{passive:false});
canvas.addEventListener('click',e=>{ if(skipClick) return; if(e.target.closest('.port'))return; if(e.target.closest('.del'))return; if(e.target.closest('.addnext'))return; const el=e.target.closest('.node');
  // Shift / Ctrl / ⌘ + click adds a step to the selection or takes it out.
  if(el && el.dataset.id !== 'start' && multiKey(e)){ selToggle(el.dataset.id); return; }
  if(!el){ selClear(); return; }
  // A plain click selects just this step and opens it — on its header as much as on its body.
  SEL = new Set(el.dataset.id !== 'start' ? [el.dataset.id] : []); paintSel();
  openCfg(el.dataset.id); });

/* ── trigger form ── */
/* ── source sheet (the trigger) ──
   Same picker as the export node, but it fills the form fields rather than a node's config,
   and then offers the sheet's own headers for column mapping instead of asking the client to
   type column names and hope they match. */
let srcPicking = false;
function pickSourceSheet(){
  srcPicking = true;
  const w = window.open('google_sheet.php?action=picker','revenect_picker','width=760,height=600');
  const st = document.getElementById('src-status');
  if(!w && st) st.textContent = 'Allow pop-ups for this site, then try again.';
}
async function loadSourceSheet(id, tab){
  const sel=document.getElementById('src-tab'), st=document.getElementById('src-status');
  if(!sel) return;
  sel.innerHTML='<option>Loading…</option>';
  const r=await fetch('google_sheet.php?action=tabs&id='+encodeURIComponent(id));
  const d=await r.json();
  if(!d.ok){ sel.innerHTML='<option value="">— could not read —</option>'; if(st) st.textContent='✕ '+(d.error||''); return; }
  sel.innerHTML=(d.tabs||[]).map(t=>`<option value="${t.replace(/"/g,'&quot;')}" ${t===tab?'selected':''}>${t}</option>`).join('');
  if(st) st.textContent=d.title?('Reading “'+d.title+'”'):'';
  loadSourceHeader(id, sel.value);
}
async function loadSourceHeader(id, tab){
  const ph=document.getElementById('src-map-phone'), nm=document.getElementById('src-map-name');
  if(!ph||!nm) return;
  const curP=ph.value, curN=nm.value;
  const r=await fetch('google_sheet.php?action=header&id='+encodeURIComponent(id)+'&tab='+encodeURIComponent(tab));
  const d=await r.json();
  const cols=(d.header||[]).filter(Boolean);
  if(!cols.length){ ph.innerHTML='<option value="">— no header row —</option>'; nm.innerHTML='<option value="">— no header row —</option>'; return; }
  const opts=(cur,blank)=>(blank?`<option value="">— none —</option>`:'')+cols.map(c=>`<option value="${c.replace(/"/g,'&quot;')}" ${c===cur?'selected':''}>${c}</option>`).join('');
  ph.innerHTML=opts(curP,false);
  nm.innerHTML=opts(curN,true);
  // Guess the obvious ones so the common case needs no clicks at all.
  if(!curP){ const g=cols.find(c=>/phone|mobile|whats|رقم|موبايل/i.test(c)); if(g) ph.value=g; }
  if(!curN){ const g=cols.find(c=>/name|اسم/i.test(c));                     if(g) nm.value=g; }
}
document.addEventListener('DOMContentLoaded',()=>{
  const t=document.getElementById('src-tab');
  if(t) t.addEventListener('change',()=>loadSourceHeader(document.getElementById('src-id').value, t.value));
  const id=document.getElementById('src-id');
  if(id && id.value) loadSourceSheet(id.value, t ? t.value : '');
});

/* ── image node: upload straight into the flow ── */
async function uploadNodeImage(input, key){
  key = key || 'link';
  if(!input.files || !input.files[0] || !current) return;
  const st=document.getElementById('img-status'); if(st) st.textContent='Uploading…';
  const fd=new FormData(); fd.append('csrf_token',CSRF); fd.append('media',input.files[0]);
  try{
    const r=await fetch('upload_media.php',{method:'POST',body:fd}); const d=await r.json();
    if(d.ok){
      document.getElementById('img-url').value=d.url;
      current.config[key]=d.url;
      if(st) st.textContent='✓ uploaded';
      renderKeepPanel(false);
    } else if(st) st.textContent='✕ '+(d.error||'upload failed');
  }catch(e){ if(st) st.textContent='✕ network error'; }
  input.value='';
}

/* ── sheet_export: pick a spreadsheet through Google's own picker ──
   Our scope only reaches files the user selects there, so there is no list for us to render;
   the popup hands back an id we are then allowed to open. */
function pickSheet(){
  const st=document.getElementById('sx-status');
  const w=window.open('google_sheet.php?action=picker','revenect_picker','width=760,height=600');
  if(!w){ if(st) st.textContent='Allow pop-ups for this site, then try again.'; return; }
  if(st) st.textContent='Choosing…';
}
window.addEventListener('message', ev=>{
  if(ev.origin!==window.location.origin) return;                 // only our own popup
  const d=ev.data; if(!d || d.source!=='revenect-picker') return;

  if(srcPicking){                       // the trigger asked, not a node
    srcPicking=false;
    document.getElementById('src-id').value=d.id;
    document.getElementById('src-name').value=d.name||d.id;
    loadSourceSheet(d.id,'');
    return;
  }
  if(!current || (current.type!=='sheet_export' && current.type!=='export')) return;
  current.config.sheet_id=d.id; current.config.sheet_name=d.name||''; current.config.sheet_tab='';
  const n=document.getElementById('sx-name'); if(n) n.value=d.name||d.id;
  loadSheetTabs(d.id,'');
  renderKeepPanel(false);
});
/* The columns a sheet step can write, in this order; the ad ones are where the person came from. */
const SX_COLS=['date','phone','name','last_reply','all_answers','score','grade','tags','campaign','adset','ad_name','ad_id','utm_source','utm_medium','utm_campaign','utm_content','utm_term','landing_page','click_page','referrer'];
const SX_HINT={campaign:'campaign name',adset:'ad set name',ad_name:'ad name',ad_id:'ad id',all_answers:'every answer, in order',utm_source:'from a tracked WhatsApp link',landing_page:'the page the ad led to',click_page:'the page they tapped WhatsApp on',referrer:'the site they came from'};
/* "Who to write → only people who tapped…": every button and list option in this automation. */
function sxButtonChoices(c){
  const titles=[]; Object.values(nodes||{}).forEach(n=>{ n.config=n.config||{};
    if(n.type==='buttons') (n.config.buttons||[]).forEach(b=>{ const t=(b.title||'').trim(); if(t&&!titles.includes(t)) titles.push(t); });
    if(n.type==='list_msg') (n.config.options||[]).forEach(o=>{ const t=(o.title||'').trim(); if(t&&!titles.includes(t)) titles.push(t); });
  });
  const on=c.buttons||[];
  if(!titles.length) return '<span class="muted" style="font-size:12px">This automation has no buttons yet.</span>';
  return titles.map(t=>`<label style="display:flex;gap:6px;font-weight:normal;align-items:center"><input type="checkbox" class="sxb" value="${esc(t)}" ${on.includes(t)?'checked':''} style="width:auto"><span dir="auto">${esc(t)}</span></label>`).join('');
}
/* The step's last write, and "Write past conversations" (everyone not in the sheet yet). */
function sxAddField(){
  const i=document.getElementById('sx-extra'); const k=(i&&i.value||'').trim().toLowerCase().replace(/\s+/g,'_'); if(!k||!current) return;
  current.config.fields=current.config.fields||[]; if(!current.config.fields.includes(k)) current.config.fields.push(k);
  renderKeepPanel(false);
}
async function sxLive(){
  const box=document.getElementById('sx-live'); if(!box||!current||current.type!=='sheet_export') return;
  const sid=/^s\d+$/.test(String(current.id))?String(current.id).slice(1):'';
  if(!sid || !current.config.sheet_id){ box.innerHTML='<span class="muted">Choose a spreadsheet and Save — then you can also write past conversations into it.</span>'; return; }
  const fd=new FormData(); fd.append('action','sheet_status'); fd.append('step',sid); fd.append('csrf_token',CSRF);
  const d=await (await fetch(location.href,{method:'POST',body:fd})).json().catch(()=>({ok:false,error:'No answer.'}));
  if(!d.ok){ box.innerHTML='<span class="muted">'+esc(d.error||'')+'</span>'; return; }
  const L=(d.last && !Array.isArray(d.last)) ? d.last : {};      // nothing written yet comes back as []
  const by={automation:'by the automation',button:'by hand (Write past conversations)','safety net':'by the background check','sync again':'by Sync again'}[L.by]||'';
  box.innerHTML=(typeof L.at==='string'?(L.ok?`<div class="sx-ok">✓ Last row written ${esc(L.at)}${by?' — '+by:''}</div>`:`<div class="sx-bad">✕ Last write failed ${esc(L.at)}: ${esc(L.error||'')}${d.hint?'<br><b>'+esc(d.hint)+'</b>':''}</div>`):'<div class="muted">Nothing written yet.</div>')
    +`<div class="sx-counts"><span class="sx-ok">✓ ${(d.written||0).toLocaleString()} in the sheet</span> · <span class="${d.pending?'sx-bad':'muted'}">${(d.pending||0).toLocaleString()} not yet</span>${d.auto===false?' · <span class="muted">writing automatically is off</span>':''}</div>`
    +`<div class="sx-acts"><button type="button" class="btn btn-ghost btn-sm" id="sx-back" ${d.pending?'':'disabled'}>⤓ Write past conversations (${d.pending})</button>`
    +`<span class="muted">Everyone who is not in the sheet yet — each once.</span>`
    +`<button type="button" class="btn btn-ghost btn-sm" id="sx-resync" ${(d.written||d.pending)?'':'disabled'}>↻ Sync again — rewrite the sheet</button>`
    +`<span class="muted">Empties the tab and writes everyone again, as they are now and with the current columns — after adding columns, or if rows were deleted.</span></div>`
    +`<div class="muted" style="font-size:11.5px;margin-top:8px">Rows are also written automatically, following “Who to write”: when a conversation reaches this step, and in the background for anyone missed (after they finish, or 30 minutes quiet). Save after changing who.</div>`;
  const b=document.getElementById('sx-back');
  if(b) b.onclick=async()=>{
    if(!confirm('Write '+d.pending+' past conversation(s) into “'+(current.config.sheet_name||'the sheet')+'”?')) return;
    b.disabled=true; b.textContent='Writing…';
    const f2=new FormData(); f2.append('action','sheet_backfill'); f2.append('step',sid); f2.append('csrf_token',CSRF);
    const r=await (await fetch(location.href,{method:'POST',body:f2})).json().catch(()=>({ok:false,error:'No answer.'}));
    alert(r.ok?('✓ Wrote '+r.written+' row(s).'+(r.left?' '+r.left+' left — press again.':'')):('✕ '+(r.error||'Failed')+(r.hint?'\n\n'+r.hint:'')+(r.written?'\n\n'+r.written+' were written before it stopped.':'')));
    sxLive();
  };
  const rs=document.getElementById('sx-resync');
  if(rs) rs.onclick=async()=>{
    const tab=current.config.sheet_tab||'the tab';
    if(!confirm('Sync again?\n\nThis EMPTIES “'+tab+'” in “'+(current.config.sheet_name||'the spreadsheet')+'” — including anything you typed there by hand — and writes everyone who belongs in it again ('+((d.written||0)+(d.pending||0))+' people).')) return;
    rs.disabled=true; rs.textContent='Syncing…';
    const f3=new FormData(); f3.append('action','sheet_resync'); f3.append('step',sid); f3.append('csrf_token',CSRF);
    const r=await (await fetch(location.href,{method:'POST',body:f3})).json().catch(()=>({ok:false,error:'No answer.'}));
    alert(r.ok?('✓ The sheet was emptied and '+r.written+' row(s) written again.'+(r.left?' '+r.left+' left — press Write past conversations.':'')):('✕ '+(r.error||'Failed')+(r.hint?'\n\n'+r.hint:'')));
    sxLive();
  };
}
async function loadSheetTabs(id, selected){
  const sel=document.getElementById('sx-tab'), st=document.getElementById('sx-status');
  if(!sel) return;
  sel.innerHTML='<option>Loading tabs…</option>';
  try{
    const r=await fetch('google_sheet.php?action=tabs&id='+encodeURIComponent(id)); const d=await r.json();
    if(!d.ok){ sel.innerHTML='<option value="">— could not read —</option>'; if(st) st.textContent='✕ '+(d.error||''); return; }
    sel.innerHTML=(d.tabs||[]).map(t=>`<option value="${t.replace(/"/g,'&quot;')}" ${t===selected?'selected':''}>${t}</option>`).join('');
    if(!selected && d.tabs && d.tabs.length){ current.config.sheet_tab=d.tabs[0]; }
    if(st) st.textContent=d.title?('Connected to “'+d.title+'”'):'';
    renderKeepPanel(false);
  }catch(e){ sel.innerHTML='<option value="">— error —</option>'; }
}

/* ── "Send on": which channel a sending step uses ── */
function sendOnForm(n){
  if(!SENDING_TYPES.includes(n.type) || SEND_CHANNELS.length < 2) return '';
  const v = (n.config||{}).send_on || '';
  return `<div class="mt16" style="border-top:1px solid var(--line);padding-top:10px"><label><span class="lbl">Send on</span>
      <select data-k="send_on"><option value="" ${v===''?'selected':''}>Where the conversation started</option>
      ${SEND_CHANNELS.map(ch=>`<option value="${ch}" ${v===ch?'selected':''}>${CH_NAME[ch]}</option>`).join('')}</select></label>
    <div class="hint">${v ? 'If they have no '+CH_NAME[v]+' yet, the step takes its <b>Not reachable</b> exit — wire it, for example, to a question asking for their number.' : 'Messenger and Instagram allow free messages for 24 hours after their last message; WhatsApp needs a template outside that.'}</div></div>`;
}

/* ── "Also start when…": the flow's extra triggers ── */
let TRIGS = []; try { TRIGS = JSON.parse(document.getElementById('extra_triggers').value || '[]'); } catch(e) { TRIGS = []; }
function trigSync(){ document.getElementById('extra_triggers').value = JSON.stringify(TRIGS); scheduleSave(); }
function trigAdd(){ const k=document.getElementById('trig-add').value; if(!k) return; TRIGS.push({kind:k, config:{}, active:1}); trigRender(); trigSync(); }
function trigDel(i){ TRIGS.splice(i,1); trigRender(); trigSync(); }
function trigAdDrop(i, key, id){ const c = TRIGS[i].config = TRIGS[i].config || {}; c[key] = (c[key]||[]).filter(x => x !== id); trigRender(); trigSync(); }
function trigSet(i, key, val){ TRIGS[i].config = TRIGS[i].config || {}; TRIGS[i].config[key] = val; trigSync(); }
function trigRender(){
  const box = document.getElementById('trig-list'); if(!box) return;
  if(!TRIGS.length){ box.innerHTML = '<p class="text-muted" style="font-size:12.5px;margin:0">No extra triggers — this automation starts only from the trigger above.</p>'; return; }
  box.innerHTML = TRIGS.map((t,i)=>{
    const k = TRIG_KINDS[t.kind] || {label:t.kind, cfg:''}, c = t.config || {};
    const list = v => Array.isArray(v) ? v.join(', ') : (v||'');
    let f = '';
    if(k.cfg==='keywords' || k.cfg==='posts') f += `<input placeholder="${k.cfg==='posts'?'Keywords (optional — any comment if empty)':'Keywords, comma-separated'}" value="${esc(list(c.keywords))}" onchange="trigSet(${i},'keywords',this.value.split(',').map(s=>s.trim()).filter(Boolean))">
        <select onchange="trigSet(${i},'match_type',this.value)">${[['contains','contains'],['exact','is exactly'],['starts','starts with']].map(([v,l])=>`<option value="${v}" ${(c.match_type||'contains')===v?'selected':''}>${l}</option>`).join('')}</select>`;
    if(k.cfg==='posts') f += `<select multiple size="3" title="Only these posts (none chosen = every post)" onchange="trigSet(${i},'posts',[...this.selectedOptions].map(o=>o.value))">${RECENT_POSTS.filter(p=>(t.kind==='ig_comment')===(p.pl==='ig')).map(p=>`<option value="${esc(p.id)}" ${(c.posts||[]).includes(p.id)?'selected':''}>${esc(p.txt||p.id)}</option>`).join('')}</select>
        <input placeholder="…or post ids" value="${esc(list((c.posts||[]).filter(id=>!RECENT_POSTS.some(p=>p.id===id))))}" onchange="trigSet(${i},'posts',[...new Set([...(TRIGS[${i}].config.posts||[]).filter(id=>RECENT_POSTS.some(p=>p.id===id)), ...this.value.split(',').map(s=>s.trim()).filter(Boolean)])])">`;
    if(k.cfg==='ads') { const L=c.labels||{}, camps=c.campaign_ids||[], ads=c.ad_ids||[];
      f += `<button type="button" class="btn btn-primary btn-sm" onclick="adpOpen(${i})">Choose from Ads Manager</button>`
        + `<span class="adp-chosen" style="margin:0">${camps.map(x=>`<span class="adp-chip"><b>Campaign</b>${esc(L[x]||x)}<button type="button" aria-label="Remove" onclick="trigAdDrop(${i},'campaign_ids','${esc(x)}')">&times;</button></span>`).join('')}${ads.map(x=>`<span class="adp-chip"><b>Ad</b>${esc(L[x]||x)}<button type="button" aria-label="Remove" onclick="trigAdDrop(${i},'ad_ids','${esc(x)}')">&times;</button></span>`).join('')}</span>`
        + `<span class="hint">${camps.length||ads.length?'Only these ads (and new ads in the chosen campaigns).':'Any ad — or choose campaigns and ads.'}</span>`; }
    if(k.cfg==='forms') f += META_FORMS.length ? `<select multiple size="3" onchange="trigSet(${i},'forms',[...this.selectedOptions].map(o=>o.value))">${META_FORMS.map(fm=>`<option value="${esc(fm.id)}" ${(c.forms||[]).includes(fm.id)?'selected':''}>${esc(fm.name)}</option>`).join('')}</select><span class="hint">none chosen = every form</span>` : '<span class="hint">Connect lead forms in CRM → Facebook &amp; Instagram.</span>';
    if(k.cfg==='order') f += `<input type="number" min="0" step="any" style="width:130px" placeholder="Minimum total" value="${c.min_total?esc(String(c.min_total)):''}" onchange="trigSet(${i},'min_total',+this.value||0)">
        <input placeholder="Only orders with these products (optional)" value="${esc(list(c.contains))}" onchange="trigSet(${i},'contains',this.value.split(',').map(s=>s.trim()).filter(Boolean))">
        <span class="hint">Steps can use {{order_number}}, {{total}}, {{items}}, {{tracking_url}}, {{order_url}}</span>`;
    if(k.cfg==='stage') f += `<select onchange="trigSet(${i},'stage_id',+this.value)"><option value="0">— choose a stage —</option>${CRM_STAGES.map(st=>`<option value="${st.id}" ${+c.stage_id===st.id?'selected':''}>${esc(st.name)}</option>`).join('')}</select>`;
    return `<div class="trig-row"><strong>${esc(k.label)}</strong><span class="trig-cfg">${f}</span><button type="button" class="btn-link" style="color:var(--danger)" onclick="trigDel(${i})">Remove</button></div>`;
  }).join('');
}
trigRender();

function onTrig(init){ const v=document.getElementById('trigger_type').value; const k=v==='keyword';
  // A Messenger / Instagram / comment / lead form / CRM stage trigger: it becomes the first "Also start when…" row, where its settings live.
  const x=v.startsWith('x:'); const xh=document.getElementById('trig-x-hint'); if(xh) xh.hidden=!x;
  if(x && !init && typeof TRIGS!=='undefined'){ const kind=v.slice(2), at=TRIGS.findIndex(t=>t.kind===kind);
    const row = at>=0 ? TRIGS.splice(at,1)[0] : {kind, config:{}, active:1}; row.active=1; TRIGS.unshift(row); trigRender(); trigSync(); } document.getElementById('kw-wrap').style.display=k?'':'none'; document.getElementById('mt-wrap').style.display=k?'':'none';
  const sw=document.getElementById('sheet-wrap'); if(sw) sw.style.display=v==='google_sheet'?'block':'none';
  const aw=document.getElementById('ad-wrap');    if(aw) aw.style.display=v==='ad'?'block':'none';
  const lw=document.getElementById('link-wrap');  if(lw) { lw.style.display=v==='link'?'block':'none'; if(v==='link') lkSync(); }
  const bw=document.getElementById('btn-wrap');   if(bw) bw.style.display=v==='button'?'block':'none';
  if(typeof trigCard==='function') trigCard();
  const s=canvas.querySelector('.node.start .node-body'); if(s)s.innerHTML=summary(start); }

/* The link / QR code of a "clicks a link" automation, built as it is typed. */
function lkSync(){
  const t=document.getElementById('lk-text'); if(!t) return;
  const ln=document.getElementById('lk-line'), opt=ln && ln.tagName==='SELECT' ? ln.options[ln.selectedIndex] : ln;
  const d=opt ? (opt.getAttribute('data-d')||'') : '';
  const url='https://wa.me/'+d+'?text='+encodeURIComponent(t.value.trim());
  document.getElementById('lk-url').textContent=url;
  const qr='https://api.qrserver.com/v1/create-qr-code/?size=480x480&margin=8&data='+encodeURIComponent(url);
  document.getElementById('lk-qr').src=qr; document.getElementById('lk-dl').href=qr+'&download=1'; document.getElementById('lk-try').href=url;
  const code=document.getElementById('lk-code').value;
  document.getElementById('lk-warn').hidden = t.value.toUpperCase().includes('#'+code);
}
function lkCopy(b){ navigator.clipboard.writeText(document.getElementById('lk-url').textContent).then(()=>{ const x=b.textContent; b.textContent='Copied'; setTimeout(()=>b.textContent=x,1500); }); }

/* The ad list only matters once "Specific ads" is chosen — showing a checklist under an
   unselected radio invites people to tick things that will be ignored on save. */
function onAdMode(){
  const picked=document.querySelector('input[name="ad_mode"]:checked');
  const list=document.getElementById('ad-list');
  if(list) list.style.display = (picked && picked.value==='ads') ? 'block' : 'none';
}

/* ── serialize ── */
/* The canvas as the server expects it. Shared by the Save button and the auto-save, so the
   two can never disagree about what is being sent. */
function serialize(){
  return JSON.stringify({
    start: {x:start.x, y:start.y, next: start.outputs.next || null},
    nodes: Object.values(nodes).map(n => ({id:n.id, type:n.type, x:n.x, y:n.y, config:n.config, outputs:n.outputs}))
  });
}
document.getElementById('flow-form').addEventListener('submit',()=>{
  clearTimeout(SAVE_T);            // the explicit save wins over a pending auto-save
  DIRTY = false;
  document.getElementById('flow_json').value = serialize();
});

/* ── init ── */
/* stats is carried through deliberately: this rebuilds each node field by field, and
   leaving it out meant the per-node reached/stopped counters never appeared on load —
   only after an autosave round-trip, by which point you had already edited something. */
INIT_NODES.forEach(n=>{ nodes[n.id]={id:n.id,type:n.type,x:n.x,y:n.y,config:n.config||{},outputs:n.outputs||{},stats:n.stats||null}; const m=n.id.match(/^s(\d+)$/); });
onTrig(true); render();
// Open with the whole flow visible instead of scrolled off the right edge.
zoomFit();
window.addEventListener('resize',()=>redraw());
<?php if (($_GET['embed'] ?? '') === '1'): ?>
/* Opened inside the campaign form: only the board, full size. The campaign page around it has
   the title and the Done button, and asks this page to save before it closes. */
document.body.classList.add('canvas-focus', 'embed');
{ const fb = document.getElementById('btn-focus'); if (fb) fb.hidden = true; }
toggleFocus = function(){};
window.addEventListener('resize', () => redraw());
setTimeout(() => { window.dispatchEvent(new Event('resize')); zoomFit(); }, 50);
<?php endif; ?>
</script>

<!-- ── Ad picker: ad account → campaigns → ads ── -->
<div class="modal-back" id="m-adp">
  <div class="modal adp-modal">
    <h2>Choose ads</h2>
    <p class="text-muted" style="font-size:12.5px;margin:-6px 0 12px">Tick a whole campaign (its new ads count too), or open it and tick single ads.</p>
    <div class="adp-top">
      <select id="adp-acc" aria-label="Ad account"></select>
      <input type="search" id="adp-q" placeholder="Search campaigns or ads" aria-label="Search">
      <label class="adp-run"><input type="checkbox" id="adp-active"> Running only</label>
    </div>
    <div id="adp-body" class="adp-body"><p class="text-muted">Loading…</p></div>
    <div class="modal-actions" style="align-items:center">
      <span id="adp-count" class="text-muted" style="font-size:12.5px;margin-inline-end:auto"></span>
      <button type="button" class="btn btn-ghost" onclick="adpClose()">Cancel</button>
      <button type="button" class="btn btn-primary" onclick="adpApply()">Use these</button>
    </div>
  </div>
</div>
<style>
.sx-live{margin-top:12px;padding:10px;border:1px solid var(--line);border-radius:8px;font-size:12.5px;line-height:1.5;overflow-wrap:anywhere}
.sx-live .sx-ok{color:var(--tint-green-ink,#166534)}
.sx-live .sx-bad{color:var(--danger,#b91c1c)}
.sx-live .sx-counts{margin-top:6px;font-weight:600}
.sx-live .sx-acts{margin-top:8px;display:flex;flex-direction:column;align-items:flex-start;gap:4px}
.sx-live .sx-acts .muted{font-size:11.5px;margin-bottom:6px}
  .adp-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0 8px}
  .adp-chosen{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}
  .adp-chip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:999px;padding:4px 6px 4px 10px;font-size:12.5px;background:var(--white)}
  .adp-chip b{font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted,#6b7280)}
  .adp-chip button{border:0;background:none;cursor:pointer;color:var(--muted,#6b7280);font-size:15px;line-height:1;padding:0 4px}
  .adp-modal{max-width:720px}
  .adp-top{display:grid;grid-template-columns:1.1fr 1fr auto;gap:8px;align-items:center;margin-bottom:10px}
  @media (max-width:640px){.adp-top{grid-template-columns:1fr}}
  .adp-run{display:flex;gap:6px;align-items:center;font-size:12.5px;white-space:nowrap}.adp-run input{width:auto}
  .adp-body{max-height:52vh;overflow-y:auto;border:1px solid var(--line);border-radius:10px}
  .adp-camp{border-bottom:1px solid var(--line)}.adp-camp:last-child{border-bottom:0}
  .adp-row{display:flex;gap:10px;align-items:center;padding:10px 12px}
  .adp-row input[type=checkbox]{width:auto;flex:0 0 auto}
  .adp-row .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .adp-row .st{font-size:11px;border-radius:999px;padding:2px 8px;background:var(--paper,#f3f4f6);color:var(--muted,#6b7280);white-space:nowrap}
  .adp-row .st.on{background:#dcfce7;color:#166534}
  .adp-ads{padding:0 12px 8px 40px}
  .adp-ads .adp-row{padding:6px 0}
  .adp-ads img{width:34px;height:34px;border-radius:6px;object-fit:cover;background:var(--paper,#f3f4f6);flex:0 0 auto}
  .adp-ads .sub{font-size:11.5px;color:var(--muted,#6b7280)}
</style>
<script>
/* The ad picker. Its choices live in the hidden #ad-pick field: {campaigns:[ids], ads:[ids], labels:{id:name}}. */
let adpPick = (()=>{ try { const p = JSON.parse(document.getElementById('ad-pick').value||'{}'); return {campaigns:p.campaigns||[], ads:p.ads||[], labels:p.labels||{}}; } catch(e){ return {campaigns:[],ads:[],labels:{}}; } })();
let adpWork = null, adpCamps = [], adpAdsOf = {};
const adpEsc = s => String(s==null?'':s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function adpGet(q){ try { const r = await fetch('automation_edit.php?id=<?= (int) $id ?>&' + q); return await r.json(); } catch(e){ return {ok:false, error:'Could not reach Revenect.'}; } }
function adpChips(){
  const box = document.getElementById('adp-chosen'); if (!box) return;
  const L = adpPick.labels || {};
  box.innerHTML = adpPick.campaigns.map(c => `<span class="adp-chip"><b>Campaign</b>${adpEsc(L[c]||c)}<button type="button" aria-label="Remove" onclick="adpDrop('campaigns','${c}')">&times;</button></span>`).join('')
                + adpPick.ads.map(a => `<span class="adp-chip"><b>Ad</b>${adpEsc(L[a]||a)}<button type="button" aria-label="Remove" onclick="adpDrop('ads','${a}')">&times;</button></span>`).join('');
  document.getElementById('ad-pick').value = JSON.stringify(adpPick);
}
function adpDrop(kind, id){ adpPick[kind] = adpPick[kind].filter(x => x !== id); adpChips(); if (typeof scheduleSave === 'function') scheduleSave(); }
let adpTarget = null;     // null: the WhatsApp ad trigger above · a number: that extra (Messenger / Instagram) trigger
async function adpOpen(target){
  adpTarget = (typeof target === 'number') ? target : null;
  if (adpTarget === null) adpWork = JSON.parse(JSON.stringify(adpPick));
  else { const c = (TRIGS[adpTarget] && TRIGS[adpTarget].config) || {}; adpWork = {campaigns:[...(c.campaign_ids||[])], ads:[...(c.ad_ids||[])], labels:{...(c.labels||{})}}; }
  document.getElementById('m-adp').classList.add('open');
  const sel = document.getElementById('adp-acc'), body = document.getElementById('adp-body');
  if (!sel.options.length) {
    body.innerHTML = '<p class="text-muted" style="padding:12px">Loading your ad accounts…</p>';
    const d = await adpGet('adp=accounts');
    if (!d.ok || !d.accounts.length) {
      body.innerHTML = '<div style="padding:14px;font-size:13px">No Meta ad account is connected yet. Connect one in <a href="social.php#ads">Settings → Facebook &amp; Instagram → Ad accounts</a> (a System User token is easiest), then come back here.</div>';
      return;
    }
    sel.innerHTML = d.accounts.map(a => `<option value="${adpEsc(a.id)}">${adpEsc(a.name)}</option>`).join('');
    sel.onchange = adpLoad;
  }
  adpLoad();
}
function adpClose(){ document.getElementById('m-adp').classList.remove('open'); }
async function adpLoad(){
  const body = document.getElementById('adp-body'), acc = document.getElementById('adp-acc').value;
  body.innerHTML = '<p class="text-muted" style="padding:12px">Loading campaigns…</p>';
  const d = await adpGet('adp=campaigns&account=' + encodeURIComponent(acc));
  if (!d.ok) { body.innerHTML = `<p style="padding:12px;color:var(--danger)">${adpEsc(d.error||'Could not load.')}</p>`; return; }
  adpCamps = d.campaigns; adpAdsOf = {};
  adpRender();
}
function adpRender(){
  const body = document.getElementById('adp-body');
  const q = document.getElementById('adp-q').value.trim().toLowerCase(), act = document.getElementById('adp-active').checked;
  const list = adpCamps.filter(c => (!act || c.active) && (!q || c.name.toLowerCase().includes(q) || (adpAdsOf[c.id]||[]).some(a => a.name.toLowerCase().includes(q))));
  body.innerHTML = list.length ? list.map(c => {
    const whole = adpWork.campaigns.includes(c.id), ads = adpAdsOf[c.id];
    const nAds = ads ? ads.filter(a => adpWork.ads.includes(a.id)).length : 0;
    return `<div class="adp-camp" data-c="${c.id}">
      <div class="adp-row"><input type="checkbox" ${whole?'checked':''} onchange="adpWhole('${c.id}',this.checked)" aria-label="Whole campaign">
        <span class="nm" title="${adpEsc(c.name)}"><strong>${adpEsc(c.name)}</strong>${nAds && !whole ? ` <span class="text-muted">· ${nAds} ad${nAds>1?'s':''} chosen</span>`:''}</span>
        <span class="st ${c.active?'on':''}">${adpEsc(c.status)}</span>
        <button type="button" class="btn btn-ghost btn-sm" onclick="adpToggleAds('${c.id}')">${ads && ads._open ? 'Hide ads' : 'Ads ▾'}</button></div>
      ${ads && ads._open ? `<div class="adp-ads">${ads.length ? ads.filter(a => !q || a.name.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)).map(a => `
        <label class="adp-row"><input type="checkbox" ${whole||adpWork.ads.includes(a.id)?'checked':''} ${whole?'disabled':''} onchange="adpAd('${a.id}',this.checked)">
          ${a.thumb?`<img src="${adpEsc(a.thumb)}" alt="">`:'<img alt="">'}
          <span class="nm"><span>${adpEsc(a.name)}</span><br><span class="sub">${adpEsc(a.adset)}</span></span>
          <span class="st ${a.active?'on':''}">${adpEsc(a.status)}</span></label>`).join('') : '<p class="text-muted" style="font-size:12.5px">No ads in this campaign.</p>'}</div>` : ''}
    </div>`;
  }).join('') : '<p class="text-muted" style="padding:12px">No campaigns match.</p>';
  const n = adpWork.campaigns.length, m = adpWork.ads.length;
  document.getElementById('adp-count').textContent = (n||m) ? `${n} campaign${n===1?'':'s'}, ${m} single ad${m===1?'':'s'} chosen` : 'Nothing chosen yet';
}
async function adpToggleAds(cid){
  const c = adpCamps.find(x => x.id === cid);
  if (adpAdsOf[cid]) { adpAdsOf[cid]._open = !adpAdsOf[cid]._open; adpRender(); return; }
  adpAdsOf[cid] = []; adpAdsOf[cid]._open = true; adpRender();
  const d = await adpGet('adp=ads&account=' + encodeURIComponent(document.getElementById('adp-acc').value) + '&campaign=' + cid + '&campaign_name=' + encodeURIComponent(c ? c.name : ''));
  if (!d.ok) { showToast(d.error || 'Could not load the ads.', true); delete adpAdsOf[cid]; adpRender(); return; }
  adpAdsOf[cid] = d.ads; adpAdsOf[cid]._open = true;
  d.ads.forEach(a => adpWork.labels[a.id] = a.name);
  adpRender();
}
function adpWhole(cid, on){
  const c = adpCamps.find(x => x.id === cid);
  adpWork.campaigns = adpWork.campaigns.filter(x => x !== cid);
  if (on) { adpWork.campaigns.push(cid); adpWork.labels[cid] = c ? c.name : cid;
            // its single ads are covered by the whole campaign
            if (adpAdsOf[cid]) adpWork.ads = adpWork.ads.filter(a => !adpAdsOf[cid].some(x => x.id === a)); }
  adpRender();
}
function adpAd(aid, on){ adpWork.ads = adpWork.ads.filter(x => x !== aid); if (on) adpWork.ads.push(aid); adpRender(); }
function adpApply(){
  if (adpTarget !== null) {          // an extra trigger: keep the choice on it
    const t = TRIGS[adpTarget]; if (t) { t.config = t.config || {}; t.config.campaign_ids = adpWork.campaigns; t.config.ad_ids = adpWork.ads;
      const keep = {}; [...adpWork.campaigns, ...adpWork.ads].forEach(id => { if (adpWork.labels[id]) keep[id] = adpWork.labels[id]; }); t.config.labels = keep; }
    adpClose(); trigRender(); trigSync(); if (typeof scheduleSave === 'function') scheduleSave(); return;
  }
  adpPick = adpWork; adpChips(); adpClose();
  const r = document.querySelector('input[name="ad_mode"][value="ads"]'); if (r) { r.checked = true; onAdMode(); }
  if (typeof scheduleSave === 'function') scheduleSave();
}
document.getElementById('adp-q').addEventListener('input', () => adpRender());
document.getElementById('adp-active').addEventListener('change', () => adpRender());
adpChips();
</script>
<!-- ── Trigger picker: "Start automation when…" ── -->
<div class="modal-back" id="m-trig">
  <div class="modal tp-modal" role="dialog" aria-labelledby="tp-h">
    <div class="tp-head"><h2 id="tp-h">Start automation when…</h2>
      <input type="search" id="tp-q" placeholder="Search triggers" aria-label="Search triggers"></div>
    <div class="tp-grid">
      <nav class="tp-nav" id="tp-nav"></nav>
      <div class="tp-list" id="tp-list"></div>
    </div>
  </div>
</div>
<script>
/* The trigger picker reads the trigger <select> (its groups and options) and writes back to it. */
const TP_DESC = {
  keyword:'They send a message with a word you choose', welcome:'Someone writes to you for the first time',
  default:'A message nothing else answered', ad:'They tap your click-to-WhatsApp ad',
  link:'They open your wa.me link or scan its QR code', button:'They tap a template or reply button',
  google_sheet:'A new row is added to a Google Sheet',
  'x:messenger_keyword':'A Messenger message with a word you choose', 'x:messenger_first':'Someone messages your Page for the first time',
  'x:messenger_any':'Any Messenger message nothing else answers', 'x:messenger_ad':'They tap your click-to-Messenger ad',
  'x:instagram_keyword':'An Instagram message with a word you choose', 'x:instagram_first':'Someone DMs you on Instagram for the first time',
  'x:instagram_any':'Any Instagram message nothing else answers', 'x:instagram_story_reply':'They reply to your story',
  'x:instagram_story_mention':'They mention you in their story', 'x:instagram_ad':'They tap your click-to-Instagram ad',
  'x:fb_comment':'Someone comments on your Facebook post', 'x:ig_comment':'Someone comments on your post or reel',
  'x:lead_form':'Someone submits your Meta lead form', 'x:crm_stage':'A lead reaches a stage in your CRM'
};
const TP_ICON = {WhatsApp:'#25D366', Messenger:'#0866FF', Instagram:'#DD2A7B', Facebook:'#1877F2', Leads:'#7C3AED'};
function tpGroups(){
  const sel=document.getElementById('trigger_type'), out=[];
  [...sel.children].forEach(g => { if(g.tagName==='OPTGROUP') out.push({name:g.label, opts:[...g.children].map(o=>({v:o.value, t:o.textContent}))}); });
  return out;
}
let tpCur = 0;
function tpIco(group){ const c = TP_ICON[group] || '#64748B'; return `<span class="tp-dot" style="background:${c}">${group.slice(0,1)}</span>`; }
function tpRender(){
  const groups=tpGroups(), q=document.getElementById('tp-q').value.trim().toLowerCase(), cur=document.getElementById('trigger_type').value;
  document.getElementById('tp-nav').innerHTML = groups.map((g,i)=>`<button type="button" class="${!q&&i===tpCur?'on':''}" onclick="tpCur=${i};document.getElementById('tp-q').value='';tpRender()">${tpIco(g.name)}${esc(g.name)}</button>`).join('');
  const show = q ? groups.flatMap(g=>g.opts.map(o=>({...o,g:g.name}))).filter(o=>(o.t+' '+(TP_DESC[o.v]||'')+' '+o.g).toLowerCase().includes(q))
                 : (groups[tpCur]||{opts:[]}).opts.map(o=>({...o,g:groups[tpCur].name}));
  document.getElementById('tp-list').innerHTML = (q?'':`<div class="tp-sub"><b>${esc((groups[tpCur]||{}).name||'')}</b> — what starts this automation</div>`) +
    (show.length ? show.map(o=>`<button type="button" class="tp-item ${o.v===cur?'on':''}" onclick="tpPick('${o.v.replace(/'/g,"")}')">
      ${tpIco(o.g)}<span><small>${esc(o.g)}</small><b>${esc(o.t.replace(/^[^—]+ — /,''))}</b><em>${esc(TP_DESC[o.v]||'')}</em></span>${o.v===cur?'<i>Current</i>':''}</button>`).join('')
      : '<p class="text-muted" style="padding:10px">No trigger matches.</p>');
}
function tpOpen(){
  const groups=tpGroups(), cur=document.getElementById('trigger_type').value;
  tpCur = Math.max(0, groups.findIndex(g=>g.opts.some(o=>o.v===cur)));
  document.getElementById('tp-q').value=''; tpRender();
  document.getElementById('m-trig').classList.add('open'); setTimeout(()=>document.getElementById('tp-q').focus(), 30);
}
function tpPick(v){
  const sel=document.getElementById('trigger_type'); sel.value=v;
  sel.dispatchEvent(new Event('change', {bubbles:true}));
  document.getElementById('m-trig').classList.remove('open');
  if(typeof scheduleSave==='function') scheduleSave();
}
function trigCard(){
  const sel=document.getElementById('trigger_type'), o=sel.options[sel.selectedIndex]; if(!o) return;
  const g=o.parentElement && o.parentElement.label || '';
  document.getElementById('tc-ico').innerHTML=tpIco(g);
  document.getElementById('tc-grp').textContent=g;
  document.getElementById('tc-lbl').textContent=o.textContent.replace(/^[^—]+ — /,'');
}
document.getElementById('tp-q').addEventListener('input', tpRender);
trigCard();
</script>
<?php layout_footer(); ?>
