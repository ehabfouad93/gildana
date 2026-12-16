<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/profile.php';
require_once __DIR__ . '/../includes/push.php';
require_once __DIR__ . '/../includes/welcome.php';
require_once __DIR__ . '/../assets/icons/generate.php';   // icons_build()

$me  = current_user();
$err = ''; $ok = '';

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf();
    $action = (string) ($_POST['action'] ?? '');
    $user = db_row("SELECT * FROM users WHERE id=?", [(int) $me['id']]);

    // Generate the VAPID keypair from the browser — the client deploys by ZIP and never
    // edits PHP, so there is no practical way to run a CLI script.
    if ($action === 'gen_vapid') {
        $keys = push_vapid_keys(true);
        if ($keys) { $ok = 'Push notification keys generated. Clients can now enable notifications.'; }
        else { $err = 'Could not generate keys — this server\'s PHP is missing EC support in OpenSSL.'; }
    }

    /* ── Branding: upload / remove artwork ──
       Files live in assets/brand/ and are picked up by brand_logo(). Uploading here and
       dropping the same filenames in over FTP are equivalent — nothing is stored in the DB. */
    if ($action === 'upload_brand') {
        $slot = (string) ($_POST['slot'] ?? '');
        $bases = ['logo' => 'logo', 'logo_light' => 'logo-light', 'icon' => 'icon-source'];
        if (!isset($bases[$slot])) {
            $err = 'Unknown upload.';
        } elseif (empty($_FILES['file']['tmp_name']) || (int) ($_FILES['file']['error'] ?? 1) !== UPLOAD_ERR_OK) {
            $err = 'No file received (it may exceed the server upload limit).';
        } else {
            $tmp  = (string) $_FILES['file']['tmp_name'];
            $name = (string) $_FILES['file']['name'];
            $ext  = strtolower((string) pathinfo($name, PATHINFO_EXTENSION));
            if ($ext === 'jpeg') $ext = 'jpg';
            $allowed = $slot === 'icon' ? ['png', 'jpg', 'webp'] : ['svg', 'png', 'webp', 'jpg'];
            if (!in_array($ext, $allowed, true)) {
                $err = $slot === 'icon'
                    ? 'The app icon must be a PNG, JPG or WEBP — an SVG cannot be resized into icon files.'
                    : 'Use an SVG, PNG, WEBP or JPG file.';
            } elseif ((int) $_FILES['file']['size'] > 3 * 1024 * 1024) {
                $err = 'That file is over 3 MB — please use a smaller one.';
            } elseif ($ext !== 'svg' && !@getimagesize($tmp)) {
                // Catches a script renamed to .png.
                $err = 'That file is not a readable image.';
            } elseif ($ext === 'svg' && !preg_match('~^\s*(<\?xml|<svg)~i', (string) file_get_contents($tmp, false, null, 0, 512))) {
                $err = 'That does not look like an SVG file.';
            } else {
                $dir = brand_dir_path();
                if (!is_dir($dir)) @mkdir($dir, 0755, true);
                if (!is_dir($dir) || !is_writable($dir)) {
                    $err = 'The folder wa-dashboard/assets/brand is not writable. Create it and set its permissions to 755, then try again.';
                } else {
                    // Drop other extensions for this slot so switching formats can't leave two files.
                    foreach (BRAND_LOGO_EXT as $e) @unlink("$dir/{$bases[$slot]}.$e");
                    if (!@move_uploaded_file($tmp, "$dir/{$bases[$slot]}.$ext")) {
                        $err = 'Could not save the file.';
                    } elseif ($slot === 'icon') {
                        $made = icons_build("$dir/{$bases[$slot]}.$ext");
                        $ok = 'App icon updated — ' . count($made) . ' icon files regenerated. Installed phones refresh it within a day or after reinstalling.';
                    } else {
                        $ok = 'Logo updated.';
                    }
                }
            }
        }
    }

    if ($action === 'remove_brand') {
        $bases = ['logo' => 'logo', 'logo_light' => 'logo-light', 'icon' => 'icon-source'];
        $slot  = (string) ($_POST['slot'] ?? '');
        if (isset($bases[$slot])) {
            foreach (BRAND_LOGO_EXT as $e) @unlink(brand_dir_path() . "/{$bases[$slot]}.$e");
            if ($slot === 'icon') { icons_build(null); $ok = 'App icon reset to the built-in Revenect mark.'; }
            else { $ok = 'Logo removed — the built-in Revenect logo is back.'; }
        }
    }

    if ($action === 'save_google') {
        setting_set('google_client_id', trim((string) ($_POST['google_client_id'] ?? '')));
        /* The API key: blank keeps it, "-" removes it. Only a real browser key is stored — a password
           manager filling this field, or the client secret pasted here, made Google answer
           "The API developer key is invalid" in the sheet picker. */
        $key = preg_replace('/\s+/', '', (string) ($_POST['google_api_key'] ?? ''));
        $keyErr = '';
        if ($key === '-') setting_set('google_api_key', '');
        elseif ($key !== '' && preg_match('/^AIza[0-9A-Za-z_-]{35}$/', $key)) setting_set('google_api_key', $key);
        elseif ($key !== '') $keyErr = ' The API key was NOT saved: a Google API key starts with "AIza" and is 39 characters (Credentials → API keys → Show key). The client secret (GOCSPX-…) goes in Client Secret.';
        setting_set('google_meet', !empty($_POST['google_meet']) ? '1' : '0');
        $sec = trim((string) ($_POST['google_client_secret'] ?? ''));
        if ($sec !== '' && str_starts_with($sec, 'AIza')) $keyErr .= ' That Client Secret looks like an API key — not saved; the secret starts with "GOCSPX-".';
        elseif ($sec !== '') setting_set('google_client_secret', encrypt_secret($sec));   // blank = keep
        flash('Google settings saved.' . $keyErr, $keyErr !== '' ? 'error' : 'success');
        redirect('settings.php#google');
    }

    if ($action === 'save_apps') {
        // Connected apps: the platform's Shopify app and Zoho client. Secrets: blank = keep.
        setting_set('shopify_api_key', trim((string) ($_POST['shopify_api_key'] ?? '')));
        $sec = trim((string) ($_POST['shopify_api_secret'] ?? ''));
        if ($sec !== '') setting_set('shopify_api_secret', encrypt_secret($sec));
        setting_set('zoho_client_id', trim((string) ($_POST['zoho_client_id'] ?? '')));
        $sec = trim((string) ($_POST['zoho_client_secret'] ?? ''));
        if ($sec !== '') setting_set('zoho_client_secret', encrypt_secret($sec));
        flash('Connected apps settings saved.');
        redirect('settings.php#apps');
    }

    if ($action === 'save_welcome') {
        welcome_save($_POST);
        flash('Welcome messages saved.');
        redirect('settings.php#welcome');
    }

    if ($action === 'save_email') {
        setting_set('email_per_credit', (string) max(1, min(1000, (int) ($_POST['email_per_credit'] ?? 1))));
        flash('Email pricing saved.');
        redirect('settings.php#email');
    }

    if ($action === 'save_meta') {
        setting_set('meta_app_id', preg_replace('/\D+/', '', (string) ($_POST['meta_app_id'] ?? '')));
        $sec = trim((string) ($_POST['meta_app_secret'] ?? ''));
        if ($sec !== '') setting_set('meta_app_secret', encrypt_secret($sec));    // blank = keep
        setting_set('meta_config_id', preg_replace('/\D+/', '', (string) ($_POST['meta_config_id'] ?? '')));
        setting_set('meta_ads_config_id', preg_replace('/\D+/', '', (string) ($_POST['meta_ads_config_id'] ?? '')));
        flash('Facebook lead form settings saved.');
        redirect('settings.php#meta');
    }

    if ($action === 'save_gateway') {
        setting_set('pw_base_url', trim((string) ($_POST['pw_base_url'] ?? '')));
        setting_set('pw_hook_base', trim((string) ($_POST['pw_hook_base'] ?? '')));
        $k = trim((string) ($_POST['pw_api_key'] ?? ''));
        if ($k !== '') setting_set('pw_api_key', encrypt_secret($k));   // blank = keep current
        setting_set('pw_auth_header', trim((string) ($_POST['pw_auth_header'] ?? 'apikey')) ?: 'apikey');
        flash('WhatsApp gateway settings saved.');
        redirect('settings.php#gateway');
    }

    if ($action === 'save_profile' || $action === 'clear_avatar') {
        if ($action === 'clear_avatar') { profile_clear_avatar((int) $me['id']); flash('Picture removed.'); redirect('settings.php#profile'); }
        $r = profile_save((int) $me['id'], $_POST, $_FILES);
        if (!$r['ok']) $err = $r['error'];
        else { flash('Profile saved.'); redirect('settings.php#profile'); }
    }

    if ($action === 'save_logo_height') {
        setting_set('logo_height', (string) max(20, min(120, (int) ($_POST['logo_height'] ?? 40))));
        setting_set('site_logo_height', (string) max(20, min(120, (int) ($_POST['site_logo_height'] ?? 42))));
        flash('Logo size updated.');
        redirect('settings.php#branding');
    }

    if ($action === 'update_email') {
        $email = strtolower(trim((string) ($_POST['email'] ?? '')));
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) $err = 'Enter a valid email.';
        elseif ($email !== $user['email'] && db_val("SELECT COUNT(*) FROM users WHERE email=? AND id<>?", [$email, (int) $me['id']])) $err = 'That email is already in use.';
        else { db_run("UPDATE users SET email=? WHERE id=?", [$email, (int) $me['id']]); $_SESSION['email'] = $email; flash('Email updated.'); redirect('settings.php'); }
    }

    if ($action === 'change_password') {
        $cur  = (string) ($_POST['current_password'] ?? '');
        $new  = (string) ($_POST['new_password'] ?? '');
        $conf = (string) ($_POST['confirm_password'] ?? '');
        if (!password_verify($cur, $user['password_hash'])) $err = 'Current password is incorrect.';
        elseif (strlen($new) < 8) $err = 'New password must be at least 8 characters.';
        elseif ($new !== $conf) $err = 'New passwords do not match.';
        else { db_run("UPDATE users SET password_hash=? WHERE id=?", [password_hash($new, PASSWORD_DEFAULT), (int) $me['id']]); flash('Password changed.'); redirect('settings.php'); }
    }
}

$user = db_row("SELECT * FROM users WHERE id=?", [(int) $me['id']]);

layout_header('Settings', 'admin', 'settings');
page_head('My Settings');
// $ok was being set in several places but never rendered — the "keys generated"
// confirmation never appeared either.
if ($err): ?><div class="alert error"><?= e($err) ?></div><?php endif;
if ($ok):  ?><div class="alert success"><?= e($ok) ?></div><?php endif; ?>

<?= profile_card_html($user, '../') ?>

<div class="card">
  <h2>Sign-in Email</h2>
  <form method="post" style="max-width:420px">
    <?= csrf_field() ?><input type="hidden" name="action" value="update_email">
    <div class="field"><span class="lbl">Admin Email</span><input type="email" name="email" value="<?= e((string) $user['email']) ?>" required></div>
    <button class="btn btn-primary">Save Email</button>
  </form>
</div>

<div class="card">
  <h2>Branding</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    Upload your own logo and app icon. You can also upload the same filenames straight into
    <span class="mono">wa-dashboard/assets/brand/</span> over FTP — both work the same way.
    Leave these empty to keep the built-in Revenect artwork.
  </p>

  <form method="post" style="margin-bottom:18px">
    <?= csrf_field() ?><input type="hidden" name="action" value="save_logo_height">
    <div class="grid2">
      <div class="field"><span class="lbl">Logo height in the top bar</span>
        <div style="display:flex;gap:8px;align-items:center">
          <input type="number" name="logo_height" min="20" max="120" value="<?= (int) brand_logo_height() ?>" style="max-width:110px">
          <span class="text-muted" style="font-size:12px">px</span>
        </div>
        <span class="text-muted" style="font-size:11.5px">Inside the dashboard. The bar grows to fit, so a tall
          logo won't be cropped. A wide wordmark reads well around 30–40; a square or stacked mark usually needs 60–80.</span>
      </div>
      <div class="field"><span class="lbl">Logo height on the landing page</span>
        <div style="display:flex;gap:8px;align-items:center">
          <input type="number" name="site_logo_height" min="20" max="120" value="<?= (int) site_logo_height() ?>" style="max-width:110px">
          <span class="text-muted" style="font-size:12px">px</span>
        </div>
        <span class="text-muted" style="font-size:11.5px">The public page at your address — the first thing a
          visitor sees, so it usually wants to be bigger than the app's. Default 42. The footer follows at 80% of it.</span>
      </div>
    </div>
    <button class="btn btn-ghost btn-sm">Apply</button>
  </form>
  <?php
    $slots = [
      'logo'       => ['Logo', 'Shown in the top bar and on the sign-in screen. Wide artwork works best (about 4:1). SVG or transparent PNG.', 'logo'],
      'logo_light' => ['Logo for dark backgrounds', 'Optional. The sign-in screen is near-black, so a dark logo would disappear there.', 'logo-light'],
      'icon'       => ['App icon', 'One square image, 512×512 or larger, PNG/JPG/WEBP. Regenerates every phone and browser icon.', 'icon-source'],
    ];
    foreach ($slots as $slot => [$label, $hint, $base]):
      $cur = brand_find($base);
  ?>
    <div style="display:flex;gap:16px;align-items:flex-start;padding:14px 0;border-top:1px solid var(--line)">
      <div style="width:96px;flex-shrink:0;display:flex;align-items:center;justify-content:center;min-height:56px;background:<?= $slot === 'logo_light' ? 'var(--ink)' : 'var(--bg)' ?>;border-radius:8px;padding:8px">
        <?php if ($cur): ?>
          <img src="../assets/brand/<?= e($cur) ?>?v=<?= (int) @filemtime(brand_dir_path() . '/' . $cur) ?>" style="max-width:100%;max-height:44px" alt="<?= e($label) ?>">
        <?php else: ?>
          <span class="text-muted" style="font-size:11px">built-in</span>
        <?php endif; ?>
      </div>
      <div style="flex:1;min-width:0">
        <div style="font-weight:600;font-size:13.5px"><?= e($label) ?></div>
        <div class="text-muted" style="font-size:12px;margin-bottom:8px"><?= $hint ?></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <form method="post" enctype="multipart/form-data" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;min-width:0">
            <?= csrf_field() ?>
            <input type="hidden" name="action" value="upload_brand">
            <input type="hidden" name="slot" value="<?= e($slot) ?>">
            <input type="file" name="file" required accept="<?= $slot === 'icon' ? '.png,.jpg,.jpeg,.webp' : '.svg,.png,.webp,.jpg,.jpeg' ?>" style="max-width:230px">
            <button class="btn btn-primary btn-sm">Upload</button>
          </form>
          <?php if ($cur): ?>
            <form method="post" onsubmit="return confirm('Remove this and go back to the built-in artwork?')">
              <?= csrf_field() ?>
              <input type="hidden" name="action" value="remove_brand">
              <input type="hidden" name="slot" value="<?= e($slot) ?>">
              <button class="btn btn-ghost btn-sm">Remove</button>
            </form>
          <?php endif; ?>
        </div>
      </div>
    </div>
  <?php endforeach; ?>
</div>

<div class="card">
  <h2>Push Notifications</h2>
  <?php
    $vk = push_vapid_keys(false);
    $subCount = 0;
    try { $subCount = (int) db_val("SELECT COUNT(*) FROM push_subscriptions"); } catch (Throwable $e) {}
  ?>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    One keypair per installation. Clients then turn notifications on per device in their own Settings.
  </p>
  <?php if ($vk): ?>
    <div class="alert success" style="margin-bottom:12px">
      Keys are set up · <strong><?= $subCount ?></strong> device<?= $subCount === 1 ? '' : 's' ?> subscribed.
    </div>
    <div class="field"><span class="lbl">Public key</span>
      <input type="text" class="mono" value="<?= e($vk['public']) ?>" readonly onclick="this.select()"></div>
    <p class="text-muted" style="font-size:12px">The private key is stored encrypted and never shown.</p>
  <?php else: ?>
    <form method="post">
      <?= csrf_field() ?><input type="hidden" name="action" value="gen_vapid">
      <button type="submit" class="btn btn-primary">Generate keys</button>
    </form>
    <p class="text-muted" style="font-size:12px;margin-top:8px">Run this once. Regenerating later would silently break every device already subscribed.</p>
  <?php endif; ?>
</div>

<div class="card" id="gateway">
  <h2>Personal-Number Gateway</h2>
  <?php
    require_once __DIR__ . '/../includes/personal_wa.php';
    $gwBase = (string) (setting_get('pw_base_url', '') ?? '');
    $gwHook = (string) (setting_get('pw_hook_base', '') ?? '');
    $gwHdr  = (string) (setting_get('pw_auth_header', 'apikey') ?? 'apikey');
    $gwKey  = decrypt_secret((string) (setting_get('pw_api_key', '') ?? ''));
    $gwCount = 0;
    try { $gwCount = (int) db_val("SELECT COUNT(*) FROM clients WHERE channel='personal'"); } catch (Throwable $e) {}
  ?>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    Lets a client send from their <strong>own WhatsApp number</strong> instead of the Cloud API.
    Set once here for the whole platform — clients never see these details, they just scan a QR
    in their own Settings. <strong><?= $gwCount ?></strong> account<?= $gwCount === 1 ? '' : 's' ?> currently on this channel.
  </p>
  <div class="alert info" style="font-size:12.5px;margin-bottom:14px">
    Sending from a personal number is against WhatsApp's Terms and the number can be banned.
    Every send on this channel is paced (a small batch, then a pause) to reduce that risk — the
    limits are set per client. Point the base URL at <code>http://127.0.0.1:3000</code> when the
    gateway runs on this server: it holds your clients' live WhatsApp sessions and should not be
    reachable from the internet.
  </div>
  <form method="post">
    <?= csrf_field() ?><input type="hidden" name="action" value="save_gateway">
    <div class="grid2">
      <div class="field"><span class="lbl">Gateway base URL</span>
        <input type="text" name="pw_base_url" value="<?= e($gwBase) ?>" placeholder="http://127.0.0.1:3000"></div>
      <div class="field"><span class="lbl">Auth header</span>
        <input type="text" name="pw_auth_header" value="<?= e($gwHdr) ?>" placeholder="apikey">
        <span class="text-muted" style="font-size:11.5px">Header name the gateway expects, or <code>bearer</code>.</span></div>
      <div class="field"><span class="lbl">API key <?= $gwKey !== '' ? '<span class="pill green" style="margin-inline-start:6px">••• set</span>' : '' ?></span>
        <input type="password" name="pw_api_key" autocomplete="new-password" placeholder="<?= $gwKey !== '' ? 'Leave blank to keep current' : 'Gateway API key' ?>"></div>
      <div class="field"><span class="lbl">Callback base URL <span class="text-muted">(optional)</span></span>
        <input type="text" name="pw_hook_base" value="<?= e($gwHook) ?>" placeholder="<?= e(app_base_url()) ?>">
        <span class="text-muted" style="font-size:11.5px">Where the gateway calls back to deliver
          incoming messages. Blank = this site's public URL. If the gateway runs as a container
          beside the dashboard, set the internal name (e.g. <code>http://revenect</code>) — the
          public URL makes its callback leave the server and hairpin back through the proxy,
          which many Docker setups drop silently and inbound messages just never arrive.</span></div>
    </div>
    <button type="submit" class="btn btn-primary">Save gateway</button>
  </form>
</div>

<?php
  require_once __DIR__ . '/../includes/google.php';
  $gCfg  = google_cfg();
  $gConn = 0;
  try { $gConn = (int) db_val("SELECT COUNT(*) FROM clients WHERE google_refresh_enc IS NOT NULL"); } catch (Throwable $e) {}
?>
<div class="card" id="google">
  <h2>Google (Sheets)</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    Lets a client press <strong>Connect Google</strong> and pick a spreadsheet — no scripts to
    paste and no Google project of their own. Register one OAuth client here for the whole
    platform. <strong><?= $gConn ?></strong> account<?= $gConn === 1 ? '' : 's' ?> connected.
  </p>

  <div class="alert info" style="font-size:12.5px;margin-bottom:14px">
    <strong>One-time setup</strong> at <span class="mono">console.cloud.google.com</span>:
    <ol style="margin:8px 0 0;padding-inline-start:18px;line-height:1.8">
      <li>Create a project → <strong>APIs &amp; Services</strong> → enable <strong>Google Sheets API</strong> and <strong>Google Picker API</strong></li>
      <li><strong>OAuth consent screen</strong> → External → add the two scopes offered for
          <span class="mono">drive.file</span> and <span class="mono">userinfo.email</span></li>
      <li><strong>Credentials → Create OAuth client ID → Web application</strong>, and add this
          exact authorised redirect URI:<br>
          <span class="mono"><?= e(google_redirect_uri()) ?></span></li>
      <li>Paste the Client ID and Secret below. Optionally add an <strong>API key</strong> —
          only the sheet picker uses it.</li>
    </ol>
    <div style="margin-top:8px">
      We deliberately ask only for <span class="mono">drive.file</span>, which reaches the files a
      client picks and nothing else in their Drive. It is not a “sensitive” scope, so Google does
      not require an app review before your clients can connect.
    </div>
  </div>

  <form method="post">
    <?= csrf_field() ?><input type="hidden" name="action" value="save_google">
    <div class="grid2">
      <div class="field"><span class="lbl">Client ID</span>
        <input type="text" name="google_client_id" value="<?= e($gCfg['client_id']) ?>" placeholder="…apps.googleusercontent.com"></div>
      <div class="field"><span class="lbl">Client Secret <?= $gCfg['client_secret'] !== '' ? '<span class="pill green" style="margin-inline-start:6px">••• set</span>' : '' ?></span>
        <input type="password" name="google_client_secret" autocomplete="new-password" placeholder="<?= $gCfg['client_secret'] !== '' ? 'Leave blank to keep current' : 'Paste the client secret' ?>"></div>
      <div class="field"><span class="lbl">API key <span class="text-muted">(optional — for the sheet picker)</span></span>
        <?php $ak = (string) $gCfg['api_key']; $akOk = (bool) preg_match('/^AIza[0-9A-Za-z_-]{35}$/', $ak); ?>
        <input type="text" name="google_api_key" autocomplete="off" spellcheck="false" class="ltr mono" data-lpignore="true" data-1p-ignore
               placeholder="<?= $ak !== '' ? 'Leave blank to keep the saved key · type - to remove it' : 'AIza…' ?>">
        <div class="hint"><?= $ak === '' ? 'No key saved — the sheet picker will not open.'
            : ($akOk ? 'Saved key ends in <code>…' . e(substr($ak, -4)) . '</code> — compare with the key in Google Cloud.'
                     : '<span style="color:var(--danger,#b91c1c)">The saved key is not a Google API key (it should start with AIza and be 39 characters) — paste the right one.</span>') ?></div></div>
    </div>
    <label class="mod-all" style="margin:4px 0 12px"><input type="checkbox" name="google_meet" value="1" <?= google_meet_enabled() ? 'checked' : '' ?>>
      Create Google Meet links for online meetings</label>
    <p class="text-muted" style="font-size:12.5px;margin:-6px 0 12px">Needs the Google Calendar API switched on in the Cloud console and the
      <code>calendar.events</code> scope on the consent screen (Google reviews apps that use it). Clients reconnect Google once after you turn it on.
      Without it, meetings use the salesperson's own room link or a free Jitsi room.</p>
    <button type="submit" class="btn btn-primary">Save Google settings</button>
  </form>
</div>

<?php
  require_once __DIR__ . '/../includes/integrations.php';
  $shC = shopify_cfg(); $zC = zoho_cfg();
  $appsN = [];
  try { foreach (db_all("SELECT provider, COUNT(*) n FROM integrations WHERE status<>'disconnected' GROUP BY provider") as $r) $appsN[$r['provider']] = (int) $r['n']; } catch (Throwable $e) {}
?>
<div class="card" id="apps">
  <h2>Connected apps — Shopify &amp; Zoho</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">Gives clients a one-click <strong>Connect</strong> button under Connected apps.
    Without these, clients can still connect with their own keys (a Shopify custom app or a Zoho Self Client).
    In use: <?= (int) ($appsN['shopify'] ?? 0) ?> Shopify store(s), <?= (int) ($appsN['zoho_crm'] ?? 0) ?> Zoho CRM, <?= (int) (($appsN['zoho_books'] ?? 0) + ($appsN['zoho_inventory'] ?? 0)) ?> Zoho Books / Inventory.</p>
  <form method="post">
    <?= csrf_field() ?><input type="hidden" name="action" value="save_apps">
    <div class="alert info" style="font-size:12.5px;margin-bottom:12px"><strong>Shopify app</strong> — in the Shopify Partner Dashboard (or Dev Dashboard), create an app, then:
      <ol style="margin:8px 0 0;padding-inline-start:18px;line-height:1.8">
        <li>App URL and allowed redirection URL: <span class="mono"><?= e(shopify_redirect_uri()) ?></span></li>
        <li>Compliance webhooks (customer data request, customer erasure, shop erasure): <span class="mono"><?= e(shopify_webhook_url()) ?></span></li>
        <li>Request access to <strong>protected customer data</strong> (name, email, phone, address) — Shopify must approve it before orders carry customer details.</li>
        <li>Paste the app's Client ID and Client secret below.</li></ol></div>
    <div class="grid2">
      <div class="field"><span class="lbl">Shopify Client ID (API key)</span><input type="text" name="shopify_api_key" value="<?= e($shC['api_key']) ?>" autocomplete="off"></div>
      <div class="field"><span class="lbl">Shopify Client secret <?= $shC['api_secret'] !== '' ? '<span class="pill green" style="margin-inline-start:6px">••• set</span>' : '' ?></span>
        <input type="password" name="shopify_api_secret" autocomplete="new-password" placeholder="<?= $shC['api_secret'] !== '' ? 'Leave blank to keep current' : 'Paste the client secret' ?>"></div>
    </div>
    <div class="alert info" style="font-size:12.5px;margin:6px 0 12px"><strong>Zoho client</strong> — at <span class="mono">api-console.zoho.com</span>: <strong>Add client → Server-based Applications</strong>, then:
      <ol style="margin:8px 0 0;padding-inline-start:18px;line-height:1.8">
        <li>Authorized Redirect URI: <span class="mono"><?= e(zoho_redirect_uri()) ?></span></li>
        <li>In the client's <strong>Settings</strong>, turn on <strong>Multi-DC</strong> for every data centre your clients use (EU, India, Australia, Japan, Canada, Saudi Arabia).</li>
        <li>Paste the Client ID and Client Secret below. One client serves Zoho CRM, Books and Inventory.</li></ol></div>
    <div class="grid2">
      <div class="field"><span class="lbl">Zoho Client ID</span><input type="text" name="zoho_client_id" value="<?= e($zC['client_id']) ?>" autocomplete="off" placeholder="1000.…"></div>
      <div class="field"><span class="lbl">Zoho Client Secret <?= $zC['client_secret'] !== '' ? '<span class="pill green" style="margin-inline-start:6px">••• set</span>' : '' ?></span>
        <input type="password" name="zoho_client_secret" autocomplete="new-password" placeholder="<?= $zC['client_secret'] !== '' ? 'Leave blank to keep current' : 'Paste the client secret' ?>"></div>
    </div>
    <button type="submit" class="btn btn-primary">Save Connected apps settings</button>
  </form>
</div>

<?php
  require_once __DIR__ . '/../includes/meta_leads.php';
  $mCfg  = meta_cfg();
  $mConn = 0;
  try { $mConn = (int) db_val("SELECT COUNT(DISTINCT client_id) FROM meta_pages WHERE subscribed=1"); } catch (Throwable $e) {}
?>
<div class="card" id="meta">
  <h2>Facebook &amp; Instagram lead forms</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 14px">
    Lets a client press <strong>Connect Facebook</strong> and have every lead-form submission land in their
    CRM, assigned. One Meta app serves every client. <strong><?= $mConn ?></strong>
    account<?= $mConn === 1 ? '' : 's' ?> receiving leads.
  </p>
  <div class="alert info" style="font-size:12.5px;margin-bottom:14px">
    <strong>One-time setup</strong> at <span class="mono">developers.facebook.com</span> (the same app as WhatsApp is fine):
    <ol style="margin:8px 0 0;padding-inline-start:18px;line-height:1.8">
      <li><strong>App settings → Basic</strong>: add <span class="mono"><?= e((string) parse_url(app_base_url(), PHP_URL_HOST)) ?></span>
          to <strong>App Domains</strong>, and under <strong>Add platform → Website</strong> set Site URL to
          <span class="mono"><?= e(rtrim(app_base_url(), '/') . '/') ?></span>. Without this Facebook shows "Can't load URL".</li>
      <li>Add the <strong>Facebook Login for Business</strong> product. Under Valid OAuth Redirect URIs add exactly:<br>
          <span class="mono"><?= e(meta_redirect_uri()) ?></span></li>
      <li><strong>Webhooks</strong> → choose <strong>Page</strong> → Callback URL:<br>
          <span class="mono"><?= e(rtrim(app_base_url(), '/') . '/webhook_leads.php') ?></span><br>
          Verify token: the same one the WhatsApp webhook uses. Then subscribe to the <strong>leadgen</strong> field.</li>
      <li>Paste the App ID and App Secret below.</li>
    </ol>
    <div style="margin-top:8px"><strong>Before clients can use it:</strong> submit the app for <strong>App Review</strong> for
      <span class="mono">leads_retrieval</span>, <span class="mono">pages_manage_metadata</span>, <span class="mono">pages_manage_ads</span>,
      <span class="mono">pages_show_list</span>, <span class="mono">pages_read_engagement</span> and
      <span class="mono">business_management</span>, with
      <strong>Business Verification</strong>. Until it passes, only Pages managed by the app's own admins and testers
      connect — enough to try it on your own Page. Review takes days to weeks, so start it early.</div>
  </div>
  <form method="post">
    <?= csrf_field() ?><input type="hidden" name="action" value="save_meta">
    <div class="grid2">
      <div class="field"><span class="lbl">App ID</span>
        <input type="text" name="meta_app_id" value="<?= e($mCfg['app_id']) ?>" inputmode="numeric" placeholder="1234567890123456"></div>
      <div class="field"><span class="lbl">App Secret <?= $mCfg['app_secret'] !== '' ? '<span class="pill green" style="margin-inline-start:6px">••• set</span>' : '' ?></span>
        <input type="password" name="meta_app_secret" autocomplete="new-password" placeholder="<?= $mCfg['app_secret'] !== '' ? 'Leave blank to keep current' : 'Paste the app secret' ?>"></div>
      <div class="field"><span class="lbl">Login configuration ID <span class="text-muted">(optional)</span></span>
        <input type="text" name="meta_config_id" value="<?= e($mCfg['config_id']) ?>" inputmode="numeric" placeholder="Only if Facebook says Invalid Scopes">
        <span class="text-muted" style="font-size:12px">From Facebook Login for Business → Configurations. When set, it decides the permissions asked for.</span></div>
      <div class="field"><span class="lbl">Ad accounts login configuration ID <span class="text-muted">(optional)</span></span>
        <input type="text" name="meta_ads_config_id" value="<?= e(meta_setting('meta_ads_config_id')) ?>" inputmode="numeric" placeholder="A configuration with ads_read">
        <span class="text-muted" style="font-size:12px">For the clients' "Connect ad accounts with Facebook" button. Make a second configuration with just <code>ads_read</code> and <code>business_management</code> (asset: Ad accounts). Empty: the button asks for those permissions directly, which works on apps that accept a scope list.</span></div>
    </div>
    <button type="submit" class="btn btn-primary">Save</button>
  </form>
</div>

<div class="card" id="email">
  <h2>Email campaigns</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 12px">Clients send from their own mail server (Settings → Email on their side). Here: what an email costs them.</p>
  <form method="post" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap"><?= csrf_field() ?><input type="hidden" name="action" value="save_email">
    <div class="field" style="margin:0"><span class="lbl">Emails per 1 credit</span><input type="number" min="1" max="1000" name="email_per_credit" value="<?= e(setting_get('email_per_credit') ?: '1') ?>"></div>
    <button class="btn btn-primary btn-sm">Save</button></form>
</div>

<?php $wc = welcome_cfg(); $wsend = welcome_sender($wc); $wst = welcome_status($wc); ?>
<div class="card" id="welcome">
  <h2>Welcome messages</h2>
  <p class="text-muted" style="font-size:12.5px;margin:-6px 0 12px">When you convert a request into a client (Requests → Convert to client), the new client gets a welcome with their login on WhatsApp and by email — sent from one of your own Revenect accounts, through its WhatsApp number and its mail server (its Settings → Email).
    Placeholders: <code>{name}</code> <code>{email}</code> <code>{password}</code> <code>{login_url}</code> <code>{brand}</code>.</p>
  <form method="post"><?= csrf_field() ?><input type="hidden" name="action" value="save_welcome">
    <div class="grid2">
      <div class="field"><span class="lbl">Send from account</span>
        <select name="client_id"><option value="0">— choose —</option>
          <?php foreach (db_all("SELECT id, name FROM clients WHERE status='active' ORDER BY name") as $c): ?><option value="<?= (int) $c['id'] ?>"<?= (int) $wc['client_id'] === (int) $c['id'] ? ' selected' : '' ?>><?= e($c['name']) ?></option><?php endforeach; ?>
        </select><div class="hint">Save after choosing it to see its numbers and templates.</div></div>
      <div class="field"><span class="lbl">WhatsApp number</span>
        <select name="line"><option value="">Its usual number</option>
          <?php if ($wsend): foreach (wa_lines($wsend) as $k => $l): ?><option value="<?= e((string) $k) ?>"<?= $wc['line'] === (string) $k ? ' selected' : '' ?>><?= e($l['label'] . ($l['phone'] !== '' ? ' (' . $l['phone'] . ')' : '')) ?></option><?php endforeach; endif; ?>
        </select></div>
    </div>
    <label class="check"><input type="checkbox" name="wa_on" value="1"<?= $wc['wa_on'] ? ' checked' : '' ?>> Send on WhatsApp</label>
    <div class="field" style="margin-top:8px"><span class="lbl">WhatsApp message (company phone)</span><textarea name="wa_text" rows="6" dir="auto"><?= e($wc['wa_text']) ?></textarea></div>
    <div class="field"><span class="lbl">Template (Business API number)</span>
      <select name="template"><option value="">— none —</option>
        <?php if ($wsend): foreach (welcome_templates($wsend) as $k => $lbl): ?><option value="<?= e($k) ?>"<?= $wc['template'] === $k ? ' selected' : '' ?>><?= e($lbl) ?></option><?php endforeach; endif; ?>
      </select>
      <div class="hint">The Business API can only start a chat with an approved template. Its variables are filled in order: {{1}} name, {{2}} login email, {{3}} password, {{4}} sign-in link. A company phone sends the message above instead.</div></div>
    <label class="check"><input type="checkbox" name="email_on" value="1"<?= $wc['email_on'] ? ' checked' : '' ?>> Send by email</label>
    <div class="field" style="margin-top:8px"><span class="lbl">Email subject</span><input type="text" name="subject" value="<?= e($wc['subject']) ?>"></div>
    <div class="field"><span class="lbl">Email message</span><textarea name="email_text" rows="8" dir="auto"><?= e($wc['email_text']) ?></textarea></div>
    <?php foreach (['wa' => 'WhatsApp', 'email' => 'Email'] as $k => $lbl): ?>
      <div style="font-size:12.5px;margin:2px 0"><?= $wst[$k] === '' ? '<span style="color:var(--success,#15803d)">✓ ' . $lbl . ' ready</span>' : '<span class="text-muted">! ' . $lbl . ': ' . e($wst[$k]) . '</span>' ?></div>
    <?php endforeach; ?>
    <button class="btn btn-primary btn-sm" style="margin-top:10px">Save</button>
  </form>
</div>

<div class="card">
  <h2>Change Password</h2>
  <form method="post" style="max-width:420px">
    <?= csrf_field() ?><input type="hidden" name="action" value="change_password">
    <div class="field"><span class="lbl">Current Password</span><input type="password" name="current_password" autocomplete="current-password" required></div>
    <div class="field"><span class="lbl">New Password (min 8)</span><input type="password" name="new_password" autocomplete="new-password" required minlength="8"></div>
    <div class="field"><span class="lbl">Confirm New Password</span><input type="password" name="confirm_password" autocomplete="new-password" required></div>
    <button class="btn btn-primary">Change Password</button>
  </form>
</div>

<?php layout_footer(); ?>
