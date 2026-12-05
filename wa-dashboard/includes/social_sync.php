<?php
declare(strict_types=1);

/**
 * Fetching Facebook & Instagram messages and comments ourselves, for two reasons:
 *   history  Meta's real-time feed (webhooks) only sends what happens after a Page is connected.
 *            When a Page is chosen, the last two weeks of conversations, posts and comments are
 *            brought in, so the Inbox and Comments start full instead of empty.
 *   safety   Webhooks can be missing for a while (app still in Development mode, callback not set,
 *            Meta delays). The worker re-reads every Page in use every couple of minutes, so new
 *            messages and comments still arrive.
 * Everything goes through the same handlers as the webhook (social_inbound_event,
 * social_comment_event), which drop repeats by Meta's own ids — fetching twice stores nothing twice.
 * Items older than 15 minutes are stored quietly: no automation, auto-reply or alert for history.
 */
require_once __DIR__ . '/social.php';

const SOCIAL_SYNC_DAYS = 14;

/** The Pages in use (anything switched on). */
function social_sync_pages(?int $clientId = null): array
{
    if (!db_has_column('meta_pages', 'social_synced_at')) return [];
    $w = "(msg_on=1 OR ig_msg_on=1 OR comments_on=1 OR ig_comments_on=1)";
    return $clientId ? db_all("SELECT * FROM meta_pages WHERE client_id=? AND $w", [$clientId]) : db_all("SELECT * FROM meta_pages WHERE $w");
}

/**
 * Fetch one Page's recent conversations and comments. $sinceTs: only what changed after it
 * (0 = the last SOCIAL_SYNC_DAYS days). Returns counts and the first error, if any.
 */
function social_sync_page(array $page, int $sinceTs = 0, int $budget = 50): array
{
    // Never longer than $budget seconds (or the caller's own limit, if sooner): Meta can be very slow.
    $outer = social_deadline();
    $mine = microtime(true) + $budget;
    social_deadline($outer > 0 ? min($outer, $mine) : $mine);
    try { return social_sync_page_run($page, $sinceTs); } finally { social_deadline($outer); }
}

function social_sync_page_run(array $page, int $sinceTs): array
{
    $out = ['messages' => 0, 'comments' => 0, 'error' => ''];
    $client = db_row("SELECT * FROM clients WHERE id=?", [(int) $page['client_id']]);
    if (!$client || ($client['status'] ?? '') !== 'active') return $out;
    $floor = max($sinceTs, time() - SOCIAL_SYNC_DAYS * 86400);
    $tok = meta_page_token($page);
    $err = function (array $r) use (&$out) { if (!$r['ok'] && ($r['code'] ?? '') !== 'budget' && $out['error'] === '') $out['error'] = meta_explain_error((string) $r['error']); };

    /* ── Messenger / Instagram conversations ── */
    foreach (['messenger' => 'msg_on', 'instagram' => 'ig_msg_on'] as $platform => $flag) {
        if (!(int) ($page[$flag] ?? 0) || !client_has_channel($client, $platform)) continue;
        if ($platform === 'instagram' && empty($page['ig_user_id'])) continue;
        $own = $platform === 'instagram' ? (string) $page['ig_user_id'] : (string) $page['page_id'];
        if ($platform === 'instagram') {
            $r = social_ig_conversations($page, $tok, $floor);
        } else {
            $r = social_graph('GET', $page['page_id'] . '/conversations', ['platform' => $platform, 'limit' => 25,
                     'fields' => 'updated_time,participants,messages.limit(20){id,message,from,to,created_time,attachments{mime_type,name,image_data,video_data,file_url}}'], $tok);
            if (!$r['ok']) $r = social_graph('GET', $page['page_id'] . '/conversations', ['platform' => $platform, 'limit' => 25,
                     'fields' => 'updated_time,messages.limit(20){id,message,from,to,created_time}'], $tok);
        }
        $err($r);
        social_sync_note($page, $platform, $r);
        foreach ((array) ($r['json']['data'] ?? []) as $conv) {
            if (strtotime((string) ($conv['updated_time'] ?? '')) < $floor) continue;
            // Oldest first, so the thread reads in order and "first message" triggers see the first one.
            foreach (array_reverse((array) ($conv['messages']['data'] ?? [])) as $m) {
                $ts = strtotime((string) ($m['created_time'] ?? '')) ?: time();
                if ($ts < $floor) continue;
                $from = (string) ($m['from']['id'] ?? '');
                if ($from === '' ) continue;
                if ($from === $own) {                     // sent from the Page (here or in Meta's own inbox)
                    $to = (string) ($m['to']['data'][0]['id'] ?? '');
                    if ($to !== '' && social_sync_outgoing($client, $page, $platform, $to, $m, $ts)) $out['messages']++;
                    continue;
                }
                $text = (string) ($m['message'] ?? ''); $atts = social_sync_attachments($m);
                if (trim($text) === '' && !$atts && $platform === 'instagram') $text = social_ig_describe($m);
                if (trim($text) === '' && !$atts) $text = '[message without text — open it in ' . ($platform === 'instagram' ? 'Instagram' : 'Messenger') . ' to see it]';
                // Fetched before as an empty "[text]": fill it in now.
                $mid = (string) ($m['id'] ?? '');
                if ($mid !== '' && social_sync_repair((int) $client['id'], $mid, $text, $atts)) { $out['messages']++; continue; }
                $ev = ['sender' => ['id' => $from], 'recipient' => ['id' => $own], '_at' => $ts,
                       '_name' => (string) ($m['from']['name'] ?? ($m['from']['username'] ?? '')),
                       'message' => ['mid' => $mid, 'text' => $text, 'attachments' => $atts]];
                try {
                    if (in_array(social_inbound_event($page, $platform, $ev), ['logged', 'new_contact', 'history', 'opted_out'], true)) $out['messages']++;
                } catch (Throwable $e) {      // one bad message never stops the others
                    error_log('social sync: ' . $e->getMessage()); $out['error'] = $out['error'] ?? 'One message could not be saved: ' . $e->getMessage();
                }
            }
        }
    }

    /* ── Facebook comments: the Page's recent posts and their comments ── */
    if ((int) ($page['comments_on'] ?? 0) && client_has_channel($client, 'fb_comments')) {
        $r = social_graph('GET', $page['page_id'] . '/published_posts', ['limit' => 15,
                 'fields' => 'id,message,permalink_url,full_picture,created_time,comments.limit(50).order(reverse_chronological){id,message,from,created_time,parent{id}}'], $tok);
        $err($r);
        foreach ((array) ($r['json']['data'] ?? []) as $post) {
            $info = ['post_link' => (string) ($post['permalink_url'] ?? '') ?: null, 'post_text' => mb_substr((string) ($post['message'] ?? ''), 0, 600) ?: null,
                     'post_image' => (string) ($post['full_picture'] ?? '') ?: null];
            foreach (array_reverse((array) ($post['comments']['data'] ?? [])) as $c) {
                $ts = strtotime((string) ($c['created_time'] ?? '')) ?: time();
                if ($ts < $floor) continue;
                $v = ['item' => 'comment', 'verb' => 'add', 'comment_id' => (string) ($c['id'] ?? ''), 'post_id' => (string) $post['id'],
                      'message' => (string) ($c['message'] ?? ''), 'from' => (array) ($c['from'] ?? []), 'parent_id' => (string) ($c['parent']['id'] ?? ''),
                      '_at' => $ts, '_post' => $info];
                if (in_array(social_comment_event($page, 'fb', $v), ['stored', 'history', 'moderated', 'own'], true)) $out['comments']++;
            }
        }
    }

    /* ── Instagram comments: recent posts and reels, with replies ── */
    if ((int) ($page['ig_comments_on'] ?? 0) && !empty($page['ig_user_id']) && client_has_channel($client, 'ig_comments')) {
        $r = social_graph('GET', $page['ig_user_id'] . '/media', ['limit' => 15,
                 'fields' => 'id,caption,permalink,media_url,thumbnail_url,timestamp,comments.limit(50){id,text,username,from,timestamp,replies{id,text,username,from,timestamp}}'], $tok);
        if (!$r['ok']) $r = social_graph('GET', $page['ig_user_id'] . '/media', ['limit' => 15,
                 'fields' => 'id,caption,permalink,timestamp,comments.limit(50){id,text,username,timestamp,replies{id,text,username,timestamp}}'], $tok);
        $err($r);
        social_sync_note($page, 'ig_comments', $r);
        foreach ((array) ($r['json']['data'] ?? []) as $media) {
            $info = ['post_link' => (string) ($media['permalink'] ?? '') ?: null, 'post_text' => mb_substr((string) ($media['caption'] ?? ''), 0, 600) ?: null,
                     'post_image' => (string) ($media['thumbnail_url'] ?? ($media['media_url'] ?? '')) ?: null];
            foreach (array_reverse((array) ($media['comments']['data'] ?? [])) as $c) {
                foreach (array_merge([$c + ['_parent' => '']], array_map(fn($x) => $x + ['_parent' => (string) $c['id']], (array) ($c['replies']['data'] ?? []))) as $one) {
                    $ts = strtotime((string) ($one['timestamp'] ?? '')) ?: time();
                    if ($ts < $floor) continue;
                    $v = ['id' => (string) ($one['id'] ?? ''), 'text' => (string) ($one['text'] ?? ''), 'media' => ['id' => (string) $media['id']],
                          'from' => ['id' => (string) ($one['from']['id'] ?? ''), 'username' => (string) ($one['username'] ?? ($one['from']['username'] ?? ''))],
                          'parent_id' => $one['_parent'], '_at' => $ts, '_post' => $info];
                    if (in_array(social_comment_event($page, 'ig', $v), ['stored', 'history', 'moderated', 'own'], true)) $out['comments']++;
                }
            }
        }
    }

    db_run("UPDATE meta_pages SET social_synced_at=NOW() WHERE id=?", [(int) $page['id']]);
    return $out;
}

/** Meta's "ask for less" refusal (code 1, sometimes with a subcode), which a smaller request fixes. */
function social_too_much(array $r): bool
{
    return !$r['ok'] && (stripos((string) $r['error'], 'reduce the amount of data') !== false || social_slow($r)
        || str_starts_with((string) ($r['code'] ?? ''), '1/') || ($r['code'] ?? '') === '1');
}

/**
 * Instagram conversations, the way Instagram can answer: Meta refuses (or times out on) the list of
 * conversations with every message inside it, which Messenger accepts. So: first only which
 * conversations changed — a few at a time, with time to answer — then each one's latest messages.
 * Returns the same shape as one combined call: ['ok','error','code','json' => ['data' => [...]]].
 */
function social_ig_conversations(array $page, string $tok, int $floor): array
{
    // Which conversations changed: the largest page Meta answers, then the next pages, until older than the floor.
    $list = null; $lim = 10;
    foreach ([10, 5, 2, 1] as $lim) {
        $list = social_graph('GET', $page['page_id'] . '/conversations', ['platform' => 'instagram', 'limit' => $lim, 'fields' => 'id,updated_time'], $tok, 60);
        if ($list['ok'] || !social_too_much($list)) break;
    }
    if (!$list['ok']) return $list;
    $heads = (array) ($list['json']['data'] ?? []);
    for ($calls = 0, $next = $list; $calls < 15 && count($heads) < 30; $calls++) {
        $after = (string) ($next['json']['paging']['cursors']['after'] ?? '');
        $last = end($heads);
        if ($after === '' || empty($next['json']['paging']['next']) || !$last || strtotime((string) ($last['updated_time'] ?? '')) < $floor) break;
        $next = social_graph('GET', $page['page_id'] . '/conversations', ['platform' => 'instagram', 'limit' => $lim, 'fields' => 'id,updated_time', 'after' => $after], $tok, 60);
        if (!$next['ok']) break;                                   // keep what came
        $heads = array_merge($heads, (array) ($next['json']['data'] ?? []));
    }
    $convs = [];
    foreach ($heads as $c) {
        if (strtotime((string) ($c['updated_time'] ?? '')) < $floor || empty($c['id'])) continue;
        $one = null;
        foreach (['messages.limit(20){id,message,from,to,created_time,attachments}', 'messages.limit(20){id,message,from,to,created_time}', 'messages.limit(6){id,message,from,to,created_time}'] as $f) {
            $one = social_graph('GET', (string) $c['id'], ['fields' => $f], $tok, 45);
            if ($one['ok']) break;
        }
        if (!$one['ok']) { if (!$convs) return $one; continue; }   // keep what came; report only when nothing did
        $msgs = (array) ($one['json']['messages'] ?? []);
        // No words and nothing attached: a shared post, a story reply, a voice note… — ask for that message itself.
        foreach ((array) ($msgs['data'] ?? []) as $k => $m) {
            if (trim((string) ($m['message'] ?? '')) === '' && empty($m['attachments']['data']) && !empty($m['id'])) $msgs['data'][$k] = social_ig_message_detail($m, $tok);
        }
        $convs[] = ['id' => $c['id'], 'updated_time' => $c['updated_time'], 'messages' => $msgs];
    }
    return ['ok' => true, 'error' => '', 'code' => '', 'http' => 200, 'json' => ['data' => $convs]];
}

/** One Instagram message on its own: what Meta shares of it (words, attachment, shared post, story). */
function social_ig_message_detail(array $m, string $tok): array
{
    foreach (['id,message,from,to,created_time,attachments,shares,story,is_unsupported', 'id,message,from,to,created_time,shares,story', 'id,message,from,to,created_time'] as $f) {
        $r = social_graph('GET', (string) $m['id'], ['fields' => $f], $tok, 30);
        if ($r['ok']) return array_merge($m, (array) $r['json']);
    }
    return $m;
}

/** Words for an Instagram message that has none: what it is, and its link when Meta gives one. */
function social_ig_describe(array $m): string
{
    $share = (string) ($m['shares']['data'][0]['link'] ?? '');
    if ($share !== '' || !empty($m['shares']['data'])) return trim('[shared a post] ' . $share);
    if (!empty($m['story']['mention'])) return trim('[mentioned you in their story] ' . (string) ($m['story']['mention']['link'] ?? ''));
    if (!empty($m['story']['reply_to'])) return trim('[replied to your story] ' . (string) ($m['story']['reply_to']['link'] ?? ''));
    if (!empty($m['is_unsupported'])) return '[a message type Instagram does not share with apps — open it in Instagram]';
    return '';
}

/** The last fetch's refusal for one kind (instagram / ig_comments / messenger), shown on the Facebook & Instagram page. */
function social_sync_note(array $page, string $kind, array $r): void
{
    if (($r['code'] ?? '') === 'budget') return;          // ran out of time, not a refusal
    try {
        db_run("INSERT INTO app_settings (k,v,updated_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_at=NOW()",
               ['social_err_' . $kind . '_' . (int) $page['id'], $r['ok'] ? '' : mb_substr((string) $r['error'], 0, 500) . ($r['code'] ?? '' ? ' [' . $r['code'] . ']' : '')]);
    } catch (Throwable $e) {}
}

/** A message the Page sent (from Revenect or Meta's own inbox): kept in the thread once, never re-sent. */
function social_sync_outgoing(array $client, array $page, string $platform, string $to, array $m, int $ts): bool
{
    $mid = (string) ($m['id'] ?? '');
    if ($mid === '' || db_val("SELECT 1 FROM messages WHERE client_id=? AND ext_id=? LIMIT 1", [(int) $client['id'], $mid])) return false;
    $col = $platform === 'instagram' ? 'ig_sid' : 'fb_psid';
    $c = db_row("SELECT id FROM contacts WHERE client_id=? AND $col=?", [(int) $client['id'], $to]);
    if (!$c) return false;                                  // only alongside a person we already have
    $text = (string) ($m['message'] ?? '');
    msg_log((int) $client['id'], (int) $c['id'], 'out', $text !== '' ? $text : '[attachment]', ['channel' => $platform, 'ext' => $mid, 'status' => 'sent',
            'source' => 'page', 'at' => date('Y-m-d H:i:s', $ts), 'quiet' => true]);
    return true;
}

/** Graph's message attachments, in the shape the webhook uses. */
function social_sync_attachments(array $m): array
{
    $out = [];
    foreach ((array) ($m['attachments']['data'] ?? []) as $a) {
        if (!empty($a['image_data']['url'])) $out[] = ['type' => 'image', 'payload' => ['url' => (string) $a['image_data']['url']]];
        elseif (!empty($a['video_data']['url'])) $out[] = ['type' => 'video', 'payload' => ['url' => (string) $a['video_data']['url']]];
        elseif (!empty($a['file_url'])) $out[] = ['type' => str_starts_with((string) ($a['mime_type'] ?? ''), 'audio') ? 'audio' : 'file', 'payload' => ['url' => (string) $a['file_url']]];
    }
    return $out;
}

/** A message stored earlier with nothing in it ("[text]"): give it its words or attachment. */
function social_sync_repair(int $clientId, string $mid, string $text, array $atts): bool
{
    $row = db_row("SELECT id FROM messages WHERE client_id=? AND ext_id=? AND type='text' AND body='[text]' LIMIT 1", [$clientId, $mid]);
    if (!$row) return false;
    $a = $atts[0] ?? null;
    if ($a) {
        $t = $a['type'] === 'file' ? 'document' : $a['type'];
        db_run("UPDATE messages SET type=?, body=?, media_ref=? WHERE id=?", [$t, trim($text) !== '' ? $text : '[' . $t . ']', 'url:' . $a['payload']['url'], (int) $row['id']]);
    } else {
        db_run("UPDATE messages SET body=? WHERE id=?", [$text, (int) $row['id']]);
    }
    return true;
}

/**
 * The worker's pass: every Page in use whose last fetch is older than $everySec, a few per run.
 * Returns how many messages and comments came in.
 */
function social_sync_due(int $everySec = 120, int $maxPages = 10): int
{
    if (!db_has_column('meta_pages', 'social_synced_at')) return 0;
    $n = 0; $stop = microtime(true) + 75;                // one worker pass never waits on Meta longer than this
    $rows = db_all("SELECT * FROM meta_pages WHERE (msg_on=1 OR ig_msg_on=1 OR comments_on=1 OR ig_comments_on=1)
                     AND (social_synced_at IS NULL OR social_synced_at < NOW() - INTERVAL " . (int) $everySec . " SECOND)
                     ORDER BY social_synced_at IS NOT NULL, social_synced_at LIMIT " . (int) $maxPages);
    foreach ($rows as $p) {
        if (microtime(true) > $stop - 10) break;            // the rest on the next pass
        $since = $p['social_synced_at'] ? strtotime((string) $p['social_synced_at']) - 300 : 0;   // overlap: ids drop repeats
        $r = social_sync_page($p, $since, (int) max(10, $stop - microtime(true)));
        $n += $r['messages'] + $r['comments'];
    }
    return $n;
}
