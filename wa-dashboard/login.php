<?php
declare(strict_types=1);
/**
 * Sign in.
 *
 * Split out of index.php when that became the public landing page. Everything that needs a
 * signed-in user sends people here, so this is the one URL that must never be a marketing
 * page — an expired session landing on a hero section, with no password box in sight, is
 * how people conclude an app is broken.
 */
require_once __DIR__ . '/includes/bootstrap.php';

// First run: no admin yet → go create one.
if (!admin_exists()) {
    redirect('setup.php');
}

// Already logged in → route to the right area.
$u = current_user();
if ($u) {
    redirect($u['role'] === 'admin' ? 'admin/index.php' : 'client/index.php');
}

$error = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf();
    $email = (string) ($_POST['email'] ?? '');
    $pass  = (string) ($_POST['password'] ?? '');
    $ip    = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    $key   = strtolower(trim($email));

    $wait = login_lock_seconds($ip, $key);
    if ($wait > 0) {
        $error = 'Too many failed attempts. Try again in ' . (int) ceil($wait / 60) . ' minute(s).';
    } elseif (captcha_enabled() && !check_captcha((string) ($_POST['captcha'] ?? ''))) {
        $error = 'Incorrect code. Please try again.';
    } elseif (attempt_login($email, $pass)) {
        login_clear($ip, $key);
        $u = current_user();
        require_once __DIR__ . '/includes/activity.php';
        activity_log('login.php', 'signed_in', ['client_id' => $u['client_id'] ?? null]);
        redirect($u['role'] === 'admin' ? 'admin/index.php' : 'client/index.php');
    } else {
        login_record_fail($ip, $key);
        $error = 'Wrong email or password.';
        // A failed sign-in, on the account the email belongs to (the password is never recorded).
        require_once __DIR__ . '/includes/activity.php';
        $fu = db_row("SELECT id, client_id FROM users WHERE email=?", [$key]);
        activity_write(['page' => 'login.php', 'action' => 'wrong_password', 'client_id' => $fu['client_id'] ?? null, 'user_id' => $fu['id'] ?? null,
                        'user_email' => mb_substr($key, 0, 190), 'ok' => false, 'result' => $fu ? 'Wrong password' : 'No user with this email']);
    }
}

$appName = brand_name();
?>
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<?= pwa_head('./') ?>
<title>Sign in — <?= e($appName) ?></title>
<link rel="stylesheet" href="assets/dashboard.css?v=<?= @filemtime(__DIR__ . '/assets/dashboard.css') ?: '7' ?>">
</head>
<body class="login-screen">
  <form class="login-card" method="post">
    <?= csrf_field() ?>
    <div class="login-brand"><?= brand_logo('stack', 62, './', true) ?></div>
    <h1><?= e(BRAND_TAGLINE) ?></h1>
    <?php if (isset($_GET['disabled'])): ?>
      <div class="alert error">This account is disabled. Contact <?= e(BRAND_PARENT) ?>.</div>
    <?php endif; ?>
    <?php if ($error): ?>
      <div class="alert error"><?= e($error) ?></div>
    <?php endif; ?>
    <div class="field">
      <span class="lbl">Email</span>
      <input type="email" name="email" value="<?= old('email') ?>" required autofocus>
    </div>
    <div class="field">
      <span class="lbl">Password</span>
      <input type="password" name="password" autocomplete="current-password" required>
    </div>
    <?php if (captcha_enabled()): ?>
    <div class="field">
      <span class="lbl">Security Code</span>
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px">
        <img src="captcha.php" alt="CAPTCHA" id="captcha-img" width="200" height="70" style="border-radius:8px;border:1px solid var(--line-strong)">
        <button type="button" class="btn-link" title="New code" onclick="document.getElementById('captcha-img').src='captcha.php?r='+Date.now()">&#8635; New</button>
      </div>
      <input type="text" name="captcha" autocomplete="off" required maxlength="6" placeholder="Enter the code above">
    </div>
    <?php endif; ?>
    <button type="submit" class="btn btn-primary">Sign In</button>
    <p class="login-back"><a href="index.php">&larr; Back to <?= e($appName) ?></a></p>
  </form>
<?= pwa_script('./') ?>
<?php require_once __DIR__ . '/includes/view.php'; echo pw_reveal_script(); ?>
</body>
</html>
