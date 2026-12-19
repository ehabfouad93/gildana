<?php
declare(strict_types=1);
/**
 * The landing-page script: <script src="https://…/wa_track.php?k=<key>" async></script>
 * Remembers the visit's UTMs and sends the page's WhatsApp links through wa_go.php (includes/wa_clicks.php).
 */
require_once __DIR__ . '/includes/config_loader.php';
require_once __DIR__ . '/includes/helpers.php';
require_once __DIR__ . '/includes/crypto.php';
require_once __DIR__ . '/includes/db.php';
require_once __DIR__ . '/includes/wa_clicks.php';
header('Content-Type: application/javascript; charset=utf-8');
header('Cache-Control: public, max-age=300');
header('X-Content-Type-Options: nosniff');
$k = (string) ($_GET['k'] ?? '');
if (!waclick_ready() || !waclick_client_from_key($k)) { echo '/* Revenect: this tracking key is not valid. */'; exit; }
$base = rtrim((string) config('base_url', '') ?: app_base_url(), '/');
$J = JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT;
?>
(function () {
  var K = <?= json_encode($k, $J) ?>, B = <?= json_encode($base, $J) ?>, KEYS = <?= json_encode(WACLICK_KEYS, $J) ?>;
  var store = { get: function () { try { return JSON.parse(localStorage.getItem('rv_utm') || '{}'); } catch (e) { return {}; } },
                set: function (v) { try { localStorage.setItem('rv_utm', JSON.stringify(v)); } catch (e) {} } };
  // This visit's UTMs: an ad visit replaces what was kept; kept 30 days.
  var q = new URLSearchParams(location.search), got = {}, has = false;
  KEYS.forEach(function (k) { var v = q.get(k); if (v) { got[k] = v.slice(0, 150); has = true; } });
  var saved = store.get();
  if (has) { got.page = location.href.slice(0, 300); got.ref = (document.referrer || '').slice(0, 300); got.t = Date.now(); saved = got; store.set(saved); }
  if (saved.t && Date.now() - saved.t > 30 * 864e5) { saved = {}; store.set({}); }
  var WA = /^(?:https?:\/\/)?(?:wa\.me\/(\d+)|(?:api|web)\.whatsapp\.com\/send|whatsapp:\/\/send)/i;
  function route(a) {
    var h = a.getAttribute('href') || '';
    if (h.indexOf(B + '/wa_go.php') === 0) return;
    var m = h.match(WA); if (!m) return;
    var u; try { u = new URL(h.replace(/^whatsapp:\/\//i, 'https://api.whatsapp.com/'), location.href); } catch (e) { return; }
    var p = new URLSearchParams({ k: K, to: m[1] || u.searchParams.get('phone') || '', text: u.searchParams.get('text') || '',
                                  page: (saved.page || location.href).slice(0, 300), at: location.href.slice(0, 300),
                                  ref: (saved.ref || document.referrer || '').slice(0, 300) });
    KEYS.forEach(function (k) { if (saved[k]) p.set(k, saved[k]); });
    a.setAttribute('href', B + '/wa_go.php?' + p.toString());
  }
  // At the moment of the click, so buttons added later (popups, page builders) are covered too.
  document.addEventListener('click', function (e) { var a = e.target && e.target.closest ? e.target.closest('a[href]') : null; if (a) route(a); }, true);
  document.addEventListener('auxclick', function (e) { var a = e.target && e.target.closest ? e.target.closest('a[href]') : null; if (a) route(a); }, true);
})();
