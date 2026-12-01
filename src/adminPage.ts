// The admin console: one self-contained page (no build step), served at /admin.
// String.raw keeps backslashes in the page's script as written. Do not use backticks or ${ inside.
export const ADMIN_PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Central Server · Admin</title>
<style>
  :root {
    --bg:#f5f6f8; --panel:#ffffff; --sunk:#f0f2f5; --fg:#16191d; --muted:#626b78; --faint:#8a93a0;
    --line:#e2e5ea; --line-strong:#d0d5dc; --accent:#2b62e3; --accent-soft:#e8efff; --accent-fg:#ffffff;
    --ok:#1a7f37; --ok-soft:#e6f4ea; --warn:#8a5a00; --warn-soft:#fff4d6; --bad:#c62828; --bad-soft:#fde8e8;
    --info:#5b4bc4; --info-soft:#efecff;
    --radius:10px; --shadow:0 1px 2px rgba(16,24,40,.06), 0 1px 3px rgba(16,24,40,.08);
  }
  @media (prefers-color-scheme: dark) { :root {
    --bg:#0e1114; --panel:#161a1f; --sunk:#1c2128; --fg:#e7eaee; --muted:#9aa3af; --faint:#717b88;
    --line:#262c34; --line-strong:#323a44; --accent:#6d95ff; --accent-soft:#1c2a4a; --accent-fg:#0b0f17;
    --ok:#4cc26b; --ok-soft:#15301e; --warn:#e0b04a; --warn-soft:#33290f; --bad:#ff6b6b; --bad-soft:#3a1717;
    --info:#a396ff; --info-soft:#262046; --shadow:none;
  } }
  * { box-sizing:border-box }
  html, body { margin:0; height:100% }
  body { background:var(--bg); color:var(--fg); font:14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; -webkit-font-smoothing:antialiased }
  [hidden] { display:none !important }
  a { color:var(--accent) }
  .mono { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12.5px }
  .muted { color:var(--muted) } .faint { color:var(--faint) } .small { font-size:12.5px }
  .nowrap { white-space:nowrap }

  /* shell */
  .shell { display:grid; grid-template-columns:232px 1fr; min-height:100vh }
  aside { background:var(--panel); border-right:1px solid var(--line); padding:18px 12px; position:sticky; top:0; height:100vh; display:flex; flex-direction:column; gap:4px }
  .brand { display:flex; align-items:center; gap:10px; padding:4px 10px 18px }
  .brand-mark { width:28px; height:28px; border-radius:8px; background:var(--accent); color:var(--accent-fg); display:grid; place-items:center; font-weight:700; font-size:13px }
  .brand b { display:block; font-size:14px } .brand span { font-size:12px; color:var(--muted) }
  .nav-label { font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--faint); padding:14px 10px 6px }
  .nav a { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:7px 10px; border-radius:7px; color:var(--fg); text-decoration:none }
  .nav a:hover { background:var(--sunk) }
  .nav a[aria-current="page"] { background:var(--accent-soft); color:var(--accent); font-weight:600 }
  .nav .count { font-size:12px; color:var(--muted); font-variant-numeric:tabular-nums }
  .nav a[aria-current="page"] .count { color:var(--accent) }
  .aside-foot { margin-top:auto; padding:10px; display:flex; flex-direction:column; gap:8px }
  main { min-width:0 }
  .topbar { display:flex; align-items:center; gap:12px; padding:18px 28px; border-bottom:1px solid var(--line); background:var(--panel); position:sticky; top:0; z-index:5 }
  .topbar h1 { font-size:18px; margin:0; flex:1 }
  .page { padding:24px 28px 48px; display:grid; gap:20px; max-width:1320px }
  .page > *, .grid-2 > * { min-width:0 }
  .card { min-width:0 }
  .card-head .toolbar { flex:1 1 auto; justify-content:flex-end }
  .card-head input[type="search"] { width:220px; max-width:100% }
  .page-intro { margin:-6px 0 0; color:var(--muted); max-width:760px }

  /* cards & tables */
  .card { background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); box-shadow:var(--shadow) }
  .card-head { display:flex; align-items:center; gap:12px; padding:14px 16px; border-bottom:1px solid var(--line); flex-wrap:wrap }
  .card-head h2 { font-size:14px; margin:0; flex:1 }
  .card-head p { margin:2px 0 0; font-size:12.5px; color:var(--muted); font-weight:400 }
  .card-body { padding:16px }
  .table-wrap { overflow-x:auto }
  table { width:100%; border-collapse:collapse }
  th { text-align:left; font-weight:500; font-size:12px; color:var(--muted); padding:9px 14px; border-bottom:1px solid var(--line); background:var(--sunk); white-space:nowrap }
  td { padding:11px 14px; border-bottom:1px solid var(--line); vertical-align:top }
  tr:last-child td { border-bottom:0 }
  td.num, th.num { text-align:right; font-variant-numeric:tabular-nums }
  .empty { padding:36px 16px; text-align:center; color:var(--muted) }
  .sub { display:block; font-size:12px; color:var(--muted) }
  .actions { display:flex; gap:6px; justify-content:flex-end; align-items:center; flex-wrap:nowrap }
  .menu { position:relative }
  .menu summary { list-style:none; cursor:pointer; padding:3px 9px; border:1px solid var(--line-strong); border-radius:7px; font-size:12.5px; font-weight:500; background:var(--panel); user-select:none }
  .menu summary::-webkit-details-marker { display:none }
  .menu summary:hover { background:var(--sunk) }
  .menu[open] summary { background:var(--sunk) }
  .menu-list { position:fixed; z-index:40; min-width:170px; background:var(--panel); border:1px solid var(--line); border-radius:9px; box-shadow:0 10px 30px rgba(0,0,0,.18); padding:4px; display:grid }
  .menu-list button { text-align:left; background:none; border:0; padding:7px 10px; border-radius:6px; cursor:pointer; font-size:13px }
  .menu-list button:hover { background:var(--sunk) }
  .menu-list button.danger { color:var(--bad) }
  .menu-list hr { border:0; border-top:1px solid var(--line); margin:4px 2px }
  td.who { min-width:170px }

  /* stats */
  .stats { display:grid; grid-template-columns:repeat(auto-fill, minmax(180px, 1fr)); gap:14px }
  .stat { padding:14px 16px }
  .stat .label { font-size:12.5px; color:var(--muted) }
  .stat .value { font-size:26px; font-weight:650; letter-spacing:-.01em; font-variant-numeric:tabular-nums; margin-top:2px }
  .stat .hint { font-size:12px; color:var(--faint) }
  .grid-2 { display:grid; grid-template-columns:repeat(auto-fit, minmax(380px, 1fr)); gap:20px }

  /* controls */
  input, select, textarea, button { font:inherit; color:inherit }
  input, select, textarea { background:var(--panel); border:1px solid var(--line-strong); border-radius:7px; padding:7px 10px; min-width:0 }
  input:focus, select:focus, textarea:focus { outline:2px solid var(--accent); outline-offset:-1px; border-color:transparent }
  textarea { width:100%; min-height:96px; resize:vertical }
  .btn { display:inline-flex; align-items:center; gap:6px; background:var(--panel); border:1px solid var(--line-strong); border-radius:7px; padding:6px 12px; cursor:pointer; white-space:nowrap; font-weight:500 }
  .btn:hover { background:var(--sunk) }
  .btn:focus-visible { outline:2px solid var(--accent); outline-offset:1px }
  .btn.primary { background:var(--accent); border-color:var(--accent); color:var(--accent-fg) }
  .btn.primary:hover { filter:brightness(1.06) }
  .btn.danger { color:var(--bad) }
  .btn.ghost { border-color:transparent; background:transparent }
  .btn.ghost:hover { background:var(--sunk) }
  .btn.sm { padding:3px 9px; font-size:12.5px }
  .btn:disabled { opacity:.5; cursor:not-allowed }
  .toolbar { display:flex; gap:8px; align-items:center; flex-wrap:wrap }
  .seg { display:inline-flex; border:1px solid var(--line-strong); border-radius:7px; overflow:hidden }
  .seg button { border:0; background:var(--panel); padding:5px 12px; cursor:pointer; border-right:1px solid var(--line-strong) }
  .seg button:last-child { border-right:0 }
  .seg button[aria-pressed="true"] { background:var(--accent-soft); color:var(--accent); font-weight:600 }

  /* pills */
  .pill { display:inline-flex; align-items:center; gap:5px; padding:1px 9px; border-radius:99px; font-size:12px; font-weight:500; background:var(--sunk); color:var(--muted); white-space:nowrap }
  .pill::before { content:""; width:6px; height:6px; border-radius:50%; background:currentColor }
  .pill.ok { background:var(--ok-soft); color:var(--ok) }
  .pill.warn { background:var(--warn-soft); color:var(--warn) }
  .pill.bad { background:var(--bad-soft); color:var(--bad) }
  .pill.info { background:var(--info-soft); color:var(--info) }
  .pill.plain::before { display:none }
  .cc { display:inline-block; min-width:28px; text-align:center; padding:0 5px; border-radius:5px; background:var(--sunk); font-size:12px; font-weight:600; letter-spacing:.03em }

  /* attention list */
  .attention { list-style:none; margin:0; padding:0 }
  .attention li { display:flex; gap:10px; align-items:center; padding:10px 16px; border-bottom:1px solid var(--line) }
  .attention li:last-child { border-bottom:0 }

  /* dialog */
  dialog { border:1px solid var(--line); border-radius:12px; padding:0; width:min(560px, calc(100vw - 32px)); background:var(--panel); color:var(--fg); box-shadow:0 20px 50px rgba(0,0,0,.25) }
  dialog::backdrop { background:rgba(10,14,20,.45) }
  .dlg-head { padding:16px 20px 0 } .dlg-head h3 { margin:0; font-size:16px }
  .dlg-head p { margin:6px 0 0; color:var(--muted) }
  .dlg-body { padding:16px 20px; display:grid; gap:14px; max-height:65vh; overflow:auto }
  .dlg-foot { padding:14px 20px; border-top:1px solid var(--line); display:flex; gap:8px; justify-content:flex-end; align-items:center }
  .dlg-foot .err { color:var(--bad); flex:1; font-size:13px }
  .field { display:grid; gap:5px } .field > span { font-size:13px; font-weight:500 }
  .field small { color:var(--muted); font-size:12px }
  .field-row { display:grid; grid-template-columns:repeat(auto-fit, minmax(140px, 1fr)); gap:12px }
  .secret { display:flex; gap:8px; align-items:stretch }
  .secret code { flex:1; background:var(--sunk); border:1px dashed var(--accent); border-radius:8px; padding:10px 12px; word-break:break-all; font-family:ui-monospace, monospace; font-size:13px }
  .timeline { list-style:none; margin:0; padding:0; display:grid; gap:10px }
  .timeline li { display:grid; grid-template-columns:150px 1fr; gap:10px; font-size:13px }

  /* toast */
  #toasts { position:fixed; right:20px; bottom:20px; display:grid; gap:8px; z-index:50 }
  .toast { background:var(--fg); color:var(--bg); padding:10px 14px; border-radius:8px; font-size:13.5px; box-shadow:0 8px 24px rgba(0,0,0,.2); max-width:380px }
  .toast.bad { background:var(--bad); color:#fff }

  /* login */
  .login { min-height:100vh; display:grid; place-items:center; padding:20px }
  .login .card { width:min(420px, 100%); padding:28px }
  .login h1 { margin:14px 0 4px; font-size:20px }

  @media (max-width: 860px) {
    .shell { grid-template-columns:1fr }
    aside { position:static; height:auto; flex-direction:row; flex-wrap:wrap; align-items:center; border-right:0; border-bottom:1px solid var(--line) }
    .nav-label, .aside-foot { display:none } .brand { padding:4px 10px }
    .topbar, .page { padding-left:16px; padding-right:16px }
  }
</style>
</head>
<body>
<div id="login" class="login" hidden>
  <form class="card" id="loginForm">
    <div class="brand-mark">CS</div>
    <h1>Sign in to the admin console</h1>
    <p class="muted">Enter the ADMIN_TOKEN value from the server's .env file.</p>
    <div class="field" style="margin-top:16px"><span>Admin token</span><input id="tokenInput" type="password" autocomplete="current-password" required></div>
    <p id="loginMsg" style="color:var(--bad); min-height:1.5em; margin:10px 0"></p>
    <button class="btn primary" style="width:100%; justify-content:center">Sign in</button>
  </form>
</div>

<div id="app" class="shell" hidden>
  <aside>
    <div class="brand"><div class="brand-mark">CS</div><div><b>Central Server</b><span>anti_bot_browser</span></div></div>
    <nav class="nav" id="nav" aria-label="Sections"></nav>
    <div class="aside-foot">
      <span class="faint small" id="updated"></span>
      <button class="btn sm" id="signOut">Sign out</button>
    </div>
  </aside>
  <main>
    <div class="topbar"><h1 id="title"></h1><div class="toolbar" id="topActions"></div><button class="btn" id="refreshBtn" title="Refresh now">Refresh</button></div>
    <div class="page" id="page"></div>
  </main>
</div>

<dialog id="dlg"><form method="dialog" id="dlgForm"><div class="dlg-head"><h3 id="dlgTitle"></h3><p id="dlgText" hidden></p></div><div class="dlg-body" id="dlgBody"></div><div class="dlg-foot"><span class="err" id="dlgErr"></span><button class="btn" value="cancel" id="dlgCancel" formnovalidate>Cancel</button><button class="btn primary" value="ok" id="dlgOk">Save</button></div></form></dialog>
<div id="toasts" aria-live="polite"></div>

<script>
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const fmt = (n) => Number(n || 0).toLocaleString();
const ago = (t) => {
  if (!t) return 'never';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 0) return 'in ' + dur(-s * 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  return new Date(t).toLocaleDateString();
};
const dur = (ms) => {
  const m = Math.round(ms / 60000);
  if (m < 60) return Math.max(1, m) + ' min';
  const h = Math.round(m / 60);
  return h < 48 ? h + ' h' : Math.round(h / 24) + ' days';
};
const date = (t) => t ? new Date(t).toLocaleString() : '—';
const pill = (kind, text) => '<span class="pill ' + kind + '">' + esc(text) + '</span>';
const cc = (code) => code ? '<span class="cc">' + esc(code) + '</span>' : '<span class="faint">—</span>';
const emptyRow = (cols, text) => '<tr><td colspan="' + cols + '"><div class="empty">' + text + '</div></td></tr>';

// ---- API -------------------------------------------------------------------
let token = ''; try { token = localStorage.getItem('gkr_admin') || ''; } catch {}
async function api(path, opts = {}) {
  const res = await fetch('/admin/api' + path, {
    ...opts,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
  });
  if (res.status === 401) { signOut(); throw new Error('unauthorized'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = typeof data.error === 'string' ? data.error : Array.isArray(data.errors) && data.errors.length ? data.errors.join('; ') : 'Request failed (' + res.status + ')';
    throw new Error(msg);
  }
  return data;
}

// ---- toasts & dialogs --------------------------------------------------------
function toast(text, bad) {
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  el.textContent = text;
  $('toasts').append(el);
  setTimeout(() => el.remove(), bad ? 6000 : 3500);
}

const dlg = $('dlg');
let dlgSubmit = null;
function fieldHtml(f) {
  const id = 'f_' + f.name;
  const common = ' id="' + id + '" name="' + f.name + '"' + (f.required ? ' required' : '') + (f.maxlength ? ' maxlength="' + f.maxlength + '"' : '') +
    (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '') + (f.autocomplete ? ' autocomplete="' + f.autocomplete + '"' : '');
  let input;
  if (f.type === 'textarea') input = '<textarea' + common + (f.mono ? ' class="mono"' : '') + '>' + esc(f.value ?? '') + '</textarea>';
  else if (f.type === 'select') input = '<select' + common + '>' + f.options.map((o) => {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    return '<option value="' + esc(v) + '"' + (String(v) === String(f.value ?? '') ? ' selected' : '') + '>' + esc(l) + '</option>';
  }).join('') + '</select>';
  else input = '<input' + common + ' type="' + (f.type || 'text') + '" value="' + esc(f.value ?? '') + '"' + (f.mono ? ' class="mono"' : '') + '>';
  return '<label class="field"><span>' + esc(f.label) + '</span>' + input + (f.help ? '<small>' + f.help + '</small>' : '') + '</label>';
}
/** Opens a form dialog. onSubmit(values) may throw to show an error and keep the dialog open. */
function openForm({ title, text, fields = [], rows, submit = 'Save', danger = false, html, onSubmit, cancel = 'Cancel' }) {
  $('dlgTitle').textContent = title;
  $('dlgText').hidden = !text; $('dlgText').innerHTML = text || '';
  const groups = rows || fields.map((f) => [f]);
  $('dlgBody').innerHTML = (html || '') + groups.map((g) => g.length > 1 ? '<div class="field-row">' + g.map(fieldHtml).join('') + '</div>' : fieldHtml(g[0])).join('');
  $('dlgBody').hidden = !$('dlgBody').innerHTML;
  $('dlgErr').textContent = '';
  $('dlgOk').textContent = submit; $('dlgOk').hidden = !onSubmit;
  $('dlgOk').className = 'btn ' + (danger ? 'primary danger-fill' : 'primary');
  if (danger) $('dlgOk').style.cssText = 'background:var(--bad);border-color:var(--bad);color:#fff'; else $('dlgOk').style.cssText = '';
  $('dlgCancel').textContent = onSubmit ? cancel : 'Close';
  dlgSubmit = onSubmit || null;
  dlg.showModal();
  const first = $('dlgBody').querySelector('input, textarea, select');
  if (first) first.focus();
}
$('dlgForm').addEventListener('submit', async (event) => {
  if (event.submitter && event.submitter.value === 'cancel') return;
  if (!dlgSubmit) return;
  event.preventDefault();
  const values = Object.fromEntries(new FormData($('dlgForm')).entries());
  $('dlgOk').disabled = true; $('dlgErr').textContent = '';
  try {
    const keepOpen = await dlgSubmit(values);
    if (!keepOpen) dlg.close();
    await render();
  } catch (error) {
    $('dlgErr').textContent = error.message;
  } finally { $('dlgOk').disabled = false; }
});
dlg.addEventListener('close', () => { dlgSubmit = null; });
const confirmAction = (title, text, submit, action) => openForm({ title, text, submit, danger: true, onSubmit: async () => { await action(); } });
const secretHtml = (value) => '<div class="secret"><code>' + esc(value) + '</code><button type="button" class="btn" data-copy="' + esc(value) + '">Copy</button></div>';
function showSecret(title, text, value) { openForm({ title, text, html: secretHtml(value) }); }
document.addEventListener('click', async (event) => {
  const btn = event.target.closest('[data-copy]');
  if (!btn) return;
  try { await navigator.clipboard.writeText(btn.dataset.copy); btn.textContent = 'Copied'; }
  catch { btn.textContent = 'Select and copy'; }
  setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
});
/** Runs an action from a table button, then re-renders. */
async function run(action, done) {
  try { await action(); if (done) toast(done); await render(); }
  catch (error) { if (error.message !== 'unauthorized') toast(error.message, true); }
}

// ---- state & routing ---------------------------------------------------------
const PAGES = [
  { id: 'overview', label: 'Overview', group: '' },
  { id: 'keys', label: 'Gemini keys', group: 'AI gateway' },
  { id: 'usage', label: 'Usage', group: 'AI gateway' },
  { id: 'tokens', label: 'Legacy tokens', group: 'AI gateway' },
  { id: 'users', label: 'Users & devices', group: 'Customers' },
  { id: 'proxies', label: 'Proxies', group: 'Proxy provider' },
  { id: 'leases', label: 'Leases', group: 'Proxy provider' },
  { id: 'sources', label: 'Sources', group: 'Proxy provider' },
];
const state = { counts: {}, proxyFilter: 'all', proxySearch: '', leaseTab: 'active', leaseUser: '', deviceUser: '', usageDay: '' };
const current = () => { const id = location.hash.slice(1); return PAGES.some((p) => p.id === id) ? id : 'overview'; };
function renderNav() {
  let html = '', group = null;
  for (const p of PAGES) {
    if (p.group !== group) { group = p.group; if (group) html += '<div class="nav-label">' + esc(group) + '</div>'; }
    const n = state.counts[p.id];
    html += '<a href="#' + p.id + '"' + (p.id === current() ? ' aria-current="page"' : '') + '><span>' + esc(p.label) + '</span>' +
      (n === undefined ? '' : '<span class="count">' + esc(n) + '</span>') + '</a>';
  }
  $('nav').innerHTML = html;
}
window.addEventListener('hashchange', () => render());

const card = (title, desc, actions, body) => '<section class="card"><div class="card-head"><h2>' + esc(title) +
  (desc ? '<p>' + desc + '</p>' : '') + '</h2>' + (actions || '') + '</div>' + body + '</section>';
const table = (head, rows) => '<div class="table-wrap"><table><thead><tr>' + head.map((h) => {
  const [label, cls] = Array.isArray(h) ? h : [h, ''];
  return '<th' + (cls ? ' class="' + cls + '"' : '') + '>' + label + '</th>';
}).join('') + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
/** Row actions: a few visible buttons plus a "More" menu. Items are [label, onclick, cls?]; null draws a divider. */
const acts = (visible, more) => '<div class="actions">' + visible.join('') + (more && more.length ? '<details class="menu"><summary aria-label="More actions">More</summary><div class="menu-list">' +
  more.map((m) => m ? '<button class="' + (m[2] || '') + '" onclick="this.closest(&quot;details&quot;).open=false; ' + esc(m[1]) + '">' + esc(m[0]) + '</button>' : '<hr>').join('') + '</div></details>' : '') + '</div>';
document.addEventListener('click', (event) => {
  for (const d of document.querySelectorAll('details.menu[open]')) if (!d.contains(event.target)) d.open = false;
});
// Menus sit in scrolling tables, so they are placed against the window: below the button, or above it near the bottom.
document.addEventListener('toggle', (event) => {
  const d = event.target;
  if (!(d instanceof HTMLDetailsElement) || !d.classList.contains('menu') || !d.open) return;
  const list = d.querySelector('.menu-list'), at = d.querySelector('summary').getBoundingClientRect();
  list.style.left = Math.max(8, at.right - list.offsetWidth) + 'px';
  const below = at.bottom + 4, above = at.top - 4 - list.offsetHeight;
  list.style.top = (below + list.offsetHeight > window.innerHeight - 8 && above > 8 ? above : below) + 'px';
}, true);
window.addEventListener('scroll', () => { for (const d of document.querySelectorAll('details.menu[open]')) d.open = false; }, true);
const btn = (label, onclick, cls) => '<button class="btn sm' + (cls ? ' ' + cls : '') + '" onclick="' + esc(onclick) + '">' + esc(label) + '</button>';

// ---- data helpers -------------------------------------------------------------
const keyStatus = { active: ['ok', 'active'], cooling: ['warn', 'cooling'], exhausted: ['warn', 'daily quota used'], breaker_open: ['warn', 'breaker open'], invalid: ['bad', 'invalid'], disabled: ['plain', 'paused'] };
function proxyStatus(p) {
  if (!p.enabled) return ['plain', 'disabled'];
  if (p.holder) return ['info', 'leased'];
  if (p.leaseCoolingUntil > Date.now()) return ['warn', 'resting ' + dur(p.leaseCoolingUntil - Date.now())];
  return ['ok', 'free'];
}
const online = (d) => d.enabled && Date.now() - d.last_seen_at < 5 * 60000;

// ---- pages ---------------------------------------------------------------------
const pages = {};

pages.overview = async () => {
  const [keys, users, devices, proxyData, leases, usage] = await Promise.all([api('/keys'), api('/users'), api('/devices'), api('/proxies'), api('/leases?state=active'), api('/usage')]);
  const proxies = proxyData.proxies;
  const req = keys.reduce((a, k) => a + k.today.requests, 0), tok = keys.reduce((a, k) => a + k.today.tokens, 0);
  const free = proxies.filter((p) => proxyStatus(p)[1] === 'free').length;
  const stats = [
    ['Requests today', fmt(req), fmt(tok) + ' tokens'],
    ['Gemini keys working', keys.filter((k) => k.status === 'active').length + ' / ' + keys.length, 'others resting or off'],
    ['Users', users.filter((u) => u.enabled).length, users.length + ' in total'],
    ['Devices online', devices.filter(online).length, devices.length + ' enrolled'],
    ['Proxies leased', leases.length, proxies.length + ' in the pool'],
    ['Free proxies', free, 'ready to lease'],
  ];
  const attention = [];
  for (const k of keys) if (k.status === 'invalid') attention.push([pill('bad', 'key'), 'Key ' + esc(k.label || '#' + k.id) + ' is invalid: ' + esc(k.invalidReason || ''), '#keys']);
  if (keys.length && !keys.some((k) => k.status === 'active')) attention.push([pill('bad', 'keys'), 'No Gemini key can take requests right now.', '#keys']);
  if (!keys.length) attention.push([pill('warn', 'setup'), 'Add Gemini keys so devices can use AI.', '#keys']);
  if (!free) attention.push([pill('warn', 'proxies'), 'No free proxies. New lease requests will fail until you add or import more.', '#sources']);
  const topUsers = (usage.byUser || []).slice(0, 6);
  return '<div class="stats">' + stats.map(([l, v, h]) => '<div class="card stat"><div class="label">' + l + '</div><div class="value">' + v + '</div><div class="hint">' + h + '</div></div>').join('') + '</div>' +
    '<div class="grid-2">' +
    card('Needs attention', '', '', attention.length ? '<ul class="attention">' + attention.map(([p, t, href]) => '<li>' + p + '<span style="flex:1">' + t + '</span><a href="' + href + '" class="small">Open</a></li>').join('') + '</ul>'
      : '<div class="empty">Everything looks healthy.</div>') +
    card('Top users today', 'Gemini requests by user', '<a class="small" href="#usage">All usage</a>', table(['User', ['Requests', 'num'], ['Tokens', 'num']],
      topUsers.map((u) => '<tr><td>' + esc(u.name) + '</td><td class="num">' + fmt(u.requests) + '</td><td class="num">' + fmt(u.tokens) + '</td></tr>').join('') || emptyRow(3, 'No traffic yet today.'))) +
    '</div>';
};

let keyCache = [];
pages.keys = async () => {
  const keys = keyCache = await api('/keys');
  state.counts.keys = keys.length;
  $('topActions').innerHTML = '<button class="btn primary" onclick="addKeys()">Add keys</button>';
  const rows = keys.map((k) => {
    const [kind, text] = keyStatus[k.status] || ['plain', k.status];
    const detail = [
      ...k.cooling.map((c) => 'cooling ' + esc(c.model) + ' · ' + c.secondsLeft + 's'),
      ...k.exhausted.map((m) => esc(m) + ' daily quota used'),
      k.breakerSecondsLeft ? 'breaker ' + k.breakerSecondsLeft + 's' : '',
      k.invalidReason ? esc(k.invalidReason) : '',
      k.lastError ? 'last error: ' + esc(k.lastError) : '',
    ].filter(Boolean).map((s) => '<span class="sub">' + s + '</span>').join('');
    const live = k.models.map((m) => {
      const L = m.limits || {}; const part = (v, lim) => lim ? v + '/' + lim : v;
      return '<span class="sub mono">' + esc(m.model) + ' · ' + part(m.rpm, L.rpm) + ' rpm · ' + part(m.rpd, L.rpd) + ' rpd</span>';
    }).join('');
    return '<tr><td><b>' + esc(k.label || 'Key #' + k.id) + '</b><span class="sub mono">…' + esc(k.last4) + '</span></td>' +
      '<td>' + esc(k.project || '—') + '<span class="sub">' + esc(k.tier) + ' · priority ' + k.priority + '</span></td>' +
      '<td>' + pill(kind, text) + detail + '</td>' +
      '<td class="num">' + fmt(k.today.requests) + '<span class="sub">' + fmt(k.today.tokens) + ' tok · ' + fmt(k.today.errors) + ' err</span></td>' +
      '<td>' + (live || '<span class="faint">—</span>') + '</td>' +
      '<td>' + acts([btn('Test', 'testKey(' + k.id + ')'), btn('Edit', 'editKey(' + k.id + ')')], [
        ['Clear cooldowns', 'resetKey(' + k.id + ')'], [k.enabled ? 'Pause' : 'Enable', 'toggleKey(' + k.id + ',' + !k.enabled + ')'], null, ['Delete', 'deleteKey(' + k.id + ')', 'danger']]) + '</td></tr>';
  }).join('');
  return '<p class="page-intro">Each request goes to the healthiest key. Keys in the same Google Cloud project share quota, so set the project on every key.</p>' +
    card('Keys', '', '', table(['Key', 'Project', 'Status', ['Today', 'num'], 'Live per model', ''], rows || emptyRow(6, 'No keys yet. Choose Add keys.')));
};
const keyFields = (k = {}) => [
  [{ name: 'label', label: 'Label', value: k.label, maxlength: 100 }, { name: 'project', label: 'Google Cloud project', value: k.project, placeholder: 'my-project-id' }],
  [{ name: 'tier', label: 'Tier', type: 'select', options: ['free', 'paid'], value: k.tier || 'free' }, { name: 'priority', label: 'Priority', type: 'number', value: k.priority ?? 0, help: 'Higher is used first.' }],
  [{ name: 'limits', label: 'Limits (optional JSON)', mono: true, value: k.limits && Object.keys(k.limits).length ? JSON.stringify(k.limits) : '', placeholder: '{"default":{"rpm":10,"rpd":250}}' }],
];
const parseLimits = (text) => { if (!text.trim()) return {}; try { return JSON.parse(text); } catch { throw new Error('Limits is not valid JSON'); } };
function addKeys() {
  openForm({ title: 'Add Gemini keys', submit: 'Add keys',
    rows: [[{ name: 'keys', label: 'API keys', type: 'textarea', mono: true, required: true, placeholder: 'One key per line', autocomplete: 'off' }], ...keyFields()],
    onSubmit: async (v) => {
      const keys = v.keys.split(/\s+/).filter(Boolean);
      const base = { label: v.label, project: v.project, tier: v.tier, priority: Number(v.priority || 0), limits: parseLimits(v.limits) };
      const r = await api('/keys', { method: 'POST', body: { keys: keys.map((key) => ({ ...base, key })) } });
      toast('Added ' + r.added.length + (r.duplicates ? ', ' + r.duplicates + ' already saved' : '') + (r.errors.length ? '. Errors: ' + r.errors.join('; ') : ''));
    } });
}
function editKey(id) {
  const k = keyCache.find((x) => x.id === id); if (!k) return;
  openForm({ title: 'Edit ' + (k.label || 'key #' + id), rows: keyFields(k), onSubmit: async (v) => {
    await api('/keys/' + id, { method: 'PATCH', body: { label: v.label.trim(), project: v.project.trim() || null, tier: v.tier, priority: Number(v.priority || 0), limits: parseLimits(v.limits) } });
    toast('Key saved');
  } });
}
const toggleKey = (id, enabled) => run(() => api('/keys/' + id, { method: 'PATCH', body: { enabled } }), enabled ? 'Key enabled' : 'Key paused');
const resetKey = (id) => run(() => api('/keys/' + id + '/reset', { method: 'POST' }), 'Cooldowns cleared for this project');
const testKey = (id) => run(async () => {
  const r = await api('/keys/' + id + '/test', { method: 'POST' });
  if (r.ok) toast('The key works'); else toast('Key test failed: ' + (r.status || '') + ' ' + (r.body || r.error || ''), true);
});
const deleteKey = (id) => confirmAction('Delete this key?', 'The key is removed from the pool. This can’t be undone.', 'Delete key', () => api('/keys/' + id, { method: 'DELETE' }));

pages.usage = async () => {
  const day = state.usageDay;
  const usage = await api('/usage' + (day ? '?day=' + encodeURIComponent(day) : ''));
  $('topActions').innerHTML = '<input type="date" aria-label="Day" value="' + esc(usage.day) + '" onchange="state.usageDay = this.value; render()">';
  const t = (title, label, rows) => card(title, '', '', table([label, ['Requests', 'num'], ['Tokens', 'num'], ['Errors', 'num']],
    rows.map((r) => '<tr><td>' + esc(r.name ?? '—') + '</td><td class="num">' + fmt(r.requests) + '</td><td class="num">' + fmt(r.tokens) + '</td><td class="num">' + fmt(r.errors) + '</td></tr>').join('') || emptyRow(4, 'No traffic on this day.')));
  return '<p class="page-intro">Gemini usage for ' + esc(usage.day) + ' (Pacific time, when Google resets daily quotas).</p>' +
    '<div class="grid-2">' + t('By user', 'User', usage.byUser || []) + t('By model', 'Model', usage.byModel) + '</div>' + t('By device or token', 'Device / token', usage.byClient);
};

let tokenCache = [];
pages.tokens = async () => {
  const clients = tokenCache = await api('/clients');
  state.counts.tokens = clients.length;
  $('topActions').innerHTML = '<button class="btn primary" onclick="addToken()">New token</button>';
  return '<p class="page-intro">Gateway tokens that are not tied to a user. New anti_bot_browser installs should enroll as devices under Users &amp; devices instead.</p>' +
    card('Tokens', '', '', table(['Name', 'RPM limit', 'Status', 'Created', ''], clients.map((c) => '<tr><td><b>' + esc(c.name) + '</b></td><td>' + (c.rpm ?? '<span class="faint">none</span>') + '</td>' +
      '<td>' + (c.enabled ? pill('ok', 'enabled') : pill('plain', 'disabled')) + '</td><td class="muted">' + date(c.created_at) + '</td>' +
      '<td>' + acts([btn('Show', 'showToken(' + c.id + ')')], [['Replace token', 'regenToken(' + c.id + ')'],
        [c.enabled ? 'Disable' : 'Enable', 'toggleToken(' + c.id + ',' + !c.enabled + ')'], null, ['Delete', 'deleteToken(' + c.id + ')', 'danger']]) + '</td></tr>').join('') || emptyRow(5, 'No legacy tokens.')));
};
function addToken() {
  openForm({ title: 'New gateway token', submit: 'Create', rows: [[{ name: 'name', label: 'Name', required: true, maxlength: 100 }, { name: 'rpm', label: 'Requests per minute', type: 'number', placeholder: 'No limit' }]],
    onSubmit: async (v) => {
      const r = await api('/clients', { method: 'POST', body: { name: v.name.trim(), rpm: v.rpm || null } });
      setTimeout(() => showSecret('Token for ' + v.name, 'Use it as the API key in apps.', r.token));
    } });
}
const tokenName = (id) => (tokenCache.find((c) => c.id === id) || {}).name || '#' + id;
const showToken = (id) => run(async () => { const r = await api('/clients/' + id + '/token'); showSecret('Token for ' + tokenName(id), '', r.token); });
const regenToken = (id) => confirmAction('Replace this token?', 'The old token for ' + esc(tokenName(id)) + ' stops working immediately.', 'Replace token', async () => {
  const r = await api('/clients/' + id + '/regenerate', { method: 'POST' });
  setTimeout(() => showSecret('New token for ' + tokenName(id), '', r.token));
});
const toggleToken = (id, enabled) => run(() => api('/clients/' + id, { method: 'PATCH', body: { enabled } }), enabled ? 'Token enabled' : 'Token disabled');
const deleteToken = (id) => confirmAction('Delete this token?', 'Apps using it stop working.', 'Delete token', () => api('/clients/' + id, { method: 'DELETE' }));

let userCache = [], deviceCache = [];
pages.users = async () => {
  const [users, devices] = await Promise.all([api('/users'), api('/devices')]);
  userCache = users; deviceCache = devices;
  state.counts.users = users.length;
  $('topActions').innerHTML = '<button class="btn primary" onclick="addUser()">New user</button>';
  const shown = state.deviceUser ? devices.filter((d) => String(d.user_id) === state.deviceUser) : devices;
  const userRows = users.map((u) => '<tr><td><b>' + esc(u.name) + '</b><span class="sub">' + esc(u.email || 'no email') + '</span></td>' +
    '<td>' + (u.enabled ? pill('ok', 'active') : pill('plain', 'disabled')) + '</td>' +
    '<td class="num">' + u.devices + '</td><td class="num">' + fmt(u.today.requests) + '<span class="sub">' + fmt(u.today.tokens) + ' tok</span></td>' +
    '<td>' + acts(u.enabled ? [btn('Add device', 'enroll(' + u.id + ')')] : [], [['View leases', "state.leaseUser='" + u.id + "'; location.hash='leases'"],
      ['Edit', 'editUser(' + u.id + ')'], [u.enabled ? 'Disable' : 'Enable', 'toggleUser(' + u.id + ',' + !u.enabled + ')'], null, ['Delete', 'deleteUser(' + u.id + ')', 'danger']]) + '</td></tr>').join('');
  const deviceRows = shown.map((d) => '<tr><td class="who"><b>' + esc(d.name) + '</b><span class="sub mono">' + esc(d.pc_id) + '</span></td><td>' + esc(d.user_name) + '</td>' +
    '<td>' + (!d.enabled ? pill('plain', 'disabled') : online(d) ? pill('ok', 'online') : pill('plain', 'offline')) + '</td>' +
    '<td>' + esc(ago(d.last_seen_at)) + (d.last_ip ? '<span class="sub mono">' + esc(d.last_ip) + '</span>' : '') + '</td>' +
    '<td class="num">' + fmt(d.today.requests) + '<span class="sub">' + fmt(d.today.tokens) + ' tok</span></td>' +
    '<td>' + acts([btn('Edit', 'editDevice(' + d.id + ')')], [[d.enabled ? 'Disable' : 'Enable', 'toggleDevice(' + d.id + ',' + !d.enabled + ')'], null, ['Remove', 'removeDevice(' + d.id + ')', 'danger']]) + '</td></tr>').join('');
  const filter = '<select aria-label="Filter devices by user" onchange="state.deviceUser = this.value; render()"><option value="">All users</option>' +
    users.map((u) => '<option value="' + u.id + '"' + (String(u.id) === state.deviceUser ? ' selected' : '') + '>' + esc(u.name) + '</option>').join('') + '</select>';
  return '<p class="page-intro">A user is a customer. Each of their PCs running anti_bot_browser is a device. To add one, choose Add device and enter the one-time code in the app.</p>' +
    card('Users', '', '', table(['User', 'Status', ['Devices', 'num'], ['Requests today', 'num'], ''], userRows || emptyRow(5, 'No users yet. Choose New user.'))) +
    card('Devices', '', filter, table(['Device', 'User', 'Status', 'Last seen', ['Requests today', 'num'], ''], deviceRows || emptyRow(6, 'No devices yet.')));
};
const userFields = (u = {}) => [[{ name: 'name', label: 'Name', required: true, maxlength: 100, value: u.name }, { name: 'email', label: 'Email', type: 'email', value: u.email, placeholder: 'Optional' }]];
function addUser() {
  openForm({ title: 'New user', submit: 'Create user', rows: userFields(), onSubmit: async (v) => {
    const r = await api('/users', { method: 'POST', body: { name: v.name.trim(), email: v.email.trim() || null } });
    toast('User created'); setTimeout(() => enroll(r.id), 50);
  } });
}
function editUser(id) {
  const u = userCache.find((x) => x.id === id); if (!u) return;
  openForm({ title: 'Edit user', rows: userFields(u), onSubmit: async (v) => { await api('/users/' + id, { method: 'PATCH', body: { name: v.name.trim(), email: v.email.trim() || null } }); toast('User saved'); } });
}
const toggleUser = (id, enabled) => enabled ? run(() => api('/users/' + id, { method: 'PATCH', body: { enabled } }), 'User enabled')
  : confirmAction('Disable this user?', 'All of their devices stop working until you enable the user again. Their leases stay theirs.', 'Disable user', () => api('/users/' + id, { method: 'PATCH', body: { enabled } }));
const deleteUser = (id) => confirmAction('Delete this user?', 'This removes the user and their devices and ends all of their leases. Usage history is kept. This can’t be undone.', 'Delete user', () => api('/users/' + id, { method: 'DELETE' }));
function enroll(id) {
  const u = userCache.find((x) => x.id === id) || { name: 'this user' };
  openForm({ title: 'Add a device for ' + u.name, text: 'Creates a one-time code. Enter it in anti_bot_browser on the PC to connect it.', submit: 'Create code',
    fields: [{ name: 'hours', label: 'Code valid for', type: 'select', value: '24', options: [['1', '1 hour'], ['24', '24 hours'], ['168', '7 days']] }],
    onSubmit: async (v) => {
      const r = await api('/users/' + id + '/enrollments', { method: 'POST', body: { hours: Number(v.hours) } });
      setTimeout(() => showSecret('Enrollment code', 'Works once, until ' + esc(date(r.expires_at)) + '.', r.code));
    } });
}
function editDevice(id) {
  const d = deviceCache.find((x) => x.id === id); if (!d) return;
  openForm({ title: 'Edit device', rows: [[{ name: 'name', label: 'Name', required: true, maxlength: 100, value: d.name }, { name: 'rpm', label: 'Gemini requests per minute', type: 'number', value: d.rpm ?? '', placeholder: 'No limit' }]],
    onSubmit: async (v) => { await api('/devices/' + id, { method: 'PATCH', body: { name: v.name.trim(), rpm: v.rpm ? Number(v.rpm) : null } }); toast('Device saved'); } });
}
const toggleDevice = (id, enabled) => run(() => api('/devices/' + id, { method: 'PATCH', body: { enabled } }), enabled ? 'Device enabled' : 'Device disabled');
const removeDevice = (id) => confirmAction('Remove this device?', 'Its token stops working and the PC has to enroll again. Its leases stay with the user.', 'Remove device', () => api('/devices/' + id, { method: 'DELETE' }));

let proxyCache = [];
pages.proxies = async () => {
  const data = await api('/proxies');
  const proxies = proxyCache = data.proxies;
  state.counts.proxies = proxies.length;
  $('topActions').innerHTML = '<button class="btn" onclick="location.hash=&quot;sources&quot;">Import</button><button class="btn primary" onclick="addProxy()">Add proxy</button>';
  const filters = [['all', 'All'], ['free', 'Free'], ['leased', 'Leased'], ['resting', 'Resting'], ['disabled', 'Disabled']];
  const q = state.proxySearch.toLowerCase();
  const shown = proxies.filter((p) => {
    const s = proxyStatus(p)[1];
    if (state.proxyFilter !== 'all' && !s.startsWith(state.proxyFilter)) return false;
    if (!q) return true;
    return [p.label, p.origin, p.countryCode, p.holder && p.holder.user.name, p.holder && p.holder.profileId].some((v) => String(v || '').toLowerCase().includes(q));
  });
  const count = (f) => f === 'all' ? proxies.length : proxies.filter((p) => proxyStatus(p)[1].startsWith(f)).length;
  const tools = '<div class="toolbar"><div class="seg">' + filters.map(([f, l]) => '<button aria-pressed="' + (state.proxyFilter === f) + '" onclick="state.proxyFilter=&quot;' + f + '&quot;; render()">' + l + ' <span class="faint">' + count(f) + '</span></button>').join('') + '</div>' +
    '<input type="search" placeholder="Search label, country, user…" aria-label="Search proxies" value="' + esc(state.proxySearch) + '" oninput="state.proxySearch=this.value; clearTimeout(window.st); window.st=setTimeout(render, 250)"></div>';
  const rows = shown.map((p) => {
    const [kind, text] = proxyStatus(p);
    const holder = p.holder ? '<b>' + esc(p.holder.user.name) + '</b><span class="sub">' + esc(p.holder.device ? p.holder.device.name : 'no device') + ' · profile ' + esc(p.holder.profileId || '—') + '</span>' : '<span class="faint">—</span>';
    return '<tr><td><b>' + esc(p.label || 'Proxy #' + p.id) + '</b><span class="sub mono">' + esc(p.origin) + '</span></td><td>' + cc(p.countryCode) + '</td>' +
      '<td>' + pill(kind, text) + '</td><td class="who">' + holder + '</td><td class="num">' + p.priority + '</td>' +
      '<td>' + acts([btn('Edit', 'editProxy(' + p.id + ')')], [...(p.holder ? [['Lease history', "openLease('" + p.holder.leaseId + "')"], ['Revoke lease', "revokeLease('" + p.holder.leaseId + "')", 'danger'], null] : []),
        [p.enabled ? 'Disable' : 'Enable', 'toggleProxy(' + p.id + ',' + !p.enabled + ')'], ['Delete', 'deleteProxy(' + p.id + ')', 'danger']]) + '</td></tr>';
  }).join('');
  return '<p class="page-intro">Every proxy belongs to at most one user at a time. A released proxy rests before anyone else can lease it, so it never passes straight from one customer to the next.</p>' +
    card('Proxy pool', '', tools, table(['Proxy', 'Country', 'Status', 'Held by', ['Priority', 'num'], ''], rows || emptyRow(6, proxies.length ? 'No proxies match.' : 'No proxies yet. Add one, or import from a source.')));
};
const proxyFields = (p = {}) => [[{ name: 'label', label: 'Label', value: p.label, maxlength: 100 }, { name: 'country', label: 'Country code', value: p.countryCode || '', placeholder: 'US', maxlength: 2 }, { name: 'priority', label: 'Priority', type: 'number', value: p.priority ?? 0 }]];
function addProxy() {
  openForm({ title: 'Add a proxy', submit: 'Add proxy',
    rows: [[{ name: 'url', label: 'Proxy URL', type: 'password', required: true, mono: true, autocomplete: 'new-password', placeholder: 'http://user:pass@host:port', help: 'HTTP or HTTPS. Stored encrypted; only host and port are shown.' }], ...proxyFields()],
    onSubmit: async (v) => { await api('/proxies', { method: 'POST', body: { url: v.url.trim(), label: v.label.trim(), priority: Number(v.priority || 0), country: v.country.trim() || null } }); toast('Proxy added'); } });
}
function editProxy(id) {
  const p = proxyCache.find((x) => x.id === id); if (!p) return;
  openForm({ title: 'Edit proxy', rows: proxyFields(p), onSubmit: async (v) => {
    await api('/proxies/' + id, { method: 'PATCH', body: { label: v.label.trim(), priority: Number(v.priority || 0), country: v.country.trim() || null } }); toast('Proxy saved');
  } });
}
function toggleProxy(id, enabled) {
  const p = proxyCache.find((x) => x.id === id);
  const action = () => api('/proxies/' + id, { method: 'PATCH', body: { enabled } });
  if (!enabled && p && p.holder) return confirmAction('Disable this proxy?', esc(p.holder.user.name) + ' is using it. Disabling it ends their lease.', 'Disable and end lease', action);
  run(action, enabled ? 'Proxy enabled' : 'Proxy disabled');
}
function deleteProxy(id) {
  const p = proxyCache.find((x) => x.id === id);
  confirmAction('Delete this proxy?', (p && p.holder ? esc(p.holder.user.name) + ' is using it; their lease ends. ' : '') + 'This can’t be undone.', 'Delete proxy', () => api('/proxies/' + id, { method: 'DELETE' }));
}

pages.leases = async () => {
  const users = await api('/users');
  const qs = '?state=' + state.leaseTab + (state.leaseUser ? '&user_id=' + state.leaseUser : '');
  const leases = await api('/leases' + qs);
  if (state.leaseTab === 'active' && !state.leaseUser) state.counts.leases = leases.length;
  const tools = '<div class="toolbar"><div class="seg">' + [['active', 'Active'], ['ended', 'Ended']].map(([t, l]) => '<button aria-pressed="' + (state.leaseTab === t) + '" onclick="state.leaseTab=&quot;' + t + '&quot;; render()">' + l + '</button>').join('') + '</div>' +
    '<select aria-label="Filter by user" onchange="state.leaseUser=this.value; render()"><option value="">All users</option>' +
    users.map((u) => '<option value="' + u.id + '"' + (String(u.id) === state.leaseUser ? ' selected' : '') + '>' + esc(u.name) + '</option>').join('') + '</select></div>';
  const reasons = { released: 'released by user', swapped: 'swapped', revoked: 'revoked by admin', proxy_disabled: 'proxy disabled', proxy_removed: 'proxy deleted', user_removed: 'user deleted' };
  const rows = leases.map((l) => '<tr><td class="mono nowrap">' + esc(l.id) + '</td><td class="who"><b>' + esc(l.user.name) + '</b><span class="sub">' + esc(l.device ? l.device.name : 'no device') + ' · profile ' + esc(l.profile_id || '—') + '</span></td>' +
    '<td class="who">' + (l.proxy ? esc(l.proxy.label || 'Proxy #' + l.proxy.id) + ' ' + cc(l.proxy.country_code) + '<span class="sub mono">' + esc(l.proxy.origin) + '</span>' : '<span class="faint">deleted</span>') + '</td>' +
    '<td class="nowrap">' + esc(date(l.started_at)) + '<span class="sub">' + (l.ended_at ? 'ended ' + esc(ago(l.ended_at)) + ' · ' + esc(reasons[l.end_reason] || l.end_reason) : 'for ' + dur(Date.now() - l.started_at)) + '</span></td>' +
    '<td>' + acts([btn('History', "openLease('" + l.id + "')")], l.state === 'active' ? [['Revoke lease', "revokeLease('" + l.id + "')", 'danger']] : []) + '</td></tr>').join('');
  return '<p class="page-intro">Who holds which proxy, on which device and profile. Every change is recorded in the lease history.</p>' +
    card(state.leaseTab === 'active' ? 'Active leases' : 'Ended leases', '', tools, table(['Lease', 'Held by', 'Proxy', 'Time', ''], rows || emptyRow(5, state.leaseTab === 'active' ? 'No active leases.' : 'No ended leases.')));
};
async function openLease(id) {
  try {
    const events = await api('/leases/' + id + '/events');
    const describe = (e) => {
      const d = e.detail || {};
      if (e.kind === 'leased') return 'Leased to profile ' + esc(d.profile_id || '—') + (d.country ? ' (asked for ' + esc(d.country) + ')' : '') + (d.swapped_from ? ', replacing ' + esc(d.swapped_from) : '');
      if (e.kind === 'moved') return 'Moved from profile ' + esc(d.from && d.from.profile_id) + ' to ' + esc(d.to && d.to.profile_id) + (d.from && d.to && d.from.device_id !== d.to.device_id ? ' on another device' : '');
      if (e.kind === 'released') return d.reason === 'swapped' ? 'Released for a swap' : 'Released by the user';
      if (e.kind === 'revoked') return 'Ended: ' + esc(d.reason) + (d.note ? ' (' + esc(d.note) + ')' : '');
      return esc(e.kind);
    };
    openForm({ title: 'Lease history', text: '<span class="mono">' + esc(id) + '</span>',
      html: '<ul class="timeline">' + events.map((e) => '<li><span class="muted">' + esc(date(e.at)) + '</span><span>' + describe(e) + '</span></li>').join('') + '</ul>' });
  } catch (error) { toast(error.message, true); }
}
function revokeLease(id) {
  openForm({ title: 'Revoke this lease?', text: 'The user loses this proxy now. It rests before anyone else can lease it.', submit: 'Revoke lease', danger: true,
    fields: [{ name: 'note', label: 'Note (optional)', maxlength: 200, placeholder: 'e.g. unpaid' }],
    onSubmit: async (v) => { await api('/leases/' + id + '/revoke', { method: 'POST', body: { note: v.note.trim() } }); toast('Lease revoked'); } });
}

let sourceCache = [];
pages.sources = async () => {
  const data = await api('/proxies');
  const accounts = sourceCache = data.webshareAccounts || [];
  $('topActions').innerHTML = '<button class="btn primary" onclick="addSource()">Add Webshare account</button>';
  const rows = accounts.map((a) => '<tr><td><b>' + esc(a.label || 'Account #' + a.id) + '</b></td><td class="mono">…' + esc(a.last4) + '</td>' +
    '<td>' + (a.enabled ? pill('ok', 'enabled') : pill('plain', 'disabled')) + '</td>' +
    '<td>' + acts([a.enabled ? btn('Import proxies', 'importFrom(' + a.id + ', this)') : ''], [['Edit', 'editSource(' + a.id + ')'],
      [a.enabled ? 'Disable' : 'Enable', 'toggleSource(' + a.id + ',' + !a.enabled + ')'], null, ['Remove', 'removeSource(' + a.id + ')', 'danger']]) + '</td></tr>').join('');
  return '<p class="page-intro">Where proxies come from. Imports add new proxies to the pool and skip ones already there. You can also add proxies one by one under Proxies.</p>' +
    card('Webshare accounts', 'API keys are stored encrypted and shown by their last four characters.', data.webshareConfigured ? btn('Import from server account', 'importFrom(undefined, this)') : '',
      table(['Account', 'API key', 'Status', ''], rows || emptyRow(4, 'No Webshare accounts yet.')));
};
const sourceFields = (a) => [[{ name: 'label', label: 'Label', maxlength: 100, value: a && a.label }],
  [{ name: 'apiKey', label: 'Webshare API key', type: 'password', mono: true, autocomplete: 'new-password', required: !a, placeholder: a ? 'Leave blank to keep the current key' : '' }]];
function addSource() {
  openForm({ title: 'Add Webshare account', submit: 'Add account', rows: sourceFields(), onSubmit: async (v) => {
    await api('/proxies/webshare/accounts', { method: 'POST', body: { label: v.label.trim(), apiKey: v.apiKey.trim() } }); toast('Account added. Choose Import proxies to load its list.');
  } });
}
function editSource(id) {
  const a = sourceCache.find((x) => x.id === id); if (!a) return;
  openForm({ title: 'Edit Webshare account', rows: sourceFields(a), onSubmit: async (v) => {
    const body = { label: v.label.trim() }; if (v.apiKey.trim()) body.apiKey = v.apiKey.trim();
    await api('/proxies/webshare/accounts/' + id, { method: 'PATCH', body }); toast('Account saved');
  } });
}
const toggleSource = (id, enabled) => run(() => api('/proxies/webshare/accounts/' + id, { method: 'PATCH', body: { enabled } }));
const removeSource = (id) => confirmAction('Remove this Webshare account?', 'Its API key is deleted. Proxies already imported stay in the pool.', 'Remove account', () => api('/proxies/webshare/accounts/' + id, { method: 'DELETE' }));
async function importFrom(accountId, button) {
  button.disabled = true; button.textContent = 'Importing…';
  await run(async () => {
    const r = await api('/proxies/import/webshare', { method: 'POST', body: accountId === undefined ? undefined : { accountId } });
    toast('Imported ' + r.added + ' proxies' + (r.alreadyPresent ? ', ' + r.alreadyPresent + ' already in the pool' : ''));
  });
}

// ---- render loop -------------------------------------------------------------
let rendering = false;
async function render() {
  if (rendering) return; rendering = true;
  const id = current();
  $('title').textContent = PAGES.find((p) => p.id === id).label;
  $('topActions').innerHTML = '';
  try {
    $('page').innerHTML = await pages[id]();
    $('updated').textContent = 'Updated ' + new Date().toLocaleTimeString();
  } catch (error) {
    if (error.message !== 'unauthorized') $('page').innerHTML = card('Could not load this page', '', '', '<div class="card-body">' + esc(error.message) + '<p class="muted">If you just updated the server, check that the database schema is up to date.</p></div>');
  } finally { rendering = false; renderNav(); }
}
async function loadCounts() {
  try {
    const [keys, users, proxies, leases, clients] = await Promise.all([api('/keys'), api('/users'), api('/proxies'), api('/leases?state=active'), api('/clients')]);
    Object.assign(state.counts, { keys: keys.length, users: users.length, proxies: proxies.proxies.length, leases: leases.length, tokens: clients.length });
    renderNav();
  } catch {}
}

function signOut() { token = ''; try { localStorage.removeItem('gkr_admin'); } catch {} $('app').hidden = true; $('login').hidden = false; }
$('signOut').onclick = signOut;
$('refreshBtn').onclick = () => { loadCounts(); render(); };
$('loginForm').addEventListener('submit', (event) => {
  event.preventDefault();
  token = $('tokenInput').value.trim().replace(/^ADMIN_TOKEN=/, '').replace(/^["']|["']$/g, '');
  try { localStorage.setItem('gkr_admin', token); } catch {}
  start();
});

let timer;
async function start() {
  if (!token) { $('login').hidden = false; return; }
  $('loginMsg').textContent = '';
  try { await api('/keys'); } catch (error) {
    $('app').hidden = true; $('login').hidden = false;
    $('loginMsg').textContent = error.message === 'unauthorized' ? 'That token is not right. Copy the full ADMIN_TOKEN value from .env.' : 'Could not reach the server: ' + error.message;
    return;
  }
  $('login').hidden = true; $('app').hidden = false;
  await loadCounts(); await render();
  clearInterval(timer);
  timer = setInterval(() => {
    const typing = document.activeElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName);
    if (!dlg.open && !typing && !document.hidden && !document.querySelector('details.menu[open]')) render();
  }, 10000);
}
start();
</script>
</body>
</html>`;
