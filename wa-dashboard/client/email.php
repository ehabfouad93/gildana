<?php
declare(strict_types=1);
require __DIR__ . '/_init.php';
require_once __DIR__ . '/../includes/email.php';

/** Email: campaigns sent by email, and the email templates they are made from. */
$cid = (int) $CLIENT['id'];
$tab = ($_GET['tab'] ?? '') === 'templates' ? 'templates' : 'campaigns';

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf();
    if (!can_write()) { flash('You can only view email.', 'error'); redirect('email.php?tab=' . $tab); }
    $t = db_row("SELECT * FROM email_templates WHERE id=? AND client_id=?", [(int) ($_POST['tpl'] ?? 0), $cid]);
    if ($t && ($_POST['action'] ?? '') === 'tpl_copy') {
        $n = db_insert("INSERT INTO email_templates (client_id,name,subject,preheader,mode,blocks,html,created_at,updated_at) VALUES (?,?,?,?,?,?,?,NOW(),NOW())",
                       [$cid, mb_substr($t['name'] . ' (copy)', 0, 160), $t['subject'], $t['preheader'], $t['mode'], $t['blocks'], $t['html']]);
        flash('Copied.'); redirect('email_template_edit.php?id=' . $n);
    }
    if ($t && ($_POST['action'] ?? '') === 'tpl_delete') {
        db_run("DELETE FROM email_templates WHERE id=? AND client_id=?", [(int) $t['id'], $cid]);
        flash('Template deleted. Campaigns already sent with it keep their copy.');
    }
    redirect('email.php?tab=templates');
}

$smtpOk = email_configured($CLIENT);
$camps = db_all("SELECT * FROM campaigns WHERE client_id=? AND channel='email' ORDER BY id DESC", [$cid]);
$tpls = email_templates($cid);
$clicks = $camps ? array_column(db_all("SELECT campaign_id, COUNT(*) n FROM campaign_messages WHERE campaign_id IN (" . implode(',', array_map(fn($c) => (int) $c['id'], $camps)) . ") AND clicked_at IS NOT NULL GROUP BY campaign_id"), 'n', 'campaign_id') : [];

client_header('Email', 'email', $CLIENT);
page_head('Email', '<a class="btn btn-ghost btn-sm" href="#" onclick="document.getElementById(\'m-new\').classList.add(\'open\');return false">+ New template</a>'
                 . '<a class="btn btn-primary btn-sm" href="email_campaign_new.php">+ New email campaign</a>');
?>
<?php if (!$smtpOk): ?>
  <div class="alert warn">Before the first send, connect your mailbox or email service in <a href="settings.php?s=email#email">Settings → Email</a> — Gmail, Outlook, Zoho, Brevo, Amazon SES or your host's mail. It takes a minute.</div>
<?php endif; ?>
<nav class="dv-tabs" aria-label="Email sections">
  <a href="?tab=campaigns" class="<?= $tab === 'campaigns' ? 'on' : '' ?>">Campaigns (<?= count($camps) ?>)</a>
  <a href="?tab=templates" class="<?= $tab === 'templates' ? 'on' : '' ?>">Templates (<?= count($tpls) ?>)</a>
</nav>

<?php if ($tab === 'campaigns'): ?>
<div class="card card-flush">
  <div class="table-wrap"><table class="data">
    <thead><tr><th>Campaign</th><th>Status</th><th class="num">Sent</th><th class="num">Opened</th><th class="num">Clicked</th><th class="num">Bounced / failed</th><th>When</th><th></th></tr></thead>
    <tbody>
    <?php if (!$camps): ?><tr><td colspan="8"><div class="empty">No email campaigns yet. <?= $tpls ? '' : 'Start with a template, then send it to your lists.' ?></div></td></tr><?php endif; ?>
    <?php foreach ($camps as $c): $sent = (int) $c['sent_count']; $pc = fn($n) => $sent ? round(100 * $n / $sent) . '%' : '—'; $cl = (int) ($clicks[$c['id']] ?? 0); ?>
      <tr>
        <td><a href="email_report.php?id=<?= (int) $c['id'] ?>"><strong><?= e((string) $c['name']) ?></strong></a><br><small class="text-muted"><?= e(mb_strimwidth((string) $c['email_subject'], 0, 70, '…')) ?></small></td>
        <td><?= status_pill((string) $c['status']) ?></td>
        <td class="num"><?= number_format($sent) ?><small class="text-muted"> / <?= number_format((int) $c['total_count']) ?></small></td>
        <td class="num"><?= number_format((int) $c['read_count']) ?> <small class="text-muted"><?= $pc((int) $c['read_count']) ?></small></td>
        <td class="num"><?= number_format($cl) ?> <small class="text-muted"><?= $pc($cl) ?></small></td>
        <td class="num"><?= (int) $c['failed_count'] ? '<span class="pill red">' . (int) $c['failed_count'] . '</span>' : '0' ?></td>
        <td class="text-muted"><?= e(date('d M, H:i', strtotime((string) ($c['scheduled_at'] && $c['status'] === 'scheduled' ? $c['scheduled_at'] : $c['created_at'])))) ?></td>
        <td style="text-align:end;white-space:nowrap"><a class="btn btn-ghost btn-sm" href="email_report.php?id=<?= (int) $c['id'] ?>">Report</a> <?= activity_button('campaign', (int) $c['id']) ?></td>
      </tr>
    <?php endforeach; ?>
    </tbody></table></div>
</div>
<?php else: ?>
  <?php if (!$tpls): ?><div class="card"><div class="empty">No email templates yet — <a href="#" onclick="document.getElementById('m-new').classList.add('open');return false">make the first one</a>.</div></div><?php endif; ?>
  <div class="et-grid">
  <?php foreach ($tpls as $t): ?>
    <div class="card et-card">
      <div class="et-thumb"><iframe loading="lazy" tabindex="-1" aria-hidden="true" sandbox="" srcdoc="<?= e(email_template_html($t)) ?>"></iframe></div>
      <div class="et-meta"><strong><?= e((string) $t['name']) ?></strong>
        <span class="text-muted" style="font-size:12px"><?= e(mb_strimwidth((string) $t['subject'], 0, 60, '…')) ?: 'No subject' ?></span>
        <span class="text-muted" style="font-size:11.5px"><?= $t['mode'] === 'html' ? 'HTML' : 'Blocks' ?> · edited <?= e(date('j M', strtotime((string) $t['updated_at']))) ?></span></div>
      <div class="et-actions">
        <a class="btn btn-primary btn-sm" href="email_campaign_new.php?template=<?= (int) $t['id'] ?>">Send</a>
        <a class="btn btn-ghost btn-sm" href="email_template_edit.php?id=<?= (int) $t['id'] ?>">Edit</a>
        <form method="post" style="display:inline"><?= csrf_field() ?><input type="hidden" name="tpl" value="<?= (int) $t['id'] ?>">
          <button class="btn-link" name="action" value="tpl_copy">Copy</button>
          <button class="btn-link" style="color:var(--danger)" name="action" value="tpl_delete" onclick="return confirm('Delete this template?')">Delete</button></form>
      </div>
    </div>
  <?php endforeach; ?>
  </div>
<?php endif; ?>

<div class="modal-back" id="m-new"><div class="modal" style="max-width:640px">
  <h2 style="margin-top:0">New email template</h2>
  <div class="et-starts">
    <a href="email_template_edit.php?start=simple"><strong>Simple</strong><span>A ready layout — picture, headline, text, button. Fill it in.</span></a>
    <a href="email_template_edit.php?start=blocks"><strong>Drag &amp; drop</strong><span>Build from blocks: columns, logo, social links, colours and fonts.</span></a>
    <a href="email_template_edit.php?start=html"><strong>Paste HTML</strong><span>Already designed in Mailchimp, Stripo or Canva? Paste its HTML.</span></a>
  </div>
</div></div>
<?php layout_footer(); ?>
