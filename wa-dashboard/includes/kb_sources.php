<?php
declare(strict_types=1);

/**
 * Live knowledge for AI chat agents.
 *
 * An agent can read Google Sheets, Google Docs, files in Google Drive or Dropbox (.docx, .txt,
 * .csv, .xlsx) and web pages. Each source is fetched, turned into plain text the AI can quote
 * (a sheet row becomes "Unit: Villa | Bedrooms: 3 | Price: 4,500,000") and stored; the worker reads
 * it again every 15 minutes, hour or day. A failed refresh keeps the last good copy, so the agent
 * never goes blank because Google was slow once.
 *
 * At answer time the whole knowledge (the agent's text box + its sources) is usually more than
 * an AI call should carry, so kb_select() keeps the parts that match what the customer is asking.
 */

require_once __DIR__ . '/sheets_io.php';
if (is_file(__DIR__ . '/google.php')) require_once __DIR__ . '/google.php';

const KB_MAX_BYTES = 8 * 1024 * 1024;     // what is downloaded
const KB_MAX_CHARS = 300000;              // what is kept per source
const KB_REFRESH   = [15 => 'Every 15 minutes', 60 => 'Every hour', 1440 => 'Every day'];

function kb_ready(): bool
{
    static $ok = null;
    if ($ok === null) { try { $ok = (bool) db_val("SHOW TABLES LIKE 'kb_sources'"); } catch (Throwable $e) { $ok = false; } }
    return $ok;
}

/** What kind of link this is. */
function kb_kind(string $url): string
{
    if (preg_match('~docs\.google\.com/spreadsheets/~i', $url)) return 'sheet';
    if (preg_match('~docs\.google\.com/document/~i', $url)) return 'doc';
    if (preg_match('~(drive\.google\.com/|dropbox\.com/|\.(docx|txt|csv|xlsx|md)(\?|#|$))~i', $url)) return 'file';
    return 'page';
}

/** The address to download for a link (a Doc as text, a Sheet as CSV, a Drive/Dropbox file directly). */
function kb_download_url(string $url, string $kind): string
{
    if ($kind === 'doc' && preg_match('~docs\.google\.com/document/d/([a-zA-Z0-9_-]+)~', $url, $m)) {
        return 'https://docs.google.com/document/d/' . $m[1] . '/export?format=txt';
    }
    if ($kind === 'page') return trim($url);
    return sheet_link_normalize($url);
}

/**
 * A safe GET: public https only (every redirect checked again, the checked address pinned for the
 * connection so DNS cannot swap it), size-capped. Local test setups may allow http on 127.0.0.1.
 *
 * @return array{ok:bool, code:int, bytes:string, type:string, error:string}
 */
function kb_http_get(string $url): array
{
    $local = (bool) config('kb_allow_local', false);
    for ($hop = 0; $hop < 6; $hop++) {
        $p = parse_url($url);
        $host = (string) ($p['host'] ?? '');
        $isLocal = $local && in_array($host, ['127.0.0.1', 'localhost'], true);
        if (!$isLocal && !safe_http_url_ok($url)) return ['ok' => false, 'code' => 0, 'bytes' => '', 'type' => '', 'error' => 'That link cannot be opened — use a public https:// link.'];
        $ch = curl_init($url);
        $headers = [];
        $opts = [
            CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROTOCOLS => $isLocal ? (CURLPROTO_HTTP | CURLPROTO_HTTPS) : CURLPROTO_HTTPS,
            CURLOPT_TIMEOUT => 45, CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_USERAGENT => 'Mozilla/5.0 (compatible; RevenectKB/1.0)',
            CURLOPT_NOPROGRESS => false, CURLOPT_ENCODING => '',
            CURLOPT_PROGRESSFUNCTION => fn($c, $dt, $dn) => ($dt > KB_MAX_BYTES || $dn > KB_MAX_BYTES) ? 1 : 0,
            CURLOPT_HEADERFUNCTION => function ($c, $h) use (&$headers) { $q = explode(':', $h, 2); if (count($q) === 2) $headers[strtolower(trim($q[0]))] = trim($q[1]); return strlen($h); },
        ];
        if (!$isLocal && !filter_var($host, FILTER_VALIDATE_IP) && ($ip = gethostbyname($host)) !== $host) $opts[CURLOPT_RESOLVE] = [$host . ':443:' . $ip];
        curl_setopt_array($ch, $opts);
        $body = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err  = curl_error($ch);
        curl_close($ch);
        if ($body === false) return ['ok' => false, 'code' => 0, 'bytes' => '', 'type' => '', 'error' => 'Could not download it' . ($err !== '' ? ' (' . $err . ')' : '') . '.'];
        if ($code >= 300 && $code < 400 && !empty($headers['location'])) {
            $loc = $headers['location'];
            if (!preg_match('~^https?://~i', $loc)) $loc = ($p['scheme'] ?? 'https') . '://' . $host . (isset($p['port']) ? ':' . $p['port'] : '') . (str_starts_with($loc, '/') ? $loc : '/' . $loc);
            $url = $loc;
            continue;
        }
        if ($code < 200 || $code >= 300) {
            return ['ok' => false, 'code' => $code, 'bytes' => '', 'type' => '', 'error' => $code === 404 ? 'Nothing is at that link (404).'
                : ($code === 401 || $code === 403 ? 'That file is private. Share it as "Anyone with the link" (Viewer)' . (str_contains($url, 'google.com') ? ', or connect Google in Settings → Google Sheets' : '') . '.' : 'The link answered with an error (HTTP ' . $code . ').')];
        }
        return ['ok' => true, 'code' => $code, 'bytes' => (string) $body, 'type' => strtolower((string) ($headers['content-type'] ?? '')), 'error' => ''];
    }
    return ['ok' => false, 'code' => 0, 'bytes' => '', 'type' => '', 'error' => 'The link redirected too many times.'];
}

/** A table → one line per row, "Header: value | Header: value", empty cells left out. */
function kb_table_text(array $header, array $rows): array
{
    $header = array_map(fn($h) => trim((string) $h), $header);
    $lines = [];
    foreach ($rows as $r) {
        $parts = [];
        foreach ($r as $i => $v) {
            $v = trim(preg_replace('/\s+/u', ' ', (string) $v));
            if ($v === '') continue;
            $h = $header[$i] ?? '';
            $parts[] = $h !== '' ? $h . ': ' . $v : $v;
        }
        if ($parts) $lines[] = implode(' | ', $parts);
    }
    return $lines;
}

/** A web page → readable lines: headings, paragraphs, list items, table rows. */
function kb_html_text(string $html): string
{
    $html = preg_replace('~<(script|style|noscript|svg|nav|footer|header|form|iframe)\b[^>]*>.*?</\1>~is', ' ', $html);
    $html = preg_replace('~<!--.*?-->~s', ' ', (string) $html);
    $html = preg_replace('~<(td|th)\b[^>]*>~i', ' | ', (string) $html);
    $html = preg_replace('~<(br|/p|/div|/h[1-6]|/li|/tr|/section|/article|/dd|/dt)\b[^>]*>~i', "\n", (string) $html);
    $html = preg_replace('~<li\b[^>]*>~i', "\n• ", (string) $html);
    $t = html_entity_decode(strip_tags((string) $html), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    $t = preg_replace("/[ \t\x{00A0}]+/u", ' ', $t);
    $lines = array_filter(array_map(fn($l) => trim($l, " |\t"), explode("\n", (string) $t)), fn($l) => $l !== '' && $l !== '•');
    // Menus and buttons repeat on every page section: drop exact duplicates.
    return implode("\n", array_values(array_unique($lines)));
}

/**
 * Fetch a source and turn it into text.
 *
 * @return array{ok:bool, text:string, rows:int, error:string}
 */
function kb_fetch(array $client, array $src): array
{
    $kind = (string) $src['kind'];
    $url = (string) $src['url'];
    $r = kb_http_get(kb_download_url($url, $kind));

    // A private Google Sheet: through the account's connected Google, when it can read it.
    if (!$r['ok'] && $kind === 'sheet' && in_array($r['code'], [401, 403], true) && function_exists('google_connected') && google_connected($client)
        && preg_match('~/spreadsheets/d/([a-zA-Z0-9_-]+)~', $url, $m)) {
        $g = google_sheet_rows($client, $m[1], '', 5000);
        if (!empty($g['ok']) && !empty($g['rows'])) {
            $lines = kb_table_text((array) $g['header'], (array) $g['rows']);
            return ['ok' => true, 'text' => implode("\n", $lines), 'rows' => count($lines), 'error' => ''];
        }
    }
    if (!$r['ok']) return ['ok' => false, 'text' => '', 'rows' => 0, 'error' => $r['error']];
    $bytes = $r['bytes'];
    $isHtml = str_contains($r['type'], 'html') || preg_match('~^\s*(<!doctype html|<html)~i', substr($bytes, 0, 300));

    if ($kind === 'page' || ($isHtml && $kind !== 'sheet')) {
        if ($kind !== 'page') return ['ok' => false, 'text' => '', 'rows' => 0, 'error' => 'The link opens a web page, not the file. Share it as "Anyone with the link" (Viewer).'];
        $text = kb_html_text($bytes);
        return $text === '' ? ['ok' => false, 'text' => '', 'rows' => 0, 'error' => 'No readable text on that page (it may be built by JavaScript).'] : ['ok' => true, 'text' => $text, 'rows' => substr_count($text, "\n") + 1, 'error' => ''];
    }
    if ($kind === 'sheet' && $isHtml) return ['ok' => false, 'text' => '', 'rows' => 0, 'error' => 'That Sheet is private. Share it as "Anyone with the link" (Viewer), or connect Google in Settings → Google Sheets.'];

    // A spreadsheet (Sheet CSV, .csv, .xlsx) or a document (.docx, .txt).
    $zip = str_starts_with($bytes, "PK\x03\x04");
    $path = strtolower((string) parse_url($url, PHP_URL_PATH));
    $isDocx = $zip && (str_ends_with($path, '.docx') || str_contains(substr($bytes, 0, 4000), 'word/'));
    if ($kind === 'doc' || (!$zip && preg_match('~\.(txt|md)$~', $path)) || $isDocx) {
        if ($isDocx) {
            $tmp = tempnam(sys_get_temp_dir(), 'kb');
            file_put_contents($tmp, $bytes);
            try { $text = extract_text_from_upload($tmp, 'f.docx'); } finally { @unlink($tmp); }
        } else {
            $text = trim((string) preg_replace('/^\xEF\xBB\xBF/', '', $bytes));
            if (!mb_check_encoding($text, 'UTF-8')) $text = (string) mb_convert_encoding($text, 'UTF-8', 'Windows-1256');
        }
        $text = trim((string) preg_replace("/\n{3,}/", "\n\n", str_replace("\r", '', $text)));
        return $text === '' ? ['ok' => false, 'text' => '', 'rows' => 0, 'error' => 'The document is empty.'] : ['ok' => true, 'text' => $text, 'rows' => substr_count($text, "\n") + 1, 'error' => ''];
    }
    $t = sheet_parse_bytes($bytes, $zip ? 'f.xlsx' : 'f.csv');
    if (empty($t['ok'])) return ['ok' => false, 'text' => '', 'rows' => 0, 'error' => (string) ($t['error'] ?? 'The file could not be read.')];
    $lines = kb_table_text((array) $t['header'], (array) $t['rows']);
    return $lines ? ['ok' => true, 'text' => implode("\n", $lines), 'rows' => count($lines), 'error' => ''] : ['ok' => false, 'text' => '', 'rows' => 0, 'error' => 'The sheet has no rows.'];
}

/** Read one source again and store it. A failure keeps the last good content. */
function kb_refresh(array $src): array
{
    $client = db_row("SELECT * FROM clients WHERE id=?", [(int) $src['client_id']]) ?: [];
    try { $r = kb_fetch($client, $src); } catch (Throwable $e) { $r = ['ok' => false, 'error' => 'Could not read it.', 'text' => '', 'rows' => 0]; error_log('kb_refresh: ' . $e->getMessage()); }
    if (!$r['ok']) {
        db_run("UPDATE kb_sources SET fetched_at=NOW(), last_error=? WHERE id=?", [mb_substr($r['error'], 0, 500), (int) $src['id']]);
        return ['ok' => false, 'error' => $r['error'], 'changed' => false];
    }
    $text = mb_substr($r['text'], 0, KB_MAX_CHARS);
    $hash = sha1($text);
    $changed = $hash !== (string) $src['content_hash'];
    db_run("UPDATE kb_sources SET content=?, content_hash=?, chars=?, `rows`=?, fetched_at=NOW(), changed_at=IF(?, NOW(), changed_at), last_error=NULL WHERE id=?",
           [$text, $hash, mb_strlen($text), (int) $r['rows'], $changed ? 1 : 0, (int) $src['id']]);
    return ['ok' => true, 'error' => '', 'changed' => $changed];
}

/** The worker's pass: sources whose time has come, oldest first. */
function kb_tick(int $max = 10): int
{
    if (!kb_ready()) return 0;
    $n = 0;
    foreach (db_all("SELECT s.* FROM kb_sources s JOIN clients c ON c.id=s.client_id AND c.status='active'
                      WHERE s.fetched_at IS NULL OR s.fetched_at <= NOW() - INTERVAL s.refresh_minutes MINUTE
                      ORDER BY s.fetched_at IS NOT NULL, s.fetched_at LIMIT " . (int) $max) as $src) {
        kb_refresh($src);
        $n++;
    }
    return $n;
}

/** Add a link to an agent and read it straight away. */
function kb_add(int $clientId, int $flowId, string $url, int $refresh, string $title = ''): array
{
    $url = trim($url);
    if (!preg_match('~^https?://~i', $url)) return ['ok' => false, 'error' => 'Paste a full link that starts with https://'];
    $kind = kb_kind($url);
    if ($title === '') $title = ['sheet' => 'Google Sheet', 'doc' => 'Google Doc', 'file' => 'File', 'page' => (string) (parse_url($url, PHP_URL_HOST) ?: 'Web page')][$kind];
    $id = db_insert("INSERT INTO kb_sources (client_id,flow_id,url,kind,title,refresh_minutes,created_at) VALUES (?,?,?,?,?,?,NOW())",
                    [$clientId, $flowId, mb_substr($url, 0, 1000), $kind, mb_substr($title, 0, 160), isset(KB_REFRESH[$refresh]) ? $refresh : 60]);
    $r = kb_refresh(db_row("SELECT * FROM kb_sources WHERE id=?", [$id]));
    return ['ok' => true, 'id' => $id, 'fetched' => $r['ok'], 'error' => $r['error']];
}

function kb_sources_for(int $flowId): array
{
    return kb_ready() ? db_all("SELECT * FROM kb_sources WHERE flow_id=? ORDER BY id", [$flowId]) : [];
}

/** The flow's live knowledge, each source under its own heading. */
function kb_text_for_flow(int $flowId): string
{
    $out = [];
    foreach (kb_sources_for($flowId) as $s) if (trim((string) $s['content']) !== '') $out[] = '### ' . $s['title'] . "\n" . $s['content'];
    return implode("\n\n", $out);
}

/* ───────────────────────── choosing what to send ───────────────────────── */

/** Words for matching: lower case; Arabic letter variants and diacritics folded; Arabic-Indic digits → 0-9. */
function kb_words(string $s): array
{
    $s = mb_strtolower($s);
    $s = strtr($s, ['أ' => 'ا', 'إ' => 'ا', 'آ' => 'ا', 'ٱ' => 'ا', 'ة' => 'ه', 'ى' => 'ي', 'ؤ' => 'و', 'ئ' => 'ي',
                    '٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4', '٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9']);
    $s = preg_replace('/[\x{064B}-\x{065F}\x{0670}\x{0640}]/u', '', $s);            // harakat, tatweel
    preg_match_all('/[\p{L}\p{N}]+/u', (string) $s, $m);
    $stop = array_flip(['the', 'a', 'an', 'is', 'are', 'and', 'or', 'of', 'to', 'in', 'for', 'on', 'what', 'how', 'do', 'you', 'i', 'me', 'my', 'it', 'there', 'any',
                        'في', 'من', 'على', 'عن', 'الى', 'او', 'و', 'هل', 'ما', 'ايه', 'انا', 'انت', 'عايز', 'عاوز', 'ممكن', 'لو', 'يا', 'بس', 'ده', 'دي', 'كام', 'فيه']);
    $out = [];
    foreach ($m[0] as $w) {
        if (isset($stop[$w]) || (mb_strlen($w) < 2 && !ctype_digit($w))) continue;
        if (mb_strlen($w) > 4 && str_starts_with($w, 'ال')) $w = mb_substr($w, 2);   // the Arabic article
        $out[] = $w;
    }
    return $out;
}

/**
 * Knowledge that fits the AI call: all of it when small; otherwise the start of the agent's own
 * text plus the pieces (sheet rows, paragraphs) that best match what the customer is asking.
 */
function kb_select(string $static, string $live, string $query, int $budget = 24000): string
{
    $static = trim($static); $live = trim($live);
    $all = trim($static . ($live !== '' ? "\n\n" . $live : ''));
    if (mb_strlen($all) <= $budget) return $all;

    $head = mb_substr($static, 0, (int) ($budget * 0.35));
    $left = $budget - mb_strlen($head);
    // Pieces: each line of a table, paragraphs elsewhere, long ones cut at ~800 characters.
    $chunks = []; $section = '';
    foreach (preg_split("/\n{2,}/", mb_substr($static, mb_strlen($head)) . "\n\n" . $live) as $para) {
        $para = trim($para);
        if ($para === '') continue;
        if (str_starts_with($para, '### ')) { $section = strtok($para, "\n"); $para = trim(substr($para, strlen($section))); if ($para === '') continue; }
        $lines = explode("\n", $para);
        $tabular = count($lines) > 3 && count(array_filter($lines, fn($l) => str_contains($l, ' | '))) > count($lines) / 2;
        foreach ($tabular ? $lines : [$para] as $piece) {
            while (mb_strlen($piece) > 800) { $chunks[] = [$section, mb_substr($piece, 0, 800)]; $piece = mb_substr($piece, 800); }
            if (trim($piece) !== '') $chunks[] = [$section, $piece];
        }
    }
    $q = array_count_values(kb_words($query));
    if (!$q) return mb_substr($all, 0, $budget);
    // Rarer words weigh more (a unit name beats "price").
    $df = [];
    foreach ($chunks as $i => [, $c]) foreach (array_unique(kb_words($c)) as $w) if (isset($q[$w])) $df[$w] = ($df[$w] ?? 0) + 1;
    $n = max(1, count($chunks));
    $scored = [];
    foreach ($chunks as $i => [$sec, $c]) {
        $s = 0.0;
        foreach (array_unique(kb_words($sec . ' ' . $c)) as $w) if (isset($q[$w])) $s += log(1 + $n / ($df[$w] ?? 1));
        if ($s > 0) $scored[$i] = $s;
    }
    arsort($scored);
    $pick = [];
    foreach (array_keys($scored) as $i) {
        $len = mb_strlen($chunks[$i][1]) + 2;
        if ($len > $left) continue;
        $pick[] = $i; $left -= $len;
        if ($left < 200) break;
    }
    sort($pick);                                     // in the order they appear
    $out = $head; $lastSec = null;
    foreach ($pick as $i) {
        if ($chunks[$i][0] !== '' && $chunks[$i][0] !== $lastSec) { $out .= "\n\n" . $chunks[$i][0]; $lastSec = $chunks[$i][0]; }
        $out .= "\n" . $chunks[$i][1];
    }
    return trim($out);
}
