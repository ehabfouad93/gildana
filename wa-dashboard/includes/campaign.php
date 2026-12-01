<?php
declare(strict_types=1);

/**
 * Campaign helpers: resolve template variables per contact and build the
 * WhatsApp `components` payload stored on each queued message.
 *
 * $varMap: { "1": {source:'static'|'name'|'attribute', value:'', fallback:''}, ... }
 */

// campaign_template_text() renders a template to readable text through the channel layer.
// Required explicitly rather than relying on automation.php having pulled it in first.
require_once __DIR__ . '/channel.php';

function campaign_resolve_value(array $spec, array $contact): string
{
    $source   = (string) ($spec['source'] ?? 'static');
    $value    = (string) ($spec['value'] ?? '');
    $fallback = trim((string) ($spec['fallback'] ?? ''));

    $out = '';
    if ($source === 'static') {
        $out = $value;
    } elseif ($source === 'name') {
        $out = trim((string) ($contact['name'] ?? ''));
    } elseif ($source === 'attribute') {
        $attrs = [];
        if (!empty($contact['attributes'])) {
            $decoded = is_array($contact['attributes']) ? $contact['attributes'] : json_decode((string) $contact['attributes'], true);
            if (is_array($decoded)) $attrs = $decoded;
        }
        $out = trim((string) ($attrs[$value] ?? ''));
    }

    if ($out === '') $out = ($fallback !== '' ? $fallback : 'Customer');
    // WhatsApp rejects newlines/tabs and 4+ consecutive spaces in params.
    $out = preg_replace('/[\r\n\t]+/', ' ', $out);
    $out = preg_replace('/ {4,}/', '   ', $out);
    return $out;
}

/**
 * Normalize a campaign's stored `variable_map` to the shared builder's config shape.
 *
 * Legacy campaigns stored a flat {"1":{...},"2":{...}} body-variable map; newer ones store
 * {vars, header_media, header_vars, header_loc, buttons}. Accept both so old campaigns and
 * reports keep working.
 */
function campaign_config(array $varMap): array
{
    if (isset($varMap['vars']) || isset($varMap['header_media']) || isset($varMap['header_vars'])
        || isset($varMap['header_loc']) || isset($varMap['buttons'])) {
        return $varMap;
    }
    return ['vars' => $varMap];   // legacy flat body-vars map
}

/**
 * Build the FULL template `components` array for one contact — header media/text, body
 * variables and dynamic buttons.
 *
 * Delegates to wa_build_components() (includes/whatsapp.php) so Campaigns, the bot canvas
 * and the Lead Qualifier all emit identical payloads. Previously this built BODY parameters
 * only, which made every template with an image header fail with Meta #132012.
 *
 * Header media is intentionally left in `link` form here: these components are rendered
 * once at campaign-creation time, and the worker swaps in a fresh media id at send time
 * (wa_apply_media_id) so scheduled campaigns can't ship an expired id.
 */
function campaign_components(array $varMap, array $tplComponents, array $contact): array
{
    return wa_build_components(
        $tplComponents,
        campaign_config($varMap),
        $contact,
        [],                                  // no client → keep links; the worker swaps in the id
        'campaign_resolve_value'             // campaigns also support contact attributes
    );
}

/**
 * A campaign template rendered to readable text, for the Inbox thread.
 *
 * The Cloud API is sent components (a body parameter list), not a sentence, so nothing in the
 * send path ever builds the string the customer actually reads. The personal channel already
 * had to build it — it has no approved templates and must send plain text — so this reuses
 * that renderer rather than growing a second one that could disagree with it.
 *
 * `campaign_resolve_value` is passed deliberately: campaigns can fill a variable from a
 * contact attribute, and the default resolver does not know about those, so omitting it would
 * log a thread that quietly differs from what was sent.
 *
 * @param array $tpl templates row (wa_name, components, body_text) — components may be a JSON
 *                   string, as it comes off the row, or already decoded
 * @return string '' when there is nothing renderable, so callers keep their own fallback
 */
function campaign_template_text(array $tpl, array $cfg, array $contact): string
{
    if (!$tpl) return '';
    $components = $tpl['components'] ?? [];
    if (is_string($components)) $components = json_decode($components, true) ?: [];
    if (!is_array($components)) $components = [];
    if (!$components && trim((string) ($tpl['body_text'] ?? '')) === '') return '';

    try {
        return channel_render_template_text(
            $components, $cfg, $contact, 'campaign_resolve_value', (string) ($tpl['body_text'] ?? ''));
    } catch (Throwable $e) {
        // A thread that reads "Template: name" is a small loss; a campaign worker that dies
        // mid-batch because a template had an odd shape is a large one.
        error_log('campaign_template_text failed: ' . $e->getMessage());
        return '';
    }
}

/**
 * Nudge a campaign's counters as individual messages change state.
 *
 * The full recount below re-scans every message of the campaign, which is fine at the end
 * of a run but costly to call repeatedly on a large campaign. This applies the delta
 * directly; campaign_refresh_counts() still runs afterwards and reconciles, so a missed or
 * doubled nudge self-corrects rather than drifting.
 */
function campaign_bump_counts(int $campaignId, string $field, int $delta = 1): void
{
    $allowed = ['sent_count', 'delivered_count', 'read_count', 'failed_count'];
    if (!in_array($field, $allowed, true) || $delta === 0) return;
    db_run("UPDATE campaigns SET {$field} = GREATEST(0, {$field} + ?) WHERE id = ?", [$delta, $campaignId]);
}

/** Recompute a campaign's status counters from its messages. Authoritative. */
function campaign_refresh_counts(int $campaignId): void
{
    $row = db_row(
        "SELECT
            COUNT(*) AS total,
            SUM(status IN ('sent','delivered','read'))       AS sent,
            SUM(status IN ('delivered','read'))              AS delivered,
            SUM(status = 'read')                             AS `read`,
            -- 'dead' (transient error, retries exhausted) and 'review' (sent once, outcome
            -- never confirmed) are both terminal for the campaign and both need a human, so
            -- they count as failed here and are listed on the Needs attention page.
            SUM(status IN ('failed','dead','review'))        AS failed,
            SUM(status IN ('queued','sending'))              AS pending
         FROM campaign_messages WHERE campaign_id = ?",
        [$campaignId]
    );
    if (!$row) return;

    db_run(
        "UPDATE campaigns SET total_count=?, sent_count=?, delivered_count=?, read_count=?, failed_count=? WHERE id=?",
        [(int) $row['total'], (int) $row['sent'], (int) $row['delivered'],
         (int) $row['read'], (int) $row['failed'], $campaignId]
    );

    // If nothing is pending and the campaign was sending, mark it completed.
    if ((int) $row['pending'] === 0) {
        db_run(
            "UPDATE campaigns SET status='completed', completed_at=COALESCE(completed_at,NOW())
             WHERE id=? AND status IN ('sending','queued')",
            [$campaignId]
        );
    }
}

/**
 * Render a plain-text campaign message for one contact (personal channel only).
 *
 * Cloud campaigns personalise through numbered template parameters ({{1}}, {{2}});
 * a personal number sends ordinary text, so it uses readable names instead —
 * {{name}}, {{phone}}, and any contact attribute by key.
 */
function campaign_render_text(string $body, array $contact): string
{
    $attrs = [];
    if (!empty($contact['attributes'])) {
        $decoded = is_array($contact['attributes'])
            ? $contact['attributes']
            : json_decode((string) $contact['attributes'], true);
        if (is_array($decoded)) $attrs = $decoded;
    }
    $map = ['name' => trim((string) ($contact['name'] ?? '')), 'phone' => (string) ($contact['phone_e164'] ?? '')];
    foreach ($attrs as $k => $v) if (is_scalar($v)) $map[strtolower((string) $k)] = (string) $v;

    return (string) preg_replace_callback('/\{\{\s*([a-z0-9_]+)\s*\}\}/i', function ($m) use ($map) {
        return $map[strtolower($m[1])] ?? '';
    }, $body);
}

/**
 * "July Promo" → "July Promo (copy)", then "(copy 2)" and so on.
 *
 * The same rule as flow_copy_name(), kept separate because campaigns and flows are
 * different tables with different owners; sharing one function would mean passing the
 * table name in, which is worse than eleven lines repeated.
 */
function campaign_copy_name(string $name, int $clientId): string
{
    $base = preg_replace('/\s*\(copy(?:\s+\d+)?\)$/u', '', trim($name));
    if ($base === '') $base = 'Untitled';
    $taken = array_column(db_all("SELECT name FROM campaigns WHERE client_id=?", [$clientId]), 'name');

    // 190 is the column width; leave room for the suffix rather than have MySQL truncate it.
    $fit = fn(string $suffix) => mb_substr($base, 0, 190 - mb_strlen($suffix)) . $suffix;

    $try = $fit(' (copy)');
    for ($n = 2; in_array($try, $taken, true) && $n < 200; $n++) $try = $fit(" (copy {$n})");
    return $try;
}

/** The lists a campaign went to (ids): list_ids when it has several, else list_id. */
function campaign_list_ids(array $camp): array
{
    $ids = array_values(array_filter(array_map('intval', (array) (json_decode((string) ($camp['list_ids'] ?? ''), true) ?: []))));
    if (!$ids && (int) ($camp['list_id'] ?? 0) > 0) $ids = [(int) $camp['list_id']];
    return $ids;
}

/** Their names, for screens: "October offer, Golf VIP". */
function campaign_list_names(array $camp): string
{
    $ids = campaign_list_ids($camp);
    if (!$ids) return '';
    $names = db_all("SELECT id, name FROM contact_lists WHERE id IN (" . implode(',', $ids) . ")");
    $by = array_column($names, 'name', 'id');
    return implode(', ', array_filter(array_map(fn($i) => (string) ($by[$i] ?? ''), $ids), 'strlen'));
}

/**
 * Everyone opted in on these lists, once each (someone on two lists gets one message).
 * Only people with a WhatsApp number.
 */
function campaign_audience(int $clientId, array $listIds, bool $countOnly = false)
{
    $ids = array_values(array_unique(array_filter(array_map('intval', $listIds))));
    if (!$ids) return $countOnly ? 0 : [];
    $in = implode(',', array_fill(0, count($ids), '?'));
    $where = "c.client_id=? AND c.opt_in_status='in' AND c.phone_e164 IS NOT NULL AND c.phone_e164 <> ''
              AND EXISTS (SELECT 1 FROM contact_list_members m WHERE m.contact_id=c.id AND m.list_id IN ($in))";
    $p = array_merge([$clientId], $ids);
    return $countOnly ? (int) db_val("SELECT COUNT(*) FROM contacts c WHERE $where", $p)
                      : db_all("SELECT c.* FROM contacts c WHERE $where ORDER BY c.id", $p);
}

/**
 * Send a campaign's failed messages again: back in the queue with a fresh attempt count, and
 * the campaign reopened so the worker picks them up (a finished campaign is never re-read).
 *
 * $ids: only these messages (a single row's Resend); null: every failed one. In bulk, messages
 * WhatsApp said can never reach that person (not on WhatsApp, an experiment group) and people
 * who opted out since are left alone — resending them buys the same error. "Sent, result never
 * confirmed" (review) is only resent when picked by hand, since it may have arrived.
 *
 * @return array{n:int, skipped:int}
 */
function campaign_resend(int $clientId, int $campaignId, ?array $ids = null): array
{
    $camp = db_row("SELECT * FROM campaigns WHERE id=? AND client_id=?", [$campaignId, $clientId]);
    if (!$camp || ($camp['channel'] ?? 'whatsapp') === 'sms') return ['n' => 0, 'skipped' => 0];
    $statuses = $ids ? "('failed','dead','review')" : "('failed','dead')";
    $rows = db_all("SELECT m.id, m.error_code, m.error_title, COALESCE(c.opt_in_status,'in') opt, c.email_status
                      FROM campaign_messages m LEFT JOIN contacts c ON c.id=m.contact_id
                     WHERE m.campaign_id=? AND m.client_id=? AND m.status IN $statuses"
                   . ($ids ? " AND m.id IN (" . implode(',', array_map('intval', $ids) ?: [0]) . ")" : ''), [$campaignId, $clientId]);
    $go = []; $skipped = 0;
    foreach ($rows as $r) {
        if ($r['opt'] === 'out') { $skipped++; continue; }
        // Email: an address that bounced or unsubscribed is never mailed again.
        if (($camp['channel'] ?? '') === 'email' && (!empty($r['email_status']) || $r['error_code'] === 'bounce')) { $skipped++; continue; }
        if (!$ids && function_exists('wa_error_explain') && wa_error_explain((string) $r['error_code'], (string) $r['error_title'])['action'] === 'never') { $skipped++; continue; }
        $go[] = (int) $r['id'];
    }
    if (!$go) return ['n' => 0, 'skipped' => $skipped];
    $in = implode(',', $go);
    db_run("UPDATE campaign_messages SET status='queued', attempt_count=0, next_attempt_at=NULL, claimed_by=NULL, claimed_at=NULL,
                   error_code=NULL, error_title=NULL, updated_at=NOW() WHERE id IN ($in)");
    db_run("DELETE FROM send_attempts WHERE campaign_message_id IN ($in)");
    db_run("UPDATE campaigns SET status='sending', completed_at=NULL, started_at=COALESCE(started_at,NOW()) WHERE id=? AND status IN ('completed','canceled','failed','sending','paused')", [$campaignId]);
    campaign_refresh_counts($campaignId);
    if (function_exists('trigger_worker')) trigger_worker();
    return ['n' => count($go), 'skipped' => $skipped];
}

/** Delete a campaign and its per-person results. Not while it is sending — pause or cancel it first. */
function campaign_delete(int $clientId, int $campaignId): array
{
    $camp = db_row("SELECT * FROM campaigns WHERE id=? AND client_id=?", [$campaignId, $clientId]);
    if (!$camp) return ['ok' => false, 'error' => 'That campaign is not there any more.'];
    if ($camp['status'] === 'sending') return ['ok' => false, 'error' => 'It is still sending — cancel it first, then delete it.'];
    // Replies stay in the Inbox; only their link to the campaign goes.
    try { db_run("DELETE FROM reply_events WHERE campaign_id=?", [$campaignId]); } catch (Throwable $e) {}
    db_run("DELETE FROM campaigns WHERE id=? AND client_id=?", [$campaignId, $clientId]);   // campaign_messages and send_attempts cascade
    return ['ok' => true, 'error' => ''];
}

/** Campaigns that finished but have messages queued again (a retry): back to sending, so the worker reads them. */
function campaign_reopen_queued(int $clientId): int
{
    return db_run("UPDATE campaigns SET status='sending', completed_at=NULL
                    WHERE client_id=? AND status IN ('completed','failed')
                      AND id IN (SELECT campaign_id FROM campaign_messages WHERE client_id=? AND status='queued')", [$clientId, $clientId]);
}
