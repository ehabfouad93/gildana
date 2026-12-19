<?php
declare(strict_types=1);
/**
 * A WhatsApp button on a landing page, through Revenect: records the click with its UTMs, then opens
 * WhatsApp on the account's own number with the message and a short ref (includes/wa_clicks.php).
 *   wa_go.php?k=<key>&to=<number>&text=<message>&utm_source=…&page=…&ref=…
 */
require_once __DIR__ . '/includes/config_loader.php';
require_once __DIR__ . '/includes/helpers.php';
require_once __DIR__ . '/includes/crypto.php';
require_once __DIR__ . '/includes/db.php';
require_once __DIR__ . '/includes/wa_clicks.php';
header('Referrer-Policy: no-referrer');
header('X-Robots-Tag: noindex');

$client = waclick_ready() ? waclick_client_from_key((string) ($_GET['k'] ?? '')) : null;
$nums = $client ? waclick_numbers($client) : [];
$to = preg_replace('/\D/', '', (string) ($_GET['to'] ?? ''));
if ($client && $to !== '' && function_exists('normalize_phone')) $to = normalize_phone($to, (string) ($client['default_country'] ?? '')) ?: $to;
// Only ever one of the account's own numbers: the page's number, else the account's first.
if (!in_array($to, $nums, true)) $to = $nums[0] ?? '';
$text = mb_substr(trim((string) ($_GET['text'] ?? '')), 0, 600);
if (!$client || $to === '') { http_response_code(404); exit('This WhatsApp link is not set up.'); }

$ref = waclick_create((int) $client['id'], $to, $_GET);
$msg = $ref !== '' ? trim($text . ($text !== '' ? "\n\n" : '') . '(ref ' . $ref . ')') : $text;
header('Cache-Control: no-store');
header('Location: https://wa.me/' . $to . ($msg !== '' ? '?text=' . rawurlencode($msg) : ''), true, 302);
