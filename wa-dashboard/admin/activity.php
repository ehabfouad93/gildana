<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/activity.php';

/* Every account's activity, and the platform admins' own: who did what, where. */
layout_header('Activity log', 'admin', 'activity');
page_head('Activity log');
?>
<p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">Every change made in every account and in these admin pages — who, when, what, and what the page answered. Rows marked <span class="pill gray">admin</span> were done by a platform admin inside the account.</p>
<?php activity_render(null); ?>
<?php layout_footer(); ?>
