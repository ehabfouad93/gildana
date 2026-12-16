<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/contacts.php';

$cid     = (int) $CLIENT['id'];
$country = (string) $CLIENT['default_country'];

/* ── CSV export ── only for Admins and people ticked "Export leads": it is the same phone list. */
$canExport = is_client_admin() || (function_exists('can_crm_export') && can_crm_export());
if (($_GET['export'] ?? '') === '1') {
    if (!$canExport) { http_response_code(403); exit('Exporting contacts is not allowed for your role.'); }
    // Export what is on screen, not the whole book: someone who filtered to a tag and then
    // pressed Export means that tag.
    [$xw, $xp] = contact_selection_where($cid, ['scope' => 'filter'] + $_GET);
    $rows = db_all("SELECT phone_e164,name,email,opt_in_status,tags,created_at FROM contacts WHERE {$xw} ORDER BY id DESC", $xp);
    if (function_exists('crm_audit')) crm_audit($cid, (int) ($PERM_USER['id'] ?? 0) ?: null, 'export', null, 'contacts', count($rows));
    header('Content-Type: text/csv; charset=UTF-8');
    header('Content-Disposition: attachment; filename="contacts-' . date('Y-m-d') . '.csv"');
    echo "\xEF\xBB\xBF";
    echo "phone,name,email,opt_in_status,tags,created_at\n";
    foreach ($rows as $r) {
        echo csv_cell((string) $r['phone_e164']) . ','
           . csv_cell((string) $r['name']) . ','
           . csv_cell((string) $r['email']) . ','
           . csv_cell((string) $r['opt_in_status']) . ','
           . csv_cell((string) $r['tags']) . ','
           . csv_cell((string) $r['created_at']) . "\n";
    }
    exit;
}

/* ── AJAX actions ── */
if ($_SERVER['REQUEST_METHOD'] === 'POST' && !empty($_POST['ajax'])) {
    verify_csrf();
    $a = (string) ($_POST['action'] ?? '');
    // The single-contact actions take an id straight from the request: check it is theirs.
    if (in_array($a, ['delete_contact', 'toggle_optout', 'get_contact', 'edit_contact'], true)) {
        $mine = db_row("SELECT * FROM contacts WHERE id=? AND client_id=?", [(int) ($_POST['id'] ?? 0), $cid]);
        if (!$mine || !crm_can_see($mine)) json_out(['ok' => false]);
    }
    /* ── Edit one contact: name, number, tags, opt-in and its saved details (attributes) ── */
    $phoneLocked = function_exists('crm_phone_hidden') && crm_phone_hidden();      // numbers hidden from this person: not theirs to change
    if ($a === 'get_contact') {
        $attrs = json_decode((string) ($mine['attributes'] ?? ''), true);
        json_out(['ok' => true, 'contact' => [
            'id' => (int) $mine['id'], 'name' => (string) $mine['name'], 'email' => (string) ($mine['email'] ?? ''), 'tags' => (string) $mine['tags'], 'opt_in' => $mine['opt_in_status'] !== 'out',
            'phone' => $phoneLocked ? '' : (string) $mine['phone_e164'], 'phone_locked' => $phoneLocked,
            'attributes' => is_array($attrs) ? array_map(fn($k, $v) => ['k' => (string) $k, 'v' => is_scalar($v) ? (string) $v : json_encode($v, JSON_UNESCAPED_UNICODE)], array_keys($attrs), $attrs) : [],
        ]]);
    }
    if ($a === 'edit_contact') {
        if (!can_write()) json_out(['ok' => false, 'error' => 'You can only look at this account.']);
        $id = (int) $mine['id'];
        $set = ['name=?', 'tags=?']; $vals = [mb_substr(trim((string) ($_POST['name'] ?? '')), 0, 150), tags_join(tags_split((string) ($_POST['tags'] ?? '')))];
        if (!$phoneLocked && trim((string) ($_POST['phone'] ?? '')) !== '') {
            $phone = normalize_phone((string) $_POST['phone'], $country);
            if ($phone === '') json_out(['ok' => false, 'error' => 'That phone number does not look right. Include the country code.']);
            if ($phone !== (string) $mine['phone_e164']) {
                if (db_val("SELECT 1 FROM contacts WHERE client_id=? AND phone_e164=? AND id<>?", [$cid, $phone, $id])) json_out(['ok' => false, 'error' => 'Another contact already has that number.']);
                $set[] = 'phone_e164=?'; $vals[] = $phone;
            }
        }
        if (array_key_exists('email', $_POST)) {
            $em = mb_strtolower(trim((string) $_POST['email']));
            if ($em !== '' && !filter_var($em, FILTER_VALIDATE_EMAIL)) json_out(['ok' => false, 'error' => 'That email address does not look right.']);
            if ($em === '' && trim((string) ($mine['phone_e164'] ?? '')) === '') json_out(['ok' => false, 'error' => 'This contact has no phone number — keep an email, or add a number.']);
            $set[] = 'email=?'; $vals[] = $em !== '' ? $em : null;
        }
        // Saved details: name / value pairs — what automations captured, or anything typed here.
        $attrs = [];
        foreach ((array) ($_POST['attr_k'] ?? []) as $i => $k) {
            $k = mb_substr(trim((string) $k), 0, 60); $v = mb_substr(trim((string) ($_POST['attr_v'][$i] ?? '')), 0, 500);
            if ($k !== '' && $v !== '' && count($attrs) < 40) $attrs[$k] = $v;
        }
        $set[] = 'attributes=?'; $vals[] = $attrs ? json_encode($attrs, JSON_UNESCAPED_UNICODE) : null;
        $out = empty($_POST['opt_in']);
        if ($out !== ($mine['opt_in_status'] === 'out')) { $set[] = 'opt_in_status=?'; $vals[] = $out ? 'out' : 'in'; $set[] = 'opted_out_at=' . ($out ? 'NOW()' : 'NULL'); }
        $vals[] = $id; $vals[] = $cid;
        db_run("UPDATE contacts SET " . implode(', ', $set) . " WHERE id=? AND client_id=?", $vals);
        if (function_exists('crm_audit')) crm_audit($cid, (int) ($PERM_USER['id'] ?? 0) ?: null, 'edit', $id, 'contact', 1);
        json_out(['ok' => true]);
    }
    if ($a === 'delete_contact') {
        $ok = db_run("DELETE FROM contacts WHERE id=? AND client_id=?", [(int) ($_POST['id'] ?? 0), $cid]) > 0;
        json_out(['ok' => $ok]);
    }
    if ($a === 'toggle_optout') {
        $row = db_row("SELECT opt_in_status FROM contacts WHERE id=? AND client_id=?", [(int) ($_POST['id'] ?? 0), $cid]);
        if (!$row) json_out(['ok' => false]);
        $newStatus = $row['opt_in_status'] === 'out' ? 'in' : 'out';
        db_run("UPDATE contacts SET opt_in_status=?, opted_out_at=" . ($newStatus === 'out' ? 'NOW()' : 'NULL') . " WHERE id=? AND client_id=?",
            [$newStatus, (int) $_POST['id'], $cid]);
        json_out(['ok' => true, 'status' => $newStatus]);
    }
    /* ── Bulk actions ──
       Every one takes either the ticked ids or the current filter, resolved by the shared
       selection helper, so "the 12 I picked" and "all 3,400 tagged hot" are the same code
       path and neither can reach another client's contacts. */
    if (in_array($a, ['bulk_tag', 'bulk_untag', 'bulk_list', 'bulk_optout', 'bulk_delete', 'bulk_crm'], true)) {
        $ids = contact_selection_ids($cid, $_POST);
        if (!$ids) json_out(['ok' => false, 'error' => 'Nothing selected.']);

        if ($a === 'bulk_tag' || $a === 'bulk_untag') {
            $tag = trim((string) ($_POST['tag'] ?? ''));
            if ($tag === '') json_out(['ok' => false, 'error' => 'Enter a tag.']);
            if (str_contains($tag, ',')) json_out(['ok' => false, 'error' => 'A tag cannot contain a comma.']);
            $n = $a === 'bulk_tag'
                ? contacts_add_tag($cid, $ids, $tag)
                : contacts_remove_tag($cid, $ids, $tag);
            json_out(['ok' => true, 'n' => $n, 'total' => count($ids),
                      'msg' => $a === 'bulk_tag'
                          ? ($n . ' contact(s) tagged “' . $tag . '”.' . ($n < count($ids) ? ' The rest already had it.' : ''))
                          : ($n . ' contact(s) no longer tagged “' . $tag . '”.')]);
        }

        if ($a === 'bulk_list') {
            // An existing list, or a new one named here. Reusing a name adds to that list
            // rather than making a second one with the same name.
            $listId = (int) ($_POST['list_id'] ?? 0);
            $newName = trim((string) ($_POST['new_list'] ?? ''));
            if ($listId <= 0 && $newName !== '') $listId = contact_list_ensure($cid, $newName);
            if ($listId <= 0) json_out(['ok' => false, 'error' => 'Choose a list or name a new one.']);
            $added = contacts_add_to_list($cid, $ids, $listId);
            $name  = (string) db_val("SELECT name FROM contact_lists WHERE id=? AND client_id=?", [$listId, $cid]);
            json_out(['ok' => true, 'n' => $added, 'list_id' => $listId,
                      'msg' => $added . ' added to “' . $name . '”.'
                             . ($added < count($ids) ? ' The rest were already in it.' : '')]);
        }

        if ($a === 'bulk_optout') {
            $in = implode(',', array_fill(0, count($ids), '?'));
            $n = db_run("UPDATE contacts SET opt_in_status='out', opted_out_at=NOW()
                          WHERE client_id=? AND opt_in_status<>'out' AND id IN ($in)",
                array_merge([$cid], $ids));
            json_out(['ok' => true, 'n' => $n, 'msg' => $n . ' contact(s) opted out.']);
        }

        /* Put existing contacts into the pipeline — the way thousands of contacts from before the
           CRM existed get there without re-importing a spreadsheet. Already-leads are left alone
           (they keep their stage and owner); the rest are shared out between the sales team, or
           kept by the salesperson doing it. */
        if ($a === 'bulk_crm') {
            if (!crm_enabled($CLIENT)) json_out(['ok' => false, 'error' => 'The CRM is not switched on for this account.']);
            $added = 0;
            $owner = is_sales() ? (int) $PERM_USER['id'] : 'auto';
            foreach ($ids as $id) if (crm_add_lead($CLIENT, (int) $id, '', $owner, null, crm_actor_id())) $added++;
            $skip = count($ids) - $added;
            json_out(['ok' => true, 'n' => $added, 'msg' => $added . ' added to the CRM'
                      . ($skip ? ' · ' . $skip . ' were already in it' : '') . '.']);
        }

        if ($a === 'bulk_delete') {
            $in = implode(',', array_fill(0, count($ids), '?'));
            $n = db_run("DELETE FROM contacts WHERE client_id=? AND id IN ($in)", array_merge([$cid], $ids));
            json_out(['ok' => true, 'n' => $n, 'msg' => $n . ' contact(s) deleted.']);
        }
    }

    json_out(['ok' => false, 'error' => 'unknown action']);
}

/* ── Add single contact ── */
$err = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'add_contact') {
    verify_csrf();
    $rawPhone = trim((string) ($_POST['phone'] ?? ''));
    $phone = normalize_phone($rawPhone, $country);
    $email = mb_strtolower(trim((string) ($_POST['email'] ?? '')));
    $name  = trim((string) ($_POST['name'] ?? ''));
    $tags  = tags_split((string) ($_POST['tags'] ?? ''));
    $lists = array_filter([(int) ($_POST['list_id'] ?? 0)]);
    if ($rawPhone !== '' && $phone === '') $err = 'Enter a valid phone number (with country code), or leave it empty and give an email.';
    elseif ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) $err = 'That email address does not look right.';
    elseif ($phone === '' && $email === '') $err = 'Enter a phone number, an email, or both.';
    else {
        try {
            if ($email !== '') {
                $r = contact_save_email($cid, $email, $name, $phone, $tags, $lists);
                if ($r['error'] !== '') throw new RuntimeException($r['error']);
            } else {
                db_run("INSERT INTO contacts (client_id,phone_e164,name,tags,opt_in_status,source,created_at)
                        VALUES (?,?,?,?, 'in','manual',NOW())
                        ON DUPLICATE KEY UPDATE name=VALUES(name), tags=VALUES(tags)", [$cid, $phone, $name, tags_join($tags)]);
                $nid = (int) db_val("SELECT id FROM contacts WHERE client_id=? AND phone_e164=?", [$cid, $phone]);
                foreach ($lists as $lid) if (db_val("SELECT 1 FROM contact_lists WHERE id=? AND client_id=?", [$lid, $cid])) db_run("INSERT IGNORE INTO contact_list_members (list_id,contact_id) VALUES (?,?)", [$lid, $nid]);
            }
            flash('Contact saved.');
            redirect('contacts.php');
        } catch (Throwable $ex) {
            $err = 'Could not save contact: ' . $ex->getMessage();
        }
    }
}

/* ── The sample file for importing: the columns Revenect reads, with two example rows. ── */
if (($_GET['sample'] ?? '') === '1') {
    require_once __DIR__ . '/../includes/sheets_io.php';
    xlsx_download('revenect-contacts-sample.xlsx', [
        ['phone', 'name', 'email', 'tags', 'list', 'city'],
        ['+201001234567', 'Ahmed Ali', 'ahmed@example.com', 'vip, porto golf', 'October offer', 'Cairo'],
        ['01009876543', 'Mona Samir', '', 'new', 'October offer', 'Alexandria'],
    ], [18, 20, 26, 22, 20, 14]);
}

/* ── Import (CSV or Excel) ──
   The same importer the CRM uses, so the two can never disagree about what counts as a phone
   number. It also now takes .xlsx, and reports each skipped row's reason instead of a count. */
require_once __DIR__ . '/../includes/import.php';
$importSummary = null;
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'import_csv') {
    verify_csrf();
    if (empty($_FILES['csv']['tmp_name']) || ($_FILES['csv']['error'] ?? 1) !== UPLOAD_ERR_OK) {
        $err = 'Please choose a CSV or Excel file to upload.';
    } else {
        // Chosen country overrides the account default for this import batch.
        $importCountry = preg_replace('/\D+/', '', (string) ($_POST['import_country'] ?? '')) ?: $country;
        $read = import_read((string) $_FILES['csv']['tmp_name'], (string) $_FILES['csv']['name']);
        if (empty($read['ok'])) {
            $err = (string) $read['error'];
        } else {
            // For the whole file: a tag on everyone, and a list (an existing one, or a new one by name).
            $allTag = trim((string) ($_POST['import_tag'] ?? ''));
            $toList = (int) ($_POST['import_list'] ?? 0);
            if ($toList && !db_val("SELECT 1 FROM contact_lists WHERE id=? AND client_id=?", [$toList, $cid])) $toList = 0;
            $newList = trim((string) ($_POST['import_new_list'] ?? ''));
            if (($_POST['import_list'] ?? '') === 'new' && $newList !== '') {
                $toList = (int) db_val("SELECT id FROM contact_lists WHERE client_id=? AND LOWER(name)=? LIMIT 1", [$cid, mb_strtolower($newList)])
                       ?: db_insert("INSERT INTO contact_lists (client_id,name,created_at) VALUES (?,?,NOW())", [$cid, mb_substr($newList, 0, 160)]);
            }
            $s = import_contacts($CLIENT, $read['header'], $read['rows'], import_guess_mapping($read['header']),
                                 ['country' => $importCountry, 'crm' => false, 'tags' => $allTag !== '' ? [$allTag] : [], 'list_id' => $toList, 'lines' => $read['lines'] ?? []]);
            $importSummary = ['total' => $s['total'], 'imported' => $s['added'], 'updated' => $s['updated'],
                              'skipped' => $s['skipped'], 'problems' => $s['problems'], 'new_lists' => $s['new_lists'] ?? [],
                              'list' => $toList ? (string) db_val("SELECT name FROM contact_lists WHERE id=?", [$toList]) : '', 'tag' => $allTag,
                              'guess' => (string) ($s['country_guess'] ?? ''), 'line' => import_summary_line($s, (int) ($read['sheets'] ?? 1))];
        }
    }
}

/* ── list + search + paging ── */
$q     = trim((string) ($_GET['q'] ?? ''));
$page  = max(1, (int) ($_GET['page'] ?? 1));
$per   = 50;
$off   = ($page - 1) * $per;

$tagQ = trim((string) ($_GET['tag'] ?? ''));
$optQ = in_array(($_GET['opt'] ?? ''), ['in', 'out'], true) ? (string) $_GET['opt'] : '';
$listQ = max(0, (int) ($_GET['list'] ?? 0));

// The same helper the bulk actions use, so what you see and what "select everything
// matching" acts on can never be two different sets.
[$where, $params] = contact_selection_where($cid, ['scope' => 'filter', 'q' => $q, 'tag' => $tagQ, 'opt' => $optQ, 'list' => $listQ]);
$allTags = contact_tags($cid);
$lists   = db_all("SELECT l.id, l.name, (SELECT COUNT(*) FROM contact_list_members m WHERE m.list_id=l.id) n FROM contact_lists l WHERE l.client_id=? ORDER BY l.name", [$cid]);
$filtered = $q !== '' || $tagQ !== '' || $optQ !== '' || $listQ > 0;
$qs = fn(array $over = []) => 'contacts.php?' . http_build_query(array_filter(
        array_merge(['q' => $q, 'tag' => $tagQ, 'opt' => $optQ, 'list' => $listQ ?: null], $over), fn($v) => $v !== '' && $v !== null));
$totalContacts = (int) db_val("SELECT COUNT(*) FROM contacts WHERE $where", $params);
$list = db_all("SELECT * FROM contacts WHERE $where ORDER BY id DESC LIMIT $per OFFSET $off", $params);
$pages = (int) max(1, ceil($totalContacts / $per));

$actions = ($canExport ? '<a class="btn btn-ghost btn-sm" href="' . e($qs(['export' => '1'])) . '">Export CSV</a>' : '')
         . '<button class="btn btn-ghost btn-sm" onclick="document.getElementById(\'m-import\').classList.add(\'open\')">Import CSV / Excel</button>'
         . '<button class="btn btn-primary btn-sm" onclick="document.getElementById(\'m-add\').classList.add(\'open\')">+ Add Contact</button>';

client_header('Contacts', 'contacts', $CLIENT);
page_head('Contacts', $actions);

if ($err): ?><div class="alert error"><?= e($err) ?></div><?php endif;
if ($importSummary): ?>
  <div class="alert <?= $importSummary['skipped'] ? 'warn' : 'success' ?>">Import done. <?= e($importSummary['line']) ?><?php
      if ($importSummary['tag'] !== '') echo ' Everyone tagged “' . e($importSummary['tag']) . '”.';
      if ($importSummary['list'] !== '') echo ' Added to the list “' . e($importSummary['list']) . '”.';
      if ($importSummary['guess'] !== '') echo ' Numbers written without a country code were taken as +' . e($importSummary['guess']) . ', like most of the file.';
      if ($importSummary['new_lists']) echo ' New list' . (count($importSummary['new_lists']) > 1 ? 's' : '') . ' made from the file: ' . e(implode(', ', array_unique($importSummary['new_lists']))) . '.'; ?>
    <?php if (!empty($importSummary['problems'])): ?>
      <details style="margin-top:6px"><summary>What was skipped or changed, and why</summary>
        <ul style="margin:6px 0 0;padding-inline-start:18px;font-size:12.5px">
          <?php foreach ($importSummary['problems'] as $pr): ?><li><?= e($pr) ?></li><?php endforeach; ?>
        </ul></details>
    <?php endif; ?></div>
<?php endif; ?>

<div class="card card-flush">
  <div class="c-toolbar">
    <form method="get" class="c-search">
      <input type="search" name="q" value="<?= e($q) ?>" placeholder="Search name or number…">
      <?php if ($tagQ !== ''): ?><input type="hidden" name="tag" value="<?= e($tagQ) ?>"><?php endif; ?>
      <?php if ($optQ !== ''): ?><input type="hidden" name="opt" value="<?= e($optQ) ?>"><?php endif; ?>
      <?php if ($listQ): ?><input type="hidden" name="list" value="<?= (int) $listQ ?>"><?php endif; ?>
      <button class="btn btn-ghost btn-sm" type="submit">Search</button>
    </form>
    <span class="text-muted" style="font-size:12.5px">
      <?= number_format($totalContacts) ?> contact<?= $totalContacts === 1 ? '' : 's' ?><?= $filtered ? ' matching' : '' ?>
    </span>
  </div>

  <?php /* Tags as filters. Clicking one is how you get from "everyone" to "everyone tagged
           hot", which is where the bulk actions become worth having. */ ?>
  <?php if ($allTags || $filtered || $lists): ?>
    <div class="c-tags">
      <?php if ($lists): ?>
        <form method="get" class="c-listf">
          <?php foreach (['q' => $q, 'tag' => $tagQ, 'opt' => $optQ] as $hk => $hv) if ($hv !== '') echo '<input type="hidden" name="' . $hk . '" value="' . e($hv) . '">'; ?>
          <select name="list" onchange="this.form.submit()" aria-label="Filter by list" class="<?= $listQ ? 'on' : '' ?>">
            <option value="">All lists</option>
            <?php foreach ($lists as $l): ?><option value="<?= (int) $l['id'] ?>" <?= (int) $l['id'] === $listQ ? 'selected' : '' ?>>List: <?= e((string) $l['name']) ?> (<?= (int) $l['n'] ?>)</option><?php endforeach; ?>
          </select><noscript><button class="btn btn-ghost btn-sm">Go</button></noscript>
        </form>
        <span class="c-sep"></span>
      <?php endif; ?>
      <a class="tag-chip filt <?= $tagQ === '' ? 'on' : '' ?>" href="<?= e($qs(['tag' => null, 'page' => null])) ?>">All</a>
      <?php foreach (array_slice($allTags, 0, 24) as $t): ?>
        <a class="tag-chip filt <?= strcasecmp($tagQ, $t['tag']) === 0 ? 'on' : '' ?>"
           href="<?= e($qs(['tag' => $t['tag'], 'page' => null])) ?>"><?= e($t['tag']) ?> <span><?= (int) $t['n'] ?></span></a>
      <?php endforeach; ?>
      <span class="c-sep"></span>
      <a class="tag-chip filt <?= $optQ === 'in' ? 'on' : '' ?>" href="<?= e($qs(['opt' => $optQ === 'in' ? null : 'in', 'page' => null])) ?>">Opted in</a>
      <a class="tag-chip filt <?= $optQ === 'out' ? 'on' : '' ?>" href="<?= e($qs(['opt' => $optQ === 'out' ? null : 'out', 'page' => null])) ?>">Opted out</a>
    </div>
  <?php endif; ?>

  <?php /* Appears only when something is picked; nothing here is reachable by accident. */ ?>
  <div class="bulkbar" id="bulkbar" hidden>
    <strong id="bulk-count">0 selected</strong>
    <span class="bulk-all" id="bulk-all" hidden>
      · <button type="button" class="btn-link" onclick="selectAllMatching()">Select all <?= number_format($totalContacts) ?> matching</button>
    </span>
    <span class="bulk-all" id="bulk-clear" hidden>
      · <button type="button" class="btn-link" onclick="clearSelection()">Clear</button>
    </span>
    <span class="grow"></span>
    <button type="button" class="btn btn-ghost btn-sm" onclick="openBulk('list')">Add to list</button>
    <button type="button" class="btn btn-ghost btn-sm" onclick="openBulk('tag')">Add tag</button>
    <button type="button" class="btn btn-ghost btn-sm" onclick="openBulk('untag')">Remove tag</button>
    <?php if (crm_enabled($CLIENT) && can_use('crm')): ?>
    <button type="button" class="btn btn-ghost btn-sm" onclick="bulkCrm()">Add to CRM</button>
    <?php endif; ?>
    <button type="button" class="btn btn-ghost btn-sm" onclick="bulkOptout()">Opt out</button>
    <button type="button" class="btn btn-ghost btn-sm danger" onclick="bulkDelete()">Delete</button>
  </div>

  <div class="table-wrap">
    <table class="data">
      <thead><tr>
        <th class="ck"><input type="checkbox" id="ck-all" onchange="togglePage(this.checked)" aria-label="Select every contact on this page"></th>
        <th>Phone</th><th>Name</th><th>Tags</th><th>Status</th><th>Source</th><th>Added</th><th></th>
      </tr></thead>
      <tbody>
      <?php if (!$list): ?>
        <tr><td colspan="8"><div class="empty">No contacts<?= $filtered ? ' match that' : ' yet — add one or import a CSV' ?>.</div></td></tr>
      <?php endif; ?>
      <?php foreach ($list as $c): ?>
        <tr id="c-<?= (int) $c['id'] ?>">
          <td class="ck"><input type="checkbox" class="ck-row" value="<?= (int) $c['id'] ?>" onchange="onPick()" aria-label="Select <?= e((string) ($c['name'] ?: 'contact ' . $c['id'])) ?>"></td>
          <td class="mono"><?= trim((string) $c['phone_e164']) === '' ? '<span class="text-muted">—</span>' : e(function_exists('crm_phone_show') ? crm_phone_show((string) $c['phone_e164']) : '+' . $c['phone_e164']) ?></td>
          <td><?= e((string) $c['name']) ?: '<span class="text-muted">—</span>' ?><?php if (!empty($c['email'])): ?><div class="text-muted ltr" style="font-size:12px;overflow-wrap:anywhere">✉ <?= e((string) $c['email']) ?></div><?php endif; ?></td>
          <td class="tags-cell"><?= tags_html((string) $c['tags']) ?></td>
          <td>
            <?php if ($c['opt_in_status'] === 'out'): ?>
              <span class="pill red">Opted out</span>
            <?php else: ?>
              <span class="pill green">Opted in</span>
            <?php endif; ?>
          </td>
          <td class="text-muted"><?= e((string) $c['source']) ?></td>
          <td class="text-muted"><?= e(date('d M Y', strtotime((string) $c['created_at']))) ?></td>
          <td style="text-align: end;white-space:nowrap">
            <?php if (can_write()): ?><button class="btn-link" onclick="editContact(<?= (int) $c['id'] ?>)">Edit</button><?php endif; ?>
            <button class="btn-link" onclick="toggleOptout(<?= (int) $c['id'] ?>,this)"><?= $c['opt_in_status'] === 'out' ? 'Opt in' : 'Opt out' ?></button>
            <button class="icon-btn" title="Delete" onclick="delContact(<?= (int) $c['id'] ?>)">&#x2715;</button>
          </td>
        </tr>
      <?php endforeach; ?>
      </tbody>
    </table>
  </div>
  <?php if ($pages > 1): ?>
    <div style="padding:14px 18px;display:flex;gap:6px;justify-content:center">
      <?php for ($p = 1; $p <= $pages; $p++): ?>
        <a class="btn <?= $p === $page ? 'btn-dark' : 'btn-ghost' ?> btn-sm" href="<?= e($qs(['page' => $p])) ?>"><?= $p ?></a>
      <?php endfor; ?>
    </div>
  <?php endif; ?>
</div>

<!-- Add contact modal -->
<div class="modal-back" id="m-add">
  <form class="modal" method="post">
    <?= csrf_field() ?>
    <input type="hidden" name="action" value="add_contact">
    <h2>Add Contact</h2>
    <div class="field"><span class="lbl">Phone Number</span><input type="text" name="phone" placeholder="+20 100 123 4567"><div class="hint">Include country code. Local numbers use the account default (<?= $country ? '+' . e($country) : 'none set' ?>). Leave empty for an email-only contact.</div></div>
    <div class="field"><span class="lbl">Email <span class="text-muted">(for email campaigns)</span></span><input type="email" name="email" placeholder="name@company.com" class="ltr"></div>
    <div class="field"><span class="lbl">Name <span class="text-muted">(optional)</span></span><input type="text" name="name"></div>
    <div class="field"><span class="lbl">Add to list <span class="text-muted">(optional)</span></span>
      <select name="list_id"><option value="0">— none —</option><?php foreach (db_all("SELECT id, name FROM contact_lists WHERE client_id=? ORDER BY name", [$cid]) as $ll): ?><option value="<?= (int) $ll['id'] ?>"><?= e((string) $ll['name']) ?></option><?php endforeach; ?></select></div>
    <div class="field"><span class="lbl">Tags <span class="text-muted">(optional)</span></span>
      <input type="text" name="tags" list="all-tags" placeholder="hot, new-cairo">
      <div class="hint">Separate with commas. The same tags your automations apply.</div></div>
    <div class="modal-actions">
      <button type="button" class="btn btn-ghost" onclick="document.getElementById('m-add').classList.remove('open')">Cancel</button>
      <button type="submit" class="btn btn-primary">Save Contact</button>
    </div>
  </form>
</div>

<!-- Edit contact modal -->
<div class="modal-back" id="m-edit">
  <form class="modal" onsubmit="return saveContact(event)">
    <h2>Edit contact</h2>
    <input type="hidden" id="e-id">
    <div class="field"><span class="lbl">Name</span><input type="text" id="e-name" maxlength="150"></div>
    <div class="field" id="e-phone-wrap"><span class="lbl">Phone number</span><input type="text" id="e-phone" placeholder="+20 100 123 4567">
      <div class="hint">Include the country code. Changing it moves this person's conversation to the new number.</div></div>
    <div class="field"><span class="lbl">Email</span><input type="email" id="e-email" class="ltr" placeholder="name@company.com"></div>
    <div class="field"><span class="lbl">Tags</span><input type="text" id="e-tags" list="all-tags" placeholder="hot, new-cairo"><div class="hint">Separate with commas.</div></div>
    <label class="mod-all" style="display:flex;gap:8px;align-items:center;margin-bottom:12px"><input type="checkbox" id="e-optin"> Agreed to receive messages (opted in)</label>
    <div class="field"><span class="lbl">Saved details</span>
      <div id="e-attrs"></div>
      <button type="button" class="btn-link" onclick="attrRow('','')">+ Add a detail</button>
      <div class="hint">Anything worth remembering — city, budget, interest. Automations save answers here ("Save answer as"), and campaigns can use them as variables.</div></div>
    <div class="alert error" id="e-err" hidden></div>
    <div class="modal-actions">
      <button type="button" class="btn btn-ghost" onclick="document.getElementById('m-edit').classList.remove('open')">Cancel</button>
      <button type="submit" class="btn btn-primary" id="e-save">Save</button>
    </div>
  </form>
</div>

<!-- Import CSV modal -->
<div class="modal-back" id="m-import">
  <form class="modal" method="post" enctype="multipart/form-data">
    <?= csrf_field() ?>
    <input type="hidden" name="action" value="import_csv">
    <h2>Import contacts</h2>
    <p class="text-muted" style="font-size:12.5px;margin-bottom:10px">
      An Excel (.xlsx) or CSV file, first row = column names. <strong>phone</strong> or <strong>email</strong> is required (a row with only an email becomes an email-only contact); <strong>name</strong>, <strong>email</strong>,
      <strong>tags</strong> (comma separated) and <strong>list</strong> are read when present; any other column is kept for personalising messages ({{city}}).
      Local numbers get the account's country code<?= $country ? ' (+' . e($country) . ')' : '' ?>.
    </p>
    <a class="btn btn-ghost btn-sm" href="contacts.php?sample=1" style="margin-bottom:12px">&#8595; Download the sample Excel file</a>
    <div class="field"><span class="lbl">CSV or Excel file</span><input type="file" name="csv" accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required></div>
    <div class="grid2" style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div class="field"><span class="lbl">Tag everyone <span class="text-muted">(optional)</span></span><input name="import_tag" list="all-tags" maxlength="40" placeholder="e.g. October offer"></div>
      <div class="field"><span class="lbl">Add everyone to a list <span class="text-muted">(optional)</span></span>
        <select name="import_list" onchange="document.getElementById('imp-newlist').hidden=this.value!=='new'">
          <option value="">— No list —</option>
          <?php foreach ($lists as $l): ?><option value="<?= (int) $l['id'] ?>"><?= e((string) $l['name']) ?></option><?php endforeach; ?>
          <option value="new">+ A new list…</option>
        </select>
        <input name="import_new_list" id="imp-newlist" maxlength="160" placeholder="Name of the new list" hidden style="margin-top:6px"></div>
    </div>
    <div class="field"><span class="lbl">Country <span class="text-muted">(local numbers get this code; empty = account default<?= $country ? ' +' . e($country) : '' ?>)</span></span>
      <?= function_exists('country_picker_html')
            ? country_picker_html('import_country', '')
            : '<select name="import_country"><option value="">Auto-detect</option><option value="20">Egypt (+20)</option><option value="966">Saudi Arabia (+966)</option><option value="971">UAE (+971)</option></select>' ?>
    </div>
    <div class="modal-actions">
      <button type="button" class="btn btn-ghost" onclick="document.getElementById('m-import').classList.remove('open')">Cancel</button>
      <button type="submit" class="btn btn-primary">Import</button>
    </div>
  </form>
</div>

<!-- Every tag this client uses, offered to every tag input on the page. -->
<datalist id="all-tags">
  <?php foreach ($allTags as $t): ?><option value="<?= e($t['tag']) ?>"><?php endforeach; ?>
</datalist>

<!-- Bulk action modal: one shape for all three, so there is one place to get right. -->
<div class="modal-back" id="m-bulk">
  <form class="modal" onsubmit="event.preventDefault();runBulk()">
    <h2 id="bulk-title">Add to list</h2>
    <p class="text-muted" style="font-size:12.5px;margin-bottom:14px" id="bulk-scope"></p>

    <div id="bulk-list-fields">
      <div class="field"><span class="lbl">List</span>
        <select id="bulk-list-id" onchange="document.getElementById('bulk-new-list').disabled = this.value !== ''">
          <option value="">— create a new list —</option>
          <?php foreach ($lists as $l): ?><option value="<?= (int) $l['id'] ?>"><?= e((string) $l['name']) ?></option><?php endforeach; ?>
        </select>
      </div>
      <div class="field"><span class="lbl">New list name</span>
        <input type="text" id="bulk-new-list" placeholder="e.g. Hot leads — September">
        <div class="hint">A name you already use adds to that list rather than making a second one.</div>
      </div>
    </div>

    <div id="bulk-tag-fields" hidden>
      <div class="field"><span class="lbl">Tag</span>
        <input type="text" id="bulk-tag" list="all-tags" placeholder="hot">
        <div class="hint">One tag at a time. Case doesn't matter — “Hot” and “hot” are the same tag.</div>
      </div>
    </div>

    <div class="modal-actions">
      <button type="button" class="btn btn-ghost" onclick="document.getElementById('m-bulk').classList.remove('open')">Cancel</button>
      <button type="submit" class="btn btn-primary" id="bulk-go">Apply</button>
    </div>
  </form>
</div>

<script>
const CSRF = <?= json_encode(csrf_token()) ?>;
/* The filter the page is currently showing. "Select all matching" sends this instead of
   thousands of ids, so the browser never has to carry the whole set. */
const FILTER = <?= json_encode(['q' => $q, 'tag' => $tagQ, 'opt' => $optQ, 'list' => $listQ]) ?>;
const TOTAL  = <?= (int) $totalContacts ?>;

async function post(data){
  const fd = new FormData(); fd.append('ajax','1'); fd.append('csrf_token',CSRF);
  for (const k in data) {
    if (Array.isArray(data[k])) data[k].forEach(v => fd.append(k + '[]', v));
    else fd.append(k, data[k]);
  }
  const r = await fetch('', { method:'POST', body: fd }); return r.json();
}

/* ── selection ──────────────────────────────────────────────────────────────────
   Two states, and the difference matters: the ticked boxes on this page, or everything
   the current filter matches. The second is the only way to act on more than fifty. */
let SCOPE = 'ids';
const picked = () => [...document.querySelectorAll('.ck-row:checked')].map(c => c.value);

function onPick(){
  const n = picked().length, rows = document.querySelectorAll('.ck-row').length;
  if (SCOPE === 'filter') SCOPE = 'ids';          // touching a box drops "all matching"
  const bar = document.getElementById('bulkbar');
  bar.hidden = n === 0;
  document.getElementById('bulk-count').textContent = n + ' selected';
  // Offer the whole filtered set only when it is bigger than the page.
  document.getElementById('bulk-all').hidden = !(n === rows && n > 0 && TOTAL > rows);
  document.getElementById('bulk-clear').hidden = n === 0;
  const all = document.getElementById('ck-all');
  all.checked = n > 0 && n === rows;
  all.indeterminate = n > 0 && n < rows;
}
function togglePage(on){
  document.querySelectorAll('.ck-row').forEach(c => c.checked = on);
  SCOPE = 'ids'; onPick();
}
function selectAllMatching(){
  SCOPE = 'filter';
  document.getElementById('bulk-count').textContent = 'All ' + TOTAL.toLocaleString() + ' matching selected';
  document.getElementById('bulk-all').hidden = true;
  document.getElementById('bulk-clear').hidden = false;
}
function clearSelection(){
  document.querySelectorAll('.ck-row').forEach(c => c.checked = false);
  SCOPE = 'ids'; onPick();
}
/** What the current selection is, in words — shown before anything is applied to it. */
function scopeText(){
  return SCOPE === 'filter'
    ? 'All ' + TOTAL.toLocaleString() + ' contacts matching the current filter.'
    : picked().length + ' selected contact(s).';
}
function selectionPayload(){
  return SCOPE === 'filter' ? {scope:'filter', ...FILTER} : {scope:'ids', ids: picked()};
}

/* ── bulk modal ── */
let BULK = 'list';
function openBulk(kind){
  BULK = kind;
  document.getElementById('bulk-title').textContent =
    kind === 'list' ? 'Add to list' : kind === 'tag' ? 'Add a tag' : 'Remove a tag';
  document.getElementById('bulk-scope').textContent = scopeText();
  document.getElementById('bulk-list-fields').hidden = kind !== 'list';
  document.getElementById('bulk-tag-fields').hidden  = kind === 'list';
  document.getElementById('m-bulk').classList.add('open');
  setTimeout(() => document.getElementById(kind === 'list' ? 'bulk-list-id' : 'bulk-tag').focus(), 50);
}
async function runBulk(){
  const go = document.getElementById('bulk-go');
  go.disabled = true;
  const body = selectionPayload();
  if (BULK === 'list') {
    body.action = 'bulk_list';
    body.list_id = document.getElementById('bulk-list-id').value;
    body.new_list = document.getElementById('bulk-new-list').value;
  } else {
    body.action = BULK === 'tag' ? 'bulk_tag' : 'bulk_untag';
    body.tag = document.getElementById('bulk-tag').value;
  }
  const d = await post(body);
  go.disabled = false;
  if (!d.ok) { showToast(d.error || 'Could not do that.', true); return; }
  document.getElementById('m-bulk').classList.remove('open');
  showToast(d.msg || 'Done.');
  setTimeout(() => location.reload(), 700);
}
async function bulkCrm(){
  if(!confirm(scopeText() + '\n\nAdd them to the CRM as leads? New leads are shared out between the sales team.')) return;
  const d = await post({action:'bulk_crm', ...selectionPayload()});
  if(d.ok){ showToast(d.msg); setTimeout(()=>location.reload(), 900); } else showToast(d.error||'Could not add them.', true);
}
async function bulkOptout(){
  if(!confirm(scopeText() + '\n\nOpt them out? They will be excluded from every future campaign.')) return;
  const d = await post({action:'bulk_optout', ...selectionPayload()});
  if(d.ok){ showToast(d.msg); setTimeout(()=>location.reload(), 700); } else showToast(d.error||'Could not update.', true);
}
async function bulkDelete(){
  if(!confirm(scopeText() + '\n\nDelete them permanently? This cannot be undone.')) return;
  const d = await post({action:'bulk_delete', ...selectionPayload()});
  if(d.ok){ showToast(d.msg); setTimeout(()=>location.reload(), 700); } else showToast(d.error||'Could not delete.', true);
}
/* Edit one contact. */
function attrRow(k, v){
  const d = document.createElement('div'); d.style.cssText = 'display:grid;grid-template-columns:1fr 1.6fr auto;gap:6px;margin-bottom:6px';
  d.innerHTML = '<input class="ea-k" placeholder="Name (e.g. city)" maxlength="60"><input class="ea-v" placeholder="Value" maxlength="500"><button type="button" class="icon-btn" title="Remove">&#x2715;</button>';
  d.querySelector('.ea-k').value = k; d.querySelector('.ea-v').value = v;
  d.querySelector('button').onclick = () => d.remove();
  document.getElementById('e-attrs').appendChild(d);
}
async function editContact(id){
  const d = await post({action:'get_contact', id});
  if (!d.ok) return;
  const c = d.contact, g = x => document.getElementById(x);
  g('e-id').value = c.id; g('e-name').value = c.name; g('e-tags').value = c.tags || ''; g('e-optin').checked = !!c.opt_in; g('e-email').value = c.email || '';
  g('e-phone').value = c.phone ? '+' + c.phone : ''; g('e-phone-wrap').hidden = !!c.phone_locked;
  g('e-attrs').innerHTML = ''; (c.attributes || []).forEach(a => attrRow(a.k, a.v));
  g('e-err').hidden = true; g('m-edit').classList.add('open'); g('e-name').focus();
}
async function saveContact(ev){
  ev.preventDefault();
  const g = x => document.getElementById(x);
  const fd = new FormData(); fd.append('ajax','1'); fd.append('csrf_token', CSRF); fd.append('action','edit_contact'); fd.append('id', g('e-id').value);
  fd.append('name', g('e-name').value); fd.append('tags', g('e-tags').value); fd.append('email', g('e-email').value); if (!g('e-phone-wrap').hidden) fd.append('phone', g('e-phone').value);
  if (g('e-optin').checked) fd.append('opt_in', '1');
  document.querySelectorAll('#e-attrs > div').forEach(r => { fd.append('attr_k[]', r.querySelector('.ea-k').value); fd.append('attr_v[]', r.querySelector('.ea-v').value); });
  g('e-save').disabled = true;
  let d; try { d = await (await fetch('contacts.php', {method:'POST', body:fd})).json(); } catch (e) { d = {ok:false, error:'Could not save. Try again.'}; }
  g('e-save').disabled = false;
  if (!d.ok) { g('e-err').textContent = d.error || 'Could not save.'; g('e-err').hidden = false; return false; }
  location.reload(); return false;
}
async function delContact(id){
  if(!confirm('Delete this contact?')) return;
  const d = await post({action:'delete_contact', id});
  if(d.ok){ document.getElementById('c-'+id)?.remove(); showToast('Contact deleted.'); }
  else showToast('Could not delete.', true);
}
async function toggleOptout(id, btn){
  const d = await post({action:'toggle_optout', id});
  if(d.ok){ location.reload(); } else showToast('Could not update.', true);
}
</script>

<?php layout_footer(); ?>
