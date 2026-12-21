<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/activity.php';

/* Who did what in this account — every change made in the dashboard, and sign-ins.
   For the account's admins: a salesperson's own clicks are not theirs to audit. */
if (!is_client_admin()) {
    http_response_code(403);
    client_header('Activity log', 'settings', $CLIENT);
    echo '<div class="card" style="max-width:560px"><h2 style="margin-top:0">Activity log</h2><p class="text-muted">Only the account\'s admins can see who did what.</p></div>';
    layout_footer();
    exit;
}

client_header('Activity log', 'settings', $CLIENT);
page_head('Activity log');
?>
<p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">Every change made in this account — who, when, what it was done to, and what the page answered. Sign-ins too. Passwords and keys are never recorded.</p>
<?php activity_render((int) $CLIENT['id']); ?>
<?php layout_footer(); ?>
