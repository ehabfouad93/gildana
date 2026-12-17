<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/sms_forms.php';
require_once __DIR__ . '/../includes/charts.php';

/**
 * Platform SMS gateways: the provider accounts clients send through unless they bring their own.
 * Which gateway, sender names and credits per part each client gets are set on the client's page.
 */
if (!sms_ready()) { layout_header('SMS gateways', 'admin', 'sms'); echo '<div class="alert error">Run migration 064 first.</div>'; layout_footer(); exit; }

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf();
    if (($_POST['action'] ?? '') === 'public_ip') {
        $ip = trim((string) ($_POST['ip'] ?? ''));
        if ($ip !== '' && !filter_var($ip, FILTER_VALIDATE_IP)) { flash('Enter an IP address like 203.0.113.10.', 'error'); redirect('sms.php'); }
        setting_set('sms_public_ip', $ip);
        flash($ip !== '' ? 'Saved — the mShastra guide and gateway cards now show ' . $ip . ' to whitelist.' : 'Server IP cleared.');
        redirect('sms.php');
    }
    // Which clients send through this gateway: ticked ones get it as their gateway; unticked ones that
    // had it go back to the default gateway.
    if (($_POST['action'] ?? '') === 'assign_clients') {
        $gid = (int) ($_POST['gw'] ?? 0);
        if (!db_val("SELECT 1 FROM sms_gateways WHERE id=? AND client_id IS NULL", [$gid])) { flash('That gateway is gone.', 'error'); redirect('sms.php'); }
        $pick = array_values(array_unique(array_filter(array_map('intval', (array) ($_POST['clients'] ?? [])))));
        $n = 0;
        foreach (db_all("SELECT id, sms_gateway_id FROM clients") as $c) {
            $want = in_array((int) $c['id'], $pick, true);
            if ($want && (int) $c['sms_gateway_id'] !== $gid) { db_run("UPDATE clients SET sms_gateway_id=? WHERE id=?", [$gid, (int) $c['id']]); $n++; }
            elseif (!$want && (int) $c['sms_gateway_id'] === $gid) { db_run("UPDATE clients SET sms_gateway_id=NULL WHERE id=?", [(int) $c['id']]); $n++; }
        }
        flash($n ? 'Clients updated (' . $n . ' changed).' : 'Nothing changed.');
        redirect('sms.php#gw' . $gid);
    }
    $r = sms_gateway_handle(null, $_POST);
    if ($r) { flash($r[0], $r[1]); redirect('sms.php' . (!empty($r[2]) ? '#gw' . (int) $r[2] : '')); }
}

$gws = array_map('sms_gateway_load', db_all("SELECT * FROM sms_gateways WHERE client_id IS NULL ORDER BY is_default DESC, name"));
$edit = isset($_GET['edit']) ? sms_gateway_load(db_row("SELECT * FROM sms_gateways WHERE id=? AND client_id IS NULL", [(int) $_GET['edit']]) ?: null) : null;
$adding = isset($_GET['new']) || !$gws;
$use = []; $who = []; $smsClients = [];
// Who actually sends through each gateway — the client admin's own choice included — and why.
foreach (db_all("SELECT * FROM clients WHERE status='active' ORDER BY name") as $c) {
    if (!in_array('sms', client_modules($c), true)) continue;
    $smsClients[] = $c;
    $g = sms_client_gateway($c);
    if (!$g || $g['client_id'] !== null) continue;
    $gid = (int) $g['id'];
    $use[$gid] = ($use[$gid] ?? 0) + 1;
    $why = ctype_digit((string) ($c['sms_choice'] ?? '')) && (int) $c['sms_choice'] === $gid && (int) ($c['sms_gateway_id'] ?? 0) !== $gid ? 'chose it in their SMS settings'
         : ((int) ($c['sms_gateway_id'] ?? 0) === $gid ? 'assigned' : 'the default gateway');
    $who[$gid][] = ['id' => (int) $c['id'], 'name' => (string) $c['name'], 'why' => $why];
}
$own = (int) db_val("SELECT COUNT(DISTINCT client_id) FROM sms_gateways WHERE client_id IS NOT NULL");
$P = viz_period(['p' => '30d']);
$sent30 = db_row("SELECT COUNT(*) n, SUM(status IN ('sent','delivered')) ok, SUM(status IN ('failed','undelivered')) bad, SUM(parts) parts, SUM(IF(status IN ('sent','delivered'), credits, 0)) cr
                    FROM sms_messages WHERE created_at BETWEEN ? AND ?", [$P['start'], $P['end']]) ?: [];

layout_header('SMS gateways', 'admin', 'sms');
page_head('SMS gateways', $gws && !$adding && !$edit ? '<a class="btn btn-primary btn-sm" href="sms.php?new=1#form">+ Add gateway</a>' : '');
?>
<div class="viz-kpis">
  <?= viz_kpi('SMS sent (30 days)', (int) ($sent30['ok'] ?? 0)) ?>
  <?= viz_kpi('Failed (30 days)', (int) ($sent30['bad'] ?? 0)) ?>
  <?= viz_kpi('Parts (30 days)', (int) ($sent30['parts'] ?? 0)) ?>
  <?= viz_kpi('Credits charged', (int) ($sent30['cr'] ?? 0)) ?>
  <?= viz_kpi('Clients with their own provider', $own) ?>
</div>

<p class="text-muted" style="font-size:13px;max-width:760px">Clients send through the default gateway unless their page names another, or they are allowed their own provider.
  Each client's approved sender names and credits per SMS part are set on the client's page (SMS card). Sender names must be registered with the provider first.</p>

<form method="post" class="card" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap"><?= csrf_field() ?><input type="hidden" name="action" value="public_ip">
  <div class="field" style="margin:0;flex:1 1 280px"><span class="lbl">This server's public IP (for providers that whitelist IPs, like mShastra)</span>
    <input type="text" name="ip" value="<?= e(sms_public_ip()) ?>" placeholder="e.g. 203.0.113.10 — on the server run: curl -4 ifconfig.me"></div>
  <button class="btn btn-ghost btn-sm">Save</button>
</form>

<style>.sms-who{margin-top:10px;border-top:1px solid var(--line);padding-top:10px}.sms-who-h{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;margin-bottom:6px}
.sms-who-list{display:flex;flex-wrap:wrap;gap:6px}.sms-who-list a{text-decoration:none;font-size:12.5px}.sms-who-form{margin-top:10px;padding:10px;border:1px dashed var(--line-strong,#cbd5e1);border-radius:10px}
.sms-who-picks{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:4px 12px}</style>
<?php foreach ($gws as $gw): ?>
  <div class="card" id="gw<?= (int) $gw['id'] ?>">
    <?= sms_gateway_card($gw, 'sms.php?edit=' . (int) $gw['id'] . '#form') ?>
    <?php $gid = (int) $gw['id']; $list = $who[$gid] ?? []; ?>
    <div class="sms-who">
      <div class="sms-who-h"><strong><?= count($list) ?> client<?= count($list) === 1 ? '' : 's' ?> send through it</strong>
        <?php if ($smsClients): ?><button type="button" class="btn btn-ghost btn-sm" onclick="this.closest('.sms-who').querySelector('form').hidden=!this.closest('.sms-who').querySelector('form').hidden">Assign clients</button><?php endif; ?></div>
      <?php if ($list): ?>
        <div class="sms-who-list"><?php foreach ($list as $w): ?><a class="pill gray" href="client.php?id=<?= $w['id'] ?>#sms" title="<?= e($w['why']) ?>"><?= e($w['name']) ?> <span class="text-muted">· <?= e($w['why']) ?></span></a><?php endforeach; ?></div>
      <?php else: ?><div class="text-muted" style="font-size:12.5px">No client sends through it yet.</div><?php endif; ?>
      <form method="post" hidden class="sms-who-form"><?= csrf_field() ?><input type="hidden" name="action" value="assign_clients"><input type="hidden" name="gw" value="<?= $gid ?>">
        <div class="text-muted" style="font-size:12px;margin-bottom:6px">Ticked clients send through <strong><?= e((string) $gw['name']) ?></strong>. Unticking one puts them back on the default gateway. A client allowed their own provider, or who picked another allowed gateway in their SMS settings, keeps that.</div>
        <div class="sms-who-picks"><?php foreach ($smsClients as $c): ?>
          <label class="check"><input type="checkbox" name="clients[]" value="<?= (int) $c['id'] ?>" <?= (int) ($c['sms_gateway_id'] ?? 0) === $gid ? 'checked' : '' ?>> <?= e((string) $c['name']) ?></label>
        <?php endforeach; ?></div>
        <button class="btn btn-primary btn-sm" style="margin-top:8px">Save</button>
      </form>
    </div>
  </div>
<?php endforeach; ?>

<?php if ($adding || $edit): ?>
  <div class="card" id="form">
    <h2><?= $edit ? 'Edit ' . e((string) $edit['name']) : 'Add an SMS gateway' ?></h2>
    <?= sms_gateway_form($edit) ?>
  </div>
<?php endif; ?>
<?php layout_footer(); ?>
