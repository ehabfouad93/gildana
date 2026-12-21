<?php
declare(strict_types=1);

require_once __DIR__ . '/../includes/bootstrap.php';
require_once __DIR__ . '/../includes/view.php';
require_once __DIR__ . '/../includes/whatsapp.php';
require_once __DIR__ . '/../includes/credits.php';

require_admin();

// Activity log: every change made from the platform admin pages (includes/activity.php).
require_once __DIR__ . '/../includes/activity.php';
activity_capture(null);
