<?php
declare(strict_types=1);

/**
 * Email tracking: ?o=1&t=TOKEN is the open pixel; ?t=TOKEN&u=URL&s=SIG a tracked link, sent on to
 * the real address. The signature stops anyone using this as an open redirect to other sites.
 */
require_once __DIR__ . '/includes/bootstrap.php';
require_once __DIR__ . '/includes/email.php';

$token = (string) ($_GET['t'] ?? '');
$m = preg_match('/^[a-f0-9]{32}$/', $token) ? db_row("SELECT id, campaign_id, status, read_at FROM campaign_messages WHERE track_token=?", [$token]) : null;

$opened = function (?array $m): void {
    if (!$m) return;
    if ($m['read_at'] === null) {
        db_run("UPDATE campaign_messages SET read_at=NOW(), status=IF(status IN ('sent','delivered'),'read',status), updated_at=NOW() WHERE id=?", [(int) $m['id']]);
        campaign_refresh_counts((int) $m['campaign_id']);
    }
};

if (!empty($_GET['o'])) {
    $opened($m);
    header('Content-Type: image/gif');
    header('Cache-Control: no-store, max-age=0');
    echo base64_decode('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7');
    exit;
}

$url = (string) base64_decode(strtr((string) ($_GET['u'] ?? ''), '-_', '+/'), true);
$ok = $url !== '' && preg_match('~^https?://~i', $url) && hash_equals(email_sig($token, $url), (string) ($_GET['s'] ?? ''));
if (!$ok) { http_response_code(400); exit('This link is not valid.'); }
if ($m) {
    $opened($m);                                                   // a click is also an open (images may be blocked)
    db_run("UPDATE campaign_messages SET clicked_at=COALESCE(clicked_at, NOW()), click_count=click_count+1 WHERE id=?", [(int) $m['id']]);
    db_run("INSERT INTO email_clicks (message_id,campaign_id,url,created_at) VALUES (?,?,?,NOW())", [(int) $m['id'], (int) $m['campaign_id'], mb_substr($url, 0, 1000)]);
}
header('Location: ' . $url, true, 302);
