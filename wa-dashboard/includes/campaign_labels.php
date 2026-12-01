<?php
declare(strict_types=1);

/**
 * Campaign labels for Meta leads.
 *
 * Someone comments on an ad, or writes from one (Messenger, Instagram, WhatsApp, an m.me link):
 * find which campaign / ad set / ad it was, put that on the lead (first source kept), give them a
 * label — the campaign's name or the short one the account chose — and, for a comment, send the
 * campaign's private reply when no automation or reply rule already did.
 *
 * A comment names only its post. Ads name their post in their creative
 * (effective_object_story_id for Facebook, effective_instagram_media_id for Instagram), so the
 * client's ads are read from Meta every few hours into meta_ad_map, and again (at most every ten
 * minutes) when a comment arrives on a post we have never seen.
 */

require_once __DIR__ . '/ad_picker.php';
require_once __DIR__ . '/contacts.php';

const CL_UNMAPPED = 'Organic / Unmapped';
const CL_SYNC_EVERY = 6 * 3600;

function cl_ready(): bool
{
    static $ok = null;
    if ($ok === null) { try { $ok = (bool) db_val("SHOW TABLES LIKE 'contact_sources'") && db_has_column('meta_ad_map', 'post_id'); } catch (Throwable $e) { $ok = false; } }
    return $ok;
}

function cl_note(string $k): string
{
    try { return (string) db_val("SELECT v FROM app_settings WHERE k=?", [$k]); } catch (Throwable $e) { return ''; }
}

function cl_note_set(string $k, string $v): void
{
    try { db_run("INSERT INTO app_settings (k,v,updated_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_at=NOW()", [$k, mb_substr($v, 0, 4000)]); } catch (Throwable $e) {}
}

/* ───────────────────────── reading the ads ───────────────────────── */

/**
 * Read every ad of the client's connected ad accounts with its campaign, ad set and post.
 * Returns ['ok' => bool, 'ads' => n, 'error' => string].
 */
function cl_sync_ads(int $clientId): array
{
    if (!cl_ready()) return ['ok' => false, 'ads' => 0, 'error' => 'Run the database update first.'];
    $n = 0; $err = '';
    $accs = db_all("SELECT * FROM meta_ad_accounts WHERE client_id=? AND enabled=1 AND token_enc IS NOT NULL", [$clientId]);
    if (!$accs) return ['ok' => false, 'ads' => 0, 'error' => 'No ad account is connected yet — connect one under Ad accounts & spend.'];
    foreach ($accs as $acc) {
        $r = adp_list($acc['account_id'] . '/ads', ['fields' => 'id,name,effective_status,updated_time,adset{id,name},campaign{id,name},creative{effective_object_story_id,effective_instagram_media_id}'], adp_token($acc), 2000);
        if (!$r['ok'] && $err === '') $err = (string) $r['error'];
        foreach ((array) $r['data'] as $a) {
            $adId = (string) ($a['id'] ?? ''); $cid = (string) ($a['campaign']['id'] ?? '');
            if ($adId === '') continue;
            db_run("INSERT INTO meta_ad_map (client_id,ad_id,campaign_id,campaign_name,adset_id,adset_name,ad_name,post_id,ig_media_id,ad_status,account_id,updated_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,NOW())
                    ON DUPLICATE KEY UPDATE campaign_id=VALUES(campaign_id), campaign_name=VALUES(campaign_name), adset_id=VALUES(adset_id), adset_name=VALUES(adset_name),
                                            ad_name=VALUES(ad_name), post_id=VALUES(post_id), ig_media_id=VALUES(ig_media_id), ad_status=VALUES(ad_status),
                                            account_id=VALUES(account_id), updated_at=NOW()",
                   [$clientId, $adId, $cid, mb_substr((string) ($a['campaign']['name'] ?? ''), 0, 190) ?: null,
                    (string) ($a['adset']['id'] ?? '') ?: null, mb_substr((string) ($a['adset']['name'] ?? ''), 0, 190) ?: null,
                    mb_substr((string) ($a['name'] ?? ''), 0, 190) ?: null,
                    (string) ($a['creative']['effective_object_story_id'] ?? '') ?: null,
                    (string) ($a['creative']['effective_instagram_media_id'] ?? '') ?: null,
                    (string) ($a['effective_status'] ?? '') ?: null, (string) $acc['account_id']]);
            if ($cid !== '') {
                db_run("INSERT INTO meta_campaign_settings (client_id,campaign_id,campaign_name,updated_at) VALUES (?,?,?,NOW())
                        ON DUPLICATE KEY UPDATE campaign_name=VALUES(campaign_name)",
                       [$clientId, $cid, mb_substr((string) ($a['campaign']['name'] ?? ''), 0, 190) ?: null]);
            }
            $n++;
        }
    }
    cl_note_set('cl_synced_' . $clientId, date('Y-m-d H:i:s'));
    if ($err !== '') cl_note_set('cl_sync_err_' . $clientId, $err); else cl_note_set('cl_sync_err_' . $clientId, '');
    return ['ok' => $err === '' || $n > 0, 'ads' => $n, 'error' => $err];
}

/** The worker's pass: each client with an ad account, every six hours. */
function cl_tick(int $max = 5): int
{
    if (!cl_ready()) return 0;
    $done = 0;
    foreach (db_all("SELECT DISTINCT client_id FROM meta_ad_accounts WHERE enabled=1 AND token_enc IS NOT NULL") as $r) {
        if ($done >= $max) break;
        $cid = (int) $r['client_id'];
        $last = cl_note('cl_synced_' . $cid);
        if ($last !== '' && strtotime($last) > time() - CL_SYNC_EVERY) continue;
        cl_sync_ads($cid);
        $done++;
    }
    return $done;
}

/** One row of meta_ad_map as the ad behind a lead. */
function cl_ad_row(array $r): array
{
    return ['ad_id' => (string) $r['ad_id'], 'ad_name' => (string) ($r['ad_name'] ?? ''), 'adset_id' => (string) ($r['adset_id'] ?? ''),
            'adset_name' => (string) ($r['adset_name'] ?? ''), 'campaign_id' => (string) $r['campaign_id'], 'campaign_name' => (string) ($r['campaign_name'] ?? '')];
}

/**
 * The ad behind an ad id, a Facebook post or an Instagram media. Several ads on one post: the
 * active one changed last. Unknown: read the ads again (at most every ten minutes) and look once more.
 */
function cl_ad_for(int $clientId, array $hint): ?array
{
    if (!cl_ready()) return null;
    $find = function () use ($clientId, $hint): ?array {
        foreach (['ad_id' => 'ad_id', 'post_id' => 'post_id', 'ig_media_id' => 'ig_media_id'] as $k => $col) {
            $v = trim((string) ($hint[$k] ?? ''));
            if ($v === '') continue;
            $r = db_row("SELECT * FROM meta_ad_map WHERE client_id=? AND $col=? AND campaign_id<>''
                          ORDER BY (ad_status='ACTIVE') DESC, updated_at DESC LIMIT 1", [$clientId, $v]);
            if ($r) return cl_ad_row($r);
        }
        return null;
    };
    if ($ad = $find()) return $ad;
    $stamp = 'cl_lookup_' . $clientId;
    if (strtotime(cl_note($stamp) ?: '2000-01-01') < time() - 600 && db_val("SELECT 1 FROM meta_ad_accounts WHERE client_id=? AND enabled=1 LIMIT 1", [$clientId])) {
        cl_note_set($stamp, date('Y-m-d H:i:s'));
        cl_sync_ads($clientId);
        if ($ad = $find()) return $ad;
    }
    // A bare ad id Meta can still tell us about (an ad from an account the sync has not reached).
    if (!empty($hint['ad_id']) && adp_campaign_of($clientId, (string) $hint['ad_id']) !== '') {
        $r = db_row("SELECT * FROM meta_ad_map WHERE client_id=? AND ad_id=?", [$clientId, (string) $hint['ad_id']]);
        if ($r) return cl_ad_row($r);
    }
    return null;
}

/** The campaign's settings row (label, replies), or defaults. */
function cl_campaign(int $clientId, string $campaignId): array
{
    $r = $campaignId !== '' ? db_row("SELECT * FROM meta_campaign_settings WHERE client_id=? AND campaign_id=?", [$clientId, $campaignId]) : null;
    return $r ?: ['campaign_id' => $campaignId, 'label' => null, 'reply_text' => null, 'public_reply_text' => null, 'auto_reply' => 0, 'campaign_name' => null];
}

function cl_label_for(int $clientId, ?array $ad): string
{
    if (!$ad) return CL_UNMAPPED;
    $s = cl_campaign($clientId, $ad['campaign_id']);
    $l = trim((string) ($s['label'] ?? ''));
    return mb_substr($l !== '' ? $l : ($ad['campaign_name'] !== '' ? $ad['campaign_name'] : 'Campaign ' . $ad['campaign_id']), 0, 60);
}

/* ───────────────────────── labelling a lead ───────────────────────── */

/**
 * Record where this person came from and label them. $kind: comment | message | ctwa | ref.
 * $extra: platform, ref, comment_id, page (meta_pages row, for the Meta inbox label).
 * Returns the label given ('' when nothing was).
 */
function cl_apply(array $client, int $contactId, string $kind, ?array $ad, array $extra = []): string
{
    if (!cl_ready() || $contactId <= 0) return '';
    $clientId = (int) $client['id'];
    $ref = trim((string) ($extra['ref'] ?? ''));
    if ($kind === 'ref') $label = mb_substr($ref, 0, 60);
    elseif ($ad) $label = cl_label_for($clientId, $ad);
    elseif ($kind === 'comment') $label = CL_UNMAPPED;
    else return '';
    if ($label === '') return '';

    if ($ad && function_exists('crm_set_origin')) {
        crm_set_origin($contactId, array_filter(['platform' => (string) ($extra['platform'] ?? ''), 'campaign' => $ad['campaign_name'], 'meta_campaign_id' => $ad['campaign_id'],
            'adset' => $ad['adset_name'], 'meta_adset_id' => $ad['adset_id'], 'ad_name' => $ad['ad_name'], 'meta_ad_id' => $ad['ad_id']], fn($v) => $v !== ''));
    }
    $cur = (string) db_val("SELECT tags FROM contacts WHERE id=? AND client_id=?", [$contactId, $clientId]);
    $next = tags_join(array_merge(tags_split($cur), [$label]));
    if ($next !== $cur) db_run("UPDATE contacts SET tags=? WHERE id=?", [$next, $contactId]);

    $new = db_run("INSERT IGNORE INTO contact_sources (client_id,contact_id,kind,platform,campaign_id,adset_id,ad_id,label,ref,comment_id,created_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,NOW())",
                  [$clientId, $contactId, $kind, (string) ($extra['platform'] ?? '') ?: null, $ad['campaign_id'] ?? '', ($ad['adset_id'] ?? '') ?: null,
                   ($ad['ad_id'] ?? '') ?: null, $label, $ref, (string) ($extra['comment_id'] ?? '') ?: null]);
    if ($new && function_exists('crm_hook')) {
        try { crm_hook('lead.source', $clientId, $contactId, ['kind' => $kind, 'label' => $label, 'campaign' => $ad['campaign_name'] ?? '', 'campaign_id' => $ad['campaign_id'] ?? '', 'ad_id' => $ad['ad_id'] ?? '', 'ref' => $ref]); } catch (Throwable $e) {}
    }
    if (!empty($extra['page'])) cl_meta_label($client, (array) $extra['page'], $contactId, $label);
    return $label;
}

/**
 * The same label in Meta's own inbox (Messenger only — Meta's labels do not reach Instagram
 * reliably). Best effort: when Meta refuses, the reason is kept and nothing else is affected.
 */
function cl_meta_label(array $client, array $page, int $contactId, string $label): bool
{
    $clientId = (int) $client['id'];
    if (cl_note('meta_labels_' . $clientId) !== '1') return false;
    $psid = (string) db_val("SELECT fb_psid FROM contacts WHERE id=?", [$contactId]);
    if ($psid === '' || empty($page['page_id'])) return false;
    $tok = meta_page_token($page);
    $lid = (string) db_val("SELECT label_id FROM meta_inbox_labels WHERE client_id=? AND page_id=? AND label=?", [$clientId, (string) $page['page_id'], $label]);
    if ($lid === '') {
        $r = social_graph('POST', $page['page_id'] . '/custom_labels', ['page_label_name' => $label], $tok);
        $lid = (string) ($r['json']['id'] ?? '');
        if (!$r['ok'] || $lid === '') { cl_note_set('meta_labels_err_' . $clientId, (string) $r['error']); return false; }
        try { db_run("INSERT IGNORE INTO meta_inbox_labels (client_id,page_id,label,label_id,created_at) VALUES (?,?,?,?,NOW())", [$clientId, (string) $page['page_id'], $label, $lid]); } catch (Throwable $e) {}
    }
    $r = social_graph('POST', $lid . '/label', ['user' => $psid], $tok);
    if (!$r['ok']) { cl_note_set('meta_labels_err_' . $clientId, (string) $r['error']); return false; }
    cl_note_set('meta_labels_err_' . $clientId, '');
    return true;
}

/* ───────────────────────── comments on ads ───────────────────────── */

/** The ad behind a comment: Facebook by post id; Instagram by the ad id Meta sometimes sends, else the media. */
function cl_comment_ad(int $clientId, string $platform, string $postId, array $v): ?array
{
    if ($platform === 'ig') return cl_ad_for($clientId, ['ad_id' => (string) ($v['media']['ad_id'] ?? ''), 'ig_media_id' => $postId]);
    return cl_ad_for($clientId, ['post_id' => $postId]);
}

/**
 * Should this comment get a source label? Yes once the account has an ad account connected (the
 * feature is on): a mapped ad gets its campaign, anything else "Organic / Unmapped" — as the
 * sales team asked, so every commenter shows where they came from.
 */
function cl_post_is_ad(int $clientId, string $platform, string $postId, array $v): bool
{
    if ($platform === 'ig' && !empty($v['media']['ad_id'])) return true;
    return (bool) db_val("SELECT 1 FROM meta_ad_accounts WHERE client_id=? AND enabled=1 LIMIT 1", [$clientId]);
}

/**
 * After rules and automations had their turn: the campaign's private reply (and its optional
 * public one), when nothing else sent one. Unmapped ad comments get the account's default reply.
 */
function cl_comment_reply(array $client, array $cm, ?array $ad): string
{
    if ((int) $cm['replied_private'] || in_array((string) ($cm['status'] ?? 'visible'), ['hidden', 'deleted'], true) || !empty($cm['flagged'])) return 'skip';
    $clientId = (int) $client['id'];
    if ($ad) {
        $s = cl_campaign($clientId, $ad['campaign_id']);
        if (!(int) $s['auto_reply'] || trim((string) $s['reply_text']) === '') return 'off';
        $dm = (string) $s['reply_text']; $pub = trim((string) ($s['public_reply_text'] ?? ''));
        $by = 'campaign:' . $ad['campaign_id'];
    } else {
        $dm = cl_note('unmapped_reply_' . $clientId);
        if (trim($dm) === '') return 'off';
        $pub = ''; $by = 'campaign:unmapped';
    }
    $c = $cm['contact_id'] ? (db_row("SELECT * FROM contacts WHERE id=?", [(int) $cm['contact_id']]) ?: []) : [];
    $fields = ['campaign' => $ad['campaign_name'] ?? '', 'ad' => $ad['ad_name'] ?? '', 'comment' => (string) $cm['body']];
    $render = fn(string $t) => function_exists('auto_render') ? auto_render($t, $c ?: ['name' => (string) $cm['author_name']], ['fields' => $fields]) : $t;
    $r = social_comment_reply($client, $cm, $render($dm), 'private', $by);
    if (!$r['ok']) {
        db_run("UPDATE social_comments SET acted_by=? WHERE id=? AND (acted_by IS NULL OR acted_by LIKE 'campaign:failed%')", [mb_substr('campaign:failed:' . $r['error'], 0, 120), (int) $cm['id']]);
        return 'failed';
    }
    if ($pub !== '') social_comment_reply($client, db_row("SELECT * FROM social_comments WHERE id=?", [(int) $cm['id']]) ?: $cm, $render($pub), 'public', $by);
    return 'sent';
}

/**
 * Comments whose campaign reply failed (Meta busy, a token hiccup): tried once more by the
 * 2-minute pass, while Meta still allows a private reply (7 days).
 */
function cl_retry_failed(int $max = 20): int
{
    if (!cl_ready()) return 0;
    $n = 0;
    foreach (db_all("SELECT * FROM social_comments WHERE acted_by LIKE 'campaign:failed:%' AND replied_private=0 AND from_page=0
                      AND created_at > NOW() - INTERVAL 7 DAY ORDER BY id LIMIT " . (int) $max) as $cm) {
        $client = db_row("SELECT * FROM clients WHERE id=? AND status='active'", [(int) $cm['client_id']]);
        db_run("UPDATE social_comments SET acted_by='campaign:retried' WHERE id=?", [(int) $cm['id']]);   // once
        if (!$client) continue;
        $src = db_row("SELECT campaign_id FROM contact_sources WHERE comment_id=? AND client_id=?", [(string) $cm['comment_id'], (int) $cm['client_id']]);
        $ad = $src && $src['campaign_id'] !== '' ? ['campaign_id' => (string) $src['campaign_id'], 'campaign_name' => (string) (cl_campaign((int) $cm['client_id'], (string) $src['campaign_id'])['campaign_name'] ?? ''), 'ad_name' => ''] : null;
        $cm['acted_by'] = null;
        if (cl_comment_reply($client, $cm, $ad) === 'sent') $n++;
    }
    return $n;
}

/* ───────────────────────── settings card ───────────────────────── */

/** The card's buttons. Returns [message, type] or null. */
function cl_card_handle(int $clientId, array $post): ?array
{
    $a = (string) ($post['action'] ?? '');
    if (!str_starts_with($a, 'cl_') || !cl_ready()) return null;
    if ($a === 'cl_sync') {
        @set_time_limit(180);
        $r = cl_sync_ads($clientId);
        return $r['ads'] ? ['Read ' . $r['ads'] . ' ads from Meta.' . ($r['error'] !== '' ? ' Some accounts refused: ' . $r['error'] : ''), 'success'] : [$r['error'] ?: 'No ads came back from Meta.', 'error'];
    }
    if ($a === 'cl_save') {
        $camp = (string) ($post['campaign'] ?? '');
        if (!db_val("SELECT 1 FROM meta_campaign_settings WHERE client_id=? AND campaign_id=?", [$clientId, $camp])) return ['That campaign is not in the list.', 'error'];
        $label = mb_substr(trim(str_replace(',', ' ', (string) ($post['label'] ?? ''))), 0, 60);
        $reply = trim((string) ($post['reply_text'] ?? ''));
        $auto = !empty($post['auto_reply']) ? 1 : 0;
        if ($auto && $reply === '') return ['Write the private reply first, then switch auto-reply on.', 'error'];
        db_run("UPDATE meta_campaign_settings SET label=?, reply_text=?, public_reply_text=?, auto_reply=?, updated_at=NOW() WHERE client_id=? AND campaign_id=?",
               [$label !== '' ? $label : null, $reply !== '' ? mb_substr($reply, 0, 2000) : null,
                trim((string) ($post['public_reply_text'] ?? '')) !== '' ? mb_substr(trim((string) $post['public_reply_text']), 0, 1000) : null, $auto, $clientId, $camp]);
        return ['Saved.', 'success'];
    }
    if ($a === 'cl_defaults') {
        cl_note_set('unmapped_reply_' . $clientId, mb_substr(trim((string) ($post['unmapped_reply'] ?? '')), 0, 2000));
        cl_note_set('meta_labels_' . $clientId, !empty($post['meta_labels']) ? '1' : '0');
        return ['Saved.', 'success'];
    }
    return null;
}

/** "Ad campaigns & labels": every campaign with its label, reply and leads so far. */
function cl_card(int $clientId): string
{
    if (!cl_ready()) return '';
    $hasAcc = (bool) db_val("SELECT 1 FROM meta_ad_accounts WHERE client_id=? AND enabled=1 LIMIT 1", [$clientId]);
    $camps = db_all("SELECT s.*, (SELECT COUNT(*) FROM meta_ad_map m WHERE m.client_id=s.client_id AND m.campaign_id=s.campaign_id) ads,
                            (SELECT COUNT(*) FROM meta_ad_map m WHERE m.client_id=s.client_id AND m.campaign_id=s.campaign_id AND m.ad_status='ACTIVE') live,
                            (SELECT COUNT(DISTINCT contact_id) FROM contact_sources c WHERE c.client_id=s.client_id AND c.campaign_id=s.campaign_id) leads
                       FROM meta_campaign_settings s WHERE s.client_id=? ORDER BY live > 0 DESC, s.updated_at DESC, s.campaign_name", [$clientId]);
    $unm = (int) db_val("SELECT COUNT(DISTINCT contact_id) FROM contact_sources WHERE client_id=? AND campaign_id='' AND kind='comment'", [$clientId]);
    $synced = cl_note('cl_synced_' . $clientId); $err = cl_note('cl_sync_err_' . $clientId); $labErr = cl_note('meta_labels_err_' . $clientId);
    ob_start(); ?>
<div class="card" id="campaign-labels">
  <div class="row-between" style="flex-wrap:wrap;gap:8px">
    <div><h2 style="margin:0">Ad campaigns &amp; labels</h2>
      <p class="text-muted" style="font-size:12.5px;margin:4px 0 0">Everyone who comments on an ad or writes from one gets the campaign as a label, and its campaign, ad set and ad on their lead. A comment can also get a private reply.</p></div>
    <?php if ($hasAcc): ?><form method="post" style="margin:0"><?= csrf_field() ?><input type="hidden" name="action" value="cl_sync"><button class="btn btn-ghost btn-sm">↻ Read ads from Meta</button></form><?php endif; ?>
  </div>
  <?php if (!$hasAcc): ?>
    <p class="note" style="margin-top:10px">Connect an ad account first (<a href="#ads">Ad accounts &amp; spend</a>, below) — Revenect then reads your campaigns and which post each ad runs as.</p>
  <?php else: ?>
    <p class="text-muted" style="font-size:12px;margin:6px 0 0"><?= $synced !== '' ? 'Ads last read ' . e(date('j M, H:i', strtotime($synced))) . ' — every 6 hours, and when a comment arrives on a post Revenect does not know.' : 'Ads not read yet.' ?></p>
    <?php if ($err !== ''): ?><div class="alert error" style="font-size:12.5px;margin-top:8px">Meta refused part of the last read: <?= e($err) ?></div><?php endif; ?>
    <?php if (!$camps): ?><p class="note" style="margin-top:10px">No campaigns yet — press <strong>Read ads from Meta</strong>.</p><?php endif; ?>
    <div class="cl-list">
    <?php foreach ($camps as $c): $name = (string) ($c['campaign_name'] ?: 'Campaign ' . $c['campaign_id']); ?>
      <details class="cl-camp"<?= (int) $c['auto_reply'] ? '' : '' ?>>
        <summary><span class="cl-name"><strong><?= e($name) ?></strong>
            <span class="pill <?= (int) $c['live'] ? 'green' : 'gray' ?>"><?= (int) $c['live'] ? 'Running' : 'Not running' ?></span></span>
          <span class="cl-meta"><span class="cl-tag"><?= e((string) ($c['label'] ?: $name)) ?></span>
            <span class="text-muted"><?= (int) $c['ads'] ?> ad<?= (int) $c['ads'] === 1 ? '' : 's' ?> · <?= (int) $c['leads'] ?> lead<?= (int) $c['leads'] === 1 ? '' : 's' ?></span>
            <span class="pill <?= (int) $c['auto_reply'] ? 'green' : 'gray' ?>"><?= (int) $c['auto_reply'] ? 'Auto-reply on' : 'No auto-reply' ?></span></span></summary>
        <form method="post" class="cl-form"><?= csrf_field() ?><input type="hidden" name="action" value="cl_save"><input type="hidden" name="campaign" value="<?= e((string) $c['campaign_id']) ?>">
          <div class="field"><span class="lbl">Label <span class="text-muted">(empty = the campaign name)</span></span>
            <input name="label" maxlength="60" value="<?= e((string) $c['label']) ?>" placeholder="<?= e(mb_substr($name, 0, 60)) ?>"></div>
          <div class="field"><span class="lbl">Private reply to a comment on these ads</span>
            <textarea name="reply_text" rows="3" maxlength="2000" placeholder="أهلاً {{name}} 👋 بعتنالك تفاصيل {{campaign}}…"><?= e((string) $c['reply_text']) ?></textarea>
            <span class="text-muted" style="font-size:12px">{{name}}, {{campaign}}, {{comment}} are filled in. Meta allows one private reply per comment, within 7 days. An automation or reply rule that answers the comment goes first.</span></div>
          <div class="field"><span class="lbl">Public reply under the comment <span class="text-muted">(optional)</span></span>
            <input name="public_reply_text" maxlength="1000" value="<?= e((string) $c['public_reply_text']) ?>" placeholder="بعتنالك رسالة 💬"></div>
          <label class="mod-all"><input type="checkbox" name="auto_reply" value="1" <?= (int) $c['auto_reply'] ? 'checked' : '' ?>> Send the private reply to every new comment on these ads</label>
          <button class="btn btn-primary btn-sm">Save</button>
        </form>
      </details>
    <?php endforeach; ?>
    </div>
    <form method="post" class="cl-defaults"><?= csrf_field() ?><input type="hidden" name="action" value="cl_defaults">
      <div class="field"><span class="lbl">Reply to comments that match no ad <span class="text-muted">(labelled “<?= e(CL_UNMAPPED) ?>”<?= $unm ? ' — ' . $unm . ' so far' : '' ?>; empty = no reply)</span></span>
        <textarea name="unmapped_reply" rows="2" maxlength="2000" placeholder="شكراً {{name}}! هنكلمك قريب"><?= e(cl_note('unmapped_reply_' . $clientId)) ?></textarea></div>
      <label class="mod-all"><input type="checkbox" name="meta_labels" value="1" <?= cl_note('meta_labels_' . $clientId) === '1' ? 'checked' : '' ?>> Also put the label on the conversation in Meta's inbox (Messenger — Meta does not offer this for Instagram)</label>
      <?php if ($labErr !== ''): ?><div class="alert error" style="font-size:12.5px;margin:6px 0">Meta refused the last inbox label: <?= e($labErr) ?></div><?php endif; ?>
      <button class="btn btn-ghost btn-sm">Save</button>
    </form>
  <?php endif; ?>
</div>
<?php return (string) ob_get_clean();
}
