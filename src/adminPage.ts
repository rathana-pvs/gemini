export const ADMIN_PAGE = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gemini Key Router</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --fg:#1b1f24; --muted:#687080; --line:#e3e6ea; --accent:#2f6fed;
          --ok:#1a7f37; --warn:#9a6700; --bad:#cf222e; --chip:#eef1f5; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0f1216; --card:#171b21; --fg:#e6e9ee; --muted:#8b94a3;
          --line:#2a3039; --accent:#5b8cff; --ok:#3fb950; --warn:#d29922; --bad:#f85149; --chip:#222831; } }
  * { box-sizing:border-box } body { margin:0; background:var(--bg); color:var(--fg);
    font:14px/1.45 system-ui, -apple-system, Segoe UI, Roboto, sans-serif }
  header { display:flex; gap:12px; align-items:center; padding:14px 20px; border-bottom:1px solid var(--line); background:var(--card) }
  header h1 { font-size:16px; margin:0; flex:1 } main { padding:20px; max-width:1200px; margin:0 auto; display:grid; gap:20px }
  [hidden] { display:none !important }
  nav { max-width:1200px; margin:0 auto; padding:16px 20px 0 }
  nav button[aria-pressed="true"] { color:var(--accent); border-color:var(--accent) }
  section { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px }
  h2 { font-size:14px; margin:0 0 12px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted) }
  table { width:100%; border-collapse:collapse } th, td { text-align:left; padding:8px 6px; border-bottom:1px solid var(--line); vertical-align:top }
  th { color:var(--muted); font-weight:500; font-size:12px } .wrap { overflow-x:auto }
  input, select, button { font:inherit; color:inherit } input, select { background:var(--bg); border:1px solid var(--line); border-radius:6px; padding:6px 8px }
  button { background:var(--chip); border:1px solid var(--line); border-radius:6px; padding:5px 10px; cursor:pointer }
  button.primary { background:var(--accent); color:#fff; border-color:var(--accent) } button:hover { filter:brightness(1.07) }
  .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center } .muted { color:var(--muted) } .mono { font-family:ui-monospace, monospace }
  .pill { display:inline-block; padding:1px 8px; border-radius:99px; font-size:12px; background:var(--chip) }
  .active{color:var(--ok)} .cooling,.exhausted,.breaker_open{color:var(--warn)} .invalid,.disabled{color:var(--bad)}
  .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px }
  .stat { background:var(--bg); border-radius:8px; padding:10px 12px } .stat b { display:block; font-size:22px }
  .tok { background:var(--bg); border:1px dashed var(--accent); padding:10px; border-radius:8px; word-break:break-all }
  textarea { width:100%; min-height:70px; background:var(--bg); color:inherit; border:1px solid var(--line); border-radius:6px; padding:8px; font:12px ui-monospace, monospace }
  #login { max-width:420px; margin:80px auto }
</style>
</head>
<body>
<div id="login" hidden>
  <section>
    <h2>Admin sign-in</h2>
    <p class="muted">Enter the ADMIN_TOKEN from your .env.</p>
    <div class="row"><input id="tokenInput" type="password" style="flex:1" placeholder="Admin token"><button class="primary" onclick="saveToken()">Open</button></div>
    <p id="loginMsg" style="color:var(--bad); margin:10px 0 0"></p>
  </section>
</div>
<div id="appRoot" hidden>
<header><h1>Gemini Key Router</h1><span class="muted" id="updated"></span><button onclick="refresh()">Refresh</button><button onclick="logout()">Sign out</button></header>
<nav class="row" aria-label="Management">
  <button id="geminiTab" aria-pressed="true" onclick="showManagement('gemini')">Gemini</button>
  <button id="proxiesTab" aria-pressed="false" onclick="showManagement('proxies')">Proxies</button>
</nav>
<main id="geminiView">
  <section><div class="stats" id="stats"></div></section>

  <section>
    <h2>API keys</h2>
    <div class="wrap"><table>
      <thead><tr><th>#</th><th>Key</th><th>Project</th><th>Tier / prio</th><th>Status</th><th>Today</th><th>Live (per model)</th><th></th></tr></thead>
      <tbody id="keys"></tbody>
    </table></div>
    <h2 style="margin-top:18px">Add keys</h2>
    <div class="row" style="margin-bottom:8px">
      <input id="kLabel" placeholder="Label">
      <input id="kProject" placeholder="GCP project id">
      <select id="kTier"><option>free</option><option>paid</option></select>
      <input id="kPrio" type="number" value="0" style="width:80px" title="Priority (higher first)">
    </div>
    <textarea id="kKeys" placeholder="One API key per line (all get the settings above)"></textarea>
    <div class="row" style="margin-top:8px">
      <input id="kLimits" class="mono" style="flex:1" placeholder='Optional limits JSON, e.g. {"default":{"rpm":10,"tpm":250000,"rpd":250}}'>
      <button class="primary" onclick="addKeys()">Add</button>
    </div>
    <p class="muted" id="kMsg"></p>
  </section>

  <section>
    <h2>Clients (gateway tokens)</h2>
    <div class="wrap"><table><thead><tr><th>#</th><th>Name</th><th>RPM limit</th><th>Enabled</th><th></th></tr></thead><tbody id="clients"></tbody></table></div>
    <div class="row" style="margin-top:10px"><input id="cName" placeholder="Client name"><input id="cRpm" type="number" placeholder="RPM (optional)" style="width:140px"><button class="primary" onclick="addClient()">Create token</button></div>
    <div id="newToken"></div>
  </section>

  <section>
    <h2>Usage today</h2>
    <div class="row" style="align-items:flex-start; gap:24px">
      <div style="flex:1; min-width:260px"><table><thead><tr><th>Client</th><th>Requests</th><th>Tokens</th><th>Errors</th></tr></thead><tbody id="uClient"></tbody></table></div>
      <div style="flex:1; min-width:260px"><table><thead><tr><th>Model</th><th>Requests</th><th>Tokens</th><th>Errors</th></tr></thead><tbody id="uModel"></tbody></table></div>
    </div>
  </section>
</main>
<main id="proxiesView" hidden>
  <section>
    <h2>Outbound proxy pool</h2>
    <p class="muted" id="proxyMode"></p>
    <div class="wrap"><table>
      <thead><tr><th>Label</th><th>Endpoint</th><th>Priority</th><th>Status</th><th>Last used</th><th>Actions</th></tr></thead>
      <tbody id="proxyRows"></tbody>
    </table></div>
    <h2 style="margin-top:18px">Add a proxy</h2>
    <form class="row" id="proxyForm">
      <input id="proxyLabel" aria-label="Proxy label" maxlength="100" placeholder="Label">
      <input id="proxyUrl" aria-label="HTTP or HTTPS proxy URL" type="password" autocomplete="off" required placeholder="Proxy URL" style="flex:1; min-width:180px">
      <input id="proxyPriority" aria-label="Proxy priority" type="number" value="0" required style="width:95px">
      <button class="primary">Add proxy</button>
    </form>
    <div class="row" style="margin-top:12px">
      <button id="webshareImport" onclick="importWebshare()">Import from Webshare</button>
      <span class="muted" id="webshareHint"></span>
    </div>
    <p id="proxyMsg" role="status"></p>
  </section>
</main>
</div>
<script>
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (n) => Number(n || 0).toLocaleString();
let token = ''; try { token = localStorage.getItem('gkr_admin') || ''; } catch {}

async function api(path, opts = {}) {
  const res = await fetch('/admin/api' + path, { ...opts, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
  if (res.status === 401) { logout(); throw new Error('unauthorized'); }
  return res.json();
}
function saveToken() { token = $('tokenInput').value.trim().replace(/^ADMIN_TOKEN=/, '').replace(/^["']|["']$/g, ''); try { localStorage.setItem('gkr_admin', token); } catch {} start(); }
function logout() { token = ''; management = 'gemini'; $('geminiView').hidden = false; $('proxiesView').hidden = true; $('geminiTab').setAttribute('aria-pressed', 'true'); $('proxiesTab').setAttribute('aria-pressed', 'false'); try { localStorage.removeItem('gkr_admin'); } catch {} $('appRoot').hidden = true; $('login').hidden = false; }

let management = 'gemini';
let proxyEntries = [];

function showManagement(view) {
  management = view;
  for (const name of ['gemini', 'proxies']) {
    $(name + 'Tab').setAttribute('aria-pressed', String(name === view));
    $(name + 'View').hidden = name !== view;
  }
  refresh().catch((error) => { if (view === 'proxies') $('proxyMsg').textContent = error.message; });
}

async function refreshProxies() {
  const data = await api('/proxies');
  if (!Array.isArray(data.proxies)) throw new Error('Could not load proxies. Check that the database schema is up to date.');
  proxyEntries = data.proxies;
  $('proxyMode').textContent = data.routingEnabled ? 'Gemini requests use the proxy pool.' : 'Gemini connects directly. Set USE_PROXY_POOL=true on the server to enable routing.';
  $('webshareImport').disabled = !data.webshareConfigured || importing;
  $('webshareHint').textContent = data.webshareConfigured ? '' : 'Set WEBSHARE_API_KEY on the server to enable importing.';
  $('proxyRows').innerHTML = proxyEntries.map((p) => {
    const status = !p.enabled ? 'disabled' : p.cooldownUntil > Date.now() ? 'cooling' : 'active';
    const lastUsed = p.lastUsedAt ? new Date(p.lastUsedAt).toLocaleString() : '—';
    return '<tr><td>' + esc(p.label || '—') + '</td><td class="mono">' + esc(p.origin) + '</td><td>' + p.priority +
      '</td><td><span class="pill ' + status + '">' + status + '</span></td><td>' + esc(lastUsed) +
      '</td><td><div class="row"><button onclick="editProxy(' + p.id + ')">Edit</button><button onclick="toggleProxy(' + p.id + ',' + !p.enabled + ')">' +
      (p.enabled ? 'Disable' : 'Enable') + '</button><button onclick="deleteProxy(' + p.id + ')">Delete</button></div></td></tr>';
  }).join('') || '<tr><td colspan="6">No proxies in the pool.</td></tr>';
}

async function proxyAction(path, method, body) {
  const msg = $('proxyMsg');
  msg.textContent = '';
  try {
    const result = await api(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    if (result.error) throw new Error(typeof result.error === 'string' ? result.error : 'Proxy action failed');
    return result;
  } catch (error) {
    msg.textContent = error.message;
  }
}

$('proxyForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = await proxyAction('/proxies', 'POST', {
    url: $('proxyUrl').value.trim(),
    label: $('proxyLabel').value.trim(),
    priority: Number($('proxyPriority').value),
  });
  if (result) {
    $('proxyForm').reset();
    await refreshProxies();
  }
});

async function editProxy(id) {
  const proxy = proxyEntries.find((entry) => entry.id === id);
  if (!proxy) return;
  const label = prompt('Proxy label', proxy.label);
  if (label === null) return;
  const priority = prompt('Priority (higher is used first)', proxy.priority);
  if (priority === null) return;
  if (await proxyAction('/proxies/' + id, 'PATCH', { label, priority: Number(priority) })) await refreshProxies();
}

async function toggleProxy(id, enabled) {
  if (await proxyAction('/proxies/' + id, 'PATCH', { enabled })) await refreshProxies();
}

async function deleteProxy(id) {
  if (confirm('Delete proxy #' + id + '?') && await proxyAction('/proxies/' + id, 'DELETE')) await refreshProxies();
}

let importing = false;
async function importWebshare() {
  if (importing) return;
  importing = true;
  $('webshareImport').disabled = true;
  try {
    const result = await proxyAction('/proxies/import/webshare', 'POST');
    if (result) $('proxyMsg').textContent = 'Imported ' + result.added + '. Already present: ' + result.alreadyPresent + '.';
  } finally {
    importing = false;
    await refreshProxies();
  }
}

async function refresh() {
  if (management === 'proxies') return refreshProxies();
  const [keys, clients, usage] = await Promise.all([api('/keys'), api('/clients'), api('/usage')]);
  const counts = keys.reduce((a, k) => (a[k.status] = (a[k.status] || 0) + 1, a), {});
  const reqs = keys.reduce((a, k) => a + k.today.requests, 0), toks = keys.reduce((a, k) => a + k.today.tokens, 0);
  $('stats').innerHTML = [['Keys', keys.length], ['Active', counts.active || 0], ['Cooling / exhausted', (counts.cooling||0) + (counts.exhausted||0) + (counts.breaker_open||0)],
    ['Invalid / disabled', (counts.invalid||0) + (counts.disabled||0)], ['Requests today', fmt(reqs)], ['Tokens today', fmt(toks)]]
    .map(([l, v]) => '<div class="stat"><span class="muted">' + l + '</span><b>' + v + '</b></div>').join('');

  $('keys').innerHTML = keys.map((k) => {
    if (k.id === editing) return editRow(k);
    const live = k.models.map((m) => {
      const L = m.limits || {}; const part = (v, lim) => lim ? v + '/' + lim : v;
      return '<div class="mono" style="font-size:12px">' + esc(m.model) + ': rpm ' + part(m.rpm, L.rpm) + ' · rpd ' + part(m.rpd, L.rpd) + '</div>';
    }).join('');
    const detail = [
      ...k.cooling.map((c) => 'cooling ' + esc(c.model) + ' ' + c.secondsLeft + 's'),
      ...k.exhausted.map((m) => 'daily quota out: ' + esc(m)),
      k.breakerSecondsLeft ? 'breaker ' + k.breakerSecondsLeft + 's' : '',
      k.invalidReason ? esc(k.invalidReason) : '',
      k.lastError ? 'last error: ' + esc(k.lastError) : '',
    ].filter(Boolean).map((s) => '<div class="muted" style="font-size:12px">' + s + '</div>').join('');
    return '<tr><td>' + k.id + '</td><td><div>' + esc(k.label || '—') + '</div><div class="mono muted">…' + esc(k.last4) + '</div></td>' +
      '<td>' + esc(k.project || '—') + '</td><td>' + esc(k.tier) + ' / ' + k.priority + '</td>' +
      '<td><span class="pill ' + k.status + '">' + k.status + '</span>' + detail + '</td>' +
      '<td>' + fmt(k.today.requests) + ' req<br><span class="muted">' + fmt(k.today.tokens) + ' tok · ' + fmt(k.today.errors) + ' err</span></td>' +
      '<td>' + (live || '<span class="muted">—</span>') + '</td>' +
      '<td class="row"><button onclick="editKey(' + k.id + ')">Edit</button><button onclick="toggleKey(' + k.id + ',' + !k.enabled + ')">' + (k.enabled ? 'Pause' : 'Enable') + '</button>' +
      '<button onclick="keyAction(' + k.id + ',\\'test\\')">Test</button><button onclick="keyAction(' + k.id + ',\\'reset\\')">Reset</button>' +
      '<button onclick="delKey(' + k.id + ')">Delete</button></td></tr>';
  }).join('') || '<tr><td colspan="8" class="muted">No keys yet — add some below.</td></tr>';

  $('clients').innerHTML = clients.map((c) => '<tr><td>' + c.id + '</td><td>' + esc(c.name) + '</td><td>' + (c.rpm ?? '—') + '</td><td>' + (c.enabled ? 'yes' : 'no') + '</td>' +
    '<td class="row"><button onclick="showToken(' + c.id + ')">Show token</button><button onclick="regenToken(' + c.id + ')">New token</button>' +
    '<button onclick="toggleClient(' + c.id + ',' + !c.enabled + ')">' + (c.enabled ? 'Disable' : 'Enable') + '</button><button onclick="delClient(' + c.id + ')">Delete</button></td></tr>').join('')
    || '<tr><td colspan="5" class="muted">No clients yet — create a token so apps can call the gateway.</td></tr>';

  const urow = (r) => '<tr><td>' + esc(r.name ?? '—') + '</td><td>' + fmt(r.requests) + '</td><td>' + fmt(r.tokens) + '</td><td>' + fmt(r.errors) + '</td></tr>';
  $('uClient').innerHTML = usage.byClient.map(urow).join('') || '<tr><td colspan="4" class="muted">No traffic yet</td></tr>';
  $('uModel').innerHTML = usage.byModel.map(urow).join('') || '<tr><td colspan="4" class="muted">No traffic yet</td></tr>';
  $('updated').textContent = 'Updated ' + new Date().toLocaleTimeString();
}

async function addKeys() {
  const keys = $('kKeys').value.split(/\\s+/).map((s) => s.trim()).filter(Boolean);
  if (!keys.length) return;
  let limits; const lt = $('kLimits').value.trim();
  if (lt) { try { limits = JSON.parse(lt); } catch { $('kMsg').textContent = 'Limits is not valid JSON'; return; } }
  const base = { label: $('kLabel').value, project: $('kProject').value, tier: $('kTier').value, priority: Number($('kPrio').value || 0), limits };
  const r = await api('/keys', { method: 'POST', body: JSON.stringify({ keys: keys.map((key) => ({ ...base, key })) }) });
  $('kMsg').textContent = 'Added ' + (r.added?.length || 0) + ', duplicates ' + (r.duplicates || 0) + (r.errors?.length ? ', errors: ' + r.errors.join('; ') : '') + (r.error ? r.error : '');
  $('kKeys').value = ''; refresh();
}
let editing = null;
function editRow(k) {
  const limits = Object.keys(k.limits || {}).length ? JSON.stringify(k.limits) : '';
  return '<tr><td>' + k.id + '</td>' +
    '<td><input id="eLabel" placeholder="Label" value="' + esc(k.label) + '" style="width:140px"><div class="mono muted">…' + esc(k.last4) + '</div></td>' +
    '<td><input id="eProject" placeholder="GCP project id" value="' + esc(k.project || '') + '" style="width:140px"></td>' +
    '<td><select id="eTier"><option' + (k.tier === 'free' ? ' selected' : '') + '>free</option><option' + (k.tier === 'paid' ? ' selected' : '') + '>paid</option></select>' +
    '<input id="ePrio" type="number" value="' + k.priority + '" style="width:70px" title="Priority"></td>' +
    '<td colspan="3"><input id="eLimits" class="mono" style="width:100%" placeholder=\\'Limits JSON (optional), e.g. {"default":{"rpm":10,"rpd":250}}\\' value="' + esc(limits) + '"><div class="muted" id="eMsg" style="font-size:12px"></div></td>' +
    '<td class="row"><button class="primary" onclick="saveKey(' + k.id + ')">Save</button><button onclick="cancelEdit()">Cancel</button></td></tr>';
}
function editKey(id) { editing = id; refresh(); }
function cancelEdit() { editing = null; refresh(); }
async function saveKey(id) {
  let limits = {}; const lt = $('eLimits').value.trim();
  if (lt) { try { limits = JSON.parse(lt); } catch { $('eMsg').textContent = 'Limits is not valid JSON'; return; } }
  const r = await api('/keys/' + id, { method: 'PATCH', body: JSON.stringify({
    label: $('eLabel').value.trim(), project: $('eProject').value.trim() || null,
    tier: $('eTier').value, priority: Number($('ePrio').value || 0), limits }) });
  if (r.error) { $('eMsg').textContent = r.error; return; }
  editing = null; refresh();
}
async function toggleKey(id, enabled) { await api('/keys/' + id, { method: 'PATCH', body: JSON.stringify({ enabled }) }); refresh(); }
async function keyAction(id, action) { const r = await api('/keys/' + id + '/' + action, { method: 'POST' }); if (action === 'test') alert(r.ok ? 'Key works' : 'Key test failed: ' + (r.status || '') + ' ' + (r.body || r.error || '')); refresh(); }
async function delKey(id) { if (confirm('Delete key #' + id + '?')) { await api('/keys/' + id, { method: 'DELETE' }); refresh(); } }
async function addClient() {
  const name = $('cName').value.trim(); if (!name) return;
  const r = await api('/clients', { method: 'POST', body: JSON.stringify({ name, rpm: $('cRpm').value || null }) });
  renderToken(name, r.token, 'New token');
  $('cName').value = ''; $('cRpm').value = ''; refresh();
}
const clientName = (id) => { const el = [...document.querySelectorAll('#clients tr')].find((tr) => tr.cells[0]?.textContent === String(id)); return el ? el.cells[1].textContent : '#' + id; };
function renderToken(name, token, title) {
  $('newToken').innerHTML = '<p>' + esc(title) + ' for <b>' + esc(name) + '</b>:</p>' +
    '<div class="row"><div class="tok mono" style="flex:1">' + esc(token) + '</div><button onclick="copyToken(this)" data-token="' + esc(token) + '">Copy</button><button onclick="hideToken()">Hide</button></div>';
}
function hideToken() { $('newToken').innerHTML = ''; }
async function copyToken(btn) {
  try { await navigator.clipboard.writeText(btn.dataset.token); btn.textContent = 'Copied'; }
  catch { btn.textContent = 'Copy failed: select the text'; }
  setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
}
async function showToken(id) {
  const r = await api('/clients/' + id + '/token');
  if (r.token) renderToken(clientName(id), r.token, 'Token');
  else $('newToken').innerHTML = '<p class="muted">' + esc(r.error || 'Token not available') + '</p>';
}
async function regenToken(id) {
  if (!confirm('Create a new token for ' + clientName(id) + '? The old token stops working immediately.')) return;
  const r = await api('/clients/' + id + '/regenerate', { method: 'POST' });
  if (r.token) renderToken(clientName(id), r.token, 'New token');
  refresh();
}
async function toggleClient(id, enabled) { await api('/clients/' + id, { method: 'PATCH', body: JSON.stringify({ enabled }) }); refresh(); }
async function delClient(id) { if (confirm('Delete client #' + id + '? Its token stops working.')) { await api('/clients/' + id, { method: 'DELETE' }); refresh(); } }

let timer;
async function start() {
  if (!token) return logout();
  $('loginMsg').textContent = '';
  try { await refresh(); } catch (e) {
    logout();
    $('loginMsg').textContent = e.message === 'unauthorized'
      ? 'Wrong admin token. Copy the full ADMIN_TOKEN value from .env (32 characters, no spaces).'
      : 'Could not load data: ' + e.message;
    return;
  }
  $('login').hidden = true; $('appRoot').hidden = false;
  clearInterval(timer); timer = setInterval(() => { if (editing === null) refresh().catch(() => {}); }, 5000);
}
$('tokenInput').addEventListener('keydown', (e) => e.key === 'Enter' && saveToken());
start();
</script>
</body>
</html>`;
