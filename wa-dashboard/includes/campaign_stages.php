<?php
declare(strict_types=1);
/**
 * A campaign that continues into an automation, stage by stage: for every message the automation
 * sends or question it asks, how many of the campaign's people reached it, how many answered and
 * what they chose — and, for Excel, every person with their answer at every stage.
 *
 * The campaign's runs are the ones its follow-up enrolled: flow_runs.enrol_key "camp:<id>:<contact>".
 * Sends come from flow_messages (step_id, run_id); answers from reply_events (step_id, run_id),
 * written by reply_record_step() when the automation was waiting on that step.
 */
require_once __DIR__ . '/automation.php';

/** Step types that send the customer something, and those that wait for their answer. */
const CS_SENDS = ['text', 'image', 'template', 'buttons', 'question', 'ai_branch', 'ai_chat', 'list_msg', 'comment_dm', 'sms'];
const CS_ASKS  = ['template', 'buttons', 'question', 'ai_branch', 'ai_chat', 'list_msg', 'comment_dm'];

/** The automations a campaign continues into: [['flow' => row, 'button' => tapped text or '']]. */
function cs_rules(array $camp): array
{
    if (empty($camp['follow_flow_id'])) return [];
    $map = (string) $camp['follow_trigger'] === 'button' ? automation_campaign_buttons($camp) : [];
    $map = $map ?: ['' => (int) $camp['follow_flow_id']];
    $out = [];
    foreach ($map as $btn => $fid) {
        $f = db_row("SELECT * FROM flows WHERE id=? AND client_id=?", [(int) $fid, (int) $camp['client_id']]);
        if ($f) $out[] = ['flow' => $f, 'button' => (string) $btn];
    }
    return $out;
}

/** The automation's messaging steps in the order a person meets them (breadth-first from its start). */
function cs_steps(array $flow): array
{
    $all = [];
    foreach (db_all("SELECT * FROM flow_steps WHERE flow_id=?", [(int) $flow['id']]) as $s) $all[(int) $s['id']] = $s;
    // Reachable steps, in the order first found.
    $found = []; $q = [(int) $flow['first_step_id']];
    while ($q) {
        $id = array_shift($q);
        if (!$id || isset($found[$id]) || !isset($all[$id])) continue;
        $found[$id] = count($found);
        foreach (auto_step_targets($all[$id]) as $t) $q[] = $t;
    }
    /* Ordered by the longest way to reach each step, so a closing message reachable both straight
       from "No" and at the end of the "Yes" path comes last, not second. A loop can't run away:
       depths are relaxed at most once per step. */
    $depth = array_fill_keys(array_keys($found), 0);
    for ($k = 0, $n = count($found); $k < $n; $k++) {
        $changed = false;
        foreach (array_keys($found) as $id) foreach (auto_step_targets($all[$id]) as $t) {
            if (isset($depth[$t]) && $depth[$t] < $depth[$id] + 1 && $depth[$id] + 1 <= $n) { $depth[$t] = $depth[$id] + 1; $changed = true; }
        }
        if (!$changed) break;
    }
    $ids = array_keys($found);
    usort($ids, fn($a, $b) => [$depth[$a], $found[$a]] <=> [$depth[$b], $found[$b]]);
    $order = [];
    foreach ($ids as $id) if (in_array($all[$id]['type'], CS_SENDS, true)) $order[] = $all[$id];
    return $order;
}

/** One conversation's answers per step (older answers matched back to their step), cached per run. */
function cs_run_answers(int $runId, int $flowId): array
{
    static $cache = [], $steps = [];
    if (isset($cache[$runId])) return $cache[$runId];
    if (count($cache) > 2000) $cache = [];
    $steps[$flowId] ??= ($f = db_row("SELECT * FROM flows WHERE id=?", [$flowId])) ? cs_steps($f) : [];
    $list = db_all("SELECT step_id, body FROM reply_events WHERE run_id=? ORDER BY id", [$runId]);
    return $cache[$runId] = auto_answers_by_step($steps[$flowId], $list);
}

/** "Buttons: Which area?" — what a stage is, in a few words. */
function cs_label(array $step): string
{
    $cfg = auto_cfg($step);
    $words = ['text' => 'Message', 'image' => 'Picture', 'template' => 'Template', 'buttons' => 'Buttons', 'question' => 'Question',
              'ai_branch' => 'AI question', 'ai_chat' => 'AI chat', 'list_msg' => 'List', 'comment_dm' => 'Private reply', 'sms' => 'SMS'][$step['type']] ?? $step['type'];
    $txt = trim(preg_replace('/\s+/u', ' ', (string) ($cfg['body'] ?? $cfg['prompt'] ?? $cfg['text'] ?? $cfg['caption'] ?? $cfg['message'] ?? '')));
    return $words . ($txt !== '' ? ': ' . (mb_strlen($txt) > 60 ? mb_substr($txt, 0, 58) . '…' : $txt) : '');
}

/** SQL for the ids of the runs this campaign started in this automation, and its params. */
function cs_runs_sql(int $campId, int $flowId): array
{
    return ["SELECT id FROM flow_runs WHERE flow_id=? AND enrol_key LIKE ?", [$flowId, 'camp:' . $campId . ':%']];
}

/**
 * The numbers, per automation and stage.
 * [['flow','button','started','completed','waiting','stages' => [['step','label','asks','reached','failed','answered','waiting','choices' => [text => n]]]]]
 */
function campaign_stages(array $camp): array
{
    $out = [];
    $rx = function_exists('replies_ready') && replies_ready();
    foreach (cs_rules($camp) as $rule) {
        $f = $rule['flow'];
        [$rs, $rp] = cs_runs_sql((int) $camp['id'], (int) $f['id']);
        $runs = db_row("SELECT COUNT(*) n, SUM(status='completed') done, SUM(status IN ('waiting_input','waiting_timer','active','queued')) open, SUM(status='blocked') blk FROM flow_runs WHERE id IN ($rs)", $rp) ?: [];
        $stages = [];
        foreach (cs_steps($f) as $st) {
            $sid = (int) $st['id'];
            $sent = db_row("SELECT COUNT(DISTINCT run_id) n, COUNT(DISTINCT IF(status='failed', run_id, NULL)) bad FROM flow_messages WHERE step_id=? AND run_id IN ($rs)", array_merge([$sid], $rp)) ?: [];
            $ans = $rx ? (int) db_val("SELECT COUNT(DISTINCT run_id) FROM reply_events WHERE step_id=? AND run_id IN ($rs)", array_merge([$sid], $rp)) : 0;
            $wait = (int) db_val("SELECT COUNT(*) FROM flow_runs WHERE current_step_id=? AND status='waiting_input' AND id IN ($rs)", array_merge([$sid], $rp));
            $choices = [];
            if ($rx && in_array($st['type'], ['buttons', 'list_msg'], true)) {
                // Their latest answer at this step, per person.
                foreach (db_all("SELECT body, COUNT(*) n FROM reply_events WHERE id IN (SELECT MAX(id) FROM reply_events WHERE step_id=? AND run_id IN ($rs) GROUP BY run_id) GROUP BY body ORDER BY n DESC", array_merge([$sid], $rp)) as $c) {
                    $choices[(string) $c['body']] = (int) $c['n'];
                }
            }
            $stages[] = ['step' => $st, 'label' => cs_label($st), 'asks' => in_array($st['type'], CS_ASKS, true),
                         'reached' => (int) ($sent['n'] ?? 0), 'failed' => (int) ($sent['bad'] ?? 0), 'answered' => $ans, 'waiting' => $wait, 'choices' => $choices];
        }
        $out[] = ['flow' => $f, 'button' => $rule['button'], 'started' => (int) ($runs['n'] ?? 0), 'completed' => (int) ($runs['done'] ?? 0),
                  'waiting' => (int) ($runs['open'] ?? 0), 'blocked' => (int) ($runs['blk'] ?? 0), 'stages' => $stages];
    }
    return $out;
}

/**
 * Excel rows: one per campaign recipient — the campaign's own result and reply, then, for every
 * stage of every follow-up automation, what they answered there (every answer, oldest first),
 * or whether the stage reached them without an answer.
 */
function campaign_stages_rows(array $camp, string $extraWhere = '', array $extraP = []): array
{
    $rx = function_exists('replies_ready') && replies_ready();
    $data = campaign_stages($camp);
    $head = ['Name', 'Phone', 'Campaign status', 'Reply to the campaign', 'Automation', 'Automation status'];
    $cols = [];                                             // [flowId, stepId, asks]
    foreach ($data as $d) foreach ($d['stages'] as $i => $s) {
        $head[] = (count($data) > 1 ? $d['flow']['name'] . ' · ' : '') . 'Stage ' . ($i + 1) . ' · ' . $s['label'];
        $cols[] = [(int) $d['flow']['id'], (int) $s['step']['id'], $s['asks']];
    }
    $rows = [$head];
    // $extraWhere: the report's own filters, written against campaign_messages.
    $recip = db_all("SELECT campaign_messages.id, campaign_messages.contact_id, campaign_messages.status, COALESCE(campaign_messages.phone_e164, k.phone_e164) phone, k.name
                       FROM campaign_messages LEFT JOIN contacts k ON k.id=campaign_messages.contact_id
                      WHERE campaign_messages.campaign_id=?{$extraWhere} ORDER BY campaign_messages.id", array_merge([(int) $camp['id']], $extraP));
    $flowNames = []; foreach ($data as $d) $flowNames[(int) $d['flow']['id']] = (string) $d['flow']['name'];
    $statusWords = ['completed' => 'Finished', 'waiting_input' => 'Waiting for their answer', 'waiting_timer' => 'Waiting (timer)', 'active' => 'Running',
                    'queued' => 'Queued', 'stopped' => 'Stopped', 'blocked' => 'Blocked', 'failed' => 'Failed'];
    foreach ($recip as $r) {
        $cid = (int) $r['contact_id'];
        $campReply = $rx ? (string) db_val("SELECT GROUP_CONCAT(CONCAT(IF(kind='button','[button] ',''), body) ORDER BY id SEPARATOR ' | ') FROM reply_events WHERE campaign_message_id=?", [(int) $r['id']]) : '';
        $run = $cid ? db_row("SELECT id, flow_id, status FROM flow_runs WHERE enrol_key=? ORDER BY id DESC LIMIT 1", ['camp:' . (int) $camp['id'] . ':' . $cid]) : null;
        $row = [(string) $r['name'], (string) $r['phone'], (string) $r['status'], $campReply,
                $run ? ($flowNames[(int) $run['flow_id']] ?? '') : '', $run ? ($statusWords[$run['status']] ?? $run['status']) : 'Not started'];
        foreach ($cols as [$fid, $sid, $asks]) {
            if (!$run || (int) $run['flow_id'] !== $fid) { $row[] = ''; continue; }
            $ans = $rx ? implode(' | ', cs_run_answers((int) $run['id'], (int) $run['flow_id'])[$sid] ?? []) : '';
            if ($ans !== '') { $row[] = $ans; continue; }
            $st = db_val("SELECT status FROM flow_messages WHERE run_id=? AND step_id=? ORDER BY id DESC LIMIT 1", [(int) $run['id'], $sid]);
            $row[] = $st === null || $st === false ? '' : ($st === 'failed' ? '(not delivered)' : ($asks ? '(sent — no answer yet)' : '(sent)'));
        }
        $rows[] = $row;
    }
    return $rows;
}
