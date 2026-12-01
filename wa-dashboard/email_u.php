<?php
declare(strict_types=1);

/**
 * Unsubscribe from a client's emails. GET shows one button; POST unsubscribes — also the one-click
 * POST Gmail and Yahoo send from their own "Unsubscribe" (List-Unsubscribe-Post).
 */
require_once __DIR__ . '/includes/bootstrap.php';
require_once __DIR__ . '/includes/email.php';

$token = (string) ($_GET['t'] ?? $_POST['t'] ?? '');
$m = preg_match('/^[a-f0-9]{32}$/', $token) ? db_row("SELECT m.*, c.name client_name FROM campaign_messages m JOIN clients c ON c.id=m.client_id WHERE m.track_token=?", [$token]) : null;
$done = false;
if ($m && $_SERVER['REQUEST_METHOD'] === 'POST') {
    if ($m['contact_id']) db_run("UPDATE contacts SET email_status='unsub', email_status_at=NOW() WHERE id=? AND client_id=? AND (email_status IS NULL OR email_status<>'bounced')", [(int) $m['contact_id'], (int) $m['client_id']]);
    db_run("UPDATE campaign_messages SET unsub_at=COALESCE(unsub_at, NOW()) WHERE id=?", [(int) $m['id']]);
    $done = true;
    if (isset($_POST['List-Unsubscribe'])) { http_response_code(200); exit('ok'); }     // the mailbox's one-click request
}
$name = $m ? (string) $m['client_name'] : '';
header('Content-Type: text/html; charset=utf-8');
?><!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Unsubscribe</title>
<style>body{margin:0;background:#f3f4f6;font:16px/1.5 Arial,sans-serif;color:#1f2937;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box}
.c{background:#fff;border-radius:14px;padding:28px;max-width:420px;width:100%;text-align:center;box-shadow:0 6px 24px rgba(0,0,0,.06)}
button{background:#1f2937;color:#fff;border:0;border-radius:8px;padding:12px 22px;font-size:15px;cursor:pointer}</style></head>
<body><div class="c">
<?php if (!$m): ?>
  <h1 style="font-size:20px">This link has expired</h1><p>Reply to the email and ask to be removed.</p>
<?php elseif ($done || $m['unsub_at']): ?>
  <h1 style="font-size:20px">You are unsubscribed</h1><p>You will not get more emails from <?= htmlspecialchars($name, ENT_QUOTES, 'UTF-8') ?>.</p>
<?php else: ?>
  <h1 style="font-size:20px">Unsubscribe?</h1><p>Stop getting emails from <strong><?= htmlspecialchars($name, ENT_QUOTES, 'UTF-8') ?></strong>.</p>
  <form method="post"><input type="hidden" name="t" value="<?= htmlspecialchars($token, ENT_QUOTES, 'UTF-8') ?>"><button>Unsubscribe</button></form>
<?php endif; ?>
</div></body></html>
