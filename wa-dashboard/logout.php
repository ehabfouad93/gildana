<?php
declare(strict_types=1);
require_once __DIR__ . '/includes/bootstrap.php';
require_once __DIR__ . '/includes/activity.php';
if (current_user()) activity_log('logout.php', 'signed_out');
logout();
redirect('login.php');
