<?php
declare(strict_types=1);
/**
 * Welcome to Revenect: when a request becomes a client (Admin → Requests → Convert), the new client
 * gets their login by WhatsApp and by email, sent from one of our own Revenect accounts (Admin →
 * Settings → Welcome messages): its WhatsApp number and its mail server.
 *
 * WhatsApp: a company phone (personal number) sends the text as written. The Business API can only
 * start a conversation with an approved template, so there the chosen template goes out with its
 * variables filled in order: {{1}} name, {{2}} login email, {{3}} password, {{4}} sign-in link.
 */
require_once __DIR__ . '/numbers.php';
require_once __DIR__ . '/channel.php';
require_once __DIR__ . '/email.php';

function welcome_defaults(): array
{
    return [
        'client_id' => 0, 'line' => '', 'template' => '', 'wa_on' => 1, 'email_on' => 1,
        'wa_text' => "Hi {name} 👋 Welcome to {brand}!\n\nYour account is ready.\nSign in: {login_url}\nEmail: {email}\nPassword: {password}\n\nPlease change the password after your first sign-in. Reply here anytime if you need help.",
        'subject' => 'Welcome to {brand} — your account is ready',
        'email_text' => "Hi {name},\n\nWelcome to {brand}! Your account is ready.\n\nSign in: {login_url}\nEmail: {email}\nPassword: {password}\n\nPlease change the password after your first sign-in. Just reply to this email if you need anything.\n\nThe {brand} team",
    ];
}

function welcome_cfg(): array
{
    $c = json_decode((string) setting_get('welcome_cfg', ''), true);
    return array_merge(welcome_defaults(), is_array($c) ? $c : []);
}

function welcome_save(array $p): void
{
    $d = welcome_defaults();
    $line = (string) ($p['line'] ?? '');
    setting_set('welcome_cfg', json_encode([
        'client_id'  => max(0, (int) ($p['client_id'] ?? 0)),
        'line'       => wa_line_valid($line) ? $line : '',
        'template'   => mb_substr(trim((string) ($p['template'] ?? '')), 0, 200),
        'wa_on'      => empty($p['wa_on']) ? 0 : 1,
        'email_on'   => empty($p['email_on']) ? 0 : 1,
        'wa_text'    => mb_substr(trim((string) ($p['wa_text'] ?? '')), 0, 2000) ?: $d['wa_text'],
        'subject'    => mb_substr(trim((string) ($p['subject'] ?? '')), 0, 200) ?: $d['subject'],
        'email_text' => mb_substr(trim((string) ($p['email_text'] ?? '')), 0, 5000) ?: $d['email_text'],
    ], JSON_UNESCAPED_UNICODE));
}

/** The sending account, or null. */
function welcome_sender(?array $cfg = null): ?array
{
    $cfg ??= welcome_cfg();
    return (int) $cfg['client_id'] ? db_row("SELECT * FROM clients WHERE id=?", [(int) $cfg['client_id']]) : null;
}

/** The sending account's line as a client row ready to send, or null. */
function welcome_line_client(?array $cfg = null): ?array
{
    $cfg ??= welcome_cfg();
    $s = welcome_sender($cfg);
    if (!$s) return null;
    return wa_line_client($s, $cfg['line'] !== '' ? $cfg['line'] : wa_line_default($s));
}

/** Approved templates the API line can send: "name|language" => label. */
function welcome_templates(array $sender): array
{
    $out = [];
    foreach (db_all("SELECT wa_name, language, variable_count FROM templates WHERE client_id=? AND status='APPROVED' ORDER BY wa_name", [(int) $sender['id']]) as $t) {
        $out[$t['wa_name'] . '|' . $t['language']] = $t['wa_name'] . ' (' . $t['language'] . ', ' . (int) $t['variable_count'] . ' variable' . ((int) $t['variable_count'] === 1 ? '' : 's') . ')';
    }
    return $out;
}

/** What each channel can do now: ['wa' => '' | why not, 'email' => '' | why not]. */
function welcome_status(?array $cfg = null): array
{
    $cfg ??= welcome_cfg();
    $s = welcome_sender($cfg);
    $wa = $em = '';
    if (!$s) $wa = $em = 'Choose the account that sends welcome messages in Settings → Welcome messages.';
    else {
        $lc = welcome_line_client($cfg);
        if (!$cfg['wa_on']) $wa = 'Switched off in Settings → Welcome messages.';
        elseif (!$lc) $wa = 'The chosen WhatsApp number is not available on ' . $s['name'] . '.';
        elseif (!channel_is_personal($lc) && $cfg['template'] === '') $wa = 'A Business API number needs an approved template — choose one in Settings → Welcome messages.';
        if (!$cfg['email_on']) $em = 'Switched off in Settings → Welcome messages.';
        elseif (!email_configured($s)) $em = $s['name'] . ' has no mail server yet (its Settings → Email).';
    }
    return ['wa' => $wa, 'email' => $em];
}

function welcome_fill(string $t, array $v): string
{
    return strtr($t, ['{name}' => $v['name'], '{email}' => $v['email'], '{password}' => $v['password'], '{login_url}' => $v['login_url'], '{brand}' => $v['brand']]);
}

/**
 * Send the welcome. $v: name, email (login), password, phone, to_email (contact email).
 * Returns ['wa' => ['ok'=>bool,'msg'=>string] | null, 'email' => … | null] (null = not asked).
 */
function welcome_send(array $v, bool $wa, bool $mail): array
{
    $cfg = welcome_cfg(); $st = welcome_status($cfg);
    $v += ['brand' => brand_name(), 'login_url' => rtrim(function_exists('seo_site_url') ? seo_site_url() : app_base_url(), '/') . '/login.php'];
    $out = ['wa' => null, 'email' => null];

    if ($wa) {
        $to = normalize_phone((string) ($v['phone'] ?? ''), preg_replace('~\D~', '', (string) ($v['country'] ?? '')) ?: '20');
        if ($st['wa'] !== '') $out['wa'] = ['ok' => false, 'msg' => $st['wa']];
        elseif ($to === '') $out['wa'] = ['ok' => false, 'msg' => 'No usable mobile number on the request.'];
        else {
            $lc = welcome_line_client($cfg);
            try {
                if (channel_is_personal($lc)) {
                    $r = channel_send_text($lc, $to, welcome_fill($cfg['wa_text'], $v));
                } else {
                    [$name, $lang] = array_pad(explode('|', $cfg['template'], 2), 2, 'en');
                    $n = (int) db_val("SELECT variable_count FROM templates WHERE client_id=? AND wa_name=? AND language=? LIMIT 1", [(int) $cfg['client_id'], $name, $lang]);
                    $vals = array_slice([$v['name'], $v['email'], $v['password'], $v['login_url']], 0, $n);
                    $comp = $vals ? [['type' => 'body', 'parameters' => array_map(fn($x) => ['type' => 'text', 'text' => (string) $x], $vals)]] : [];
                    $r = wa_send_template($lc, $to, $name, $lang, $comp);
                }
                $out['wa'] = !empty($r['ok']) ? ['ok' => true, 'msg' => 'Sent on WhatsApp to +' . $to . '.']
                    : ['ok' => false, 'msg' => 'WhatsApp refused: ' . (string) ($r['error_title'] ?? $r['error'] ?? 'unknown error') . (!empty($r['error_code']) ? ' [' . $r['error_code'] . ']' : '')];
            } catch (Throwable $e) {
                $out['wa'] = ['ok' => false, 'msg' => 'WhatsApp: ' . $e->getMessage()];
            }
        }
    }

    if ($mail) {
        $to = strtolower(trim((string) ($v['to_email'] ?? $v['email'])));
        if ($st['email'] !== '') $out['email'] = ['ok' => false, 'msg' => $st['email']];
        elseif (!email_valid($to)) $out['email'] = ['ok' => false, 'msg' => 'No valid email address on the request.'];
        else {
            $body = welcome_fill($cfg['email_text'], $v);
            $html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1f2937;max-width:560px">'
                  . nl2br(preg_replace('~(https?://[^\s<]+)~', '<a href="$1" style="color:#7c3aed">$1</a>', htmlspecialchars($body, ENT_QUOTES, 'UTF-8')), false)
                  . '</div>';
            try {
                $r = email_send_one(welcome_sender($cfg), $to, welcome_fill($cfg['subject'], $v), $html);
                $out['email'] = !empty($r['ok']) ? ['ok' => true, 'msg' => 'Emailed to ' . $to . '.'] : ['ok' => false, 'msg' => 'Email not sent: ' . (string) ($r['error'] ?? 'unknown error')];
            } catch (Throwable $e) {
                $out['email'] = ['ok' => false, 'msg' => 'Email: ' . $e->getMessage()];
            }
        }
    }
    return $out;
}
