<?php
declare(strict_types=1);

/**
 * Meta calls this when someone submits a Facebook or Instagram lead form on a connected Page.
 *
 * Register it in the Meta app under Webhooks → Page → subscribe to `leadgen`, with the same verify
 * token as the WhatsApp webhook. The payload carries only ids — the answers are fetched with the
 * Page's own token in meta_process_lead(), so nothing sensitive rides on this request.
 *
 * Every POST must be signed with the platform Meta app's secret. Unlike the WhatsApp webhook there
 * is no "unsigned is accepted for now" mode: this endpoint creates leads and notifies salespeople,
 * and there has never been a version of it that anyone depended on without signatures.
 */

require_once __DIR__ . '/includes/config_loader.php';
require_once __DIR__ . '/includes/helpers.php';
require_once __DIR__ . '/includes/crypto.php';
require_once __DIR__ . '/includes/db.php';
require_once __DIR__ . '/includes/meta_leads.php';
require_once __DIR__ . '/includes/push.php';
require_once __DIR__ . '/includes/social.php';     // Messenger, Instagram Direct, comments
require_once __DIR__ . '/includes/automation.php';
require_once __DIR__ . '/includes/social_campaigns.php';   // Marketing Messages opt-ins

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $mode  = (string) ($_GET['hub_mode'] ?? '');
    $token = (string) ($_GET['hub_verify_token'] ?? '');
    if ($mode === 'subscribe' && hash_equals((string) config('webhook_verify_token'), $token)) {
        header('Content-Type: text/plain');
        echo (string) ($_GET['hub_challenge'] ?? '');
        exit;
    }
    http_response_code(403);
    exit('Verification failed');
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); exit; }

$raw    = (string) file_get_contents('php://input');
$secret = meta_cfg()['app_secret'];
$sig    = (string) ($_SERVER['HTTP_X_HUB_SIGNATURE_256'] ?? '');
if ($secret === '' || $sig === '' || !hash_equals('sha256=' . hash_hmac('sha256', $raw, $secret), $sig)) {
    http_response_code(401);
    exit('Bad signature');
}

$data = json_decode($raw, true);
$object = is_array($data) ? (string) ($data['object'] ?? '') : '';
if (!in_array($object, ['page', 'instagram'], true)) { http_response_code(200); exit('ignored'); }

$handled = 0;
/* Messages (Messenger on the Page object, Instagram Direct on the instagram object) and comments.
   The entry id is the Page id, or the Instagram account id. The same Page can be connected by more
   than one account (an agency and its client): each gets its own copy. */
$platform = $object === 'instagram' ? 'instagram' : 'messenger';
foreach ((array) ($data['entry'] ?? []) as $entry) {
    $owner = (string) ($entry['id'] ?? '');
    /* Instagram: remember that events arrive (per Page), and which account ids came that no Page
       claims — "Check Instagram" on the Facebook & Instagram page shows both. */
    if ($object === 'instagram' && $owner !== '') {
        require_once __DIR__ . '/includes/social_check.php';
        $mine = social_pages_for($owner, 'instagram');
        foreach ($mine as $pg) social_note_set('ig_event_' . (int) $pg['id'], date('Y-m-d H:i'));
        if (!$mine) { $u = json_decode(social_note('ig_unmatched'), true) ?: []; $u[$owner] = date('Y-m-d H:i'); social_note_set('ig_unmatched', json_encode(array_slice($u, -5, null, true))); }
    }
    foreach ((array) ($entry['messaging'] ?? []) as $ev) {
        if (!is_array($ev)) continue;
        foreach (social_pages_for($owner, $platform) as $page) {
            try { social_inbound_event($page, $platform, $ev); } catch (Throwable $e) { error_log('webhook_leads: ' . $e->getMessage()); }   // one bad event never drops the rest
            $handled++; social_mark_event($page);
        }
    }
    foreach ((array) ($entry['changes'] ?? []) as $change) {
        $f = (string) ($change['field'] ?? '');
        if (($object === 'page' && $f === 'feed') || ($object === 'instagram' && in_array($f, ['comments', 'live_comments'], true))) {
            foreach (social_pages_for($owner, $platform) as $page) {
                if (function_exists('social_comment_event')) {
                    try { social_comment_event($page, $object === 'instagram' ? 'ig' : 'fb', (array) ($change['value'] ?? [])); } catch (Throwable $e) { error_log('webhook_leads: ' . $e->getMessage()); }
                    $handled++; social_mark_event($page);
                }
            }
        }
    }
}

foreach ((array) ($data['entry'] ?? []) as $entry) {
    if ($object !== 'page') break;
    foreach ((array) ($entry['changes'] ?? []) as $change) {
        if (($change['field'] ?? '') !== 'leadgen') continue;
        $v = (array) ($change['value'] ?? []);
        $pageId = (string) ($v['page_id'] ?? $entry['id'] ?? '');
        $leadId = (string) ($v['leadgen_id'] ?? '');
        if ($pageId === '' || $leadId === '') continue;
        /* The same Page can be connected by more than one account (an agency and its client).
           Each gets the lead in its own CRM; the dedupe key is per account. */
        foreach (db_all("SELECT * FROM meta_pages WHERE page_id=? AND subscribed=1", [$pageId]) as $page) {
            meta_process_lead($page, $leadId, 'webhook', null, (string) ($v['form_id'] ?? ''));
            $handled++;
        }
    }
}
// Always 200 once the signature is good: Meta retries non-200s for hours, and a lead we could not
// read has been released for the poller to pick up, so a retry storm would only add noise.
http_response_code(200);
echo 'ok ' . $handled;
