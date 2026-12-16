<?php
declare(strict_types=1);
/**
 * CSS inlining for emails: copy the rules of the design's <style> blocks onto the elements they
 * style, as style="…" — what Outlook, and many other mail apps, actually read. Without it a
 * newsletter designed with classes ("header { background:#000 }") arrives with no background,
 * white text on white, and default fonts, while the browser preview looked right.
 *
 * - Simple selectors: tag, .class, #id, [attr], [attr=value], *, combined (td.hero) and joined by
 *   a space or ">". A rule with anything else (:hover, ::before, +, ~) is left in <style> only.
 * - @media / @font-face / @import / @keyframes stay in <style> (phones and the apps that read it).
 * - Order as in CSS: lower specificity first, then source order; the element's own style="" wins,
 *   except over !important.
 * - A background colour on a table, row or cell is also set as bgcolor="…" (Outlook on Windows).
 * Anything it cannot read is left as it was: inlining never breaks an email that already works.
 */

function email_inline_css(string $html): string
{
    if (stripos($html, '<style') === false || !class_exists('DOMDocument')) return $html;
    $css = '';
    if (!preg_match_all('~<style\b[^>]*>(.*?)</style>~is', $html, $m)) return $html;
    foreach ($m[1] as $block) $css .= "\n" . $block;
    $rules = email_css_rules($css);
    if (!$rules) return $html;

    // {{fields}} are filled in later, per person: keep them out of the parser's hands (in a link
    // it would turn them into %7B%7B…%7D%7D, which then never gets filled in).
    $keep = [];
    $html = preg_replace_callback('/\{\{.*?\}\}/s', function ($m) use (&$keep) { $k = 'RVNFLD' . count($keep) . 'X'; $keep[$k] = $m[0]; return $k; }, $html);
    $prev = libxml_use_internal_errors(true);
    $doc = new DOMDocument();
    $hasDoctype = (bool) preg_match('~^\s*<!doctype~i', $html);
    $ok = $doc->loadHTML('<?xml encoding="UTF-8">' . $html, LIBXML_NOERROR | LIBXML_NOWARNING | LIBXML_NONET | LIBXML_HTML_NODEFDTD);
    libxml_clear_errors(); libxml_use_internal_errors($prev);
    if (!$ok) return strtr($html, $keep);
    $doc->encoding = 'UTF-8';                         // write Arabic as letters, not &#1605;…
    $xp = new DOMXPath($doc);

    // Collect, per element: [specificity, order, property, value, important]
    $apply = [];
    foreach ($rules as $order => $r) {
        try { $nodes = @$xp->query($r['xpath']); } catch (Throwable $e) { $nodes = false; }
        if (!$nodes) continue;
        foreach ($nodes as $n) {
            if (!($n instanceof DOMElement)) continue;
            $k = spl_object_id($n);
            $apply[$k]['el'] = $n;
            foreach ($r['decls'] as [$p, $v, $imp]) $apply[$k]['d'][] = [$r['spec'], $order, $p, $v, $imp];
        }
    }
    foreach ($apply as $a) {
        $el = $a['el'];
        usort($a['d'], fn($x, $y) => [$x[4], $x[0], $x[1]] <=> [$y[4], $y[0], $y[1]]);
        $final = [];
        foreach ($a['d'] as [, , $p, $v, $imp]) if (!$imp) $final[$p] = $v;
        foreach (email_css_decls((string) $el->getAttribute('style')) as [$p, $v]) $final[$p] = $v;        // own style wins
        foreach ($a['d'] as [, , $p, $v, $imp]) if ($imp) $final[$p] = $v . ' !important';
        $style = implode('; ', array_map(fn($p, $v) => $p . ': ' . $v, array_keys($final), $final));
        if ($style !== '') $el->setAttribute('style', $style);
        // Outlook on Windows reads bgcolor on tables and cells more reliably than CSS.
        if (in_array(strtolower($el->tagName), ['table', 'tr', 'td', 'th', 'body'], true) && !$el->hasAttribute('bgcolor')) {
            $bg = $final['background-color'] ?? null;
            if ($bg === null && isset($final['background']) && preg_match('~(#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|\b(?:black|white|transparent)\b)~i', $final['background'], $cm)) $bg = $cm[1];
            if ($bg !== null && preg_match('~^#[0-9a-f]{3,8}$|^[a-z]+$~i', trim(str_replace('!important', '', $bg))) && stripos($bg, 'transparent') === false) {
                $el->setAttribute('bgcolor', trim(str_replace('!important', '', $bg)));
            }
        }
    }
    $out = (string) $doc->saveHTML();
    $out = preg_replace('~<\?xml encoding="UTF-8"\??>\s*~', '', $out);
    if ($hasDoctype && !preg_match('~^\s*<!doctype~i', $out)) $out = "<!DOCTYPE html>\n" . $out;
    // Letters back as letters (the parser writes Arabic as &#1605;…): same email, a third of the size.
    $out = preg_replace_callback('~&#(\d+);~', fn($e) => (int) $e[1] > 127 ? mb_chr((int) $e[1], 'UTF-8') : $e[0], $out);
    // The fields back, also where the parser encoded them inside an attribute.
    foreach ($keep as $k => $v) $out = str_replace([$k, rawurlencode($k)], $v, $out);
    return $out !== '' ? $out : strtr($html, $keep);
}

/** "a: b; c: d !important" → [[a, b, false], [c, d, true]] */
function email_css_decls(string $s): array
{
    $out = [];
    // Split on ";" outside of url(…) and quotes.
    foreach (preg_split('~;(?=(?:[^"\'()]|"[^"]*"|\'[^\']*\'|\([^)]*\))*$)~', $s) as $d) {
        $i = strpos($d, ':');
        if ($i === false) continue;
        $p = strtolower(trim(substr($d, 0, $i))); $v = trim(substr($d, $i + 1));
        if ($p === '' || $v === '') continue;
        $imp = (bool) preg_match('~\s*!important\s*$~i', $v);
        if ($imp) $v = trim(preg_replace('~\s*!important\s*$~i', '', $v));
        $out[] = [$p, $v, $imp];
    }
    return $out;
}

/** Top-level rules of a stylesheet that can be inlined: [['xpath', 'spec', 'decls']], in source order. */
function email_css_rules(string $css): array
{
    $css = preg_replace('~/\*.*?\*/~s', '', $css);
    $rules = []; $len = strlen($css); $i = 0;
    while ($i < $len) {
        $open = strpos($css, '{', $i);
        if ($open === false) break;
        $sel = trim(substr($css, $i, $open - $i));
        // Find the matching close brace (an @media block holds rules of its own).
        $depth = 1; $j = $open + 1;
        while ($j < $len && $depth > 0) { if ($css[$j] === '{') $depth++; elseif ($css[$j] === '}') $depth--; $j++; }
        $body = substr($css, $open + 1, max(0, $j - $open - 2));
        $i = $j;
        if ($sel === '' || $sel[0] === '@') continue;                    // @media, @font-face…: left in <style>
        $decls = email_css_decls($body);
        if (!$decls) continue;
        foreach (explode(',', $sel) as $one) {
            $x = email_css_xpath(trim($one));
            if ($x) $rules[] = ['xpath' => $x[0], 'spec' => $x[1], 'decls' => $decls];
        }
    }
    return $rules;
}

/** One selector → [xpath, specificity] or null when it is not one we inline. */
function email_css_xpath(string $sel): ?array
{
    if ($sel === '' || preg_match('%[:+~]%', $sel)) return null;        // pseudo-classes, siblings: not inlined
    $sel = preg_replace('~\s*>\s*~', ' > ', $sel);
    $parts = preg_split('~\s+~', trim($sel));
    $xp = ''; $ids = $cls = $tags = 0; $axis = '//';
    foreach ($parts as $part) {
        if ($part === '>') { $axis = '/'; continue; }
        if (!preg_match('%^(\*|[a-z][a-z0-9-]*)?((?:[#.][a-z0-9_-]+|\[[a-z0-9_-]+(?:=(?:"[^"]*"|\'[^\']*\'|[^\]]+))?\])*)$%i', $part, $m)) return null;
        $tag = ($m[1] ?? '') !== '' && $m[1] !== '*' ? strtolower($m[1]) : '*';
        if ($tag !== '*') $tags++;
        $cond = '';
        if (preg_match_all('~([#.])([a-z0-9_-]+)|\[([a-z0-9_-]+)(?:=(?:"([^"]*)"|\'([^\']*)\'|([^\]]+)))?\]~i', $m[2] ?? '', $mm, PREG_SET_ORDER)) {
            foreach ($mm as $t) {
                if (($t[1] ?? '') === '#') { $ids++; $cond .= "[@id='" . $t[2] . "']"; }
                elseif (($t[1] ?? '') === '.') { $cls++; $cond .= "[contains(concat(' ',normalize-space(@class),' '),' " . $t[2] . " ')]"; }
                elseif (!empty($t[3])) {
                    $cls++; $val = $t[4] ?? ''; if ($val === '') $val = $t[5] ?? ''; if ($val === '') $val = $t[6] ?? '';
                    $cond .= $val === '' && !str_contains($t[0], '=') ? '[@' . $t[3] . ']' : '[@' . $t[3] . "='" . str_replace("'", '', trim($val)) . "']";
                }
            }
        }
        $xp .= $axis . $tag . $cond; $axis = '//';
    }
    return $xp !== '' ? [$xp, $ids * 10000 + $cls * 100 + $tags] : null;
}
