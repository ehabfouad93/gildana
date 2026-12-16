<?php
declare(strict_types=1);

/**
 * Reading contacts and leads from a spreadsheet — CSV or Excel — and writing them.
 *
 * One importer for Contacts and the CRM. The Contacts page had its own loop; the CRM needs the
 * same thing plus column mapping, stages and owners, and two importers would disagree about what
 * counts as a valid phone number within a release.
 *
 * .xlsx is read directly with ZipArchive + SimpleXML (an .xlsx file is a zip of XML), the same
 * approach helpers.php already uses for .docx. No library, nothing to install on the server.
 */

require_once __DIR__ . '/crm.php';

/** Fields a column can be mapped to, and the header words that suggest each. */
function import_fields(?int $clientId = null): array
{
    $f = [
        'code'     => ['label' => 'Lead code (#4DE2F2)', 'guess' => ['code', 'customer code', 'lead code', 'الكود']],
        'phone'    => ['label' => 'Phone',            'guess' => ['phone', 'mobile', 'number', 'whatsapp', 'msisdn', 'tel', 'رقم', 'موبايل', 'تليفون', 'هاتف']],
        'name'     => ['label' => 'Name',             'guess' => ['name', 'full name', 'full_name', 'fullname', 'contact', 'client', 'الاسم', 'اسم']],
        'email'    => ['label' => 'Email',            'guess' => ['email', 'e-mail', 'mail', 'البريد']],
        'value'    => ['label' => 'Deal value',       'guess' => ['value', 'budget', 'amount', 'price', 'deal', 'الميزانية', 'القيمة']],
        'stage'    => ['label' => 'Stage',            'guess' => ['stage', 'status', 'pipeline', 'المرحلة', 'الحالة']],
        'owner'    => ['label' => 'Owner (email or name)', 'guess' => ['owner', 'agent', 'sales', 'assigned', 'assignee', 'المسؤول', 'السيلز']],
        'followup' => ['label' => 'Next follow-up',   'guess' => ['follow up', 'followup', 'follow-up', 'next', 'موعد']],
        'note'     => ['label' => 'Note',             'guess' => ['note', 'notes', 'comment', 'comments', 'ملاحظات']],
        'project'  => ['label' => 'Project',          'guess' => ['project', 'compound', 'development', 'المشروع', 'مشروع', 'الكمبوند']],
        'unit_type'=> ['label' => 'Unit type',        'guess' => ['unit type', 'unit_type', 'property type', 'نوع الوحدة', 'الوحدة']],
        'substatus'=> ['label' => 'Sub-status',       'guess' => ['sub status', 'substatus', 'sub-status', 'الحالة الفرعية']],
        'campaign' => ['label' => 'Campaign',         'guess' => ['campaign_name', 'campaign name', 'campaign', 'الحملة', 'حملة']],
        'adset'    => ['label' => 'Ad set',           'guess' => ['adset_name', 'ad set name', 'adset', 'ad set', 'ad_set', 'مجموعة الإعلانات', 'المجموعة الإعلانية']],
        'ad'       => ['label' => 'Ad',               'guess' => ['ad_name', 'ad name', 'الإعلان']],
        'platform' => ['label' => 'Platform (facebook / instagram…)', 'guess' => ['platform', 'المنصة']],
        'qualification' => ['label' => 'Qualified (yes/no)', 'guess' => ['qualified', 'qualification', 'مؤهل']],
        'tags'     => ['label' => 'Tags (comma separated)', 'guess' => ['tags', 'tag', 'labels', 'الوسوم', 'التاجات', 'تاج']],
        'list'     => ['label' => 'List (comma separated)', 'guess' => ['list', 'lists', 'audience', 'القائمة', 'القوائم', 'ليست']],
    ];
    // The account's own fields can be filled from a column too.
    if ($clientId && function_exists('crm_fields')) {
        foreach (crm_fields($clientId) as $cf) $f['cf:' . $cf['fkey']] = ['label' => $cf['label'], 'guess' => [mb_strtolower((string) $cf['label'])]];
    }
    return $f;
}

/**
 * Read a spreadsheet into a header and rows.
 *
 * @return array{ok:bool, error?:string, header?:string[], rows?:array<int,string[]>}
 */
function import_read(string $path, string $filename): array
{
    $ext = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
    if ($ext === 'xls') {
        return ['ok' => false, 'error' => 'That is an old-style .xls file. In Excel choose File → Save As → '
                                         . '"Excel Workbook (.xlsx)" or "CSV", then upload that.'];
    }
    $grid = $ext === 'xlsx' ? import_read_xlsx($path) : import_read_csv($path);
    if ($grid === null) return ['ok' => false, 'error' => 'That file could not be read. Upload a .csv or .xlsx file.'];

    $sheets = (int) ($grid['__sheets'] ?? 1);
    unset($grid['__sheets']);
    /* Drop fully blank rows — spreadsheets are full of them at the bottom — but remember which
       row of the file each one was, so "Row 57: …" in the summary is row 57 in Excel too. */
    $grid = array_filter($grid, fn($r) => implode('', array_map(fn($v) => trim((string) $v), $r)) !== '');
    if (count($grid) < 2) return ['ok' => false, 'error' => 'The file needs a header row and at least one row of data.'];

    $keys   = array_keys($grid);
    $header = array_map(fn($h) => trim((string) $h), $grid[array_shift($keys)]);
    $width  = count($header);
    $rows = []; $lines = [];
    foreach ($keys as $k) {
        $r = $grid[$k];
        $rows[]  = array_slice(array_pad($r, $width, ''), 0, max($width, count($r)));
        $lines[] = (int) $k + 1;
    }
    return ['ok' => true, 'header' => $header, 'rows' => $rows, 'lines' => $lines, 'sheets' => $sheets];
}

/** Bytes in whatever text encoding Excel or a phone app saved → UTF-8. */
function import_to_utf8(string $raw): string
{
    if (str_starts_with($raw, "\xFF\xFE")) return (string) mb_convert_encoding(substr($raw, 2), 'UTF-8', 'UTF-16LE');   // Excel "Unicode text"
    if (str_starts_with($raw, "\xFE\xFF")) return (string) mb_convert_encoding(substr($raw, 2), 'UTF-8', 'UTF-16BE');
    $raw = preg_replace('/^\xEF\xBB\xBF/', '', $raw);                       // Excel's UTF-8 BOM
    if (mb_check_encoding($raw, 'UTF-8')) return $raw;
    // Not UTF-8: an Arabic Windows CSV is almost always Windows-1256. Read as that rather than
    // letting the database refuse the first name with an Arabic letter in it.
    $conv = @iconv('WINDOWS-1256', 'UTF-8//IGNORE', $raw);
    return $conv !== false ? $conv : (string) mb_convert_encoding($raw, 'UTF-8', 'ISO-8859-1');
}

function import_read_csv(string $path): ?array
{
    $raw = @file_get_contents($path);
    if ($raw === false) return null;
    $raw = import_to_utf8($raw);
    // Old Mac line endings (\r only) would read as one enormous row.
    if (!str_contains($raw, "\n") && str_contains($raw, "\r")) $raw = str_replace("\r", "\n", $raw);
    // Excel in some locales saves "CSV" separated by semicolons, "Unicode text" by tabs, and
    // sometimes writes a "sep=;" line first; decide from the header line.
    $first = strtok($raw, "\n") ?: '';
    if (preg_match('/^sep=(.)\s*$/i', $first, $sm)) {
        $sep = $sm[1];
        $raw = substr($raw, strpos($raw, "\n") + 1);
    } else {
        $counts = [',' => substr_count($first, ','), ';' => substr_count($first, ';'), "\t" => substr_count($first, "\t")];
        arsort($counts);
        $sep = (string) array_key_first($counts);
        if ($counts[$sep] === 0) $sep = ',';
    }

    $fh = fopen('php://temp', 'r+');
    fwrite($fh, $raw); rewind($fh);
    $rows = [];
    while (($r = fgetcsv($fh, 0, $sep)) !== false) $rows[] = array_map(fn($v) => (string) $v, $r);
    fclose($fh);
    return $rows;
}

/** Column letters → zero-based index: A → 0, Z → 25, AA → 26. */
function import_col_index(string $ref): int
{
    $letters = preg_replace('/\d+/', '', strtoupper($ref));
    $n = 0;
    foreach (str_split($letters) as $ch) $n = $n * 26 + (ord($ch) - 64);
    return $n - 1;
}

/**
 * The first worksheet of an .xlsx as a grid of strings.
 *
 * Handles the three ways a cell stores text (shared string table, inline string, formula result)
 * and gaps — Excel omits empty cells entirely, so a row's cells must be placed by their reference
 * (B2, D2) rather than read in order, or every column after a blank one shifts left.
 */
function import_read_xlsx(string $path): ?array
{
    if (!class_exists('ZipArchive')) return null;
    $zip = new ZipArchive();
    if ($zip->open($path) !== true) return null;

    $shared = [];
    if (($xml = $zip->getFromName('xl/sharedStrings.xml')) !== false) {
        $sst = @simplexml_load_string($xml);
        if ($sst) {
            foreach ($sst->si as $si) {
                // Rich text splits one string into runs; the text is all of them joined.
                $t = isset($si->t) ? (string) $si->t : '';
                foreach ($si->r as $run) $t .= (string) $run->t;
                $shared[] = $t;
            }
        }
    }

    // The first sheet in workbook order — not necessarily sheet1.xml once sheets are reordered.
    $sheetPath = 'xl/worksheets/sheet1.xml';
    $wb   = @simplexml_load_string((string) $zip->getFromName('xl/workbook.xml'));
    $rels = @simplexml_load_string((string) $zip->getFromName('xl/_rels/workbook.xml.rels'));
    if ($wb && $rels && isset($wb->sheets->sheet[0])) {
        $rid = (string) $wb->sheets->sheet[0]->attributes('http://schemas.openxmlformats.org/officeDocument/2006/relationships')->id;
        foreach ($rels->Relationship as $rel) {
            if ((string) $rel['Id'] === $rid) {
                $target = ltrim((string) $rel['Target'], '/');
                $sheetPath = str_starts_with($target, 'xl/') ? $target : 'xl/' . $target;
            }
        }
    }
    $sheetXml = $zip->getFromName($sheetPath);
    $zip->close();
    if ($sheetXml === false) return null;
    $sheet = @simplexml_load_string($sheetXml);
    if (!$sheet || !isset($sheet->sheetData)) return null;

    $grid = ['__sheets' => $wb && isset($wb->sheets) ? max(1, count($wb->sheets->sheet)) : 1];
    $next = 0;
    foreach ($sheet->sheetData->row as $row) {
        // Keyed by the row's own number (r="57"), so line numbers survive skipped rows.
        $rowNo = (string) $row['r'] !== '' ? max($next, (int) $row['r'] - 1) : $next;
        $next  = $rowNo + 1;
        $cells = [];
        $pos = 0;
        foreach ($row->c as $c) {
            // r is optional in the format; a cell without it simply follows the previous one.
            $ref  = (string) $c['r'];
            $idx  = $ref !== '' ? import_col_index($ref) : $pos;
            $pos  = $idx + 1;
            $type = (string) $c['t'];
            if ($type === 's')              $v = $shared[(int) $c->v] ?? '';
            elseif ($type === 'inlineStr')  $v = (string) $c->is->t;
            elseif ($type === 'b')          $v = ((string) $c->v) === '1' ? 'TRUE' : 'FALSE';
            else {
                $v = (string) $c->v;
                /* A phone typed into a number cell is stored as a double, and some writers put
                   it in scientific notation (2.01001234567E11). The digits are all there, so
                   expand it — read naively it becomes a different, wrong number. */
                if (preg_match('/^-?\d+(\.\d+)?E[+-]?\d+$/i', $v)) $v = sprintf('%.0f', (float) $v);
                elseif (preg_match('/^\d+\.0+$/', $v))            $v = substr($v, 0, strpos($v, '.'));
            }
            $cells[$idx] = $v;
        }
        if (!$cells) { $grid[$rowNo] = []; continue; }
        $line = array_fill(0, max(array_keys($cells)) + 1, '');
        foreach ($cells as $i => $v) $line[$i] = $v;
        $grid[$rowNo] = $line;
    }
    return $grid;
}

/** Best guess of which column holds what, from the header words. field => column index. */
function import_guess_mapping(array $header, ?int $clientId = null): array
{
    $map = [];
    $hs = array_map(fn($h) => mb_strtolower(trim((string) $h)), $header);
    // Exact header names first, so "campaign_name" wins over "campaign_id" in a Meta export.
    foreach (import_fields($clientId) as $field => $f) {
        foreach ($f['guess'] as $g) {
            foreach ($hs as $i => $h) if ($h === $g && !in_array($i, $map, true)) { $map[$field] = $i; continue 3; }
        }
    }
    foreach (import_fields($clientId) as $field => $f) {
        if (isset($map[$field])) continue;
        foreach ($hs as $i => $h) {
            if ($h === '' || in_array($i, $map, true)) continue;
            // An id column ("campaign_id", "ad id") is never the name a person reads.
            if ($field !== 'phone' && preg_match('/(^|[ _])id$/', $h)) continue;
            foreach ($f['guess'] as $g) {
                if (str_contains($h, $g)) { $map[$field] = $i; continue 3; }
            }
        }
    }
    if (!isset($map['phone'])) $map['phone'] = 0;         // same fallback the old importer used
    return $map;
}

/** Campaign, ad set, ad and platform from a row, for crm_set_origin(). Meta's short platform codes (fb, ig) are understood. */
function import_origin(callable $col, array $r): array
{
    $pl = mb_strtolower(trim((string) $col($r, 'platform')));
    $platform = $pl === '' ? '' : (function_exists('crm_platform_from_meta') ? (crm_platform_from_meta($pl) ?? '') : '');
    if ($platform === '' && $pl !== '' && function_exists('crm_platforms')) {
        foreach (crm_platforms() as $k => $l) if ($pl === $k || $pl === mb_strtolower($l)) $platform = $k;
    }
    return array_filter(['campaign' => (string) $col($r, 'campaign'), 'adset' => (string) $col($r, 'adset'),
                         'ad_name' => (string) $col($r, 'ad'), 'platform' => $platform], 'strlen');
}

/** An Excel date serial (45560) or a written date, as a DATETIME — or null. */
function import_date(string $v): ?string
{
    $v = trim($v);
    if ($v === '') return null;
    if (preg_match('/^\d{4,5}(\.\d+)?$/', $v)) {                       // Excel serial day number
        return gmdate('Y-m-d H:i:s', (int) round(((float) $v - 25569) * 86400));
    }
    $t = strtotime(str_replace('/', '-', $v));
    return $t ? date('Y-m-d H:i:s', $t) : null;
}

/**
 * Write rows as contacts, and optionally into the CRM pipeline.
 *
 * @param array $map   field => column index (from the mapping screen or import_guess_mapping)
 * @param array $opts  country, crm (bool), owner ('auto'|'none'|user id), stage_id,
 *                     extras (bool: keep unmapped columns as contact details), source
 * @return array{total:int, added:int, updated:int, skipped:int, leads:int, problems:array<int,string>}
 */
function import_contacts(array $client, array $header, array $rows, array $map, array $opts = []): array
{
    $cid     = (int) $client['id'];
    $country = (string) ($opts['country'] ?? $client['default_country'] ?? '');
    $toCrm   = !empty($opts['crm']) && crm_enabled($client);
    $extras  = $opts['extras'] ?? true;
    $source  = (string) ($opts['source'] ?? 'import');
    $by      = crm_actor_id();

    /* A salesperson sees only their own leads, so whatever they import has to be theirs —
       otherwise their own upload would vanish from their screen the moment it finished. */
    $owner = $opts['owner'] ?? 'auto';
    if (function_exists('is_sales') && is_sales()) $owner = $by;

    $stages = crm_stage_map($cid);
    $stageByName = [];
    foreach ($stages as $sid => $s) $stageByName[mb_strtolower(trim((string) $s['name']))] = $sid;
    $projByName = [];
    foreach (crm_projects($cid) as $pj) $projByName[mb_strtolower(trim((string) $pj['name']))] = (int) $pj['id'];
    $users = [];
    foreach (crm_assignable_users($cid) as $u) {
        $users[mb_strtolower((string) $u['email'])] = (int) $u['id'];
        $users[mb_strtolower((string) $u['name'])]  = (int) $u['id'];
    }

    $mapped = array_flip(array_filter($map, fn($v) => $v !== null && $v !== ''));
    $sum = ['total' => 0, 'added' => 0, 'updated' => 0, 'skipped' => 0, 'leads' => 0, 'problems' => [], 'more_problems' => 0,
            'repeated' => 0, 'new_lists' => []];
    $listCache = [];
    $seen = [];                                                 // phone → first row it was on, in this file
    $lines = (array) ($opts['lines'] ?? []);
    @set_time_limit(max(300, (int) ceil(count($rows) / 40)));   // a big sheet must not stop half way
    $problem = function (int $line, string $why) use (&$sum) {
        if (count($sum['problems']) < 200) $sum['problems'][] = "Row {$line}: {$why}";
        else $sum['more_problems']++;
    };
    $col = fn(array $r, string $f) => isset($map[$f]) && $map[$f] !== '' ? trim((string) ($r[(int) $map[$f]] ?? '')) : '';
    /* No country chosen and none on the account: the country most of this file's numbers are
       from completes the ones written the local way (0100…, 05…). */
    $hint = $country === '' ? phone_guess_country(array_map(fn($r) => $col($r, 'phone'), $rows)) : '';
    $sum['country_guess'] = $hint;
    $update  = ($opts['mode'] ?? 'add') === 'update' && $toCrm;
    $byCode  = $update && ($opts['match'] ?? 'phone') === 'code';
    $importId = (int) ($opts['import_id'] ?? 0);

    foreach ($rows as $n => $r) {
        $line = (int) ($lines[$n] ?? $n + 2);                   // the row number in the file itself
        $sum['total']++;

        /* Update mode: change leads the account already has, found by phone or by code. Nothing
           new is created; only the columns that were mapped, and have a value, are changed. */
        if ($update) {
            if ($byCode) {
                $code = crm_code_from_search($col($r, 'code'));
                $existing = $code !== '' ? db_row("SELECT * FROM contacts WHERE client_id=? AND code=?", [$cid, $code]) : null;
                $key = $code !== '' ? '#' . $code : ($col($r, 'code') !== '' ? 'the code "' . $col($r, 'code') . '"' : 'no code');
            } else {
                $ph = normalize_phone($col($r, 'phone'), $country, $hint);
                $existing = $ph !== '' ? db_row("SELECT * FROM contacts WHERE client_id=? AND phone_e164=?", [$cid, $ph]) : null;
                $key = $col($r, 'phone') ?: 'no phone';
            }
            if (!$existing || $existing['stage_id'] === null) { $sum['skipped']++; $problem($line, "no lead with {$key} — updating only changes leads you already have."); continue; }
            if (!crm_can_see($existing)) { $sum['skipped']++; $problem($line, "{$key} is someone else's lead."); continue; }
            $id = (int) $existing['id'];
            $before = crm_field_snapshot($cid, $existing);
            $nm = $col($r, 'name'); $em = $col($r, 'email');
            if ($em !== '' && !filter_var($em, FILTER_VALIDATE_EMAIL)) { $problem($line, "\"{$em}\" is not an email address — left as it was."); $em = ''; }
            db_run("UPDATE contacts SET name=COALESCE(NULLIF(?,''), name), email=COALESCE(NULLIF(?,''), email) WHERE id=?", [$nm, $em, $id]);
            if (($sv = mb_strtolower($col($r, 'stage'))) !== '') {
                if (isset($stageByName[$sv])) crm_set_stage($client, $id, $stageByName[$sv], $by);
                else $problem($line, "no stage called \"{$col($r, 'stage')}\" — stage left as it was.");
            }
            if (!(function_exists('is_sales') && is_sales()) && ($ov = mb_strtolower($col($r, 'owner'))) !== '') {
                if (isset($users[$ov])) crm_assign($client, $id, $users[$ov], $by);
                else $problem($line, "no teammate called \"{$col($r, 'owner')}\" — owner left as it was.");
            }
            if (($pv = mb_strtolower($col($r, 'project'))) !== '') {
                if (isset($projByName[$pv])) db_run("UPDATE contacts SET project_id=? WHERE id=?", [$projByName[$pv], $id]);
                else $problem($line, "no project called \"{$col($r, 'project')}\".");
            }
            if (($uv = $col($r, 'unit_type')) !== '') db_run("UPDATE contacts SET unit_type=? WHERE id=?", [mb_substr($uv, 0, 80), $id]);
            if (($cv = $col($r, 'campaign')) !== '' && db_has_column('contacts', 'campaign')) db_run("UPDATE contacts SET campaign=? WHERE id=?", [mb_substr($cv, 0, 160), $id]);
            if (db_has_column('contacts', 'adset')) foreach (['adset' => 'adset', 'ad' => 'ad_name'] as $fk => $colName) {
                if (($av = $col($r, $fk)) !== '') db_run("UPDATE contacts SET $colName=? WHERE id=?", [mb_substr($av, 0, 160), $id]);
            }
            if (($sv2 = $col($r, 'substatus')) !== '' && !crm_set_substatus($client, $id, $sv2, $by)) $problem($line, "\"{$sv2}\" is not a sub-status of the lead's stage.");
            if (($qv = mb_strtolower($col($r, 'qualification'))) !== '') {
                $ql = in_array($qv, ['yes', 'y', '1', 'true', 'qualified', 'نعم', 'مؤهل'], true) ? 'qualified'
                    : (in_array($qv, ['no', 'n', '0', 'false', 'not qualified', 'not_qualified', 'لا', 'غير مؤهل'], true) ? 'not_qualified' : null);
                if ($ql) db_run("UPDATE contacts SET qualification=? WHERE id=?", [$ql, $id]);
            }
            $cfv = [];
            foreach ($map as $fk => $_) if (str_starts_with((string) $fk, 'cf:') && ($v = $col($r, (string) $fk)) !== '') $cfv[substr((string) $fk, 3)] = $v;
            if ($cfv && ($ce = crm_custom_save($cid, $id, $cfv)) !== '') $problem($line, $ce . ' Left as it was.');
            $num = crm_deal_value($col($r, 'value'), (string) $existing['phone_e164']);
            $fu = import_date($col($r, 'followup'));
            if ($num !== null) db_run("UPDATE contacts SET deal_value=? WHERE id=?", [$num, $id]);
            if ($fu !== null) crm_set_followup($client, $id, $fu, '', $by);
            if (($note = $col($r, 'note')) !== '') crm_add_note($client, $id, $note, $by);
            crm_rescore($id);
            crm_log_changes($cid, $id, $before, $by);
            if ($importId) db_run("INSERT IGNORE INTO crm_import_items (import_id,contact_id,new_contact,new_lead) VALUES (?,?,0,0)", [$importId, $id]);
            $sum['updated']++;
            continue;
        }
        $rawPhone = $col($r, 'phone');

        /* An email list: no usable phone, but an email — saved as an email-only contact (found by its
           email, so a second import updates it), into the chosen lists, ready for email campaigns. */
        $rowEmail = $col($r, 'email');
        if ($rowEmail === '' && filter_var($rawPhone, FILTER_VALIDATE_EMAIL)) $rowEmail = $rawPhone;     // the only column was the email
        if ($rowEmail !== '' && filter_var($rowEmail, FILTER_VALIDATE_EMAIL) && normalize_phone($rawPhone, $country, $hint) === '' && !$toCrm) {
            require_once __DIR__ . '/contacts.php';
            $k = 'e:' . mb_strtolower($rowEmail);
            if (isset($seen[$k])) { $sum['repeated']++; $problem($line, "{$rowEmail} is also on row {$seen[$k]} — merged into one contact."); }
            $seen[$k] ??= $line;
            $rowLists = array_values(array_filter(array_map('trim', preg_split('/[,;|،]+/u', $col($r, 'list')) ?: []), 'strlen'));
            $lids = array_filter([(int) ($opts['list_id'] ?? 0)]);
            foreach ($rowLists as $ln) {
                $lk = mb_strtolower($ln);
                if (!isset($listCache[$lk])) {
                    $lid = (int) db_val("SELECT id FROM contact_lists WHERE client_id=? AND LOWER(name)=? LIMIT 1", [$cid, $lk]);
                    if (!$lid) { $lid = db_insert("INSERT INTO contact_lists (client_id,name,created_at) VALUES (?,?,NOW())", [$cid, mb_substr($ln, 0, 160)]); $sum['new_lists'][] = $ln; }
                    $listCache[$lk] = $lid;
                }
                $lids[] = $listCache[$lk];
            }
            $rowTags = array_values(array_filter(array_map('trim', array_merge(preg_split('/[,;|،]+/u', $col($r, 'tags')) ?: [], (array) ($opts['tags'] ?? []))), 'strlen'));
            $res = contact_save_email($cid, $rowEmail, $col($r, 'name'), '', $rowTags, $lids, $source);
            if ($res['error'] !== '') { $sum['skipped']++; $problem($line, $res['error']); continue; }
            if ($res['new']) $sum['added']++; elseif ($seen[$k] === $line) $sum['updated']++;
            $sum['email_only'] = ($sum['email_only'] ?? 0) + 1;
            continue;
        }

        // Excel shortened this number in the CSV (2.01001E+11): the missing digits are gone for
        // good, and guessing them would message a stranger. Say so, so they can fix the column.
        if (preg_match('/^\d(\.\d+)?E\+?\d+$/i', $rawPhone)) {
            $sum['skipped']++;
            $problem($line, "the phone \"{$rawPhone}\" was shortened by Excel. Format that column as Text in Excel and export again.");
            continue;
        }
        $phone = normalize_phone($rawPhone, $country, $hint);
        if ($phone === '') {
            $sum['skipped']++;
            $problem($line, $rawPhone === '' ? 'no phone number.'
                : (preg_match('/^\s*0/', $rawPhone) && $country === '' && $hint === ''
                    ? "\"{$rawPhone}\" is written without its country code — choose the country for this import (or write it as +966…, +971…)."
                    : "\"{$rawPhone}\" is not a phone number we can place — write it with its country code (+20…, +966…)."));
            continue;
        }

        $name  = $col($r, 'name');
        $email = $col($r, 'email');
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $problem($line, "\"{$email}\" is not an email address — imported without it.");
            $email = '';
        }
        $attrs = [];
        if ($extras) {
            foreach ($header as $i => $h) {
                if (isset($mapped[$i]) || trim((string) $h) === '') continue;
                $v = trim((string) ($r[$i] ?? ''));
                if ($v !== '') $attrs[mb_strtolower(trim((string) $h))] = $v;
            }
        }

        /* The same number twice in one file is one person. Say so — otherwise "1,000 rows"
           turning into 950 contacts looks like 50 went missing. */
        $isRepeat = isset($seen[$phone]);
        if ($isRepeat) {
            $sum['repeated']++;
            $problem($line, "+{$phone} is also on row {$seen[$phone]} — merged into one contact.");
        } else {
            $seen[$phone] = $line;
        }
        $existing = db_row("SELECT * FROM contacts WHERE client_id=? AND phone_e164=?", [$cid, $phone]);
        if ($existing) {
            // Fill in what we learned; never blank out a name or email we already had.
            $merged = $attrs ? array_merge(json_decode((string) ($existing['attributes'] ?? ''), true) ?: [], $attrs) : null;
            db_run("UPDATE contacts SET name=COALESCE(NULLIF(?,''), name), email=COALESCE(NULLIF(?,''), email),
                           attributes=COALESCE(?, attributes) WHERE id=?",
                   [$name, $email, $merged ? json_encode($merged, JSON_UNESCAPED_UNICODE) : null, (int) $existing['id']]);
            $contactId = (int) $existing['id'];
            if (!$isRepeat) $sum['updated']++;
        } else {
            $contactId = db_insert("INSERT INTO contacts (client_id,phone_e164,name,email,attributes,opt_in_status,source,created_at)
                                    VALUES (?,?,?,?,?, 'in', ?, NOW())",
                [$cid, $phone, $name, $email !== '' ? $email : null,
                 $attrs ? json_encode($attrs, JSON_UNESCAPED_UNICODE) : null, $source]);
            $sum['added']++;
        }

        /* Tags and lists: from the row's own columns, and the ones chosen for the whole file. */
        $rowTags = array_merge(preg_split('/[,;|،]+/u', $col($r, 'tags')) ?: [], (array) ($opts['tags'] ?? []));
        $rowTags = array_values(array_filter(array_map('trim', $rowTags), 'strlen'));
        if ($rowTags) {
            require_once __DIR__ . '/contacts.php';
            $curT = (string) db_val("SELECT tags FROM contacts WHERE id=?", [$contactId]);
            $nextT = tags_join(array_merge(tags_split($curT), $rowTags));
            if ($nextT !== $curT) db_run("UPDATE contacts SET tags=? WHERE id=?", [$nextT, $contactId]);
        }
        $rowLists = array_values(array_filter(array_map('trim', preg_split('/[,;|،]+/u', $col($r, 'list')) ?: []), 'strlen'));
        $listIds = array_filter([(int) ($opts['list_id'] ?? 0)]);
        foreach ($rowLists as $ln) {
            $key = mb_strtolower($ln);
            if (!isset($listCache[$key])) {
                $lid = (int) db_val("SELECT id FROM contact_lists WHERE client_id=? AND LOWER(name)=? LIMIT 1", [$cid, $key]);
                if (!$lid) { $lid = db_insert("INSERT INTO contact_lists (client_id,name,created_at) VALUES (?,?,NOW())", [$cid, mb_substr($ln, 0, 160)]); $sum['new_lists'][] = $ln; }
                $listCache[$key] = $lid;
            }
            $listIds[] = $listCache[$key];
        }
        foreach (array_unique($listIds) as $lid) db_run("INSERT IGNORE INTO contact_list_members (list_id,contact_id) VALUES (?,?)", [$lid, $contactId]);

        if (!$toCrm) continue;

        // Per-row stage and owner win over the batch defaults, when the sheet has them.
        $stageId = (int) ($opts['stage_id'] ?? 0) ?: null;
        if (($sv = mb_strtolower($col($r, 'stage'))) !== '') {
            if (isset($stageByName[$sv])) $stageId = $stageByName[$sv];
            else $problem($line, "no stage called \"{$col($r, 'stage')}\" — put in the default stage.");
        }
        $rowOwner = $owner;
        if (!(function_exists('is_sales') && is_sales()) && ($ov = mb_strtolower($col($r, 'owner'))) !== '') {
            if (isset($users[$ov])) $rowOwner = $users[$ov];
            else $problem($line, "no teammate called \"{$col($r, 'owner')}\" — assigned by the batch rule instead.");
        }

        // Project and unit type first, so the assignment rules can see them when the lead is dealt.
        if (db_has_column('contacts', 'project_id')) {
            $pv = mb_strtolower($col($r, 'project'));
            $pid = null;
            if ($pv !== '') {
                $pid = $projByName[$pv] ?? null;
                if ($pid === null) $problem($line, "no project called \"{$col($r, 'project')}\" — add it in Projects & lists, or fix the sheet.");
            }
            $uv = $col($r, 'unit_type');
            if ($pid !== null || $uv !== '') {
                db_run("UPDATE contacts SET project_id=COALESCE(?, project_id), unit_type=COALESCE(NULLIF(?,''), unit_type) WHERE id=?",
                       [$pid, mb_substr($uv, 0, 80), $contactId]);
            }
        }
        $isNew = crm_add_lead($client, $contactId, $source, $rowOwner, $stageId, $by);
        if ($isNew) $sum['leads']++;
        // What this import made, so it can be undone from Requests, bin & imports.
        if ($importId) db_run("INSERT IGNORE INTO crm_import_items (import_id,contact_id,new_contact,new_lead) VALUES (?,?,?,?)",
                              [$importId, $contactId, $existing ? 0 : 1, $isNew ? 1 : 0]);
        elseif ($stageId) crm_set_stage($client, $contactId, $stageId, $by);   // already a lead: honour the sheet's stage

        // Fresh or cold, as the person importing said — the sheet is theirs to judge.
        if ($isNew && isset($opts['data_type']) && isset(crm_data_types()[$opts['data_type']])) {
            db_run("UPDATE contacts SET data_type=? WHERE id=?", [$opts['data_type'], $contactId]);
        }
        crm_set_origin($contactId, import_origin($col, $r));
        if (($sv2 = $col($r, 'substatus')) !== '' && !crm_set_substatus($client, $contactId, $sv2, $by)) {
            $problem($line, "\"{$sv2}\" is not a sub-status of the lead's stage — left empty.");
        }
        if (($qv = mb_strtolower($col($r, 'qualification'))) !== '' && db_has_column('contacts', 'qualification')) {
            $ql = in_array($qv, ['yes', 'y', '1', 'true', 'qualified', 'نعم', 'مؤهل'], true) ? 'qualified'
                : (in_array($qv, ['no', 'n', '0', 'false', 'not qualified', 'not_qualified', 'لا', 'غير مؤهل'], true) ? 'not_qualified' : null);
            if ($ql) db_run("UPDATE contacts SET qualification=? WHERE id=?", [$ql, $contactId]);
        }
        $cfv = [];
        foreach ($map as $fk => $_) if (str_starts_with((string) $fk, 'cf:') && ($v = $col($r, (string) $fk)) !== '') $cfv[substr((string) $fk, 3)] = $v;
        if ($cfv && ($ce = crm_custom_save($cid, $contactId, $cfv)) !== '') $problem($line, $ce . ' Left empty.');

        $value = $col($r, 'value');
        $fu    = import_date($col($r, 'followup'));
        $num   = crm_deal_value($value, $phone);
        if ($num !== null || $fu !== null) {
            db_run("UPDATE contacts SET deal_value=COALESCE(?, deal_value), next_followup_at=COALESCE(?, next_followup_at) WHERE id=?",
                   [$num, $fu, $contactId]);
        }
        if (($note = $col($r, 'note')) !== '') crm_add_note($client, $contactId, $note, $by);
    }
    return $sum;
}

/**
 * One sentence that adds up to every row of the file, so nothing looks lost: what was added,
 * what already existed, what repeated a number further up, and what was left out (and why).
 */
function import_summary_line(array $sum, int $sheets = 1): string
{
    $f = fn(int $n) => number_format($n);
    $parts = [$f((int) $sum['added']) . ' new'];
    if ((int) $sum['updated'])  $parts[] = $f((int) $sum['updated']) . ' already in your contacts (updated)';
    if ((int) ($sum['repeated'] ?? 0)) $parts[] = $f((int) $sum['repeated']) . ' repeated a number from an earlier row (merged)';
    if ((int) $sum['skipped'])  $parts[] = $f((int) $sum['skipped']) . ' left out — see the rows below';
    $s = 'All ' . $f((int) $sum['total']) . ' rows of the file: ' . implode(', ', $parts) . '.';
    if ($sheets > 1) $s .= " Only the first sheet was read — this file has {$sheets}. Put everyone on one sheet, or import each sheet as its own file.";
    if ((int) ($sum['more_problems'] ?? 0)) $s .= ' ' . $f((int) $sum['more_problems']) . ' more rows with a note are not listed.';
    return $s;
}
