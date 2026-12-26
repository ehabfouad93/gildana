<?php
declare(strict_types=1);

/**
 * Single entry point for every page: loads config, helpers, db, crypto, auth,
 * and starts the session under this app's own name (isolated from the Gildana CMS).
 */
require __DIR__ . '/config_loader.php';
require __DIR__ . '/helpers.php';
require __DIR__ . '/brand.php';
require __DIR__ . '/crypto.php';
require __DIR__ . '/db.php';
require __DIR__ . '/auth.php';

/** This request's page: "index.php" at the top level, "client/index.php" inside a folder. */
function security_page(): string
{
    $p = str_replace('\\', '/', (string) ($_SERVER['SCRIPT_NAME'] ?? ''));
    return (preg_match('~/(client|admin)/[^/]+$~', $p, $m) ? $m[1] . '/' : '') . basename($p);
}

/**
 * The Content-Security-Policy, enforced.
 *
 * Signed-in pages run this site's own scripts only. Scripts from elsewhere are allowed in two
 * places: the public pages, where Admin → SEO may add tracking tags and free code from any
 * service (and signed-in pages too when the admin ticked "also inside the app"), and the
 * Google Sheets picker, which is Google's own page code.
 *
 * 'unsafe-inline' stays for now: the pages carry inline <script> and onclick code throughout.
 */
function security_csp(bool $selfFrame): string
{
    $page = security_page();
    $script = "'self' 'unsafe-inline'"; $connect = "'self'";
    $tags = in_array($page, ['index.php', 'request.php', 'help-center.php'], true);
    if (!$tags && str_contains($page, '/')) {
        try { $tags = (string) db_val("SELECT v FROM app_settings WHERE k='code_in_app'") === '1'; } catch (Throwable $e) {}
    }
    if ($tags) { $script .= ' https:'; $connect .= ' https: wss:'; }
    elseif ($page === 'client/google_sheet.php') {
        $script .= " 'unsafe-eval' https://apis.google.com https://*.google.com https://*.gstatic.com https://*.googleapis.com";
        $connect .= ' https://*.google.com https://*.googleapis.com';
    }
    return "default-src 'self'; script-src $script; connect-src $connect; "
         // Email designs, templates and avatars bring pictures, fonts and styles from their own hosts.
         . "img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; "
         . "style-src 'self' 'unsafe-inline' https:; font-src 'self' data: https:; "
         . "frame-src 'self' https:; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; "
         // Connecting Google, Meta, a shop or Zoho is a form that redirects to their site.
         . "form-action 'self' https:; frame-ancestors " . ($selfFrame ? "'self'" : "'none'");
}

/* Security headers, emitted here so every page gets them regardless of which web server
   is in front — the Docker/Traefik deployment and the nginx template alike. */
if (PHP_SAPI !== 'cli' && !headers_sent()) {
    /* No embedding: clickjacking on the send controls. The one exception is the automation
       canvas opened inside the campaign form (automation_edit.php?embed=1) — by this site only. */
    $selfFrame = basename((string) ($_SERVER['SCRIPT_NAME'] ?? '')) === 'automation_edit.php' && ($_GET['embed'] ?? '') === '1';
    header('X-Frame-Options: ' . ($selfFrame ? 'SAMEORIGIN' : 'DENY'));
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: strict-origin-when-cross-origin');
    header('Cross-Origin-Opener-Policy: same-origin');
    header_remove('X-Powered-By');                      // don't advertise the PHP version

    // Only meaningful over TLS, and harmful if sent while still testing on plain http.
    $https = (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off')
          || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
    if ($https) header('Strict-Transport-Security: max-age=31536000; includeSubDomains');

    header('Content-Security-Policy: ' . security_csp($selfFrame));
    // Nothing here uses these; an injected script or an embedded page cannot ask for them either.
    header('Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=(), browsing-topics=()');
    /* Kept out of search engines here rather than by listing the paths in robots.txt, which
       told everyone where they are. */
    if (!in_array(security_page(), ['index.php', 'request.php', 'help-center.php', 'robots.php', 'sitemap.php'], true)) header('X-Robots-Tag: noindex, nofollow');
}

if (session_status() !== PHP_SESSION_ACTIVE) {
    // Harden the session cookie: not readable by JS, sent same-site, and
    // marked Secure automatically when the request arrives over HTTPS.
    $secure = (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off')
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https')
        || ((int) ($_SERVER['SERVER_PORT'] ?? 0) === 443);
    session_set_cookie_params([
        'lifetime' => 0,
        'path'     => '/',
        'httponly' => true,
        'samesite' => 'Lax',
        'secure'   => $secure,
    ]);
    session_name((string) config('session_name', 'wa_dash'));
    session_start();
}
