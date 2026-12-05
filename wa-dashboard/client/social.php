<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/social_connect.php';
require_once __DIR__ . '/../includes/campaign_labels.php';

/**
 * Facebook & Instagram: connect the Page once, then choose what arrives — Messenger and Instagram
 * messages in the Inbox, comments on the Comments page. Reached from the Inbox, Comments and the
 * CRM; lead forms keep their own page under CRM.
 */
$cid = (int) $CLIENT['id'];
$isAdmin = is_client_admin();
if (!client_has_social($CLIENT)) {
    require_once __DIR__ . '/../includes/meta_ads.php';
    if ($isAdmin && $_SERVER['REQUEST_METHOD'] === 'POST' && str_starts_with((string) ($_POST['action'] ?? ''), 'ads_')) { verify_csrf(); $r = meta_ads_card_handle($cid, $_POST); if ($r) flash($r[0], $r[1]); redirect('social.php#ads'); }
    client_header('Facebook & Instagram', 'settings', $CLIENT);
    page_head('Facebook & Instagram');
    echo '<div class="card"><div class="empty">Messenger, Instagram and comments are not part of your plan. Contact the Revenect team to add them.</div></div>';
    // Ad accounts are still useful without them: click-to-WhatsApp ads, their spend and the ad picker.
    if ($isAdmin) echo meta_ads_card($cid);
    layout_footer(); exit;
}

require_once __DIR__ . '/../includes/social_check.php';
require_once __DIR__ . '/../includes/meta_ads.php';
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'social_check_ig') {
    verify_csrf();
    @set_time_limit(150);
    $pages = db_all("SELECT * FROM meta_pages WHERE client_id=? AND (ig_msg_on=1 OR ig_comments_on=1)", [$cid]);
    session_write_close();                       // waiting on Meta must not hold the account's other pages
    $res = [];
    social_deadline(microtime(true) + 90);
    foreach ($pages as $pg) $res[] = ['page' => (string) $pg['name'], 'checks' => social_ig_check($pg)];
    social_deadline(0);
    // Then fetch in the background, so whatever the check repaired shows up shortly.
    db_run("UPDATE meta_pages SET social_synced_at=NULL WHERE client_id=? AND (ig_msg_on=1 OR ig_comments_on=1)", [$cid]);
    if (function_exists('trigger_worker')) trigger_worker();
    session_start();
    $_SESSION['ig_check'] = $res ?: [['page' => '', 'checks' => [['ok' => false, 'what' => 'A Page with Instagram switched on', 'detail' => 'Switch on Instagram messages or comments for a Page first.']]]];
    redirect('social.php#igcheck');
}
if ($_SERVER['REQUEST_METHOD'] === 'POST' && str_starts_with((string) ($_POST['action'] ?? ''), 'cl_')) {
    verify_csrf();
    if (!$isAdmin) { flash('Only an account Admin can change campaign labels.', 'error'); redirect('social.php#campaign-labels'); }
    $r = cl_card_handle($cid, $_POST);
    if ($r) flash($r[0], $r[1]);
    redirect('social.php#campaign-labels');
}
if ($_SERVER['REQUEST_METHOD'] === 'POST' && str_starts_with((string) ($_POST['action'] ?? ''), 'ads_')) {
    verify_csrf();
    if (!$isAdmin) { flash('Only an account Admin can connect ad accounts.', 'error'); redirect('social.php#ads'); }
    $r = meta_ads_card_handle($cid, $_POST);
    if ($r) flash($r[0], $r[1]);
    redirect('social.php#ads');
}
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf();
    $r = social_connect_handle($CLIENT, $_POST, $isAdmin, (int) ($PERM_USER['id'] ?? 0));
    if ($r) { flash($r[0], $r[1]); redirect($r[2]); }
    redirect('social.php');
}

$st = social_connect_status($CLIENT);
/* Just back from Facebook with a single Page and nothing in use: use it — every channel the plan
   includes is switched on — instead of asking the person to pick the only option there is. */
if (!empty($_SESSION['social_auto'])) {
    unset($_SESSION['social_auto']);
    if ($isAdmin && count($st['pages']) === 1 && !$st['used'] && !$st['perms_missing']) {
        $r = social_connect_handle($CLIENT, ['action' => 'social_use_page', 'page' => (int) $st['pages'][0]['id']], true, (int) ($PERM_USER['id'] ?? 0));
        if ($r) { flash($r[0], $r[1]); redirect('social.php'); }
    }
}
$step = !$st['pages'] ? 1 : ($st['missing'] ? 2 : 3);
$miss = $st['perms_missing'] ?: [];
$cfgId = meta_cfg()['config_id'];
// One row of switches for a Page.
$row = function (array $p) use ($st, $isAdmin): string {
    $h = '<tr><td><strong>' . e((string) $p['name']) . '</strong>'
       . ($p['last_error'] ? '<span style="display:block;font-size:12px;color:var(--danger);max-width:320px">' . e(meta_explain_error((string) $p['last_error'])) . '</span>' : '') . '</td>'
       . '<td>' . (!empty($p['ig_username']) ? '@' . e((string) $p['ig_username']) : '<span class="text-muted">None linked</span>') . '</td>';
    foreach ($st['switches'] as $k => [$ch, $l]) {
        $on = (int) ($p[$k] ?? 0); $broken = $on && trim((string) $p['last_error']) !== '';
        $h .= '<td>' . ($isAdmin
            ? '<form method="post" style="display:inline">' . csrf_field() . '<input type="hidden" name="action" value="social_set"><input type="hidden" name="page" value="' . (int) $p['id'] . '">'
              . '<input type="hidden" name="what" value="' . $k . '"><input type="hidden" name="on" value="' . ($on ? '' : '1') . '">'
              . '<button class="btn btn-sm ' . ($broken ? 'btn-ghost sc-broken' : ($on ? 'btn-primary' : 'btn-ghost')) . '" aria-pressed="' . ($on ? 'true' : 'false') . '" aria-label="' . e($l . ' for ' . $p['name']) . '"'
              . ($broken ? ' title="Switched on, but Facebook refused — see the reason under the Page name"' : '') . '>' . ($broken ? 'Not working' : ($on ? 'On' : 'Off')) . '</button></form>'
            : '<span class="pill ' . ($broken ? 'red' : ($on ? 'green' : 'gray')) . '">' . ($broken ? 'Not working' : ($on ? 'On' : 'Off')) . '</span>') . '</td>';
    }
    return $h . '</tr>';
};
$thead = '<thead><tr><th>Page</th><th>Instagram</th>' . implode('', array_map(fn($x) => '<th>' . e($x[1]) . '</th>', $st['switches'])) . '</tr></thead>';
$usedIds = array_map(fn($p) => (int) $p['id'], $st['used']);

client_header('Facebook & Instagram', 'settings', $CLIENT);
page_head('Facebook & Instagram', function_exists('crm_enabled') && crm_enabled($CLIENT) && can_use('crm') ? '<a class="btn btn-ghost btn-sm" href="meta_leads.php">Lead forms →</a>' : '');
?>
<ol class="sc-steps" aria-label="Setup">
  <li class="<?= $step > 1 ? 'done' : 'now' ?>"><span>Connect your Facebook Page</span></li>
  <li class="<?= $step > 2 ? 'done' : ($step === 2 ? 'now' : '') ?>"><span><?= $st['pages'] && !$st['used'] ? 'Choose your Page' : 'Choose what arrives' ?></span></li>
  <li class="<?= $step === 3 ? 'done now' : '' ?>"><span>Answer from the Inbox</span></li>
</ol>

<?php if (!$st['pages']): ?>
<div class="card sc-hero">
  <div>
    <h2 style="margin:0 0 6px">Connect Facebook &amp; Instagram</h2>
    <p class="text-muted" style="margin:0;max-width:620px">Sign in with the Facebook account that manages your Page, tick the Page (and its Instagram account)
      and allow the permissions. Messages then arrive in the <a href="inbox.php">Inbox</a> next to WhatsApp<?= client_has_channel($CLIENT, 'fb_comments') || client_has_channel($CLIENT, 'ig_comments') ? ', and comments on the <a href="comments.php">Comments</a> page' : '' ?>.</p>
    <ul class="sc-need">
      <li>You are an admin of the Facebook Page.</li>
      <?php if (client_has_channel($CLIENT, 'instagram') || client_has_channel($CLIENT, 'ig_comments')): ?>
      <li>Instagram: a professional (Business or Creator) account linked to that Page, with <em>Allow access to messages</em> on in the Instagram app (Settings → Privacy → Messages).</li>
      <?php endif; ?>
    </ul>
  </div>
  <?php if (!$st['configured']): ?>
    <div class="alert error" style="margin:0">Facebook is not set up on this platform yet — ask the Revenect team.</div>
  <?php elseif ($isAdmin): ?>
    <form method="post"><?= csrf_field() ?><input type="hidden" name="action" value="fb_connect"><input type="hidden" name="return" value="social.php">
      <button class="btn btn-primary fb-connect-btn"><?= social_fb_icon() ?> Connect Facebook &amp; Instagram</button></form>
  <?php else: ?>
    <p class="text-muted">Ask your account Admin to connect it.</p>
  <?php endif; ?>
</div>
<?php else: ?>
<?php if ($miss): ?>
<div class="card sc-perms" id="perms">
  <h2 style="margin:0 0 6px">Facebook didn't give Revenect every permission</h2>
  <p style="margin:0 0 8px">On the Facebook screen these were not allowed, so messages and comments can't arrive yet:</p>
  <ul class="sc-need" style="color:var(--ink)">
    <?php foreach ($miss as $perm => $what): ?><li><strong><?= e(ucfirst($what)) ?></strong> <span class="text-muted">(<?= e($perm) ?>)</span></li><?php endforeach; ?>
  </ul>
  <p class="text-muted" style="font-size:12.5px;margin:10px 0">Press <strong>Reconnect</strong>. On the Facebook screen choose <em>Edit access</em> (or <em>Edit settings</em>), tick your Page and its Instagram account, and leave every permission switched on.</p>
  <?php if ($cfgId !== ''): ?>
    <p class="text-muted" style="font-size:12.5px;margin:0 0 10px">If Facebook never asks for these, the platform's Facebook app login (configuration <?= e($cfgId) ?>) doesn't include them yet — the Revenect administrator adds them in Meta for Developers → Facebook Login for Business → Configurations, and they need Advanced access (App Review).</p>
  <?php endif; ?>
  <?php if ($isAdmin): ?><form method="post" style="margin:0"><?= csrf_field() ?><input type="hidden" name="action" value="fb_connect"><input type="hidden" name="return" value="social.php">
    <button class="btn btn-primary fb-connect-btn"><?= social_fb_icon() ?> Reconnect Facebook</button></form><?php endif; ?>
</div>
<?php endif; ?>

<?php if ($st['used']): ?>
<div class="card" id="social">
  <div class="row-between" style="flex-wrap:wrap;gap:10px">
    <div>
      <h2 style="margin:0">Connected</h2>
      <div class="sc-chips">
        <?php foreach ($st['switches'] as $k => [$ch, $l]): ?><span class="pill <?= $st['on'][$k] ? 'green' : 'gold' ?>"><?= $st['on'][$k] ? '✓' : '•' ?> <?= e($l) ?><?= $st['on'][$k] ? '' : ' — off' ?></span><?php endforeach; ?>
      </div>
    </div>
    <?php if ($isAdmin && $st['missing'] && !$miss): ?>
      <form method="post" style="margin:0"><?= csrf_field() ?><input type="hidden" name="action" value="social_all_on"><button class="btn btn-primary btn-sm">Turn on what is off</button></form>
    <?php endif; ?>
  </div>
  <div class="table-wrap" style="margin-top:12px"><table class="data"><?= $thead ?><tbody><?php foreach ($st['used'] as $p) echo $row($p); ?></tbody></table></div>

  <?php /* Is Meta pushing events to us, and when did Revenect last fetch them itself? */
    $ago = function (?string $t): string {
        if (!$t) return '';
        $m = (int) round((time() - strtotime($t)) / 60);
        return $m < 1 ? 'just now' : ($m < 60 ? $m . ' min ago' : ($m < 1440 ? round($m / 60) . ' h ago' : date('j M, H:i', strtotime($t))));
    };
    $live = array_filter($st['used'], fn($p) => !empty($p['last_event_at']));
    $lastSync = max(array_map(fn($p) => (string) ($p['social_synced_at'] ?? ''), $st['used']) ?: ['']); ?>
  <?php
    $igOn = array_filter($st['used'], fn($p) => (int) $p['ig_msg_on'] || (int) ($p['ig_comments_on'] ?? 0));
    $fetchErr = [];
    foreach ($st['used'] as $p) foreach (['instagram' => 'Instagram messages', 'ig_comments' => 'Instagram comments', 'messenger' => 'Messenger messages'] as $k => $l)
        if (($v = social_note('social_err_' . $k . '_' . (int) $p['id'])) !== '') $fetchErr[] = $l . ($st['used'] && count($st['used']) > 1 ? ' (' . $p['name'] . ')' : '') . ': ' . social_ig_explain(preg_replace('/\s*\[[^\]]*\]$/', '', $v), preg_match('/\[([^\]]+)\]$/', $v, $cm) ? $cm[1] : '');
    $igCheck = $_SESSION['ig_check'] ?? null; unset($_SESSION['ig_check']);
  ?>
  <?php if ($fetchErr): ?>
    <div class="alert error" style="margin:12px 0 0;font-size:13px"><strong>Meta refused the last fetch:</strong><ul style="margin:6px 0 0;padding-inline-start:18px"><?php foreach ($fetchErr as $fe): ?><li><?= e($fe) ?></li><?php endforeach; ?></ul></div>
  <?php endif; ?>
  <?php if ($igOn): ?>
  <div class="sc-igcheck" id="igcheck">
    <div class="row-between" style="flex-wrap:wrap;gap:8px">
      <div><strong>Instagram not arriving?</strong> <span class="text-muted" style="font-size:12.5px">Revenect asks Meta each thing that decides it, fixes what it can, and says what to change.</span></div>
      <?php if ($isAdmin): ?><form method="post" style="margin:0"><?= csrf_field() ?><input type="hidden" name="action" value="social_check_ig"><button class="btn btn-primary btn-sm">Check Instagram</button></form><?php endif; ?>
    </div>
    <?php if ($igCheck): foreach ($igCheck as $blk): ?>
      <?php if (count($igCheck) > 1 && $blk['page'] !== ''): ?><div style="font-weight:600;margin-top:10px"><?= e($blk['page']) ?></div><?php endif; ?>
      <ul class="sc-checks">
        <?php foreach ($blk['checks'] as $c): ?>
          <li class="<?= $c['ok'] === true ? 'ok' : ($c['ok'] === false ? 'bad' : 'warn') ?>"><span class="sc-ck" aria-hidden="true"><?= $c['ok'] === true ? '✓' : ($c['ok'] === false ? '✕' : '!') ?></span>
            <div><strong><?= e($c['what']) ?></strong><?php if ($c['detail'] !== ''): ?><div class="text-muted" style="font-size:12.5px"><?= e($c['detail']) ?></div><?php endif; ?></div></li>
        <?php endforeach; ?>
      </ul>
    <?php endforeach; endif; ?>
  </div>
  <?php endif; ?>
  <div class="sc-sync">
    <div class="sc-sync-line">
      <span class="pill <?= $live ? 'green' : 'gold' ?>"><?= $live ? 'Real-time on' : 'Real-time not reaching us yet' ?></span>
      <span class="text-muted"><?= $live ? 'Last event from Meta ' . e($ago(max(array_map(fn($p) => (string) $p['last_event_at'], $live)))) . '.' : 'Meanwhile Revenect fetches new messages and comments itself every 2 minutes.' ?>
        <?= $lastSync !== '' ? ' Last fetched ' . e($ago($lastSync)) . '.' : '' ?></span>
      <?php if ($isAdmin): ?><form method="post" style="margin:0"><?= csrf_field() ?><input type="hidden" name="action" value="social_sync_now">
        <button class="btn btn-ghost btn-sm">↻ Fetch recent messages &amp; comments</button></form><?php endif; ?>
    </div>
    <?php if (!$live && $isAdmin): ?>
    <details class="sc-live-help"><summary>Make messages arrive instantly (Meta app settings)</summary>
      <ol>
        <li>In Meta for Developers, open the Revenect app → <strong>Webhooks</strong> (in the Messenger and Instagram use cases). Callback URL
          <code><?= e(rtrim(app_base_url(), '/')) ?>/webhook_leads.php</code>, with the same verify token as lead forms.</li>
        <li>Subscribe the <strong>Page</strong> object to <code>messages</code>, <code>messaging_postbacks</code>, <code>message_reads</code>, <code>feed</code>, and the
          <strong>Instagram</strong> object to <code>messages</code>, <code>comments</code>.</li>
        <li>Switch the app to <strong>Live</strong>. In Development mode Meta only sends events from people who have a role on the app — real customers' messages never arrive.</li>
      </ol>
      <p class="text-muted" style="font-size:12px;margin:0">This card turns green on the first real-time event.</p>
    </details>
    <?php endif; ?>
  </div>
</div>
<?php endif; ?>

<?php $free = array_values(array_filter($st['pages'], fn($p) => !in_array((int) $p['id'], $usedIds, true)));
if ($isAdmin && $free): ?>
<div class="card" id="choose">
  <h2 style="margin:0 0 4px"><?= $st['used'] ? 'Add another Page' : 'Pick your Page' ?></h2>
  <p class="text-muted" style="font-size:12.5px;margin:0 0 12px">One click: everything your plan includes<?= isset($st['switches']['comments_on']) || isset($st['switches']['ig_comments_on']) ? ' (messages and comments)' : '' ?> is switched on for that Page and its Instagram account, and the last two weeks are brought in.</p>
  <div class="sc-pages">
    <?php foreach ($free as $p): ?>
      <form method="post" class="sc-page"><?= csrf_field() ?><input type="hidden" name="action" value="social_use_page"><input type="hidden" name="page" value="<?= (int) $p['id'] ?>">
        <div class="sc-page-who"><span class="sc-ico sc-fb" aria-hidden="true">f</span><div><strong><?= e((string) $p['name']) ?></strong>
          <span class="sc-page-ig"><?= !empty($p['ig_username']) ? '<span class="sc-ico sc-ig" aria-hidden="true">◎</span> @' . e((string) $p['ig_username']) : 'No Instagram account linked' ?></span></div></div>
        <button class="btn btn-primary btn-sm"<?= $miss ? ' disabled title="Reconnect Facebook first (see above)"' : '' ?>>Use this Page</button>
      </form>
    <?php endforeach; ?>
  </div>
  <?php if (!empty($st['switches']['ig_msg_on']) && !array_filter($st['pages'], fn($p) => !empty($p['ig_username']))): ?>
    <p class="text-muted" style="font-size:12px;margin:10px 0 0">Instagram not showing? In the Instagram app switch to a professional account, link it to the Page (Settings → Account → Sharing to other apps / Accounts Center), then press <strong>Reconnect</strong> below.</p>
  <?php endif; ?>
</div>
<?php endif; ?>

<?php if (count($st['pages']) > count($st['used'])): ?>
<details class="card sc-all">
  <summary><strong>All your Pages (<?= count($st['pages']) ?>)</strong> <span class="text-muted" style="font-size:12.5px">— switch single things on or off per Page</span></summary>
  <div class="table-wrap" style="margin-top:12px"><table class="data"><?= $thead ?><tbody><?php foreach ($st['pages'] as $p) if (!in_array((int) $p['id'], $usedIds, true)) echo $row($p); ?></tbody></table></div>
</details>
<?php endif; ?>

<?php if ($isAdmin && !$miss): ?>
<form method="post" class="sc-reconnect"><?= csrf_field() ?><input type="hidden" name="action" value="fb_connect"><input type="hidden" name="return" value="social.php">
  <button class="btn btn-ghost btn-sm"><?= social_fb_icon() ?> Reconnect / add Pages from Facebook</button>
  <span class="text-muted" style="font-size:12px">— also fixes "permission" errors: Facebook asks again for what is missing.</span></form>
<?php endif; ?>
<?php if ($step === 3): ?>
  <div class="alert success">All set. New Messenger and Instagram messages appear in the <a href="inbox.php">Inbox</a><?= client_has_channel($CLIENT, 'fb_comments') || client_has_channel($CLIENT, 'ig_comments') ? '; comments on the <a href="comments.php">Comments</a> page' : '' ?>. Automations can start from them too (Automations → Trigger).</div>
<?php endif; ?>
<?php endif; ?>
<?php if ($isAdmin) { echo cl_card($cid); echo meta_ads_card($cid); } ?>
<?php layout_footer(); ?>
