<?php
declare(strict_types=1);

/**
 * Where ANOTHER Meta app's copy of one number's events is sent, so that app's system stops
 * answering on it (Health check → "Stop another app on one number"; wa_app_mute()).
 *
 * It is webhook.php with one difference: a callback signed by some other app is accepted and
 * dropped, instead of refused (a refusal makes Meta retry it for days). One signed by the
 * account's own app is handled as always — so if Meta ever sends Revenect's own events here
 * too, nothing is lost.
 */
define('WEBHOOK_MUTE', true);
require __DIR__ . '/webhook.php';
