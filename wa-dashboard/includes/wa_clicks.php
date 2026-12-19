<?php
declare(strict_types=1);
/**
 * WhatsApp link tracking with UTMs.
 *
 * A one-line script on the landing page (wa_track.php) remembers the UTMs the visitor arrived with
 * (utm_source / medium / campaign / content / term, gclid, fbclid — first visit kept 30 days, a new
 * ad visit replaces it) and sends every WhatsApp link on the page through wa_go.php. That records
 * the click and opens WhatsApp with the message plus a short ref ("ref K7M2Q9X"). When the message
 * arrives, waclick_match() finds the ref and gives the person the click's campaign, ad set and ad —
 * on their contact, and as fields ({{utm_source}} …) in the automation that answers. Works on any
 * wa.me / api.whatsapp.com link, alone or with an automation's link (#CODE) trigger.
 */

const WACLICK_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'fbclid'];

function waclick_ready(): bool
{
    static $ok = null;
    if ($ok !== null) return $ok;
    try { $ok = (bool) db_val("SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='wa_clicks'"); }
    catch (Throwable $e) { $ok = false; }
    return $ok;
}

/** The account's public key for the script (not a secret: it only lets a page record clicks). */
function waclick_key(int $clientId): string
{
    return $clientId . 'x' . substr(hash_hmac('sha256', 'waclick|' . $clientId, crypto_key()), 0, 10);
}

function waclick_client_from_key(string $k): ?array
{
    if (!preg_match('/^(\d+)x([0-9a-f]{10})$/', $k, $m) || !hash_equals(waclick_key((int) $m[1]), $k)) return null;
    $c = db_row("SELECT * FROM clients WHERE id=? AND status='active'", [(int) $m[1]]);
    return $c ?: null;
}

/** The WhatsApp numbers this account answers on (digits), so the link only ever opens one of them. */
function waclick_numbers(array $client): array
{
    $out = [];
    foreach (['api_display_phone', 'personal_msisdn'] as $col) { $d = preg_replace('/\D/', '', (string) ($client[$col] ?? '')); if ($d !== '') $out[] = $d; }
    try {
        foreach (db_all("SELECT display_phone, msisdn FROM wa_numbers WHERE client_id=? AND active=1", [(int) $client['id']]) as $n) {
            foreach (['display_phone', 'msisdn'] as $col) { $d = preg_replace('/\D/', '', (string) ($n[$col] ?? '')); if ($d !== '') $out[] = $d; }
        }
    } catch (Throwable $e) {}
    return array_values(array_unique($out));
}

/** Record a click; returns its ref (7 characters, no look-alikes). */
function waclick_create(int $clientId, string $to, array $in): string
{
    $abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    for ($try = 0; $try < 5; $try++) {
        $t = ''; for ($i = 0; $i < 7; $i++) $t .= $abc[random_int(0, strlen($abc) - 1)];
        $v = fn(string $k, int $n = 150) => ($x = trim((string) ($in[$k] ?? ''))) !== '' ? mb_substr($x, 0, $n) : null;
        try {
            $hasAt = db_has_column('wa_clicks', 'click_page');
            db_insert("INSERT INTO wa_clicks (client_id,token,to_phone,utm_source,utm_medium,utm_campaign,utm_content,utm_term,gclid,fbclid,page_url," . ($hasAt ? 'click_page,' : '') . "referrer,ip_hash,created_at)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?," . ($hasAt ? '?,' : '') . "?,?,NOW())",
                array_merge([$clientId, $t, $to, $v('utm_source'), $v('utm_medium'), $v('utm_campaign'), $v('utm_content'), $v('utm_term'), $v('gclid'), $v('fbclid'), $v('page', 300)],
                            $hasAt ? [$v('at', 300)] : [], [$v('ref', 300), substr(hash('sha256', (string) ($_SERVER['REMOTE_ADDR'] ?? '') . crypto_key()), 0, 16)]));
            return $t;
        } catch (Throwable $e) { /* a ref already taken: draw again */ }
    }
    return '';
}

/**
 * The message names a click ("ref K7M2Q9X"): tie it to the person, put the campaign / ad set / ad on
 * their contact (campaign ← utm_campaign, ad set ← utm_term, ad ← utm_content, platform ← utm_source),
 * keep every UTM in their saved details, and return them as automation fields. [] when there is none.
 */
function waclick_match(array $client, array $contact, string $text): array
{
    if (!waclick_ready() || !preg_match('/\bref[\s:#]*([A-HJ-NP-Z2-9]{7})\b/i', $text, $m)) return [];
    $c = db_row("SELECT * FROM wa_clicks WHERE token=? AND client_id=?", [strtoupper($m[1]), (int) $client['id']]);
    if (!$c) return [];
    $cid = (int) $contact['id'];
    if (!$c['contact_id']) db_run("UPDATE wa_clicks SET contact_id=?, matched_at=NOW() WHERE id=?", [$cid, (int) $c['id']]);
    $f = [];
    foreach (WACLICK_KEYS as $k) if ((string) ($c[$k] ?? '') !== '') $f[$k] = (string) $c[$k];
    if ($c['page_url']) $f['landing_page'] = (string) $c['page_url'];          // where the ad led them
    if (!empty($c['click_page'])) $f['click_page'] = (string) $c['click_page']; // where they tapped the button
    if (!empty($c['referrer'])) $f['referrer'] = (string) $c['referrer'];       // the site before the landing page
    if (!$f) return [];
    // Saved details on the contact (Contacts → Edit, exports, {{utm_campaign}} later on).
    $row = db_row("SELECT attributes FROM contacts WHERE id=?", [$cid]);
    $attrs = json_decode((string) ($row['attributes'] ?? ''), true) ?: [];
    db_run("UPDATE contacts SET attributes=? WHERE id=?", [json_encode(array_merge($attrs, $f), JSON_UNESCAPED_UNICODE), $cid]);
    if (!function_exists('crm_set_origin') && is_file(__DIR__ . '/crm_fields.php')) require_once __DIR__ . '/crm_fields.php';
    if (function_exists('crm_set_origin')) {
        crm_set_origin($cid, array_filter(['campaign' => $f['utm_campaign'] ?? '', 'adset' => $f['utm_term'] ?? '', 'ad_name' => $f['utm_content'] ?? '',
                                           'platform' => mb_substr($f['utm_source'] ?? '', 0, 16)], fn($v) => $v !== ''));
    }
    return $f;
}

/** Clicks and messages by source and campaign, for the settings card. */
function waclick_stats(int $clientId, int $days = 30): array
{
    if (!waclick_ready()) return [];
    return db_all("SELECT COALESCE(NULLIF(utm_source,''),'(direct)') src, COALESCE(NULLIF(utm_campaign,''),'—') camp, COUNT(*) clicks, SUM(contact_id IS NOT NULL) msgs
                     FROM wa_clicks WHERE client_id=? AND created_at >= NOW() - INTERVAL ? DAY
                    GROUP BY src, camp ORDER BY clicks DESC LIMIT 30", [$clientId, $days]);
}
