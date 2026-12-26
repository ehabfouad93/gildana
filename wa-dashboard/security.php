<?php
declare(strict_types=1);

/**
 * /.well-known/security.txt (RFC 9116): where to report a security problem.
 * The contact is config 'security_contact' (mailto:… or https://…), else the public request form.
 */
require_once __DIR__ . '/includes/bootstrap.php';
require_once __DIR__ . '/includes/seo.php';
header('Content-Type: text/plain; charset=UTF-8');
header('Cache-Control: public, max-age=86400');
$site = seo_site_url();
$contact = trim((string) config('security_contact', ''));
if (!preg_match('~^(mailto:|https://|tel:)\S+$~i', $contact)) $contact = $site . '/get-started';
// Renewed by itself: always the end of the month five months ahead (the standard asks for under a year).
echo 'Contact: ' . $contact . "\n"
   . 'Expires: ' . gmdate('Y-m-t\T23:59:59\Z', strtotime(gmdate('Y-m-01') . ' +5 months')) . "\n"
   . "Preferred-Languages: ar, en\n"
   . 'Canonical: ' . $site . "/.well-known/security.txt\n";
