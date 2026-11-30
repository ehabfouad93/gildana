<?php
declare(strict_types=1);

/**
 * Ad spend from Meta, so the CRM can say what each lead, visit and sale cost.
 *
 * Read with the Marketing API's insights, per ad per day, from each ad account the client
 * connects — either through the same Facebook login as lead forms (needs the ads_read
 * permission; the token lasts about 60 days, then the login is repeated) or with a pasted
 * System User token from Business Settings (does not expire). Tokens are stored encrypted and
 * never shown back.
 *
 * The last three days are re-read every hour, because Meta keeps correcting recent spend. The
 * first read goes back 90 days.
 */

require_once __DIR__ . '/meta_leads.php';

const META_ADS_BACKFILL_DAYS = 90;
const META_ADS_REFRESH_DAYS  = 3;

/** The ad accounts a token can read. */
function meta_ads_accounts_for(string $token): array
{
    $r = meta_http('GET', 'me/adaccounts', ['fields' => 'account_id,name,currency,account_status', 'limit' => 100, 'access_token' => $token]);
    if (!$r['ok']) return ['ok' => false, 'error' => meta_ads_explain((string) $r['error'])];
    $out = [];
    foreach ((array) ($r['json']['data'] ?? []) as $a) {
        $id = (string) ($a['id'] ?? ('act_' . ($a['account_id'] ?? '')));
        if ($id === 'act_') continue;
        $out[] = ['account_id' => str_starts_with($id, 'act_') ? $id : 'act_' . $id, 'name' => (string) ($a['name'] ?? $id),
                  'currency' => (string) ($a['currency'] ?? ''), 'active' => (int) ($a['account_status'] ?? 1) === 1];
    }
    return ['ok' => true, 'accounts' => $out];
}

/**
 * A pasted token, checked the way Meta sees it, and its ad accounts — or exactly why not.
 *
 * Pasted tokens fail for a handful of reasons that Meta's own error hides: a Page token instead
 * of a user / System User one, ads_read not ticked when it was generated, the System User not
 * given the ad account, or a token copied with "Bearer" or a line break in it. Each is named.
 * A System User only sees accounts assigned to it, which /me/adaccounts may not list, so its
 * assigned and its business's accounts are asked too.
 */
function meta_ads_token_connect(string $raw): array
{
    $tok = preg_replace('/\s+/', '', preg_replace('/^\s*(Bearer|OAuth)\s+/i', '', trim($raw, " \t\n\r\0\x0B\"'")));
    if ($tok === '') return ['ok' => false, 'error' => 'Paste the token first.'];
    if (!preg_match('/^EA[A-Za-z0-9]{20,}$/', $tok)) return ['ok' => false, 'error' => 'That does not look like a Meta access token (they start with "EA" and are one long line of letters and numbers). Copy it again with the Copy button next to it.'];

    // What kind of token is it, for which app, with which permissions? (debug_token, with the app's own token)
    $cfg = meta_cfg(); $kind = 'system'; $scopes = null;
    if ($cfg['app_id'] !== '' && $cfg['app_secret'] !== '') {
        $d = meta_http('GET', 'debug_token', ['input_token' => $tok, 'access_token' => $cfg['app_id'] . '|' . $cfg['app_secret']]);
        $info = (array) ($d['json']['data'] ?? []);
        if ($d['ok'] && $info) {
            if (empty($info['is_valid'])) return ['ok' => false, 'error' => 'Meta says this token is not valid' . (!empty($info['error']['message']) ? ': ' . $info['error']['message'] : '') . '. Generate a new one and paste it right away.'];
            $type = strtoupper((string) ($info['type'] ?? ''));
            if ($type === 'PAGE') return ['ok' => false, 'error' => 'This is a Page token — it can answer messages but cannot read ad spend. Generate the token from the System User (Business Settings → System users → Generate new token), not from a Page.'];
            $scopes = array_map('strval', (array) ($info['scopes'] ?? []));
            if ($scopes && !array_intersect(['ads_read', 'ads_management'], $scopes)) {
                return ['ok' => false, 'error' => 'The token has no ads_read permission (it has: ' . implode(', ', array_slice($scopes, 0, 8)) . '). Generate it again and tick ads_read in the list of permissions.'];
            }
            $kind = ((int) ($info['expires_at'] ?? 0)) === 0 ? 'system' : 'login';
        }
    }

    $r = meta_ads_find_accounts($tok);
    if (!$r['ok']) return $r;
    $accounts = $r['accounts'];
    if (!$accounts) return ['ok' => false, 'error' => 'The token works, but no ad account is shared with it. In Business Settings → System users → this user → Assign assets → Ad accounts, tick your ad account with "View performance" (or Manage), then press Connect again — no new token needed.'];
    return ['ok' => true, 'accounts' => $accounts, 'token' => $tok, 'kind' => $kind];
}

/** Every ad account a token can read: its own list, then (for a System User) its assigned accounts and its businesses'. */
function meta_ads_find_accounts(string $tok): array
{
    $r = meta_ads_accounts_for($tok);
    if (!$r['ok']) {
        $probe = meta_http('GET', 'me/adaccounts', ['fields' => 'id', 'limit' => 1, 'access_token' => $tok]);
        return ['ok' => false, 'error' => $r['error'] . ' (Meta said: ' . ($probe['error'] ?: '—') . ')'];
    }
    $accounts = $r['accounts'];
    if (!$accounts) {
        // A System User's assigned accounts, then every account of the businesses it belongs to.
        $me = meta_http('GET', 'me', ['fields' => 'id', 'access_token' => $tok]);
        $more = [];
        if (!empty($me['json']['id'])) $more[] = meta_http('GET', $me['json']['id'] . '/assigned_ad_accounts', ['fields' => 'account_id,name,currency,account_status', 'limit' => 100, 'access_token' => $tok]);
        $biz = meta_http('GET', 'me/businesses', ['fields' => 'id', 'limit' => 25, 'access_token' => $tok]);
        foreach ((array) ($biz['json']['data'] ?? []) as $b) foreach (['owned_ad_accounts', 'client_ad_accounts'] as $edge)
            $more[] = meta_http('GET', $b['id'] . '/' . $edge, ['fields' => 'account_id,name,currency,account_status', 'limit' => 100, 'access_token' => $tok]);
        $seen = [];
        foreach ($more as $m) foreach ((array) ($m['json']['data'] ?? []) as $a) {
            $id = (string) ($a['id'] ?? ('act_' . ($a['account_id'] ?? '')));
            if ($id === 'act_' || isset($seen[$id])) continue;
            $seen[$id] = 1;
            $accounts[] = ['account_id' => str_starts_with($id, 'act_') ? $id : 'act_' . $id, 'name' => (string) ($a['name'] ?? $id),
                           'currency' => (string) ($a['currency'] ?? ''), 'active' => (int) ($a['account_status'] ?? 1) === 1];
        }
    }
    return ['ok' => true, 'accounts' => $accounts];
}

/**
 * The "Connect ad accounts with Facebook" login came back: code → long-lived token → ad accounts.
 * No Pages needed (an advertiser may have none to give). Returns [message, type].
 */
function meta_ads_finish_login(int $clientId, string $code): array
{
    $c = meta_cfg();
    $short = meta_http('GET', 'oauth/access_token', ['client_id' => $c['app_id'], 'client_secret' => $c['app_secret'], 'redirect_uri' => meta_redirect_uri(), 'code' => $code]);
    if (!$short['ok'] || empty($short['json']['access_token'])) return ['Facebook did not finish the sign-in: ' . ($short['error'] ?: 'no token came back') . '. Try again.', 'error'];
    $long = meta_http('GET', 'oauth/access_token', ['grant_type' => 'fb_exchange_token', 'client_id' => $c['app_id'], 'client_secret' => $c['app_secret'], 'fb_exchange_token' => $short['json']['access_token']]);
    $tok = (string) ($long['json']['access_token'] ?? $short['json']['access_token']);
    $exp = (int) ($long['json']['expires_in'] ?? 0);

    $perm = meta_http('GET', 'me/permissions', ['access_token' => $tok]);
    $granted = [];
    foreach ((array) ($perm['json']['data'] ?? []) as $pp) if (($pp['status'] ?? '') === 'granted') $granted[] = (string) $pp['permission'];
    if ($perm['ok'] && !array_intersect(['ads_read', 'ads_management'], $granted))
        return ['Facebook did not give permission to read ads. Press the button again and leave "ads_read" (manage / read your ads) switched on. If Facebook never asks for it, the Revenect administrator adds ads_read to the app\'s login configuration.', 'error'];

    $r = meta_ads_find_accounts($tok);
    if (!$r['ok']) return [$r['error'], 'error'];
    if (!$r['accounts']) return ['You signed in, but this Facebook account can see no ad account. Ask the ad account\'s owner to add you (Business Settings → Ad accounts → People), or use a System User token.', 'error'];
    try { db_run("DELETE FROM app_settings WHERE k=?", ['meta_ads_err_' . $clientId]); } catch (Throwable $e) {}
    $n = meta_ads_save_accounts($clientId, $tok, 'login', $r['accounts'], date('Y-m-d H:i:s', time() + ($exp ?: 60 * 86400)));
    return [$n . ' ad account' . ($n === 1 ? '' : 's') . ' connected: ' . implode(', ', array_column($r['accounts'], 'name')) . '. Spend is read within the hour — or press Read now. The Facebook sign-in lasts about two months; connect again then (or use a System User token, which does not expire).', 'success'];
}

/** Save the ad accounts a token can read (keeping each one's on/off choice). */
function meta_ads_save_accounts(int $clientId, string $token, string $kind, array $accounts, ?string $expires = null): int
{
    $n = 0;
    foreach ($accounts as $a) {
        db_run("INSERT INTO meta_ad_accounts (client_id,account_id,name,currency,token_enc,token_kind,token_expires,enabled,created_at)
                VALUES (?,?,?,?,?,?,?,1,NOW())
                ON DUPLICATE KEY UPDATE name=VALUES(name), currency=VALUES(currency), token_enc=VALUES(token_enc),
                                        token_kind=VALUES(token_kind), token_expires=VALUES(token_expires), last_error=NULL",
               [$clientId, $a['account_id'], mb_substr($a['name'], 0, 190), $a['currency'] ?: null, encrypt_secret($token), $kind, $expires]);
        $n++;
    }
    return $n;
}

function meta_ads_accounts(int $clientId): array
{
    try { return db_all("SELECT * FROM meta_ad_accounts WHERE client_id=? ORDER BY name", [$clientId]); }
    catch (Throwable $e) { return []; }
}

/** Meta's error, in words a client can act on. */
function meta_ads_explain(string $err): string
{
    if (stripos($err, 'ads_read') !== false || stripos($err, 'permission') !== false || stripos($err, '(#200)') !== false || stripos($err, '(#10)') !== false) {
        return 'Facebook did not give permission to read ad spend (ads_read). Connect again and allow it, or paste a System User token.';
    }
    if (stripos($err, 'expired') !== false || stripos($err, 'Session has expired') !== false || stripos($err, 'OAuthException') !== false) {
        return 'The Facebook connection has expired. Connect again, or use a System User token, which does not expire.';
    }
    return $err !== '' ? $err : 'Facebook did not answer.';
}

/**
 * Read one ad account's spend for these days, per ad per day, and store it.
 *
 * @return array{ok:bool, rows?:int, error?:string}
 */
function meta_ads_sync_account(array $acc, string $since, string $until): array
{
    $token = $acc['token_enc'] ? decrypt_secret((string) $acc['token_enc']) : '';
    if ($token === '') return ['ok' => false, 'error' => 'No token for this ad account.'];
    $params = ['level' => 'ad', 'time_increment' => 1, 'limit' => 500, 'access_token' => $token,
               'fields' => 'ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,spend,impressions,clicks,date_start',
               'time_range' => json_encode(['since' => $since, 'until' => $until])];
    $rows = 0; $guard = 0;
    do {
        $r = meta_http('GET', $acc['account_id'] . '/insights', $params);
        if (!$r['ok']) {
            $err = meta_ads_explain((string) $r['error']);
            db_run("UPDATE meta_ad_accounts SET last_error=? WHERE id=?", [mb_substr($err, 0, 255), (int) $acc['id']]);
            return ['ok' => false, 'error' => $err];
        }
        foreach ((array) ($r['json']['data'] ?? []) as $d) {
            if (empty($d['ad_id']) || empty($d['date_start'])) continue;
            db_run("INSERT INTO meta_ad_spend (client_id,account_id,day,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,spend,impressions,clicks)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                    ON DUPLICATE KEY UPDATE ad_name=VALUES(ad_name), adset_id=VALUES(adset_id), adset_name=VALUES(adset_name),
                        campaign_id=VALUES(campaign_id), campaign_name=VALUES(campaign_name), spend=VALUES(spend),
                        impressions=VALUES(impressions), clicks=VALUES(clicks)",
                   [(int) $acc['client_id'], $acc['account_id'], substr((string) $d['date_start'], 0, 10), (string) $d['ad_id'],
                    mb_substr((string) ($d['ad_name'] ?? ''), 0, 190) ?: null, (string) ($d['adset_id'] ?? '') ?: null,
                    mb_substr((string) ($d['adset_name'] ?? ''), 0, 190) ?: null, (string) ($d['campaign_id'] ?? '') ?: null,
                    mb_substr((string) ($d['campaign_name'] ?? ''), 0, 190) ?: null, (float) ($d['spend'] ?? 0),
                    (int) ($d['impressions'] ?? 0), (int) ($d['clicks'] ?? 0)]);
            $rows++;
        }
        $after = (string) ($r['json']['paging']['cursors']['after'] ?? '');
        $more = !empty($r['json']['paging']['next']) && $after !== '';
        $params['after'] = $after;
    } while ($more && ++$guard < 200);
    db_run("UPDATE meta_ad_accounts SET last_synced_at=NOW(), last_error=NULL, synced_from=LEAST(COALESCE(synced_from, ?), ?) WHERE id=?",
           [$since, $since, (int) $acc['id']]);
    meta_ads_link_leads((int) $acc['client_id']);
    return ['ok' => true, 'rows' => $rows];
}

/**
 * Leads that know their ad but not its campaign (click-to-WhatsApp ads say only the ad) get the
 * campaign and ad set from the spend rows, so they count under the right campaign.
 */
function meta_ads_link_leads(int $clientId): int
{
    return (int) db_run("UPDATE contacts c JOIN (SELECT ad_id, MAX(ad_name) ad_name, MAX(adset_id) adset_id, MAX(adset_name) adset_name,
                                                        MAX(campaign_id) campaign_id, MAX(campaign_name) campaign_name
                                                   FROM meta_ad_spend WHERE client_id=? GROUP BY ad_id) a ON a.ad_id = c.meta_ad_id
                            SET c.meta_campaign_id = COALESCE(NULLIF(c.meta_campaign_id,''), a.campaign_id),
                                c.campaign = COALESCE(NULLIF(c.campaign,''), a.campaign_name),
                                c.meta_adset_id = COALESCE(NULLIF(c.meta_adset_id,''), a.adset_id),
                                c.adset = COALESCE(NULLIF(c.adset,''), a.adset_name),
                                c.ad_name = COALESCE(NULLIF(c.ad_name,''), a.ad_name)
                          WHERE c.client_id=? AND (c.meta_campaign_id IS NULL OR c.meta_campaign_id='')", [$clientId, $clientId]);
}

/** The worker's pass: each enabled account, once an hour — 90 days the first time, then the last 3. */
function meta_ads_tick(): int
{
    try {
        $accs = db_all("SELECT * FROM meta_ad_accounts WHERE enabled=1 AND (last_synced_at IS NULL OR last_synced_at < NOW() - INTERVAL 1 HOUR) LIMIT 20");
    } catch (Throwable $e) { return 0; }
    $n = 0;
    foreach ($accs as $a) {
        $since = $a['last_synced_at'] ? date('Y-m-d', strtotime('-' . META_ADS_REFRESH_DAYS . ' days')) : date('Y-m-d', strtotime('-' . META_ADS_BACKFILL_DAYS . ' days'));
        $r = meta_ads_sync_account($a, $since, date('Y-m-d'));
        if ($r['ok']) $n++;
        else db_run("UPDATE meta_ad_accounts SET last_synced_at=NOW() WHERE id=?", [(int) $a['id']]);   // try again in an hour, not every minute
    }
    return $n;
}

/** Spend in the period for the campaigns (or ads) of an account's clients — key => spend, clicks, name. */
function meta_ads_spend(int $clientId, string $from, string $to, string $level = 'campaign'): array
{
    $col = $level === 'ad' ? 'ad_id' : ($level === 'adset' ? 'adset_id' : 'campaign_id');
    $name = $level === 'ad' ? 'ad_name' : ($level === 'adset' ? 'adset_name' : 'campaign_name');
    $out = [];
    try {
        foreach (db_all("SELECT $col k, MAX($name) name, SUM(spend) spend, SUM(clicks) clicks, SUM(impressions) imp
                           FROM meta_ad_spend WHERE client_id=? AND day BETWEEN ? AND ? AND $col IS NOT NULL GROUP BY $col", [$clientId, $from, $to]) as $r)
            $out[(string) $r['k']] = ['name' => (string) $r['name'], 'spend' => (float) $r['spend'], 'clicks' => (int) $r['clicks'], 'imp' => (int) $r['imp']];
    } catch (Throwable $e) {}
    return $out;
}

/**
 * The "Ad spend" card's buttons: paste a token, switch an account off/on, read now, remove.
 * Returns [message, type] or null when the POST was not one of them.
 */
function meta_ads_card_handle(int $cid, array $post): ?array
{
    $a = (string) ($post['action'] ?? '');
    if ($a === 'ads_login') {
        if (!meta_configured()) return ['Facebook is not set up on this platform yet — ask the Revenect team.', 'error'];
        $_SESSION['meta_return'] = 'social.php';
        $_SESSION['meta_purpose'] = 'ads';
        $uid = function_exists('current_user') ? (int) (current_user()['id'] ?? 0) : 0;
        header('Location: ' . meta_auth_url($cid, $uid ?: null, 'ads'));
        exit;
    }
    if ($a === 'ads_token') {
        $r = meta_ads_token_connect((string) ($post['token'] ?? ''));
        if (!$r['ok']) return [$r['error'], 'error'];
        try { db_run("DELETE FROM app_settings WHERE k=?", ['meta_ads_err_' . $cid]); } catch (Throwable $e) {}
        $n = meta_ads_save_accounts($cid, $r['token'], $r['kind'], $r['accounts']);
        return [$n . ' ad account' . ($n === 1 ? '' : 's') . ' connected: ' . implode(', ', array_column($r['accounts'], 'name')) . '. Spend is read within the hour — or press Read now.', 'success'];
    }
    if ($a === 'ads_toggle') {
        db_run("UPDATE meta_ad_accounts SET enabled=1-enabled WHERE id=? AND client_id=?", [(int) ($post['acc'] ?? 0), $cid]);
        return ['Saved.', 'success'];
    }
    if ($a === 'ads_sync') {
        $acc = db_row("SELECT * FROM meta_ad_accounts WHERE id=? AND client_id=?", [(int) ($post['acc'] ?? 0), $cid]);
        if (!$acc) return ['That ad account is not connected.', 'error'];
        @set_time_limit(180);
        $since = $acc['last_synced_at'] ? date('Y-m-d', strtotime('-' . META_ADS_REFRESH_DAYS . ' days')) : date('Y-m-d', strtotime('-' . META_ADS_BACKFILL_DAYS . ' days'));
        $r = meta_ads_sync_account($acc, $since, date('Y-m-d'));
        return [$r['ok'] ? 'Read ' . number_format($r['rows']) . ' days of ad spend.' : $r['error'], $r['ok'] ? 'success' : 'error'];
    }
    if ($a === 'ads_remove') {
        db_run("DELETE FROM meta_ad_accounts WHERE id=? AND client_id=?", [(int) ($post['acc'] ?? 0), $cid]);
        return ['Ad account removed. Spend already read stays in the reports.', 'success'];
    }
    return null;
}

/** The "Ad spend" card. */
function meta_ads_card(int $cid): string
{
    $adAccs = meta_ads_accounts($cid);
    $spend30 = 0.0;
    try { $spend30 = (float) db_val("SELECT COALESCE(SUM(spend),0) FROM meta_ad_spend WHERE client_id=? AND day >= CURDATE() - INTERVAL 29 DAY", [$cid]); } catch (Throwable $e) {}
    $money = function_exists('crm_money_fmt') ? crm_money_fmt($spend30, $cid) : number_format($spend30, 2);
    $roi = function_exists('can_use') && can_use('crm') ? '<a href="crm_reports.php?r=roi">Reports → Return on ad spend</a>' : 'the reports';
    ob_start(); ?>
<div class="card" id="ads">
  <h2>Ad accounts &amp; spend</h2>
  <p class="text-muted" style="font-size:12.5px;margin-top:-4px">Reads what each campaign, ad set and ad spent, day by day, so <?= $roi ?> can show the cost of a lead, a visit and a sale. Also lets automations start from a chosen ad or campaign.</p>
  <?php if ($adAccs): ?>
  <div class="table-wrap"><table class="data">
    <thead><tr><th>Ad account</th><th>Connected with</th><th>Last read</th><th></th></tr></thead><tbody>
    <?php foreach ($adAccs as $a_): ?>
      <tr><td><strong><?= e((string) $a_['name']) ?></strong> <span class="text-muted" style="font-size:12px"><?= e((string) $a_['account_id']) ?><?= $a_['currency'] ? ' · ' . e((string) $a_['currency']) : '' ?></span>
          <?php if (!(int) $a_['enabled']): ?><span class="pill gray">Off</span><?php endif; ?></td>
        <td style="font-size:12.5px"><?= $a_['token_kind'] === 'system' ? 'System User token' : 'Facebook login' ?>
          <?php if ($a_['token_kind'] === 'login' && $a_['token_expires']): $left = (int) floor((strtotime((string) $a_['token_expires']) - time()) / 86400); ?>
            <span class="<?= $left < 10 ? 'crm-late' : 'text-muted' ?>" style="display:block;font-size:11.5px"><?= $left > 0 ? 'expires in ' . $left . ' days — connect again before' : 'expired — connect again' ?></span><?php endif; ?></td>
        <td style="font-size:12.5px"><?= $a_['last_synced_at'] ? e(date('j M, H:i', strtotime((string) $a_['last_synced_at']))) : 'Not yet' ?>
          <?php if ($a_['last_error']): ?><span class="crm-late" style="display:block;font-size:11.5px"><?= e((string) $a_['last_error']) ?></span><?php endif; ?></td>
        <td style="text-align:end;white-space:nowrap">
          <form method="post" style="display:inline"><?= csrf_field() ?><input type="hidden" name="acc" value="<?= (int) $a_['id'] ?>">
            <button class="btn btn-ghost btn-sm" name="action" value="ads_sync">Read now</button>
            <button class="btn-link" name="action" value="ads_toggle"><?= (int) $a_['enabled'] ? 'Turn off' : 'Turn on' ?></button>
            <button class="btn-link" style="color:var(--danger)" name="action" value="ads_remove" onclick="return confirm('Remove this ad account? Spend already read stays.')">Remove</button></form></td></tr>
    <?php endforeach; ?></tbody></table></div>
  <p class="text-muted" style="font-size:12.5px">Last 30 days: <strong><?= e($money) ?></strong> spent. The last three days are read again every hour, because Meta keeps correcting them.</p>
  <?php else: ?>
    <p class="note">No ad account yet. Two ways — pick one.</p>
    <?php $adsWhy = (string) (db_val("SELECT v FROM app_settings WHERE k=?", ['meta_ads_err_' . $cid]) ?? ''); if ($adsWhy !== ''): ?>
      <div class="alert error" style="font-size:12.5px">When Facebook was last connected, the ad accounts could not be read: <?= e($adsWhy) ?></div>
    <?php endif; ?>
  <?php endif; ?>
  <div class="ads-ways">
    <form method="post" class="ads-way"><?= csrf_field() ?><input type="hidden" name="action" value="ads_login">
      <strong>1. Sign in with Facebook</strong>
      <span class="text-muted">Easiest: sign in with the Facebook account that runs the ads and tick the ad account. Lasts about two months.</span>
      <button class="btn btn-primary btn-sm fb-connect-btn"><?= function_exists('social_fb_icon') ? social_fb_icon() : '' ?> Connect ad accounts with Facebook</button></form>
    <div class="ads-way"><strong>2. System User token</strong>
      <span class="text-muted">Never expires — best for an agency or a business that runs ads for a long time. Steps below.</span></div>
  </div>
  <details class="mt10" <?= $adAccs ? '' : 'open' ?>><summary class="btn-link"><?= $adAccs ? 'Add more ad accounts with a token' : 'Connect with a System User token' ?></summary>
    <ol style="font-size:12.5px;line-height:1.7;margin:8px 0;padding-inline-start:18px">
      <li><a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noopener">Business Settings → System users</a> → <strong>Add</strong> (role Admin).</li>
      <li>On that user: <strong>Assign assets</strong> → <em>Ad accounts</em> → tick your ad account → <em>View performance</em> → Save. Do the same under <em>Apps</em> for the Revenect app if it is listed.</li>
      <li><strong>Generate new token</strong> → choose the app → expiry <em>Never</em> → tick <code>ads_read</code> (and <code>business_management</code>) → Generate → Copy.</li>
      <li>Paste it here. If something is missing, Revenect says exactly what.</li>
    </ol>
    <form method="post" style="display:flex;gap:8px;flex-wrap:wrap"><?= csrf_field() ?><input type="hidden" name="action" value="ads_token">
      <input name="token" type="password" autocomplete="off" placeholder="EAAB…" style="flex:1;min-width:220px" aria-label="System User token">
      <button class="btn btn-primary btn-sm">Connect ad accounts</button></form>
    <p class="text-muted" style="font-size:12px">A user token from the Graph API Explorer with <code>ads_read</code> works too, but stops after about two months. Stored encrypted, never shown again. Revenect only reads with it.</p>
  </details>
</div>
<?php return (string) ob_get_clean();
}
