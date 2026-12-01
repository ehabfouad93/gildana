<?php
declare(strict_types=1);

/**
 * Email blocks → email-safe HTML.
 *
 * Email clients (Gmail, Outlook, Apple Mail) understand little CSS, so the layout is tables with
 * inline styles, 600px wide, stacking on phones. The design is a document:
 *   ['style' => [bg, card, accent, text, font, dir], 'blocks' => [ ['type' => 'text', ...], ... ]]
 * Block types: logo, heading, text, image, button, divider, spacer, columns (two halves, each
 * text or image), social, footer. Text is cleaned to a small allow-list of tags.
 */

function email_doc_default(string $preset = 'simple'): array
{
    $style = ['bg' => '#f3f4f6', 'card' => '#ffffff', 'accent' => '#7c3aed', 'text' => '#1f2937', 'font' => 'Arial, Helvetica, sans-serif', 'dir' => 'auto'];
    $blocks = [
        ['type' => 'image', 'src' => '', 'alt' => '', 'href' => '', 'width' => 100],
        ['type' => 'heading', 'text' => 'Hello {{first_name}} 👋', 'size' => 'h1', 'align' => 'start'],
        ['type' => 'text', 'html' => '<p>Write your message here. Add a picture, a button and your details — every block can be changed or removed.</p>', 'align' => 'start'],
        ['type' => 'button', 'text' => 'Learn more', 'href' => 'https://', 'align' => 'center'],
        ['type' => 'footer', 'html' => '<p>You get this email because you are in touch with us.</p>'],
    ];
    if ($preset === 'blank') $blocks = [['type' => 'text', 'html' => '<p></p>', 'align' => 'start']];
    return ['style' => $style, 'blocks' => $blocks];
}

/** Keep only harmless formatting: b, i, u, strong, em, a (http/https/mailto/tel), p, br, ul, ol, li, span, h2/h3. */
function email_clean_html(string $html): string
{
    if (trim($html) === '') return '';
    $allowed = ['b', 'i', 'u', 'strong', 'em', 'a', 'p', 'br', 'ul', 'ol', 'li', 'span', 'h2', 'h3', 'div', 'font'];
    $doc = new DOMDocument();
    libxml_use_internal_errors(true);
    $doc->loadHTML('<?xml encoding="utf-8"?><div id="r">' . $html . '</div>', LIBXML_HTML_NOIMPLIED | LIBXML_HTML_NODEFDTD);
    libxml_clear_errors();
    $root = $doc->getElementById('r') ?: $doc->documentElement;
    $walk = function (DOMNode $n) use (&$walk, $allowed, $doc) {
        foreach (iterator_to_array($n->childNodes) as $c) {
            if ($c instanceof DOMElement) {
                $tag = strtolower($c->tagName);
                if (!in_array($tag, $allowed, true)) {
                    if (in_array($tag, ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input'], true)) { $n->removeChild($c); continue; }
                    $walk($c);
                    while ($c->firstChild) $n->insertBefore($c->firstChild, $c);
                    $n->removeChild($c);
                    continue;
                }
                $href = $tag === 'a' ? trim($c->getAttribute('href')) : '';
                $color = '';
                if (preg_match('/color\s*:\s*(#[0-9a-f]{3,6}|rgb\([\d\s,]+\))/i', $c->getAttribute('style'), $cm)) $color = $cm[1];
                foreach (iterator_to_array($c->attributes) as $a) $c->removeAttribute($a->nodeName);
                if ($tag === 'a') {
                    if (preg_match('~^(https?://|mailto:|tel:|\{\{)~i', $href)) $c->setAttribute('href', $href);
                    $c->setAttribute('style', 'color:inherit;text-decoration:underline');
                }
                if ($color !== '' && in_array($tag, ['span', 'font', 'b', 'strong'], true)) $c->setAttribute('style', 'color:' . $color);
                $walk($c);
            } elseif ($c->nodeType === XML_COMMENT_NODE) {
                $n->removeChild($c);
            }
        }
    };
    $walk($root);
    $out = '';
    foreach ($root->childNodes as $c) $out .= $doc->saveHTML($c);
    return $out;
}

function email_e(string $s): string { return htmlspecialchars($s, ENT_QUOTES, 'UTF-8'); }

function email_color(string $c, string $fallback): string
{
    return preg_match('/^#[0-9a-f]{3}([0-9a-f]{3})?$/i', trim($c)) ? trim($c) : $fallback;
}

function email_url(string $u): string
{
    $u = trim($u);
    return preg_match('~^(https?://[^\s"<>]+|mailto:[^\s"<>]+|tel:[\d+\s-]+|\{\{\s*\w+\s*\}\})$~i', $u) ? $u : '';
}

/** Does this text read right to left (Arabic, Hebrew)? */
function email_is_rtl(string $s): bool
{
    $letters = preg_match_all('/\p{L}/u', strip_tags($s));
    return $letters > 0 && preg_match_all('/[\x{0590}-\x{08FF}\x{FB1D}-\x{FDFF}\x{FE70}-\x{FEFF}]/u', strip_tags($s)) / $letters > 0.3;
}

function email_block_html(array $b, array $st, string $dir): string
{
    $start = $dir === 'rtl' ? 'right' : 'left';
    $al = fn($a) => ['start' => $start, 'center' => 'center', 'end' => $dir === 'rtl' ? 'left' : 'right'][$a ?? 'start'] ?? $start;
    $pad = 'padding:12px 32px;';
    $font = 'font-family:' . email_e($st['font']) . ';color:' . $st['text'] . ';';
    switch ($b['type'] ?? '') {
        case 'logo':
        case 'image':
            $src = email_url((string) ($b['src'] ?? ''));
            if ($src === '') return '';
            $w = max(10, min(100, (int) ($b['width'] ?? 100)));
            $px = (int) round(536 * $w / 100);
            if (($b['type'] ?? '') === 'logo') $px = min($px, 180);
            $img = '<img src="' . email_e($src) . '" alt="' . email_e((string) ($b['alt'] ?? '')) . '" width="' . $px . '" style="display:inline-block;width:100%;max-width:' . $px . 'px;height:auto;border:0;border-radius:' . (($b['type'] ?? '') === 'logo' ? '0' : '8px') . '">';
            $href = email_url((string) ($b['href'] ?? ''));
            if ($href !== '') $img = '<a href="' . email_e($href) . '">' . $img . '</a>';
            return '<tr><td style="' . $pad . 'text-align:' . $al($b['align'] ?? 'center') . '">' . $img . '</td></tr>';
        case 'heading':
            $size = ($b['size'] ?? 'h1') === 'h2' ? '20px' : '26px';
            return '<tr><td dir="auto" style="' . $pad . $font . 'font-size:' . $size . ';line-height:1.3;font-weight:700;text-align:' . $al($b['align'] ?? 'start') . '">' . nl2br(email_e((string) ($b['text'] ?? ''))) . '</td></tr>';
        case 'text':
            return '<tr><td dir="auto" style="' . $pad . $font . 'font-size:15px;line-height:1.65;text-align:' . $al($b['align'] ?? 'start') . '">' . email_clean_html((string) ($b['html'] ?? '')) . '</td></tr>';
        case 'button':
            $href = email_url((string) ($b['href'] ?? ''));
            $bg = email_color((string) ($b['color'] ?? ''), $st['accent']);
            if ($href === '' || trim((string) ($b['text'] ?? '')) === '') return '';
            return '<tr><td style="' . $pad . 'text-align:' . $al($b['align'] ?? 'center') . '"><a href="' . email_e($href) . '" style="display:inline-block;background:' . $bg . ';color:#ffffff;font-family:' . email_e($st['font']) . ';font-size:15px;font-weight:700;text-decoration:none;padding:13px 28px;border-radius:8px">' . email_e((string) $b['text']) . '</a></td></tr>';
        case 'divider':
            return '<tr><td style="padding:8px 32px"><div style="border-top:1px solid #e5e7eb;font-size:0;line-height:0">&nbsp;</div></td></tr>';
        case 'spacer':
            $h = max(4, min(80, (int) ($b['height'] ?? 24)));
            return '<tr><td style="height:' . $h . 'px;font-size:0;line-height:0">&nbsp;</td></tr>';
        case 'columns':
            $cell = function (array $c) use ($st, $font) {
                if (($c['kind'] ?? 'text') === 'image') {
                    $src = email_url((string) ($c['src'] ?? ''));
                    if ($src === '') return '';
                    $img = '<img src="' . email_e($src) . '" alt="" width="258" style="width:100%;max-width:258px;height:auto;border:0;border-radius:8px">';
                    $href = email_url((string) ($c['href'] ?? ''));
                    return $href !== '' ? '<a href="' . email_e($href) . '">' . $img . '</a>' : $img;
                }
                return '<div style="' . $font . 'font-size:14px;line-height:1.6">' . email_clean_html((string) ($c['html'] ?? '')) . '</div>';
            };
            $l = $cell((array) ($b['left'] ?? [])); $r = $cell((array) ($b['right'] ?? []));
            $col = fn($h) => '<div class="col" style="display:inline-block;vertical-align:top;width:100%;max-width:268px"><table role="presentation" width="100%"><tr><td style="padding:6px">' . $h . '</td></tr></table></div>';
            return '<tr><td style="padding:6px 26px;font-size:0;text-align:center">' . $col($l) . $col($r) . '</td></tr>';
        case 'social':
            $links = [];
            foreach (['facebook' => 'Facebook', 'instagram' => 'Instagram', 'whatsapp' => 'WhatsApp', 'tiktok' => 'TikTok', 'linkedin' => 'LinkedIn', 'youtube' => 'YouTube', 'website' => 'Website'] as $k => $label) {
                $u = email_url((string) ($b[$k] ?? ''));
                if ($u !== '') $links[] = '<a href="' . email_e($u) . '" style="color:' . $st['accent'] . ';text-decoration:none;font-weight:700;margin:0 8px">' . $label . '</a>';
            }
            return $links ? '<tr><td style="' . $pad . 'font-family:' . email_e($st['font']) . ';font-size:13px;text-align:center">' . implode(' · ', $links) . '</td></tr>' : '';
        case 'footer':
            return '<tr><td style="padding:16px 32px;font-family:' . email_e($st['font']) . ';font-size:12px;line-height:1.6;color:#6b7280;text-align:center">' . email_clean_html((string) ($b['html'] ?? '')) . '</td></tr>';
    }
    return '';
}

/** The whole email from a design document. */
function email_blocks_render(array $doc): string
{
    $s = (array) ($doc['style'] ?? []);
    $st = ['bg' => email_color((string) ($s['bg'] ?? ''), '#f3f4f6'), 'card' => email_color((string) ($s['card'] ?? ''), '#ffffff'),
           'accent' => email_color((string) ($s['accent'] ?? ''), '#7c3aed'), 'text' => email_color((string) ($s['text'] ?? ''), '#1f2937'),
           'font' => in_array($s['font'] ?? '', ['Arial, Helvetica, sans-serif', 'Georgia, serif', 'Tahoma, Verdana, sans-serif', "'Trebuchet MS', sans-serif", "'Courier New', monospace"], true) ? $s['font'] : 'Arial, Helvetica, sans-serif'];
    $blocks = array_values(array_filter((array) ($doc['blocks'] ?? []), 'is_array'));
    $dir = $s['dir'] ?? 'auto';
    if (!in_array($dir, ['rtl', 'ltr'], true)) {
        $sample = implode(' ', array_map(fn($b) => in_array($b['type'] ?? '', ['heading', 'text'], true) ? (string) ($b['text'] ?? '') . ' ' . (string) ($b['html'] ?? '') : '', $blocks));
        $sample = preg_replace('/\{\{\s*\w+\s*\}\}/', '', $sample);
        $dir = email_is_rtl($sample) ? 'rtl' : 'ltr';
    }
    $rows = implode('', array_map(fn($b) => email_block_html($b, $st, $dir), $blocks));
    return '<!DOCTYPE html><html dir="' . $dir . '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
         . '<meta name="color-scheme" content="light"><title></title>'
         . '<style>@media (max-width:620px){.card{width:100%!important;border-radius:0!important}.col{max-width:100%!important}}</style></head>'
         . '<body style="margin:0;padding:0;background:' . $st['bg'] . '">'
         . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:' . $st['bg'] . '"><tr><td align="center" style="padding:24px 8px">'
         . '<table role="presentation" class="card" width="600" cellpadding="0" cellspacing="0" dir="' . $dir . '" style="width:600px;max-width:600px;background:' . $st['card'] . ';border-radius:12px;overflow:hidden">'
         . '<tr><td style="height:12px;font-size:0;line-height:0">&nbsp;</td></tr>' . $rows . '<tr><td style="height:12px;font-size:0;line-height:0">&nbsp;</td></tr>'
         . '</table></td></tr></table></body></html>';
}
