<?php
declare(strict_types=1);
/**
 * Bring a designed email in with its pictures: an HTML file that points at images next to it
 * ("images/logo.png") cannot be mailed like that — the reader's mail app has no such folder.
 * The pictures are stored here (uploads/<client>/email/) and every reference to them in the
 * HTML (src, background, srcset, CSS url()) is rewritten to its full https address.
 *
 * Two ways in: a .zip of the folder (one upload), or the folder's / chosen files' images sent in
 * small batches (email_asset_store) followed by the HTML and the map of where each went.
 */

const EMAIL_ASSET_EXT = ['png' => 'image/png', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp'];
const EMAIL_ASSET_MAX = 5 * 1024 * 1024;           // per picture
const EMAIL_ZIP_MAX_ENTRIES = 300;
const EMAIL_ZIP_MAX_TOTAL = 40 * 1024 * 1024;       // unpacked, all together

/** Public address of a file under uploads/ (the same base the email's other links use). */
function email_asset_public(string $rel): string
{
    $media = trim((string) config('media_base_url', ''));
    $base = $media !== '' ? rtrim($media, '/') : (function_exists('email_base') ? email_base() : rtrim(app_base_url(), '/'));
    return $base . '/uploads/' . ltrim($rel, '/');
}

/** "./Images/Logo%20new.PNG?x=1" → "images/logo new.png", resolved against the HTML file's folder. */
function email_asset_key(string $ref, string $dir = ''): string
{
    $ref = rawurldecode(preg_replace('~[?#].*$~', '', trim(html_entity_decode($ref, ENT_QUOTES | ENT_HTML5, 'UTF-8'))));
    $ref = str_replace('\\', '/', $ref);
    $parts = [];
    foreach (explode('/', ($ref !== '' && $ref[0] === '/') ? ltrim($ref, '/') : trim($dir . '/' . $ref, '/')) as $p) {
        if ($p === '' || $p === '.') continue;
        if ($p === '..') { array_pop($parts); continue; }
        $parts[] = $p;
    }
    return mb_strtolower(implode('/', $parts));
}

/** Store one picture; returns its public address, or an error string prefixed with "!". */
function email_asset_store(int $clientId, string $tmp, string $name): string
{
    $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
    if (!isset(EMAIL_ASSET_EXT[$ext])) return '!' . $name . ': not a picture (PNG, JPG, GIF or WebP).';
    $size = (int) @filesize($tmp);
    if ($size <= 0 || $size > EMAIL_ASSET_MAX) return '!' . $name . ': larger than 5 MB.';
    if (!@getimagesize($tmp)) return '!' . $name . ': not a readable picture.';
    $rel = $clientId . '/email';
    $dir = dirname(__DIR__) . '/uploads/' . $rel;
    if (!is_dir($dir)) @mkdir($dir, 0755, true);
    if (!is_dir($dir) || !is_writable($dir)) return '!The uploads folder is not writable on the server.';
    $base = trim(preg_replace('~[^a-z0-9_-]+~', '-', strtolower(pathinfo($name, PATHINFO_FILENAME))), '-') ?: 'image';
    $fn = mb_substr($base, 0, 40) . '-' . bin2hex(random_bytes(5)) . '.' . ($ext === 'jpeg' ? 'jpg' : $ext);
    $ok = is_uploaded_file($tmp) ? move_uploaded_file($tmp, $dir . '/' . $fn) : @copy($tmp, $dir . '/' . $fn);
    if (!$ok) return '!' . $name . ': could not be saved.';
    @chmod($dir . '/' . $fn, 0644);
    return email_asset_public($rel . '/' . $fn);
}

/**
 * Point the HTML's picture references at the stored copies.
 * $map: key (email_asset_key of the file's path) => public url. Also matched by file name alone,
 * when that name is unique, so a flat upload of "logo.png" still fits "images/logo.png".
 * Returns ['html', 'replaced' => n, 'missing' => [references not found]].
 */
function email_import_rewrite(string $html, string $htmlDir, array $map): array
{
    $byName = [];
    foreach ($map as $k => $u) $byName[basename($k)][] = $u;
    $replaced = 0; $missing = [];
    $resolve = function (string $ref) use ($map, $byName, $htmlDir, &$replaced, &$missing): ?string {
        $r = trim($ref);
        if ($r === '' || preg_match('~^(https?:|//|data:|cid:|mailto:|tel:|#|\{\{)~i', $r)) return null;   // already usable, or a field
        $k = email_asset_key($r, $htmlDir);
        $u = $map[$k] ?? (count($byName[basename($k)] ?? []) === 1 ? $byName[basename($k)][0] : null);
        if ($u === null) {
            if (preg_match('~\.(png|jpe?g|gif|webp|svg|bmp)$~i', $k)) $missing[$r] = true;
            return null;
        }
        $replaced++;
        return $u;
    };
    // src="…", background="…", poster="…"
    $html = preg_replace_callback('~(\s(?:src|background|poster)\s*=\s*)(["\'])(.*?)\2~is', function ($m) use ($resolve) {
        $u = $resolve($m[3]); return $u === null ? $m[0] : $m[1] . $m[2] . htmlspecialchars($u, ENT_QUOTES) . $m[2];
    }, $html);
    // srcset="a.png 1x, b.png 2x"
    $html = preg_replace_callback('~(\ssrcset\s*=\s*)(["\'])(.*?)\2~is', function ($m) use ($resolve) {
        $parts = array_map(function ($p) use ($resolve) { $p = trim($p); if ($p === '') return $p; $bits = preg_split('~\s+~', $p, 2); $u = $resolve($bits[0]); return ($u ?? $bits[0]) . (isset($bits[1]) ? ' ' . $bits[1] : ''); }, explode(',', $m[3]));
        return $m[1] . $m[2] . implode(', ', $parts) . $m[2];
    }, $html);
    // CSS: url(…) in style attributes and <style> blocks
    $html = preg_replace_callback('~url\(\s*(["\']?)([^"\')]+)\1\s*\)~i', function ($m) use ($resolve) {
        $u = $resolve($m[2]); return $u === null ? $m[0] : 'url(' . $m[1] . $u . $m[1] . ')';
    }, $html);
    return ['html' => $html, 'replaced' => $replaced, 'missing' => array_keys($missing)];
}

/**
 * A .zip of the email's folder: the HTML file (the first one, nearest the top) and its pictures.
 * Returns ['ok', 'html', 'replaced', 'missing', 'skipped', 'error'].
 */
function email_import_zip(int $clientId, string $zipPath): array
{
    $fail = fn(string $e) => ['ok' => false, 'error' => $e, 'html' => '', 'replaced' => 0, 'missing' => [], 'skipped' => []];
    if (!class_exists('ZipArchive')) return $fail('Zip files cannot be read on this server.');
    $z = new ZipArchive();
    if ($z->open($zipPath) !== true) return $fail('That is not a readable .zip file.');
    if ($z->numFiles > EMAIL_ZIP_MAX_ENTRIES) return $fail('The .zip has more than ' . EMAIL_ZIP_MAX_ENTRIES . ' files.');
    $htmlName = null; $total = 0; $pics = [];
    for ($i = 0; $i < $z->numFiles; $i++) {
        $st = $z->statIndex($i); $n = str_replace('\\', '/', (string) $st['name']);
        if (str_ends_with($n, '/') || str_contains($n, '__MACOSX/') || basename($n)[0] === '.') continue;
        $total += (int) $st['size'];
        if ($total > EMAIL_ZIP_MAX_TOTAL) return $fail('The .zip unpacks to more than 40 MB.');
        $ext = strtolower(pathinfo($n, PATHINFO_EXTENSION));
        if (in_array($ext, ['html', 'htm'], true)) { if ($htmlName === null || substr_count($n, '/') < substr_count($htmlName, '/')) $htmlName = $n; }
        elseif (isset(EMAIL_ASSET_EXT[$ext])) $pics[] = $n;
    }
    if ($htmlName === null) return $fail('No .html file in the .zip.');
    $html = (string) $z->getFromName($htmlName);
    if (strlen($html) > 2 * 1024 * 1024) return $fail('The HTML file is larger than 2 MB.');
    $map = []; $skipped = [];
    foreach ($pics as $n) {
        $tmp = tempnam(sys_get_temp_dir(), 'ea');
        file_put_contents($tmp, (string) $z->getFromName($n));
        $u = email_asset_store($clientId, $tmp, basename($n));
        @unlink($tmp);
        if ($u[0] === '!') { $skipped[] = substr($u, 1); continue; }
        $map[email_asset_key($n)] = $u;
    }
    $z->close();
    $dir = trim(dirname($htmlName), './');
    $r = email_import_rewrite(email_import_utf8($html), $dir === '' ? '' : mb_strtolower($dir), $map);
    return ['ok' => true, 'error' => ''] + $r + ['skipped' => $skipped];
}

/** HTML saved by some editors is not UTF-8; turn it into UTF-8 so Arabic survives. */
function email_import_utf8(string $s): string
{
    if (str_starts_with($s, "\xEF\xBB\xBF")) $s = substr($s, 3);
    if (mb_check_encoding($s, 'UTF-8')) return $s;
    $c = @mb_convert_encoding($s, 'UTF-8', 'Windows-1256, Windows-1252, ISO-8859-1');
    return is_string($c) ? $c : $s;
}
