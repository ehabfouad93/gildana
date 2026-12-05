<?php
declare(strict_types=1);

/**
 * "Why is Instagram not arriving?" — asks Meta, step by step, the questions that decide it, and
 * says in words what to change. Everything here only reads, except two repairs that are always
 * safe: the Instagram account id is refreshed from the Page, and the Page is re-subscribed.
 */
require_once __DIR__ . '/social.php';

function social_note_set(string $k, string $v): void
{
    try { db_run("INSERT INTO app_settings (k,v,updated_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_at=NOW()", [$k, mb_substr($v, 0, 2000)]); } catch (Throwable $e) {}
}

function social_note(string $k): string
{
    try { return (string) db_val("SELECT v FROM app_settings WHERE k=?", [$k]); } catch (Throwable $e) { return ''; }
}

/** What Meta's refusal of an Instagram call means, and what to do about it. */
function social_ig_explain(string $err, string $code): string
{
    $e = strtolower($err);
    if (str_contains($e, 'allow access') || str_contains($e, 'access to messages') || $code === '10/2534022' || str_contains($e, 'messaging is not enabled'))
        return 'In the Instagram app: Settings → Messages and story replies → Message controls → Connected tools → turn on "Allow access to messages".';
    if (str_starts_with($code, '3') || str_contains($e, 'capability'))
        return 'The Revenect Meta app is not yet allowed to read Instagram messages for real customers: in Meta for Developers it needs instagram_manage_messages with Advanced Access (App Review) and the app switched to Live.';
    if (preg_match('/instagram_manage_messages|instagram_manage_comments|instagram_basic/', $e, $m) || str_starts_with($code, '200') || str_starts_with($code, '10'))
        return 'Facebook did not give the "' . ($m[0] ?? 'Instagram') . '" permission. Press Reconnect and, on the Facebook screen, choose Edit access, tick the Instagram account and leave every permission on.';
    if (str_starts_with($code, '190')) return 'The connection expired. Press Reconnect.';
    return $err;
}

/**
 * Each check: ['ok' => bool|null (null = could not tell), 'what' => string, 'detail' => string].
 */
function social_ig_check(array $page): array
{
    $out = [];
    $tok = meta_page_token($page);
    $add = function ($ok, string $what, string $detail = '') use (&$out) { $out[] = ['ok' => $ok, 'what' => $what, 'detail' => $detail]; };

    // 1. Which Instagram account the Page has now (and repair a stale id: events are matched by it).
    $r = social_graph('GET', (string) $page['page_id'], ['fields' => 'instagram_business_account{id,username}'], $tok);
    $ig = (array) ($r['json']['instagram_business_account'] ?? []);
    if (!$r['ok']) { $add(false, 'Read the Page from Facebook', social_ig_explain($r['error'], (string) $r['code'])); return $out; }
    if (empty($ig['id'])) { $add(false, 'An Instagram professional account is linked to the Page', 'None is linked. In the Instagram app switch to a Business or Creator account and connect it to this Facebook Page, then press Reconnect.'); return $out; }
    if ((string) $ig['id'] !== (string) $page['ig_user_id'] || (string) ($ig['username'] ?? '') !== (string) $page['ig_username']) {
        db_run("UPDATE meta_pages SET ig_user_id=?, ig_username=? WHERE id=?", [(string) $ig['id'], (string) ($ig['username'] ?? ''), (int) $page['id']]);
        $add(true, 'Instagram account @' . ($ig['username'] ?? ''), 'Its id had changed — updated now, so its messages are matched to this Page again.');
        $page = db_row("SELECT * FROM meta_pages WHERE id=?", [(int) $page['id']]) ?: $page;
    } else {
        $add(true, 'Instagram account @' . ($ig['username'] ?? '') . ' is linked to the Page');
    }

    // 2. Permissions granted at the last Facebook sign-in.
    $raw = meta_setting('meta_perms_' . (int) $page['client_id']);
    if ($raw !== '') {
        $g = (array) ((json_decode($raw, true) ?: [])['granted'] ?? []);
        $need = array_filter(['instagram_basic' => true, 'instagram_manage_messages' => (int) $page['ig_msg_on'] === 1, 'instagram_manage_comments' => (int) ($page['ig_comments_on'] ?? 0) === 1]);
        $miss = array_diff(array_keys($need), $g);
        $add(!$miss, 'Facebook gave the Instagram permissions', $miss ? 'Missing: ' . implode(', ', $miss) . '. Press Reconnect, choose Edit access, tick the Instagram account and keep every permission on.' : '');
    }

    // 3. Can messages be read?
    if ((int) $page['ig_msg_on']) {
        $r = null;
        foreach ([3, 1] as $lim) {      // a slow answer: ask again for less
            $r = social_graph('GET', $page['page_id'] . '/conversations', ['platform' => 'instagram', 'limit' => $lim, 'fields' => 'id'], $tok, 60);
            if ($r['ok'] || !social_slow($r)) break;
        }
        if (social_slow($r)) {
            $ev = social_note('ig_event_' . (int) $page['id']);
            $add(null, 'Meta lets Revenect read Instagram messages', 'Meta was too slow to list the conversations (Meta said: ' . $r['error'] . '). This is Meta\'s side, not a missing permission'
                . ($ev ? ' — new messages still arrive in real time (last one ' . $ev . '), and older ones are fetched a few at a time in the background.' : '. Press the test again in a few minutes.'));
        } elseif ($r['ok']) {
            $n = count((array) ($r['json']['data'] ?? []));
            if ($n > 0 && $n < $lim) {
                // Asked for 3, got fewer: on a busy account that is Meta hiding everyone without a role on the app.
                $add(null, 'Meta lets Revenect read Instagram messages', 'Meta shows only ' . $n . ' conversation' . ($n === 1 ? '' : 's') . '. If @' . ($ig['username'] ?? '') . ' has more DMs than that, Meta is hiding them: '
                    . 'while the Revenect app has only Standard Access to instagram_manage_messages (or is in Development mode), Meta shares only conversations with people who have a role on the app (admins, developers, testers) — customers\' messages are not shown and not sent in real time. '
                    . 'Fix (Revenect team): Meta for Developers → the app → App Review → request Advanced Access for instagram_manage_messages, instagram_basic, pages_messaging and pages_manage_metadata, then switch the app to Live. Also: DMs still under "Requests" in Instagram appear only after they are accepted.');
            } else {
                $add(true, 'Meta lets Revenect read Instagram messages', $n ? $n . ' recent conversation' . ($n === 1 ? '' : 's') . ' found.' : 'No conversations returned yet — send a test DM to @' . ($ig['username'] ?? '') . ' from another account.');
            }
        } else {
            $add(false, 'Meta lets Revenect read Instagram messages', social_ig_explain($r['error'], (string) $r['code']) . ' (Meta said: ' . $r['error'] . ')');
        }
    }

    // 4. Can comments be read?
    if ((int) ($page['ig_comments_on'] ?? 0)) {
        $r = social_graph('GET', $page['ig_user_id'] . '/media', ['limit' => 3, 'fields' => 'id,comments_count'], $tok);
        if ($r['ok']) $add(true, 'Meta lets Revenect read Instagram comments', count((array) ($r['json']['data'] ?? [])) ? '' : 'No posts found on the account.');
        else $add(false, 'Meta lets Revenect read Instagram comments', social_ig_explain($r['error'], (string) $r['code']) . ' (Meta said: ' . $r['error'] . ')');
    }

    // 5. The Page is subscribed for messages (Instagram DMs ride on the Page's subscription). Repaired if not.
    $r = social_graph('GET', $page['page_id'] . '/subscribed_apps', [], $tok);
    if ($r['ok']) {
        $fields = [];
        foreach ((array) ($r['json']['data'] ?? []) as $app) if ((string) ($app['id'] ?? '') === (string) meta_cfg()['app_id']) $fields = (array) ($app['subscribed_fields'] ?? []);
        if (!in_array('messages', $fields, true)) {
            $fix = social_page_apply($page);
            $add($fix['ok'], 'The Page is subscribed to Revenect for messages', $fix['ok'] ? 'It was not — subscribed now.' : social_ig_explain($fix['error'], (string) ($fix['code'] ?? '')));
        } else {
            $add(true, 'The Page is subscribed to Revenect for messages');
        }
    }

    // 6. Have Instagram events reached us in real time?
    $last = social_note('ig_event_' . (int) $page['id']);
    $stray = json_decode(social_note('ig_unmatched'), true) ?: [];
    if ($last !== '') {
        $add(true, 'Real-time Instagram events reach Revenect', 'Last one ' . $last . '.');
    } else {
        $d = 'None yet. In Meta for Developers → the Revenect app → Webhooks, choose the "Instagram" object (not Page), set the same callback URL and verify token, and subscribe to "messages" and "comments". The app must be Live.';
        if ($stray) $d = 'Meta is sending Instagram events for account id ' . implode(', ', array_keys($stray)) . ', which is not @' . ($ig['username'] ?? '') . ' (' . $page['ig_user_id'] . ').';
        $add(null, 'Real-time Instagram events reach Revenect', $d . ' Until then Revenect fetches new messages itself every 2 minutes.');
    }
    return $out;
}
