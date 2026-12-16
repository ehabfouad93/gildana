<?php
declare(strict_types=1);

/**
 * Email campaigns.
 *
 * Each account sends through its own SMTP server (Google Workspace, Outlook / Microsoft 365, Zoho,
 * cPanel mail…), so mail comes from the client's own domain and reputation. The message is designed
 * in the email editor (blocks, a simple layout, or pasted HTML), fixed into the campaign when it is
 * created, then personalised per person: {{name}} etc., a hidden preheader, tracked links, an open
 * pixel and an unsubscribe link (also as the List-Unsubscribe header Gmail and Yahoo require).
 *
 * Statuses reuse campaign_messages: queued → delivered (the server accepted it) → read (opened);
 * failed with error_code 'bounce' when the server refused the address — that address is not
 * mailed again. Credits: one per email by default (the platform admin can change it).
 */

require_once __DIR__ . '/campaign.php';
require_once __DIR__ . '/contacts.php';
require_once __DIR__ . '/credits.php';

const EMAIL_PORTS = [25, 465, 587, 2525];

function email_ready(): bool
{
    static $ok = null;
    if ($ok === null) { try { $ok = db_has_column('clients', 'smtp_host') && (bool) db_val("SHOW TABLES LIKE 'email_templates'"); } catch (Throwable $e) { $ok = false; } }
    return $ok;
}

function email_valid(string $e): bool
{
    return (bool) filter_var(trim($e), FILTER_VALIDATE_EMAIL);
}

/* ───────────────────────── SMTP settings ───────────────────────── */

/** The account's SMTP settings, password decrypted. */
function email_cfg(array $client): array
{
    return [
        'host' => trim((string) ($client['smtp_host'] ?? '')), 'port' => (int) ($client['smtp_port'] ?? 0) ?: 587,
        'secure' => in_array($client['smtp_secure'] ?? '', ['tls', 'ssl', 'none'], true) ? (string) $client['smtp_secure'] : 'tls',
        'user' => trim((string) ($client['smtp_user'] ?? '')),
        'pass' => !empty($client['smtp_pass_enc']) ? decrypt_secret((string) $client['smtp_pass_enc']) : '',
        'from' => trim((string) ($client['email_from'] ?? '')), 'from_name' => trim((string) ($client['email_from_name'] ?? '')),
        'reply_to' => trim((string) ($client['email_reply_to'] ?? '')),
        'cap' => (int) ($client['email_daily_cap'] ?? 0), 'address' => trim((string) ($client['email_address'] ?? '')),
    ];
}

function email_configured(array $client): bool
{
    $c = email_cfg($client);
    return $c['host'] !== '' && email_valid($c['from']);
}

/** Known providers, so a client only picks one and types their address and password. */
function email_presets(): array
{
    return [
        'gmail'   => ['Gmail / Google Workspace', 'smtp.gmail.com', 587, 'tls', 'Use an App Password (Google Account → Security → 2-Step Verification → App passwords). About 500 emails a day on Gmail, 2,000 on Workspace.'],
        'outlook' => ['Outlook / Microsoft 365', 'smtp.office365.com', 587, 'tls', 'SMTP AUTH must be allowed for the mailbox (Microsoft 365 admin → Users → Mail → Manage email apps). About 10,000 a day.'],
        'zoho'    => ['Zoho Mail', 'smtp.zoho.com', 465, 'ssl', 'Use smtppro.zoho.com for paid accounts. An app-specific password if two-factor is on.'],
        'brevo'   => ['Brevo (Sendinblue)', 'smtp-relay.brevo.com', 587, 'tls', 'Your Brevo login email and an SMTP key (Brevo → SMTP & API). 300 a day free.'],
        'ses'     => ['Amazon SES', 'email-smtp.eu-west-1.amazonaws.com', 587, 'tls', 'SES SMTP credentials (not your AWS keys). Change the region in the address if needed.'],
        'custom'  => ['Other / cPanel', '', 587, 'tls', 'From your host: mail.yourdomain.com, port 465 (SSL) or 587 (STARTTLS).'],
    ];
}

/** Save the SMTP form. Returns '' or the reason it was refused. */
function email_save_cfg(int $clientId, array $p): string
{
    $host = strtolower(trim((string) ($p['smtp_host'] ?? '')));
    $port = (int) ($p['smtp_port'] ?? 587);
    $sec  = in_array($p['smtp_secure'] ?? '', ['tls', 'ssl', 'none'], true) ? (string) $p['smtp_secure'] : 'tls';
    $from = trim((string) ($p['email_from'] ?? ''));
    if ($host !== '' && !preg_match('/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/', $host)) return 'The server name does not look right — e.g. smtp.gmail.com.';
    if (!in_array($port, EMAIL_PORTS, true)) return 'Use port 587, 465, 2525 or 25.';
    if ($from !== '' && !email_valid($from)) return '"' . $from . '" is not an email address.';
    $reply = trim((string) ($p['email_reply_to'] ?? ''));
    if ($reply !== '' && !email_valid($reply)) return 'The reply-to address is not an email address.';
    $set = ['smtp_host' => $host ?: null, 'smtp_port' => $port, 'smtp_secure' => $sec, 'smtp_user' => trim((string) ($p['smtp_user'] ?? '')) ?: null,
            'email_from' => $from ?: null, 'email_from_name' => mb_substr(trim((string) ($p['email_from_name'] ?? '')), 0, 120) ?: null,
            'email_reply_to' => $reply ?: null, 'email_daily_cap' => (int) ($p['email_daily_cap'] ?? 0) ?: null,
            'email_address' => mb_substr(trim((string) ($p['email_address'] ?? '')), 0, 500) ?: null];
    $pass = (string) ($p['smtp_pass'] ?? '');
    if ($pass !== '') $set['smtp_pass_enc'] = encrypt_secret($pass);           // blank = keep the saved one
    $cols = implode(', ', array_map(fn($k) => "$k=?", array_keys($set)));
    db_run("UPDATE clients SET $cols WHERE id=?", array_merge(array_values($set), [$clientId]));
    return '';
}

/* ───────────────────────── SMTP client ───────────────────────── */

/**
 * A small SMTP client: one connection reused for a batch, STARTTLS or SSL, AUTH PLAIN/LOGIN.
 * The server is refused when it resolves to a private address (it is a client-typed host).
 */
final class EmailSmtp
{
    private $s = null;
    public string $error = '';
    private array $ext = [];

    public function __construct(private array $cfg) {}

    private function read(): array
    {
        $lines = [];
        while (($l = fgets($this->s, 2048)) !== false) {
            $lines[] = rtrim($l, "\r\n");
            if (strlen($l) < 4 || $l[3] !== '-') break;
        }
        $last = end($lines) ?: '';
        return [(int) substr($last, 0, 3), implode("\n", $lines)];
    }

    private function cmd(string $c, array $ok): array
    {
        fwrite($this->s, $c . "\r\n");
        [$code, $text] = $this->read();
        if (!in_array($code, $ok, true)) $this->error = trim(preg_replace('/^\d{3}[ -]/m', '', $text)) ?: ('Server said ' . $code);
        return [$code, $text, in_array($code, $ok, true)];
    }

    public function connect(): bool
    {
        $host = $this->cfg['host']; $port = (int) $this->cfg['port'];
        if ($host === '') { $this->error = 'No SMTP server is set.'; return false; }
        if (!in_array($port, EMAIL_PORTS, true)) { $this->error = 'Port ' . $port . ' is not allowed.'; return false; }
        $ips = filter_var($host, FILTER_VALIDATE_IP) ? [$host] : (gethostbynamel($host) ?: []);
        if (!$ips) { $this->error = 'The server "' . $host . '" could not be found.'; return false; }
        if (!config('smtp_allow_private', false)) foreach ($ips as $ip) {
            if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) { $this->error = 'That server is on a private network.'; return false; }
        }
        $ctx = stream_context_create(['ssl' => ['peer_name' => $host, 'SNI_enabled' => true, 'verify_peer' => !config('smtp_insecure_tls', false), 'verify_peer_name' => !config('smtp_insecure_tls', false)]]);
        $scheme = $this->cfg['secure'] === 'ssl' ? 'ssl://' : 'tcp://';
        $this->s = @stream_socket_client($scheme . $ips[0] . ':' . $port, $en, $es, 15, STREAM_CLIENT_CONNECT, $ctx);
        if (!$this->s) { $this->error = 'Could not connect to ' . $host . ':' . $port . ($es ? ' — ' . $es : '') . '.'; return false; }
        stream_set_timeout($this->s, 30);
        [$code] = $this->read();
        if ($code !== 220) { $this->error = 'The server did not greet us (' . $code . ').'; return false; }
        if (!$this->ehlo()) return false;
        if ($this->cfg['secure'] === 'tls') {
            if (!isset($this->ext['STARTTLS'])) { $this->error = 'The server does not offer STARTTLS on this port — try port 465 with SSL.'; return false; }
            if (!$this->cmd('STARTTLS', [220])[2]) return false;
            if (!@stream_socket_enable_crypto($this->s, true, STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT)) { $this->error = 'The secure connection (TLS) failed.'; return false; }
            if (!$this->ehlo()) return false;
        }
        if ($this->cfg['user'] !== '') {
            $auth = strtoupper($this->ext['AUTH'] ?? '');
            if (str_contains($auth, 'PLAIN')) {
                if (!$this->cmd('AUTH PLAIN ' . base64_encode("\0" . $this->cfg['user'] . "\0" . $this->cfg['pass']), [235])[2]) { $this->error = 'Sign-in refused: ' . $this->error; return false; }
            } else {
                if (!$this->cmd('AUTH LOGIN', [334])[2]) return false;
                if (!$this->cmd(base64_encode($this->cfg['user']), [334])[2]) { $this->error = 'Sign-in refused: ' . $this->error; return false; }
                if (!$this->cmd(base64_encode($this->cfg['pass']), [235])[2]) { $this->error = 'Sign-in refused: ' . $this->error; return false; }
            }
        }
        return true;
    }

    private function ehlo(): bool
    {
        $name = parse_url(app_base_url(), PHP_URL_HOST) ?: 'localhost';
        [$code, $text, $ok] = $this->cmd('EHLO ' . $name, [250]);
        if (!$ok) return false;
        $this->ext = [];
        foreach (array_slice(explode("\n", $text), 1) as $l) {
            $l = substr($l, 4);
            $k = strtoupper(strtok($l, ' ') ?: '');
            $this->ext[$k] = trim(substr($l, strlen($k)));
        }
        return true;
    }

    /**
     * Send one message. Returns ['ok', 'code', 'error', 'permanent'] — permanent when the server
     * refused the address itself (a 5xx at RCPT), which is a bounce.
     */
    public function send(string $from, string $to, string $data): array
    {
        $this->error = '';
        if (!$this->cmd('MAIL FROM:<' . $from . '>', [250])[2]) return ['ok' => false, 'code' => 'mail_from', 'error' => $this->error, 'permanent' => false];
        [$code, , $ok] = $this->cmd('RCPT TO:<' . $to . '>', [250, 251]);
        if (!$ok) { $e = $this->error; $this->cmd('RSET', [250]); return ['ok' => false, 'code' => $code >= 500 ? 'bounce' : 'deferred', 'error' => $e, 'permanent' => $code >= 500]; }
        if (!$this->cmd('DATA', [354])[2]) { $e = $this->error; $this->cmd('RSET', [250]); return ['ok' => false, 'code' => 'data', 'error' => $e, 'permanent' => false]; }
        $data = str_replace(["\r\n", "\r"], "\n", $data);
        $data = preg_replace('/^\./m', '..', $data);                       // dot-stuffing
        fwrite($this->s, str_replace("\n", "\r\n", $data) . "\r\n.\r\n");
        [$code, $text] = $this->read();
        if ($code !== 250) return ['ok' => false, 'code' => $code >= 500 ? 'rejected' : 'deferred', 'error' => trim(preg_replace('/^\d{3}[ -]/m', '', $text)), 'permanent' => false];
        return ['ok' => true, 'code' => '', 'error' => '', 'permanent' => false];
    }

    public function quit(): void
    {
        if ($this->s) { @fwrite($this->s, "QUIT\r\n"); @fclose($this->s); $this->s = null; }
    }
}

/** Connect and sign in only — the settings page's "Test connection". */
function email_test_connection(array $client): string
{
    $smtp = new EmailSmtp(email_cfg($client));
    $ok = $smtp->connect();
    $smtp->quit();
    return $ok ? '' : $smtp->error;
}

/* ───────────────────────── building a message ───────────────────────── */

function email_header_word(string $s): string
{
    return preg_match('/[^\x20-\x7e]/', $s) ? '=?UTF-8?B?' . base64_encode($s) . '?=' : $s;
}

function email_addr(string $email, string $name = ''): string
{
    if ($name === '') return '<' . $email . '>';
    return (preg_match('/[^\x20-\x7e]/', $name) ? email_header_word($name) : '"' . str_replace(['"', '\\'], '', $name) . '"') . ' <' . $email . '>';
}

/** HTML → readable plain text, for the text part (spam filters penalise HTML-only mail). */
function email_html_to_text(string $html): string
{
    $t = preg_replace('~<(script|style|head)[^>]*>.*?</\1>~is', '', $html);
    $t = preg_replace('~<a\s[^>]*href=["\']([^"\']+)["\'][^>]*>(.*?)</a>~is', '$2 ($1)', (string) $t);
    $t = preg_replace('~<(br|/p|/div|/h\d|/tr|/li)[^>]*>~i', "\n", (string) $t);
    $t = html_entity_decode(strip_tags((string) $t), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    $t = preg_replace("/[ \t]+/", ' ', $t);
    return trim(preg_replace("/\n\s*\n+/", "\n\n", (string) $t));
}

/** The whole RFC 5322 message: headers, a text part and an HTML part. */
function email_mime(array $cfg, string $to, string $subject, string $html, array $extraHeaders = []): string
{
    $b = 'b' . bin2hex(random_bytes(12));
    $domain = substr(strrchr($cfg['from'], '@') ?: '@localhost', 1);
    $h = [
        'From' => email_addr($cfg['from'], $cfg['from_name']),
        'To' => '<' . $to . '>',
        'Subject' => email_header_word($subject),
        'Date' => date('r'),
        'Message-ID' => '<' . bin2hex(random_bytes(12)) . '@' . $domain . '>',
        'MIME-Version' => '1.0',
        'Content-Type' => 'multipart/alternative; boundary="' . $b . '"',
    ];
    if ($cfg['reply_to'] !== '') $h['Reply-To'] = '<' . $cfg['reply_to'] . '>';
    $h += $extraHeaders;
    $head = '';
    foreach ($h as $k => $v) $head .= $k . ': ' . $v . "\n";
    $part = fn(string $type, string $body) => '--' . $b . "\nContent-Type: $type; charset=UTF-8\nContent-Transfer-Encoding: base64\n\n" . rtrim(chunk_split(base64_encode($body), 76, "\n")) . "\n";
    return $head . "\n" . $part('text/plain', email_html_to_text($html)) . $part('text/html', $html) . '--' . $b . "--\n";
}

/* ───────────────────────── tracking ───────────────────────── */

/**
 * The site address the links point at. The worker runs from cron, where there is no web request
 * to read it from, so each campaign keeps the address it was created on (variable_map.base).
 */
function email_base(?string $set = null): string
{
    static $base = null;
    if ($set !== null) $base = rtrim($set, '/');
    if ($base) return $base;
    $cfg = rtrim((string) config('base_url', ''), '/');
    return $cfg !== '' ? $cfg : rtrim(app_base_url(), '/');
}

function email_sig(string $token, string $url): string
{
    return substr(hash_hmac('sha256', $token . '|' . $url, crypto_key() . 'email-track'), 0, 20);
}

function email_track_url(string $token, string $url): string
{
    return email_base() . '/email_t.php?' . http_build_query(['t' => $token, 'u' => rtrim(strtr(base64_encode($url), '+/', '-_'), '='), 's' => email_sig($token, $url)]);
}

function email_unsub_url(string $token): string
{
    return email_base() . '/email_u.php?t=' . rawurlencode($token);
}

/**
 * One person's copy: their {{fields}}, the preheader, tracked links, the unsubscribe footer and the
 * open pixel. $token is '' for a test send (no tracking, unsubscribe shown but inert).
 */
function email_personalise(string $html, array $contact, string $token, array $cfg, string $preheader = ''): string
{
    // The design's <style> rules written onto its elements, for Outlook and the other mail apps that
    // ignore <style> (includes/email_inline.php). Once per design, not once per person.
    static $inlined = [];
    require_once __DIR__ . '/email_inline.php';
    $hk = md5($html);
    if (!isset($inlined[$hk])) { if (count($inlined) > 20) $inlined = []; $inlined[$hk] = email_inline_css($html); }
    $html = $inlined[$hk];
    $first = trim(explode(' ', trim((string) ($contact['name'] ?? '')))[0] ?? '');
    $extra = ['first_name' => $first, 'email' => (string) ($contact['email'] ?? ''), 'unsubscribe_url' => $token !== '' ? email_unsub_url($token) : '#'];
    $html = preg_replace_callback('/\{\{\s*(unsubscribe_url|first_name|email)\s*\}\}/i', fn($m) => htmlspecialchars($extra[strtolower($m[1])], ENT_QUOTES, 'UTF-8'), $html);
    // The rest ({{name}}, {{phone}}, custom fields) the same way WhatsApp campaigns fill them, escaped for HTML.
    $html = preg_replace_callback('/\{\{\s*([a-z0-9_]+)\s*\}\}/i', fn($m) => htmlspecialchars(campaign_render_text('{{' . $m[1] . '}}', $contact), ENT_QUOTES, 'UTF-8'), (string) $html);
    // Every email carries a working unsubscribe link and the sender's postal address.
    if (!str_contains($html, $extra['unsubscribe_url']) || $token === '') {
        $foot = '<div style="font:12px/1.5 Arial,sans-serif;color:#8a8f98;text-align:center;padding:18px 12px">'
              . ($cfg['address'] !== '' ? nl2br(htmlspecialchars($cfg['address'], ENT_QUOTES, 'UTF-8')) . '<br>' : '')
              . '<a href="' . htmlspecialchars($extra['unsubscribe_url'], ENT_QUOTES, 'UTF-8') . '" style="color:#8a8f98">Unsubscribe</a></div>';
        $html = stripos($html, '</body>') !== false ? preg_replace('~</body>~i', $foot . '</body>', $html, 1) : $html . $foot;
    }
    if ($preheader !== '') {
        $pre = '<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">' . htmlspecialchars($preheader, ENT_QUOTES, 'UTF-8') . str_repeat('&#8204;&nbsp;', 40) . '</div>';
        $html = preg_match('~<body[^>]*>~i', $html) ? preg_replace('~(<body[^>]*>)~i', '$1' . $pre, $html, 1) : $pre . $html;
    }
    if ($token === '') return $html;
    // Links: through the click counter (never the unsubscribe link itself).
    $unsub = $extra['unsubscribe_url'];
    $html = preg_replace_callback('~(<a\b[^>]*\bhref=)(["\'])(https?://[^"\']+)\2~i', function ($m) use ($token, $unsub) {
        $url = html_entity_decode($m[3], ENT_QUOTES, 'UTF-8');
        if ($url === $unsub) return $m[0];
        return $m[1] . $m[2] . htmlspecialchars(email_track_url($token, $url), ENT_QUOTES, 'UTF-8') . $m[2];
    }, $html);
    $pixel = '<img src="' . htmlspecialchars(email_base() . '/email_t.php?o=1&t=' . rawurlencode($token), ENT_QUOTES, 'UTF-8') . '" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">';
    return stripos($html, '</body>') !== false ? preg_replace('~</body>~i', $pixel . '</body>', $html, 1) : $html . $pixel;
}

/** Send one email right now (a test, or the worker's send). */
function email_send_one(array $client, string $to, string $subject, string $html, array $headers = [], ?EmailSmtp $smtp = null): array
{
    $cfg = email_cfg($client);
    if (!email_configured($client)) return ['ok' => false, 'code' => 'no_smtp', 'error' => 'Set up the email server in Settings → Email first.', 'permanent' => false];
    if (!email_valid($to)) return ['ok' => false, 'code' => 'bad_address', 'error' => 'Not a valid email address.', 'permanent' => true];
    $own = $smtp === null;
    if ($own) { $smtp = new EmailSmtp($cfg); if (!$smtp->connect()) return ['ok' => false, 'code' => 'connect', 'error' => $smtp->error, 'permanent' => false]; }
    $r = $smtp->send($cfg['from'], $to, email_mime($cfg, $to, $subject, $html, $headers));
    if ($own) $smtp->quit();
    return $r;
}

/* ───────────────────────── audience & campaign ───────────────────────── */

/** People on these lists with a usable email: opted in, never bounced or unsubscribed. Each once. */
function email_audience(int $clientId, array $listIds, bool $countOnly = false)
{
    $listIds = array_values(array_filter(array_map('intval', $listIds)));
    if (!$listIds) return $countOnly ? 0 : [];
    $in = implode(',', $listIds);
    $where = "c.client_id=? AND c.opt_in_status<>'out' AND c.email IS NOT NULL AND c.email LIKE '%_@_%._%' AND c.email_status IS NULL
              AND EXISTS (SELECT 1 FROM contact_list_members m JOIN contact_lists l ON l.id=m.list_id WHERE m.contact_id=c.id AND m.list_id IN ($in) AND l.client_id=c.client_id)";
    if ($countOnly) return (int) db_val("SELECT COUNT(*) FROM contacts c WHERE $where", [$clientId]);
    return array_values(array_filter(db_all("SELECT c.* FROM contacts c WHERE $where ORDER BY c.id", [$clientId]), fn($c) => email_valid((string) $c['email'])));
}

/** Credits for $n emails: one each by default; the admin can set several emails per credit. */
function email_charge(int $clientId, int $campaignId, int $n = 1): bool
{
    $per = max(1, (int) (db_val("SELECT v FROM app_settings WHERE k='email_per_credit'") ?: 1));
    if ($per === 1) return credits_adjust($clientId, -$n, 'email', $campaignId) !== null;
    $key = 'email_carry_' . $clientId;
    $carry = (int) (db_val("SELECT v FROM app_settings WHERE k=?", [$key]) ?: 0) + $n;
    $due = intdiv($carry, $per);
    if ($due > 0 && credits_adjust($clientId, -$due, 'email', $campaignId) === null) return false;
    db_run("INSERT INTO app_settings (k,v,updated_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_at=NOW()", [$key, (string) ($carry % $per)]);
    return true;
}

/** Create an email campaign: the finished HTML is stored on it, one queued row per person. */
function email_campaign_create(array $client, array $d): array
{
    $cid = (int) $client['id'];
    $people = email_audience($cid, (array) $d['list_ids']);
    if (!$people) return ['ok' => false, 'error' => 'Nobody on those lists has an email address that can be mailed.'];
    $pdo = db(); $pdo->beginTransaction();
    try {
        $listIds = array_values(array_map('intval', (array) $d['list_ids']));
        $camp = db_insert("INSERT INTO campaigns (client_id,name,channel,list_id,variable_map,status,scheduled_at,total_count,created_at,started_at,
                                                  email_subject,email_preheader,email_html,email_template_id)
                           VALUES (?,?,'email',?,?,?,?,?,NOW(),?,?,?,?,?)",
                          [$cid, $d['name'], $listIds[0], json_encode(['base' => email_base()]), $d['scheduled_at'] ? 'scheduled' : 'sending', $d['scheduled_at'], count($people),
                           $d['scheduled_at'] ? null : date('Y-m-d H:i:s'), $d['subject'], $d['preheader'] ?: null, $d['html'], $d['template_id'] ?: null]);
        if (count($listIds) > 1 && db_has_column('campaigns', 'list_ids')) db_run("UPDATE campaigns SET list_ids=? WHERE id=?", [json_encode($listIds), $camp]);
        foreach (array_chunk($people, 500) as $chunk) {
            $vals = []; $p = [];
            foreach ($chunk as $c) { $vals[] = "(?,?,?,?,?,?, 'queued', NOW())"; array_push($p, $camp, $cid, (int) $c['id'], '', mb_strtolower(trim((string) $c['email'])), bin2hex(random_bytes(16))); }
            db_run("INSERT INTO campaign_messages (campaign_id,client_id,contact_id,phone_e164,recipient_ext,track_token,status,updated_at) VALUES " . implode(',', $vals), $p);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('email campaign: ' . $e->getMessage());
        return ['ok' => false, 'error' => 'Could not create the campaign.'];
    }
    if (!$d['scheduled_at'] && function_exists('trigger_worker')) trigger_worker();
    return ['ok' => true, 'id' => $camp, 'count' => count($people)];
}

/* ───────────────────────── the worker ───────────────────────── */

/**
 * Send queued email, a batch per run: one SMTP connection per account, its daily cap respected,
 * credits charged per email that the server accepted. Returns [sent, failed].
 */
function email_campaign_dispatch(string $workerId, int $cap = 200): array
{
    if (!email_ready()) return [0, 0];
    $sent = 0; $failed = 0;
    $camps = db_all("SELECT c.* FROM campaigns c JOIN clients cl ON cl.id=c.client_id
                      WHERE c.status='sending' AND c.channel='email' AND cl.status='active' ORDER BY c.id");
    $conns = [];
    foreach ($camps as $camp) {
        if ($sent + $failed >= $cap) break;
        $cid = (int) $camp['client_id'];
        $client = db_row("SELECT * FROM clients WHERE id=?", [$cid]);
        $cfg = email_cfg($client);
        $vm = json_decode((string) $camp['variable_map'], true) ?: [];
        if (!empty($vm['base'])) email_base((string) $vm['base']);
        $room = $cap - $sent - $failed;
        if ($cfg['cap'] > 0) {
            $today = (int) db_val("SELECT COUNT(*) FROM campaign_messages m JOIN campaigns k ON k.id=m.campaign_id
                                    WHERE k.client_id=? AND k.channel='email' AND m.sent_at >= CURDATE()", [$cid]);
            $room = min($room, $cfg['cap'] - $today);
            if ($room <= 0) continue;                                             // tomorrow
        }
        $ids = array_column(db_all("SELECT id FROM campaign_messages WHERE campaign_id=? AND status='queued' AND (next_attempt_at IS NULL OR next_attempt_at <= NOW()) ORDER BY id LIMIT " . (int) $room, [(int) $camp['id']]), 'id');
        if (!$ids) { if (!db_val("SELECT 1 FROM campaign_messages WHERE campaign_id=? AND status IN ('queued','sending') LIMIT 1", [(int) $camp['id']])) campaign_refresh_counts((int) $camp['id']); continue; }
        $in = implode(',', array_map('intval', $ids));
        db_run("UPDATE campaign_messages SET status='sending', claimed_at=NOW(), claimed_by=?, updated_at=NOW() WHERE id IN ($in) AND status='queued'", [$workerId]);
        $msgs = db_all("SELECT * FROM campaign_messages WHERE id IN ($in) AND claimed_by=? ORDER BY id", [$workerId]);

        if (!isset($conns[$cid])) {
            $s = new EmailSmtp($cfg);
            $conns[$cid] = email_configured($client) && $s->connect() ? $s : ($s->error ?: 'Set up the email server in Settings → Email.');
        }
        $smtp = $conns[$cid];
        foreach ($msgs as $m) {
            $mid = (int) $m['id'];
            $fail = function (string $code, string $title, bool $retry = false) use ($mid, $m, &$failed) {
                $att = (int) $m['attempt_count'] + 1;
                if ($retry && $att < 3) {
                    db_run("UPDATE campaign_messages SET status='queued', attempt_count=?, next_attempt_at=NOW() + INTERVAL ? MINUTE, error_code=?, error_title=?, claimed_by=NULL, updated_at=NOW() WHERE id=?",
                           [$att, 10 * $att, $code, mb_substr($title, 0, 255), $mid]);
                    return;
                }
                db_run("UPDATE campaign_messages SET status=?, attempt_count=?, error_code=?, error_title=?, claimed_by=NULL, updated_at=NOW() WHERE id=?",
                       [$retry ? 'dead' : 'failed', $att, $code, mb_substr($title, 0, 255), $mid]);
                $failed++;
            };
            if (is_string($smtp)) { $fail('connect', $smtp, true); continue; }
            $contact = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [(int) $m['contact_id'], $cid]);
            if (!$contact || ($contact['opt_in_status'] ?? '') === 'out' || in_array($contact['email_status'] ?? '', ['unsub', 'complained'], true)) { $fail('opted_out', 'They unsubscribed.'); continue; }
            if (($contact['email_status'] ?? '') === 'bounced') { $fail('bounce', 'This address bounced before.'); continue; }
            $token = (string) ($m['track_token'] ?: bin2hex(random_bytes(16)));
            if (!$m['track_token']) db_run("UPDATE campaign_messages SET track_token=? WHERE id=?", [$token, $mid]);
            $html = email_personalise((string) $camp['email_html'], $contact, $token, $cfg, (string) ($camp['email_preheader'] ?? ''));
            $subject = campaign_render_text((string) $camp['email_subject'], $contact);
            $headers = ['List-Unsubscribe' => '<' . email_unsub_url($token) . '>', 'List-Unsubscribe-Post' => 'List-Unsubscribe=One-Click',
                        'X-Revenect-Campaign' => (string) $camp['id']];
            $r = $smtp->send($cfg['from'], (string) $m['recipient_ext'], email_mime($cfg, (string) $m['recipient_ext'], $subject, $html, $headers));
            if (!$r['ok']) {
                if ($r['permanent']) {
                    db_run("UPDATE contacts SET email_status='bounced', email_status_at=NOW() WHERE id=?", [(int) $contact['id']]);
                    $fail('bounce', 'The server refused this address: ' . $r['error']);
                } else {
                    $fail($r['code'], $r['error'], true);
                    if ($r['code'] === 'mail_from' || $r['code'] === 'data') { $smtp->quit(); unset($conns[$cid]); break; }   // reconnect next run
                }
                continue;
            }
            if (!email_charge($cid, (int) $camp['id'])) { $fail('no_credits', 'No credits left.'); continue; }
            db_run("UPDATE campaign_messages SET status='delivered', sent_at=NOW(), delivered_at=NOW(), error_code=NULL, error_title=NULL, claimed_by=NULL, updated_at=NOW() WHERE id=?", [$mid]);
            $sent++;
        }
        campaign_refresh_counts((int) $camp['id']);
    }
    foreach ($conns as $s) if ($s instanceof EmailSmtp) $s->quit();
    return [$sent, $failed];
}

/* ───────────────────────── templates ───────────────────────── */

function email_templates(int $clientId): array
{
    return db_all("SELECT * FROM email_templates WHERE client_id=? ORDER BY updated_at DESC", [$clientId]);
}

/** A template's finished HTML (blocks rendered, or the pasted HTML). */
function email_template_html(array $t): string
{
    if (($t['mode'] ?? 'blocks') === 'html') return (string) $t['html'];
    require_once __DIR__ . '/email_blocks.php';
    return email_blocks_render(json_decode((string) $t['blocks'], true) ?: []);
}
