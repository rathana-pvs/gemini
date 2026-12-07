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
  tr.tree-pc > td:first-child { padding-left:16px }
  tr.tree-phone > td:first-child { padding-left:40px }
  tr.tree-phone > td { padding-top:6px; padding-bottom:6px }
  .tree-row.child2 { padding-left:32px }
  .tree-row.child3 { padding-left:50px }
  .tree-row.child3 .tree-label { padding-top:4px; padding-bottom:4px; font-size:12.5px }
  .node-icon { flex:none; min-width:20px; height:18px; padding:0 3px; border-radius:5px; display:inline-grid; place-items:center; font-size:9.5px; font-weight:700; background:var(--sunk); color:var(--muted); border:1px solid var(--line) }
  .node-icon.user { background:var(--accent-soft); color:var(--accent); border-color:transparent }
  .dot { width:7px; height:7px; border-radius:50%; flex:none; background:var(--faint) }
  .dot.on { background:#22a06b }
  .dot.warn { background:#d9a400 }
  .dot.bad { background:#e5484d }
  .linkish { background:none; border:0; padding:0; color:var(--accent); cursor:pointer; font-size:12.5px }
  .strip { display:flex; background:var(--panel); border:1px solid var(--line); border-radius:10px; overflow-x:auto }
  .strip-cell { flex:1 1 0; min-width:96px; padding:8px 14px; border-left:1px solid var(--line) }
  .strip-cell:first-child { border-left:0 }
  .strip-label { font-size:11px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
  .strip-value { font-size:16px; font-weight:600; line-height:1.35; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-variant-numeric:tabular-nums }
  .strip-hint { font-size:11px; color:var(--faint); white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
  .panel-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px }
  .kind { display:inline-block; min-width:42px; margin-right:6px; font-size:10.5px; font-weight:600; letter-spacing:.03em; text-transform:uppercase; color:var(--faint) }
  tr.phone-row > td { padding-top:5px; padding-bottom:5px; background:var(--sunk) }
  tr.px-row > td { white-space:nowrap; padding-top:6px; padding-bottom:6px }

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
  .px-layout { display:grid; grid-template-columns:250px minmax(0, 1fr); gap:20px; align-items:start }
  .px-main { display:grid; gap:14px; min-width:0 }
  .px-title { font-size:17px; margin:0 }
  .tree { padding:10px 8px; position:sticky; top:90px; height:auto; max-height:calc(100vh - 110px); overflow-y:auto; overscroll-behavior:contain; border-right:1px solid var(--line) }
  .tree-head { display:flex; align-items:center; justify-content:space-between; padding:2px 8px 8px; font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--faint) }
  .tree-row { display:flex; align-items:center; gap:2px; border-radius:7px }
  .tree-row:hover { background:var(--sunk) }
  .tree-row.active { background:var(--accent-soft) }
  .tree-row.active .tree-label { color:var(--accent); font-weight:600 }
  .tree-row.child { padding-left:16px }
  .tree-caret, .tree-caret-pad { width:20px; flex:none; text-align:center; color:var(--faint) }
  .tree-caret { background:none; border:0; cursor:pointer; padding:6px 0; font-size:11px }
  .tree-label { flex:1; min-width:0; display:flex; align-items:center; gap:8px; background:none; border:0; cursor:pointer; padding:6px 6px 6px 0; text-align:left }
  .tree-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
  .tree-label .count { font-size:12px; color:var(--muted); font-variant-numeric:tabular-nums }
  .tree-menu summary { border:0; background:none; padding:2px 7px; color:var(--muted) }
  .tree-note { font-size:12px; color:var(--faint); margin:12px 8px 4px }
  .src-icon { width:18px; height:18px; border-radius:5px; display:grid; place-items:center; font-size:10px; font-weight:700; flex:none; background:var(--sunk); color:var(--muted) }
  .src-icon.webshare { background:var(--ok-soft); color:var(--ok) }
  .folder-dot { width:8px; height:8px; border-radius:50%; display:inline-block; flex:none; background:var(--faint) }
  .folder-dot.used { background:var(--info) } .folder-dot.available { background:var(--ok) } .folder-dot.poor { background:var(--warn) }
  .stat-line { display:flex; gap:18px; flex-wrap:wrap; font-size:13.5px }
  .stat-link { background:none; border:0; padding:0; cursor:pointer; color:var(--muted) }
  .stat-link b { color:var(--fg); font-variant-numeric:tabular-nums }
  .ok-text, .ok-text b { color:var(--ok) } .info-text, .info-text b { color:var(--info) } .warn-text, .warn-text b { color:var(--warn) } .bad-text { color:var(--bad) }
  .toolbar.grow { flex:1 } input.grow { flex:1; min-width:200px }
  .px-table td.pick, .px-table th.pick { width:34px; padding-right:0 }
  .px-table tr.selected td { background:var(--accent-soft) }
  .group-row td { background:var(--sunk); padding-top:8px; padding-bottom:8px }
  .group-toggle { background:none; border:0; cursor:pointer; display:inline-flex; align-items:center; gap:8px; padding:0 }
  .bulk-bar { display:flex; gap:8px; align-items:center; padding:10px 14px; border-bottom:1px solid var(--line); background:var(--accent-soft) }
  @media (max-width: 1100px) { .px-layout { grid-template-columns:1fr } .tree { position:static; max-height:none } }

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
  .btn { display:inline-flex; align-items:center; gap:6px; background:var(--panel); border:1px solid var(--line-strong); border-radius:7px; padding:6px 12px; cursor:pointer; white-space:nowrap; font-weight:500; color:inherit; text-decoration:none }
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
const hrs = (ms) => ms < 3600000 ? Math.round(ms / 60000) + ' min' : Number((ms / 3600000).toFixed(1)).toLocaleString() + ' h';
/** Start of a calendar month in this browser's time zone: 0 is this month, -1 last month, 1 next month. */
const monthStart = (offset) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + offset, 1).getTime(); };
const monthName = (offset) => new Date(monthStart(offset)).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const plural = (n, one, many) => fmt(n) + ' ' + (n === 1 ? one : many || one + 's');
/** Who on the user's PCs uses a lease, from the PCs' reports. */
function leaseUse(devices, leaseId) {
  for (const d of devices) {
    const use = d.inventory && d.inventory.leases[leaseId];
    if (!use) continue;
    const parts = Object.entries(use.phones).map(([id, n]) => {
      const phone = d.inventory.phones.find((x) => x.id === id);
      return esc(phone ? phone.label : 'phone') + ' · ' + plural(n, 'account');
    });
    if (use.browser) parts.push('Browser · ' + plural(use.browser, 'account'));
    return parts.length ? parts.join('<span class="sub"></span>') : '<span class="faint">not in use</span>';
  }
  return '<span class="faint">—</span>';
}
const limitText = (p) => p.held + ' / ' + (p.max == null ? 'no limit' : p.max);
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
  // Users and their devices use both the AI gateway and the proxies, so they come first.
  { id: 'users', label: 'Users & devices', group: 'Customers' },
  { id: 'keys', label: 'Gemini keys', group: 'AI gateway' },
  { id: 'usage', label: 'Usage', group: 'AI gateway' },
  { id: 'tokens', label: 'Legacy tokens', group: 'AI gateway' },
  { id: 'proxies', label: 'Proxies', group: 'Proxy provider' },
  { id: 'names', label: 'Proxy names', group: 'Proxy provider' },
  { id: 'leases', label: 'Leases', group: 'Proxy provider' },
  { id: 'proxyusers', label: 'Proxy customers', group: 'Proxy provider' },
];
const state = { counts: {}, proxyFilter: 'all', proxySearch: '', leaseTab: 'active', leaseUser: '', deviceUser: '', userSearch: '', usageDay: '' };
const current = () => { const id = location.hash.slice(1); return /^proxyuser\/\d+$/.test(id) ? 'user' : PAGES.some((p) => p.id === id) ? id : 'overview'; };
const navId = () => current() === 'user' ? 'proxyusers' : current();
function renderNav() {
  let html = '', group = null;
  for (const p of PAGES) {
    if (p.group !== group) { group = p.group; if (group) html += '<div class="nav-label">' + esc(group) + '</div>'; }
    const n = state.counts[p.id];
    html += '<a href="#' + p.id + '"' + (p.id === navId() ? ' aria-current="page"' : '') + '><span>' + esc(p.label) + '</span>' +
      (n === undefined ? '' : '<span class="count">' + esc(n) + '</span>') + '</a>';
  }
  $('nav').innerHTML = html;
}
window.addEventListener('hashchange', () => render());

const card = (title, desc, actions, body) => '<section class="card">' + (title || desc || actions ? '<div class="card-head">' +
  (title || desc ? '<h2>' + esc(title) + (desc ? '<p>' + desc + '</p>' : '') + '</h2>' : '') + (actions || '') + '</div>' : '') + body + '</section>';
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
// PCs report every 5 minutes; online allows for one late report.
const online = (d) => d.enabled && Date.now() - d.last_seen_at < 11 * 60000;

// ---- pages ---------------------------------------------------------------------
const pages = {};

pages.overview = async () => {
  const [keys, users, devices, proxyData, leases, usage] = await Promise.all([api('/keys'), api('/users'), api('/devices'), api('/proxies'), api('/leases?state=active'), api('/usage')]);
  const proxies = proxyData.proxies;
  const req = keys.reduce((a, k) => a + k.today.requests, 0), tok = keys.reduce((a, k) => a + k.today.tokens, 0);
  const free = proxies.filter((p) => p.folder === 'available' && !p.resting).length;
  const stats = [
    ['Requests today', fmt(req), fmt(tok) + ' tokens'],
    ['Gemini keys working', keys.filter((k) => k.status === 'active').length + ' / ' + keys.length, 'others resting or off'],
    ['Users', users.filter((u) => u.enabled).length, users.length + ' in total'],
    ['Devices online', devices.filter(online).length, devices.length + ' enrolled'],
    ['Proxies in use', proxyData.totals.used, leases.length + ' profiles on them'],
    ['Free proxies', free, 'ready to lease'],
  ];
  const attention = [];
  for (const k of keys) if (k.status === 'invalid') attention.push([pill('bad', 'key'), 'Key ' + esc(k.label || '#' + k.id) + ' is invalid: ' + esc(k.invalidReason || ''), '#keys']);
  if (keys.length && !keys.some((k) => k.status === 'active')) attention.push([pill('bad', 'keys'), 'No Gemini key can take requests right now.', '#keys']);
  if (!keys.length) attention.push([pill('warn', 'setup'), 'Add Gemini keys so devices can use AI.', '#keys']);
  if (!free) attention.push([pill('warn', 'proxies'), 'No free proxies. New lease requests will fail until you add or import more.', '#proxies']);
  if (proxyData.totals.poor) attention.push([pill('warn', 'proxies'), proxyData.totals.poor + ' proxies are in Poor proxy.', '#proxies']);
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
// Users page: a sidebar tree (all users → user → PC → phone) and the selected item on the right.
let uExpanded = new Set();
Object.assign(state, { uSel: { kind: 'all' } });
const phoneKey = (deviceId, phoneId) => deviceId + ':' + phoneId;
function uGo(sel) {
  state.uSel = sel;
  if (sel.userId) uExpanded.add('u' + sel.userId);
  if (sel.kind === 'phone' || sel.kind === 'account') uExpanded.add('d' + sel.deviceId);
  if (sel.group) uExpanded.add(sel.group);
  render();
}
const STAGE_DOT = { attention: 'bad', resting: 'warn', on_hold: 'warn', ready: 'on' };
const STAGE_ORDER = { attention: 0, on_hold: 1, resting: 2, new: 3, warming_up: 4, ready: 5 };
const byStage = (list) => list.slice().sort((a, b) => (STAGE_ORDER[a.stage] ?? 9) - (STAGE_ORDER[b.stage] ?? 9) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
/** Tree rows for accounts under a phone or the Browser group. */
function accountNodes(list, userId, deviceId, group) {
  const sel = state.uSel;
  return byStage(list).map((a) => treeItem(a.name, '', sel.kind === 'account' && sel.accountId === a.id && sel.deviceId === deviceId,
    'uGo({ kind: "account", userId: ' + userId + ', deviceId: ' + deviceId + ', accountId: "' + a.id + '", group: "' + group + '" })',
    { depth: 3, icon: '<span class="dot ' + (STAGE_DOT[a.stage] || 'off') + '" title="' + esc(a.stage ? STAGES[a.stage][1] : 'unknown') + '"></span>' })).join('');
}
function uToggle(key) { uExpanded.has(key) ? uExpanded.delete(key) : uExpanded.add(key); render(); }
const deviceStatus = (d) => !d.enabled ? pill('plain', 'disabled') : online(d) ? pill('ok', 'online') : pill('plain', 'offline');
const phonesOf = (d) => d.inventory ? d.inventory.phones : [];
const accountsOf = (d) => d.inventory && d.inventory.account_list || [];
const STAGES = { new: ['plain', 'new'], warming_up: ['info', 'warming up'], ready: ['ok', 'ready'], resting: ['warn', 'resting'], attention: ['bad', 'needs attention'], on_hold: ['plain', 'on hold'] };
const stagePill = (stage) => stage ? pill(...(STAGES[stage] || ['plain', stage])) : '<span class="faint">—</span>';
const PHONE_STATUS = { online: ['ok', 'connected'], offline: ['warn', 'offline'], unauthorized: ['warn', 'not authorized'], disconnected: ['plain', 'unplugged'] };
// An out-of-date report can't say whether a phone is plugged in now.
const phoneStatus = (ph, stale) => stale ? '<span' + tip('The PC has not reported for a while') + '>' + pill('plain', 'unknown') + '</span>' : ph.status ? pill(...PHONE_STATUS[ph.status]) + (ph.busy && ph.status === 'online' ? ' ' + pill('info', 'busy') : '') : '<span class="faint">—</span>';
/** "11 need attention · 2 resting" for a set of accounts; empty when all are fine. */
function stageSummary(accounts) {
  const n = (st) => accounts.filter((a) => a.stage === st).length;
  return [[n('attention'), 'need attention', 'bad-text'], [n('on_hold'), 'on hold', ''], [n('resting'), 'resting', 'warn-text']]
    .filter(([c]) => c).map(([c, l, cls]) => '<span class="' + cls + '">' + fmt(c) + ' ' + l + '</span>').join(' · ');
}
Object.assign(state, { acctStage: '' });
/** A lease's proxy name (NY-2) from the PCs' reports, else its id. */
function leaseLabel(id) {
  for (const d of deviceCache || []) { const n = d.inventory && d.inventory.lease_names && d.inventory.lease_names[id]; if (n) return n; }
  return id;
}
/** A warning line for PCs whose last report is old. */
function staleNote(pcs) {
  const old = pcs.filter((d) => d.inventory_stale);
  if (!old.length) return '';
  return '<div class="card-body warn-text small" style="padding-top:0">' + (old.length === 1 ? esc(old[0].name) + ' last reported ' + esc(ago(old[0].inventory_at)) : old.length + ' PCs have not reported for a while') +
    ', so this may be out of date. PCs report every 5 minutes while the app runs with the central server connected; an app without central server support never reports. ' +
    (old.length === 1 ? '<button class="linkish" onclick="clearReport(' + old[0].id + ')">Clear old report</button>' : '') + '</div>';
}
/** Accounts with their health stage; the where flag adds the Runs on column. */
function accountsTable(accounts, phones, where, note = '') {
  const filter = state.acctStage;
  const shown = filter ? accounts.filter((a) => a.stage === filter) : accounts;
  const order = { attention: 0, on_hold: 1, resting: 2, new: 3, warming_up: 4, ready: 5 };
  shown.sort((a, b) => (order[a.stage] ?? 9) - (order[b.stage] ?? 9) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
  const rows = shown.map((a) => {
    const ph = a.phone && phones.find((p) => p.id === a.phone);
    return '<tr><td><b>' + esc(a.name) + '</b></td>' + (where ? '<td>' + (a.phone ? esc(ph ? ph.label : 'phone') : 'Browser') + '</td>' : '') +
      '<td>' + stagePill(a.stage) + (a.reason ? '<span class="sub">' + esc(a.reason) + '</span>' : '') + '</td>' +
      '<td>' + (a.lease ? '<button class="linkish mono" title="' + esc(a.lease) + '" onclick="openLease(&quot;' + esc(a.lease) + '&quot;)">' + esc(leaseLabel(a.lease)) + '</button>' : '<span class="faint nowrap">own proxy</span>') + '</td></tr>';
  }).join('');
  const counts = Object.keys(STAGES).map((st) => [st, accounts.filter((a) => a.stage === st).length]).filter(([, c]) => c);
  const seg = accounts.length ? '<div class="seg">' + [['', 'All', accounts.length], ...counts.map(([st, c]) => [st, STAGES[st][1], c])]
    .map(([st, l, c]) => '<button aria-pressed="' + (filter === st) + '" onclick="state.acctStage=&quot;' + st + '&quot;; render()">' + esc(l) + ' ' + c + '</button>').join('') + '</div>' : '';
  return card('Accounts', 'Accounts using this server’s proxies, with the health stage the PC worked out from each account’s history.', seg,
    note + table(['Account', ...(where ? ['Runs on'] : []), 'Stage', 'Proxy'], rows || emptyRow(where ? 4 : 3, accounts.length ? 'No accounts in this stage.' : 'No accounts on this server’s proxies here. (Older apps send no account details; they come with the next report from an updated app.)')));
}
/** A compact one-row strip of figures: label, value and a short hint (shown on hover when it doesn't fit). */
const statCards = (stats) => '<div class="strip">' + stats.map(([l, v, h]) => '<div class="strip-cell"' + tip(String(h || '').replace(/<[^>]*>/g, '')) + '><div class="strip-label">' + l + '</div>' +
  '<div class="strip-value">' + v + '</div>' + (h ? '<div class="strip-hint">' + h + '</div>' : '') + '</div>').join('') + '</div>';
const icon = (kind) => '<span class="node-icon ' + kind + '" aria-hidden="true">' + ({ user: 'U', pc: 'PC', phone: 'P', browser: 'B' })[kind] + '</span>';

function usersTree(users, devices) {
  const sel = state.uSel;
  let html = '<div class="tree-head"><span>Users</span><button class="btn ghost sm" title="New user" aria-label="New user" onclick="addUser()">+</button></div>';
  html += treeItem('All users', users.length, sel.kind === 'all', "uGo({ kind: 'all' })");
  for (const u of users) {
    const pcs = devices.filter((d) => d.user_id === u.id);
    const open = uExpanded.has('u' + u.id);
    html += treeItem(u.name + (u.enabled ? '' : ' (off)'), pcs.length + u.phones, sel.kind === 'user' && sel.userId === u.id, 'uGo({ kind: "user", userId: ' + u.id + ' })',
      { toggle: pcs.length ? "uToggle('u" + u.id + "')" : undefined, open, icon: icon('user') });
    if (!open) continue;
    for (const d of pcs) {
      const phones = phonesOf(d), dOpen = uExpanded.has('d' + d.id);
      html += treeItem(d.name, phones.length, sel.kind === 'pc' && sel.deviceId === d.id, 'uGo({ kind: "pc", userId: ' + u.id + ', deviceId: ' + d.id + ' })',
        { child: true, toggle: phones.length || (d.inventory && d.inventory.accounts.browser) ? "uToggle('d" + d.id + "')" : undefined, open: dOpen, icon: icon('pc') + '<span class="dot ' + (online(d) ? 'on' : 'off') + '"></span>' });
      if (!dOpen) continue;
      const accounts = accountsOf(d);
      for (const ph of phones) {
        const key = 'p' + phoneKey(d.id, ph.id), mine = accounts.filter((a) => a.phone === ph.id), pOpen = uExpanded.has(key);
        html += treeItem(ph.label, ph.accounts, sel.kind === 'phone' && sel.phoneId === phoneKey(d.id, ph.id),
          'uGo({ kind: "phone", userId: ' + u.id + ', deviceId: ' + d.id + ', phoneId: "' + phoneKey(d.id, ph.id) + '" })',
          { depth: 2, toggle: mine.length ? "uToggle('" + key + "')" : undefined, open: pOpen,
            icon: icon('phone') + '<span class="dot ' + (ph.status === 'online' ? 'on' : ph.status === 'offline' || ph.status === 'unauthorized' ? 'warn' : 'off') + '"></span>' });
        if (pOpen) html += accountNodes(mine, u.id, d.id, key);
      }
      const web = accounts.filter((a) => !a.phone), bKey = 'b' + d.id, bOpen = uExpanded.has(bKey);
      if (d.inventory && d.inventory.accounts.browser) {
        html += treeItem('Browser accounts', d.inventory.accounts.browser, sel.kind === 'browser' && sel.deviceId === d.id,
          'uGo({ kind: "browser", userId: ' + u.id + ', deviceId: ' + d.id + ' })',
          { depth: 2, toggle: web.length ? "uToggle('" + bKey + "')" : undefined, open: bOpen, icon: icon('browser') });
        if (bOpen) html += accountNodes(web, u.id, d.id, bKey);
      }
    }
  }
  return html + '<p class="tree-note">PCs report every 5 minutes, only accounts using this server’s proxies and the phones they run on. Account dots: red needs attention, yellow resting or on hold, green ready.</p>';
}

/** One table of a user's PCs, each followed by its phones. */
function devicesTable(pcs, withUser) {
  const rows = pcs.map((d) => {
    const inv = d.inventory;
    const pcRow = '<tr class="tree-pc"><td><span class="kind">PC</span><a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;pc&quot;, userId: ' + d.user_id + ', deviceId: ' + d.id + ' })"><b>' + esc(d.name) + '</b></a>' +
        (withUser ? '<span class="sub">' + esc(d.user_name) + '</span>' : '') + '</td>' +
      '<td>' + deviceStatus(d) + '</td><td>' + esc(ago(d.last_seen_at)) + '</td>' +
      '<td>' + (inv ? plural(inv.phones.length, 'phone') + ' · ' + plural(inv.accounts.browser + inv.accounts.phone, 'account') + (stageSummary(accountsOf(d)) ? '<span class="sub">' + stageSummary(accountsOf(d)) + '</span>' : '') +
        (d.inventory_stale ? '<span class="sub warn-text">report from ' + esc(ago(d.inventory_at)) + ', may be out of date</span>' : '') : '<span class="faint">no report yet</span>') + '</td>' +
      '<td class="num">' + fmt(d.today.requests) + '</td>' +
      '<td>' + acts([btn('Edit', 'editDevice(' + d.id + ')')], [[d.enabled ? 'Disable' : 'Enable', 'toggleDevice(' + d.id + ',' + !d.enabled + ')'], ...(inv ? [['Clear old report', 'clearReport(' + d.id + ')']] : []), null, ['Remove', 'removeDevice(' + d.id + ')', 'danger']]) + '</td></tr>';
    return pcRow + phonesOf(d).map((ph) => '<tr class="tree-phone"><td><span class="kind">Phone</span><a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;phone&quot;, userId: ' + d.user_id + ', deviceId: ' + d.id + ', phoneId: &quot;' + phoneKey(d.id, ph.id) + '&quot; })">' + esc(ph.label) + '</a></td>' +
      '<td>' + phoneStatus(ph, d.inventory_stale) + '</td><td>' + esc(ago(ph.last_seen)) + '</td><td>' + plural(ph.accounts, 'account') + (stageSummary(accountsOf(d).filter((a) => a.phone === ph.id)) ? '<span class="sub">' + stageSummary(accountsOf(d).filter((a) => a.phone === ph.id)) + '</span>' : '') + '</td><td></td><td></td></tr>').join('');
  }).join('');
  return table(['Device', 'Status', 'Last seen', 'Phones & accounts', ['Requests today', 'num'], ''], rows || emptyRow(6, 'No devices yet. Choose Add device.'));
}

const userActions = (u) => acts(u.enabled ? [btn('Add device', 'enroll(' + u.id + ')')] : [], [['Edit', 'editUser(' + u.id + ')'],
  ['Proxies and billing', "location.hash='proxyuser/" + u.id + "'"], [u.enabled ? 'Disable' : 'Enable', 'toggleUser(' + u.id + ',' + !u.enabled + ')'], null, ['Delete', 'deleteUser(' + u.id + ')', 'danger']]);

pages.users = async () => {
  const [users, devices] = await Promise.all([api('/users'), api('/devices')]);
  userCache = users; deviceCache = devices;
  state.counts.users = users.length;
  $('topActions').innerHTML = '<button class="btn primary" onclick="addUser()">New user</button>';
  let sel = state.uSel;
  const user = sel.userId ? users.find((u) => u.id === sel.userId) : null;
  const pc = sel.deviceId ? devices.find((d) => d.id === sel.deviceId) : null;
  const phone = pc && sel.phoneId ? phonesOf(pc).find((p) => phoneKey(pc.id, p.id) === sel.phoneId) : null;
  const account = pc && sel.accountId ? accountsOf(pc).find((a) => a.id === sel.accountId) : null;
  // The selection vanished (deleted, or a PC stopped reporting a phone): fall back to its parent.
  if ((sel.kind !== 'all' && !user) || (['pc', 'browser'].includes(sel.kind) && !pc) || (sel.kind === 'phone' && !phone) || (sel.kind === 'account' && !account)) {
    sel = state.uSel = !user ? { kind: 'all' } : pc ? { kind: 'pc', userId: user.id, deviceId: pc.id } : { kind: 'user', userId: user.id };
  }
  let main;
  if (sel.kind === 'all') {
    const q = state.userSearch.toLowerCase();
    const shown = users.filter((u) => !q || [u.name, u.email, ...devices.filter((d) => d.user_id === u.id).flatMap((d) => [d.name, d.pc_id, ...phonesOf(d).map((p) => p.label)])]
      .some((v) => String(v || '').toLowerCase().includes(q)));
    const rows = shown.map((u) => '<tr><td><a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;user&quot;, userId: ' + u.id + ' })"><b>' + esc(u.name) + '</b></a><span class="sub">' + esc(u.email || 'no email') + '</span></td>' +
      '<td>' + (u.enabled ? pill('ok', 'active') : pill('plain', 'disabled')) + '</td>' +
      '<td>' + plural(u.devices, 'PC') + ' · ' + plural(u.phones, 'phone') + '<span class="sub">' + plural(u.accounts, 'account') + '</span></td>' +
      '<td>' + (stageSummary(devices.filter((d) => d.user_id === u.id).flatMap(accountsOf)) || '<span class="faint">—</span>') + '</td>' +
      '<td class="num">' + fmt(u.today.requests) + '<span class="sub">' + fmt(u.today.tokens) + ' tok</span></td>' +
      '<td>' + userActions(u) + '</td></tr>').join('');
    const search = '<input type="search" id="userSearch" aria-label="Search users" placeholder="Search users, PCs or phones…" value="' + esc(state.userSearch) + '" oninput="state.userSearch = this.value; clearTimeout(window.userSearchTimer); window.userSearchTimer = setTimeout(render, 250)" style="min-width:240px">';
    main = '<div><h2 class="px-title">All users</h2><p class="muted" style="margin:2px 0 0">' + plural(users.length, 'user') + ' · ' + plural(devices.length, 'PC') + ' · ' +
        plural(users.reduce((n, u) => n + u.phones, 0), 'phone') + ' · ' + plural(users.reduce((n, u) => n + u.accounts, 0), 'account') + '</p></div>' +
      card('', '', search, table(['User', 'Status', 'Devices', 'Accounts to look at', ['Requests today', 'num'], ''], rows || emptyRow(6, q ? 'Nothing matches your search.' : 'No users yet. Choose New user.')));
  } else if (sel.kind === 'user') {
    const pcs = devices.filter((d) => d.user_id === user.id);
    main = '<div class="panel-head"><div><h2 class="px-title">' + esc(user.name) + '</h2><p class="muted" style="margin:2px 0 0">' + (user.enabled ? pill('ok', 'active') : pill('plain', 'disabled')) + ' ' + esc(user.email || 'no email') + '</p></div>' + userActions(user) + '</div>' +
      statCards([['PCs', fmt(user.devices), pcs.filter(online).length + ' online'], ['Phones', fmt(user.phones), 'running these accounts'], ['Accounts', fmt(user.accounts), 'on this server’s proxies'],
        ['Need attention', fmt(pcs.flatMap(accountsOf).filter((a) => a.stage === 'attention').length), 'accounts Facebook stopped'],
        ['Gemini today', fmt(user.today.requests), fmt(user.today.tokens) + ' tokens']]) +
      card('Devices', 'Each PC, and the phones on it that run accounts on this server’s proxies.', '', devicesTable(pcs, false)) +
      accountsTable(pcs.flatMap(accountsOf), pcs.flatMap(phonesOf), true, staleNote(pcs));
  } else if (sel.kind === 'pc') {
    const inv = pc.inventory;
    const phoneRows = phonesOf(pc).map((ph) => {
      const leases = Object.values(inv.leases).filter((l) => l.phones[ph.id]).length;
      return '<tr><td><a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;phone&quot;, userId: ' + user.id + ', deviceId: ' + pc.id + ', phoneId: &quot;' + phoneKey(pc.id, ph.id) + '&quot; })"><b>' + esc(ph.label) + '</b></a><span class="sub">' + esc([ph.model, ph.android && 'Android ' + ph.android].filter(Boolean).join(' · ')) + '</span></td>' +
        '<td>' + phoneStatus(ph, pc.inventory_stale) + '</td><td>' + esc(ago(ph.last_seen)) + '</td><td class="num">' + fmt(ph.accounts) + '</td><td class="num">' + fmt(leases) + '</td></tr>';
    }).join('');
    main = '<div class="panel-head"><div><h2 class="px-title">' + esc(pc.name) + '</h2><p class="muted" style="margin:2px 0 0">' + deviceStatus(pc) + ' PC of <a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;user&quot;, userId: ' + user.id + ' })">' + esc(user.name) + '</a></p></div>' +
        acts([btn('Edit', 'editDevice(' + pc.id + ')')], [[pc.enabled ? 'Disable' : 'Enable', 'toggleDevice(' + pc.id + ',' + !pc.enabled + ')'], ...(inv ? [['Clear old report', 'clearReport(' + pc.id + ')']] : []), null, ['Remove', 'removeDevice(' + pc.id + ')', 'danger']]) + '</div>' +
      statCards([['Last seen', esc(ago(pc.last_seen_at)), esc(pc.last_ip || 'no address')], ['Phones', inv ? fmt(inv.phones.length) : '—', inv ? 'reported ' + esc(ago(pc.inventory_at)) : 'no report yet'],
        ['Browser accounts', inv ? fmt(inv.accounts.browser) : '—', 'on this server’s proxies'], ['Phone accounts', inv ? fmt(inv.accounts.phone) : '—', 'on this server’s proxies'],
        ['Leased proxies', inv ? fmt(Object.keys(inv.leases).length) : '—', 'in this PC’s pool'], ['Gemini today', fmt(pc.today.requests), fmt(pc.today.tokens) + ' tokens']]) +
      card('Phones', '', '', table(['Phone', 'Status', 'Last seen', ['Accounts', 'num'], ['Proxies in use', 'num']], phoneRows || emptyRow(5, inv ? 'No phones on this PC.' : 'This PC hasn’t reported yet. Phones show up once the app is updated and connected.'))) +
      (inv ? accountsTable(accountsOf(pc), phonesOf(pc), true, staleNote([pc])) : '') +
      '<p class="faint small mono" style="margin:0">PC id ' + esc(pc.pc_id) + '</p>';
  } else if (sel.kind === 'browser') {
    const web = accountsOf(pc).filter((a) => !a.phone);
    main = '<div class="panel-head"><div><h2 class="px-title">Browser accounts</h2><p class="muted" style="margin:2px 0 0">On <a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;pc&quot;, userId: ' + user.id + ', deviceId: ' + pc.id + ' })">' + esc(pc.name) + '</a> · ' +
        '<a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;user&quot;, userId: ' + user.id + ' })">' + esc(user.name) + '</a></p></div></div>' +
      statCards([['Accounts', fmt(pc.inventory ? pc.inventory.accounts.browser : web.length), 'browser profiles on this server’s proxies'],
        ['Need attention', fmt(web.filter((a) => a.stage === 'attention').length), 'Facebook asked to verify or log in'],
        ['Ready', fmt(web.filter((a) => a.stage === 'ready').length), 'no problems found']]) +
      accountsTable(web, [], false, staleNote([pc]));
  } else if (sel.kind === 'account') {
    const ph = account.phone ? phonesOf(pc).find((p) => p.id === account.phone) : null;
    const where = ph ? '<a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;phone&quot;, userId: ' + user.id + ', deviceId: ' + pc.id + ', phoneId: &quot;' + phoneKey(pc.id, ph.id) + '&quot; })">' + esc(ph.label) + '</a>' : 'Browser';
    main = '<div class="panel-head"><div><h2 class="px-title">' + esc(account.name) + '</h2><p class="muted" style="margin:2px 0 0">' + stagePill(account.stage) + ' Account on ' + where + ' · ' +
        '<a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;pc&quot;, userId: ' + user.id + ', deviceId: ' + pc.id + ' })">' + esc(pc.name) + '</a> · ' +
        '<a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;user&quot;, userId: ' + user.id + ' })">' + esc(user.name) + '</a></p></div>' +
        (account.lease ? btn('Lease history', "openLease('" + account.lease + "')") : '') + '</div>' +
      statCards([['Stage', esc(account.stage ? STAGES[account.stage][1] : 'unknown'), 'as the PC worked it out'], ['Runs on', ph ? esc(ph.label) : 'Browser', ph ? 'phone' : 'browser profile'],
        ['Proxy', account.lease ? '<span class="mono small">' + esc(leaseLabel(account.lease)) + '</span>' : 'own', account.lease ? 'leased from this server' : 'not from this server'],
        ['Reported', esc(ago(pc.inventory_at)), 'by ' + esc(pc.name)]]) +
      card('Why', '', '', '<div class="card-body">' + (account.reason ? esc(account.reason) : '<span class="faint">No details.</span>') + '</div>');
  } else {
    const inv = pc.inventory;
    const ids = Object.entries(inv.leases).filter(([, l]) => l.phones[phone.id]).map(([id, l]) => [id, l.phones[phone.id]]);
    main = '<div class="panel-head"><div><h2 class="px-title">' + esc(phone.label) + '</h2><p class="muted" style="margin:2px 0 0">' + phoneStatus(phone, pc.inventory_stale) + ' Phone on <a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;pc&quot;, userId: ' + user.id + ', deviceId: ' + pc.id + ' })">' + esc(pc.name) + '</a> · ' +
        '<a href="#users" onclick="event.preventDefault(); uGo({ kind: &quot;user&quot;, userId: ' + user.id + ' })">' + esc(user.name) + '</a></p></div></div>' +
      staleNote([pc]) +
      statCards([['Android', esc(phone.android || '—'), esc(phone.model || 'model unknown')], ['Accounts', fmt(phone.accounts), 'on this phone'],
        ['Proxies in use', fmt(ids.length), 'leased from this server'], ['Last seen', esc(ago(phone.last_seen)), 'by its PC']]) +
      accountsTable(accountsOf(pc).filter((a) => a.phone === phone.id), [phone], false, staleNote([pc])) +
      card('Leased proxies on this phone', '', '', table(['Lease', ['Accounts', 'num'], ''], ids.map(([id, n]) => '<tr><td class="mono"' + tip(id) + '>' + esc(leaseLabel(id)) + '</td><td class="num">' + fmt(n) + '</td><td>' + acts([btn('History', "openLease('" + id + "')")]) + '</td></tr>').join('') || emptyRow(3, 'No leased proxies on this phone.')));
  }
  return '<div class="px-layout"><aside class="card tree">' + usersTree(users, devices) + '</aside><div class="px-main">' + main + '</div></div>';
};
const userFields = (u = {}) => [[{ name: 'name', label: 'Name', required: true, maxlength: 100, value: u.name }, { name: 'email', label: 'Email', type: 'email', value: u.email, placeholder: 'Optional' }]];
function setProxyLimit(id) {
  const u = userCache.find((x) => x.id === id); if (!u) return;
  openForm({ title: 'Proxy limit for ' + u.name, text: 'Now holding ' + esc(limitText(u.proxies)) + '.', submit: 'Save limit',
    fields: [{ name: 'max_proxies', label: 'Most proxies at once', type: 'number', value: u.proxies.max != null ? u.proxies.max : '', placeholder: 'No limit',
      help: 'Profiles sharing a proxy count once. Empty means no limit; 0 stops new leases. Lowering it ends no leases.' }],
    onSubmit: async (v) => { await api('/users/' + id, { method: 'PATCH', body: { max_proxies: v.max_proxies === '' ? null : Number(v.max_proxies) } }); toast('Proxy limit saved'); } });
}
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
function revokeUserLeases(id) {
  const u = userCache.find((x) => x.id === id) || { name: 'this user', leases: 0 };
  openForm({ title: 'Revoke all leases of ' + u.name + '?', text: 'Ends ' + fmt(u.leases) + ' active lease(s) now; their proxies rest before anyone else can lease them. The user stays enabled and can lease again up to their limit.',
    submit: 'Revoke all', danger: true, fields: [{ name: 'note', label: 'Note (optional)', maxlength: 200, placeholder: 'For example: unpaid' }],
    onSubmit: async (v) => { const r = await api('/users/' + id + '/revoke-leases', { method: 'POST', body: { note: v.note.trim() } }); toast(r.revoked + ' lease(s) revoked'); } });
}
const clearReport = (id) => confirmAction('Clear this PC’s old report?', 'Its phones and accounts disappear from these pages until the PC reports again. Leases are not touched.', 'Clear report',
  () => api('/devices/' + id + '/clear-report', { method: 'POST', body: {} }));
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
// ---- proxy customers: limits, proxy time (billing) and leases per user ------------
pages.proxyusers = async () => {
  const [users, month, last] = await Promise.all([api('/users'),
    api('/billing?from=' + monthStart(0) + '&to=' + monthStart(1)), api('/billing?from=' + monthStart(-1) + '&to=' + monthStart(0))]);
  userCache = users;
  const thisMs = Object.fromEntries(month.map((b) => [b.user.id, b.ms])), lastMs = Object.fromEntries(last.map((b) => [b.user.id, b.ms]));
  const rows = users.map((u) => {
    const full = u.proxies.max != null && u.proxies.held >= u.proxies.max;
    return '<tr><td><a href="#proxyuser/' + u.id + '"><b>' + esc(u.name) + '</b></a><span class="sub">' + esc(u.email || 'no email') + '</span></td>' +
      '<td>' + (u.enabled ? pill('ok', 'active') : pill('plain', 'disabled')) + '</td>' +
      '<td class="num">' + esc(limitText(u.proxies)) + (full ? '<span class="sub warn-text">at the limit</span>' : '') + '</td>' +
      '<td class="num">' + fmt(u.leases) + '</td>' +
      '<td class="num">' + hrs(thisMs[u.id] || 0) + '</td><td class="num">' + hrs(lastMs[u.id] || 0) + '</td>' +
      '<td>' + acts([btn('Open', "location.hash='proxyuser/" + u.id + "'"), btn('Set limit', 'setProxyLimit(' + u.id + ')')],
        [['View leases', "state.leaseUser='" + u.id + "'; location.hash='leases'"], null, ['Revoke all leases', 'revokeUserLeases(' + u.id + ')', 'danger']]) + '</td></tr>';
  }).join('');
  return '<p class="page-intro">Each user’s proxy limit, the proxies they hold now, and their proxy time for billing. Users and their PCs are managed under Users &amp; devices.</p>' +
    card('Proxy customers', '', '', table(['User', 'Status', ['Proxies held', 'num'], ['Profiles on them', 'num'], ['Proxy time, ' + esc(monthName(0)), 'num'], ['Proxy time, ' + esc(monthName(-1)), 'num'], ''],
      rows || emptyRow(7, 'No users yet. Add them under Users &amp; devices.')));
};

pages.user = async () => {
  const id = Number(location.hash.split('/')[1]);
  const [users, devices, active, ended, month, last] = await Promise.all([api('/users'), api('/devices?user_id=' + id),
    api('/leases?state=active&user_id=' + id), api('/leases?state=ended&user_id=' + id),
    api('/billing?user_id=' + id + '&from=' + monthStart(0) + '&to=' + monthStart(1)), api('/billing?user_id=' + id + '&from=' + monthStart(-1) + '&to=' + monthStart(0))]);
  userCache = users; deviceCache = devices;
  const u = users.find((x) => x.id === id);
  if (!u) return card('User not found', '', '', '<div class="card-body">This user no longer exists. <a href="#proxyusers">Back to Proxy customers</a></div>');
  $('title').textContent = u.name + ' · proxies';
  $('topActions').innerHTML = '<a class="btn" href="#proxyusers">All proxy customers</a> <button class="btn" onclick="setProxyLimit(' + id + ')">Set limit</button>';
  const thisMonth = month[0] || { ms: 0, leases: 0, proxies: [] }, lastMonth = last[0] || { ms: 0 };
  const stats = [
    ['Proxies held', esc(limitText(u.proxies)), u.proxies.max == null ? 'no limit set' : u.proxies.held >= u.proxies.max ? 'at the limit' : (u.proxies.max - u.proxies.held) + ' more allowed'],
    ['Profiles on them', fmt(u.leases), 'active leases'],
    ['Proxy time, ' + esc(monthName(0)), hrs(thisMonth.ms), thisMonth.proxies.length + ' proxies so far'],
    ['Proxy time, ' + esc(monthName(-1)), hrs(lastMonth.ms), 'last month'],
  ];
  const leaseRows = active.map((l) => '<tr><td class="mono nowrap">' + esc(l.id) + '</td><td>' + (l.proxy ? esc(l.proxy.label || '#' + l.proxy.id) + ' ' + cc(l.proxy.country_code) : '<span class="faint">deleted</span>') + '</td>' +
    '<td>' + esc(l.device ? l.device.name : 'no device') + '</td><td>' + leaseUse(devices, l.id) + '</td><td>' + esc(ago(l.started_at)) + '</td>' +
    '<td>' + acts([btn('History', "openLease('" + l.id + "')")], [['Revoke lease', "revokeLease('" + l.id + "')", 'danger']]) + '</td></tr>').join('');
  const billRows = thisMonth.proxies.map((p) => '<tr><td>' + (p.id == null ? '<span class="faint">deleted proxy</span>' : esc(p.label || '#' + p.id)) + ' ' + cc(p.country_code) + '</td>' +
    '<td class="num">' + fmt(p.leases) + '</td><td class="num">' + hrs(p.ms) + '</td></tr>').join('');
  const reasons = { released: 'returned', swapped: 'swapped', revoked: 'revoked', proxy_disabled: 'proxy disabled', proxy_removed: 'proxy deleted', source_removed: 'source deleted', user_removed: 'user deleted' };
  const endedRows = ended.slice(0, 20).map((l) => '<tr><td class="mono nowrap">' + esc(l.id) + '</td><td>' + (l.proxy ? esc(l.proxy.label || '#' + l.proxy.id) : '<span class="faint">deleted</span>') + '</td>' +
    '<td>' + esc(reasons[l.end_reason] || l.end_reason || '') + '</td><td>' + esc(dur((l.ended_at || Date.now()) - l.started_at)) + '<span class="sub">ended ' + esc(ago(l.ended_at)) + '</span></td>' +
    '<td>' + acts([btn('History', "openLease('" + l.id + "')")]) + '</td></tr>').join('');
  return '<p class="page-intro">' + (u.enabled ? pill('ok', 'active') : pill('plain', 'disabled')) + ' ' + esc(u.email || 'no email') +
      ' · <a href="#users" onclick="state.uSel = { kind: &quot;user&quot;, userId: ' + id + ' }">PCs and phones under Users &amp; devices</a></p>' +
    '<div class="stats">' + stats.map(([l, v, h]) => '<div class="card stat"><div class="label">' + l + '</div><div class="value">' + v + '</div><div class="hint">' + h + '</div></div>').join('') + '</div>' +
    card('Active leases', 'Proxies this user holds now, by device and profile.', active.length ? btn('Revoke all', 'revokeUserLeases(' + id + ')', 'danger') : '',
      table(['Lease', 'Proxy', 'PC', 'Used by', 'Since', ''], leaseRows || emptyRow(6, 'No active leases.'))) +
    card('Proxy time, ' + esc(monthName(0)), 'For billing. Profiles sharing one proxy count once.', '', table(['Proxy', ['Leases', 'num'], ['Time', 'num']], billRows || emptyRow(3, 'No proxy time this month.'))) +
    card('Recent ended leases', '', ended.length > 20 ? '<a class="small" href="#leases" onclick="state.leaseUser=\'' + id + '\'; state.leaseTab=\'ended\'">All ' + ended.length + '</a>' : '',
      table(['Lease', 'Proxy', 'Ended by', 'Held for', ''], endedRows || emptyRow(5, 'No ended leases.')));
};
function editDevice(id) {
  const d = deviceCache.find((x) => x.id === id); if (!d) return;
  openForm({ title: 'Edit device', rows: [[{ name: 'name', label: 'Name', required: true, maxlength: 100, value: d.name }, { name: 'rpm', label: 'Gemini requests per minute', type: 'number', value: d.rpm ?? '', placeholder: 'No limit' }]],
    onSubmit: async (v) => { await api('/devices/' + id, { method: 'PATCH', body: { name: v.name.trim(), rpm: v.rpm ? Number(v.rpm) : null } }); toast('Device saved'); } });
}
const toggleDevice = (id, enabled) => run(() => api('/devices/' + id, { method: 'PATCH', body: { enabled } }), enabled ? 'Device enabled' : 'Device disabled');
const removeDevice = (id) => confirmAction('Remove this device?', 'Its token stops working and the PC has to enroll again. Its leases stay with the user.', 'Remove device', () => api('/devices/' + id, { method: 'DELETE' }));

// ---- proxies (sources tree, automatic folders, checks) ----------------------
const FOLDERS = [['used', 'Used'], ['available', 'Available'], ['poor', 'Poor proxy']];
const GRADES = { good: ['ok', 'good'], slow: ['warn', 'slow'], timeout: ['bad', 'timed out'], dead: ['bad', 'dead'], untested: ['plain', 'not checked'] };
let px = { proxies: [], sources: [], totals: {}, accountsPerProxy: 1, check: { running: false } };
let pxSelected = new Set();
let pxCollapsed = new Set();
let pxExpanded = new Set();
let pxPoll = null;
Object.assign(state, { pxSource: null, pxFolder: null, pxSearch: '', pxLocation: '' });

function pxScope() {
  const source = state.pxSource == null ? null : px.sources.find((s) => s.id === state.pxSource) || null;
  if (state.pxSource != null && !source) state.pxSource = null;
  return { source, folder: state.pxFolder };
}
function pxVisible() {
  const q = state.pxSearch.toLowerCase();
  return px.proxies.filter((p) => {
    if (state.pxSource != null && (!p.source || p.source.id !== state.pxSource)) return false;
    if (state.pxFolder && p.folder !== state.pxFolder) return false;
    if (state.pxLocation) {
      const loc = (p.countryCode || '') + '|' + ((p.health && p.health.city) || '');
      if (state.pxLocation.includes('|') ? loc !== state.pxLocation : (p.countryCode || '') !== state.pxLocation) return false;
    }
    if (!q) return true;
    const h = p.health || {};
    return [p.name, p.label, p.origin, p.source && p.source.name, p.countryCode, h.city, h.timezone, h.exit_ip, p.holder && p.holder.user.name,
      ...(p.holder ? p.holder.profiles.map((x) => x.profileId + ' ' + (x.device ? x.device.name : '')) : [])]
      .some((v) => String(v || '').toLowerCase().includes(q));
  });
}
const treeItem = (label, count, active, onclick, opts = {}) =>
  '<div class="tree-row' + (active ? ' active' : '') + (opts.child ? ' child' : '') + (opts.depth === 2 ? ' child2' : opts.depth === 3 ? ' child3' : '') + '">' +
  (opts.toggle !== undefined ? '<button class="tree-caret" aria-label="' + (opts.open ? 'Collapse' : 'Expand') + '" onclick="' + esc(opts.toggle) + '">' + (opts.open ? '▾' : '▸') + '</button>' : '<span class="tree-caret-pad"></span>') +
  '<button class="tree-label" onclick="' + esc(onclick) + '">' + (opts.icon || '') + '<span class="tree-name">' + esc(label) + '</span><span class="count">' + count + '</span></button>' +
  (opts.menu || '') + '</div>';
function pxTree() {
  const all = state.pxSource == null;
  let html = '<div class="tree-head"><span>Sources</span><button class="btn ghost sm" title="Add a source" aria-label="Add a source" onclick="addSource()">+</button></div>';
  html += treeItem('All proxies', px.totals.total || 0, all && !state.pxFolder, 'pxGo(null, null)', { toggle: 'pxToggle(0)', open: !pxExpanded.has(0) });
  if (!pxExpanded.has(0)) for (const [f, l] of FOLDERS) html += treeItem(l, px.totals[f] || 0, all && state.pxFolder === f, "pxGo(null, '" + f + "')", { child: true, icon: '<span class="folder-dot ' + f + '"></span>' });
  for (const s of px.sources) {
    const open = pxExpanded.has(s.id);
    const menu = '<details class="menu tree-menu"><summary aria-label="Source actions">⋯</summary><div class="menu-list">' +
      (s.provider === 'webshare' ? '<button onclick="this.closest(&quot;details&quot;).open=false; syncSource(' + s.id + ')">Sync from Webshare</button>' : '<button onclick="this.closest(&quot;details&quot;).open=false; importInto(' + s.id + ')">Paste proxies</button>') +
      '<button onclick="this.closest(&quot;details&quot;).open=false; checkScope({ sourceId: ' + s.id + ' })">Check this source</button>' +
      '<button onclick="this.closest(&quot;details&quot;).open=false; editSource(' + s.id + ')">Settings</button><hr>' +
      '<button class="danger" onclick="this.closest(&quot;details&quot;).open=false; removeSource(' + s.id + ')">Delete source</button></div></details>';
    const icon = '<span class="src-icon ' + s.provider + '" title="' + (s.provider === 'webshare' ? 'Webshare' : 'Manual') + '">' + (s.provider === 'webshare' ? 'W' : 'M') + '</span>';
    html += treeItem(s.name + (s.enabled ? '' : ' (off)'), s.counts.total, state.pxSource === s.id && !state.pxFolder, 'pxGo(' + s.id + ', null)', { toggle: 'pxToggle(' + s.id + ')', open, icon, menu });
    if (open) for (const [f, l] of FOLDERS) html += treeItem(l, s.counts[f], state.pxSource === s.id && state.pxFolder === f, 'pxGo(' + s.id + ", '" + f + "')", { child: true, icon: '<span class="folder-dot ' + f + '"></span>' });
  }
  return html + '<p class="tree-note">Folders update automatically from assignments and speed checks.</p>';
}
function pxGo(source, folder) { state.pxSource = source; state.pxFolder = folder; pxSelected.clear(); render(); }
function pxToggle(id) { pxExpanded.has(id) ? pxExpanded.delete(id) : pxExpanded.add(id); render(); }
function pxFold(f) { pxCollapsed.has(f) ? pxCollapsed.delete(f) : pxCollapsed.add(f); render(); }
function pxPick(id, on) { on ? pxSelected.add(id) : pxSelected.delete(id); render(); }
function pxPickAll(on, ids) { for (const id of ids) on ? pxSelected.add(id) : pxSelected.delete(id); render(); }

function latencyCell(p) {
  const ms = p.health && p.health.connect_ms;
  if (ms == null) return '<span class="faint">—</span>';
  return '<span class="' + (ms > 1500 ? 'bad-text' : ms > 600 ? 'warn-text' : '') + '">' + fmt(ms) + ' ms</span>';
}
// Proxy rows stay on one line; the details sit in hover tooltips (title).
const tip = (text) => text ? ' title="' + esc(text) + '"' : '';
function qualityCell(p) {
  const [kind, text] = GRADES[p.grade] || GRADES.untested;
  const h = p.health;
  let detail = '';
  if (h) {
    const speed = (v) => v == null ? '—' : v.toFixed(v < 10 ? 1 : 0);
    detail = (h.download_mbps != null || h.upload_mbps != null ? '↓ ' + speed(h.download_mbps) + ' · ↑ ' + speed(h.upload_mbps) + ' Mbps · ' : '') + 'checked ' + ago(h.checked_at);
    if (h.error && (p.grade === 'dead' || p.grade === 'timeout')) detail = h.error + ' · checked ' + ago(h.checked_at);
  }
  return '<span' + tip(detail) + '>' + pill(kind, text) + '</span>';
}
function assignmentCell(p) {
  if (p.missingSince) return '<span' + tip('since ' + ago(p.missingSince)) + '>' + pill('bad', 'removed by provider') + '</span>';
  if (!p.enabled) return pill('plain', 'disabled');
  if (!p.holder) return p.resting ? '<span' + tip('until another user can take it') + '>' + pill('warn', 'resting ' + dur(p.leaseCoolingUntil - Date.now())) + '</span>' : '<span class="faint">Free</span>';
  const n = p.holder.profiles.length;
  const profiles = p.holder.profiles.map((h) => (h.device ? h.device.name : 'no device') + ' · ' + (h.profileId || '—')).join('\n');
  return '<span' + tip(profiles) + '><b>' + esc(p.holder.user.name) + '</b> <span class="faint small">' + n + '/' + p.accountsPerProxy + '</span></span>';
}
function locationCell(p) {
  const h = p.health || {};
  const detail = [h.timezone, h.exit_ip && 'exit IP ' + h.exit_ip].filter(Boolean).join(' · ');
  if (!p.countryCode && !h.city) return '<span class="faint"' + tip(detail) + '>Unknown</span>';
  return '<span' + tip(detail) + '>' + cc(p.countryCode) + (h.city ? ' ' + esc(h.city) : '') + '</span>';
}
function proxyRow(p) {
  const more = [['Check now', 'checkOne(' + p.id + ')'], ['Edit', 'editProxy(' + p.id + ')']];
  if (p.holder) {
    more.push(null);
    for (const h of p.holder.profiles) more.push(['History · ' + (h.profileId || h.leaseId), "openLease('" + h.leaseId + "')"]);
    more.push(['Revoke all leases', 'revokeProxy(' + p.id + ')', 'danger']);
  }
  more.push(null, [p.enabled ? 'Disable' : 'Enable', 'toggleProxy(' + p.id + ',' + !p.enabled + ')'], ['Delete', 'deleteProxy(' + p.id + ')', 'danger']);
  const about = [p.origin.split(':')[0], p.source ? p.source.name : 'no source', p.label].filter(Boolean).join(' · ');
  return '<tr class="px-row' + (pxSelected.has(p.id) ? ' selected' : '') + '"><td class="pick"><input type="checkbox" aria-label="Select proxy" ' + (pxSelected.has(p.id) ? 'checked ' : '') + 'onchange="pxPick(' + p.id + ', this.checked)"></td>' +
    '<td>' + (p.name ? pill('ok', p.name) + ' ' : '') + '<span class="mono"' + tip(about) + '>' + esc(p.origin.replace(/^[a-z0-9]+:\/\//, '')) + '</span></td>' +
    '<td>' + locationCell(p) + '</td><td>' + assignmentCell(p) + '</td><td>' + latencyCell(p) + '</td><td>' + qualityCell(p) + '</td>' +
    '<td>' + acts([btn('Check', 'checkOne(' + p.id + ')')], more) + '</td></tr>';
}

pages.proxies = async () => {
  px = await api('/proxies');
  state.counts.proxies = px.totals.total;
  const { source, folder } = pxScope();
  const shown = pxVisible();
  const scoped = px.proxies.filter((p) => state.pxSource == null || (p.source && p.source.id === state.pxSource));
  const t = source ? source.counts : px.totals;
  const running = px.check && px.check.running;
  if (running && !pxPoll) pxPoll = setInterval(async () => {
    const st = await api('/proxies/check').catch(() => ({ running: false }));
    const el = $('checkProgress');
    if (el && st.running) el.textContent = 'Checking ' + st.done + ' / ' + st.total + '…';
    if (!st.running) { clearInterval(pxPoll); pxPoll = null; toast('Proxy check finished'); render(); }
  }, 2000);
  const limits = Array.from({ length: 10 }, (_, i) => i + 1);
  $('topActions').innerHTML =
    '<label class="toolbar small muted" title="How many profiles of one user may share a proxy. A source can override it.">Default accounts per proxy <select onchange="setAccountsPerProxy(this.value)">' +
    limits.map((n) => '<option' + (n === px.accountsPerProxy ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></label>' +
    (running ? '<span class="pill info" id="checkProgress">Checking ' + px.check.done + ' / ' + px.check.total + '…</span>'
      : '<button class="btn" onclick="checkScope()">Check proxies</button>') +
    (source && source.provider === 'webshare' ? '<button class="btn" onclick="syncSource(' + source.id + ')">Sync from Webshare</button>' : '') +
    '<button class="btn primary" onclick="importProxies()">Import proxies</button>';

  const stat = (n, label, f, cls) => '<button class="stat-link ' + (cls || '') + '" onclick="' + esc(f === undefined ? '' : 'pxGo(state.pxSource, ' + (f ? "'" + f + "'" : 'null') + ')') + '"><b>' + fmt(n) + '</b> ' + label + '</button>';
  const stats = '<div class="stat-line">' + stat(t.total, 'total', null) + stat(t.available, 'available', 'available', 'ok-text') + stat(t.used, 'used', 'used', 'info-text') +
    '<span class="stat-link info-text"><b>' + fmt(t.room) + '</b> with room for another account</span>' + stat(t.poor, 'poor', 'poor', 'warn-text') + '</div>';

  const locations = new Map();
  for (const p of scoped) {
    if (p.countryCode) locations.set(p.countryCode, p.countryCode);
    if (p.countryCode && p.health && p.health.city) locations.set(p.countryCode + '|' + p.health.city, p.countryCode + ' · ' + p.health.city);
  }
  const locOptions = [...locations.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const filters = '<div class="toolbar grow"><input type="search" id="pxSearch" class="grow" placeholder="Search host, source, location, user or profile…" aria-label="Search proxies" value="' + esc(state.pxSearch) + '" oninput="state.pxSearch=this.value; clearTimeout(window.st); window.st=setTimeout(render, 250)">' +
    '<select aria-label="Folder" onchange="pxGo(state.pxSource, this.value || null)"><option value="">All proxies</option>' + FOLDERS.map(([f, l]) => '<option value="' + f + '"' + (folder === f ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' +
    '<select aria-label="Location" onchange="state.pxLocation=this.value; render()"><option value="">All locations</option>' + locOptions.map(([v, l]) => '<option value="' + esc(v) + '"' + (state.pxLocation === v ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></div>';

  const picked = [...pxSelected].filter((id) => px.proxies.some((p) => p.id === id));
  const bulk = picked.length ? '<div class="bulk-bar"><b>' + picked.length + ' selected</b><button class="btn sm" onclick="checkScope({ ids: [...pxSelected] })">Check</button>' +
    '<button class="btn sm" onclick="bulkProxies(&quot;enable&quot;)">Enable</button><button class="btn sm" onclick="bulkProxies(&quot;disable&quot;)">Disable</button>' +
    '<button class="btn sm danger" onclick="bulkProxies(&quot;delete&quot;)">Delete</button><button class="btn ghost sm" onclick="pxSelected.clear(); render()">Clear</button></div>' : '';

  let rows = '';
  for (const [f, l] of FOLDERS) {
    if (folder && folder !== f) continue;
    const group = shown.filter((p) => p.folder === f);
    if (!group.length) continue;
    const ids = group.map((p) => p.id), allPicked = ids.every((id) => pxSelected.has(id));
    rows += '<tr class="group-row"><td class="pick"><input type="checkbox" aria-label="Select all in ' + l + '"' + (allPicked ? ' checked' : '') + ' onchange="pxPickAll(this.checked, [' + ids.join(',') + '])"></td>' +
      '<td colspan="5"><button class="group-toggle" onclick="pxFold(&quot;' + f + '&quot;)">' + (pxCollapsed.has(f) ? '▸' : '▾') + ' <span class="folder-dot ' + f + '"></span><b>' + l + '</b> <span class="muted">' + group.length + ' proxies</span></button></td>' +
      '<td><div class="actions"><button class="btn ghost sm" onclick="checkScope({ ids: [' + ids.join(',') + '] })">Check folder</button></div></td></tr>';
    if (!pxCollapsed.has(f)) rows += group.map(proxyRow).join('');
  }
  const head = '<div class="table-wrap"><table class="px-table"><thead><tr><th class="pick"></th><th>Proxy</th><th>Location</th><th>Assignment</th><th>Latency</th><th>Quality</th><th class="num">Actions</th></tr></thead><tbody>' +
    (rows || emptyRow(7, px.proxies.length ? 'No proxies match.' : 'No proxies yet. Add a source with + and import its proxies.')) + '</tbody></table></div>';

  const title = source ? esc(source.name) : 'All proxies';
  const subtitle = source ? (source.provider === 'webshare' ? 'Webshare · ' + source.protocol + ' · key …' + esc(source.last4 || '') + (source.lastSyncAt ? ' · synced ' + esc(ago(source.lastSyncAt)) : ' · never synced') : 'Manual · ' + source.protocol) +
    ' · ' + (source.accountsPerProxy == null ? 'default accounts per proxy (' + px.accountsPerProxy + ')' : source.accountsPerProxy + ' accounts per proxy')
    : 'Proxies your users connect through, from every source.';
  return '<div class="px-layout"><aside class="card tree">' + pxTree() + '</aside><div class="px-main">' +
    '<div><h2 class="px-title">' + title + '</h2><p class="muted" style="margin:2px 0 10px">' + subtitle + '</p>' + stats +
    '<p class="faint small" style="margin:8px 0 0">A proxy belongs to one user at a time; up to the accounts-per-proxy limit of that user’s profiles share it. Proxies move to Poor proxy when they can’t connect, a speed test times out, or the provider drops them. Speeds under 1 Mbps show as slow but stay in Available.</p></div>' +
    card('', '', filters, bulk + head) + '</div></div>';
};

async function setAccountsPerProxy(value) {
  await run(() => api('/proxies/settings', { method: 'PATCH', body: { accountsPerProxy: Number(value) } }), 'Default accounts per proxy: ' + value);
}
async function checkScope(scope) {
  const body = scope || (pxSelected.size ? { ids: [...pxSelected] } : { ...(state.pxSource != null ? { sourceId: state.pxSource } : {}), ...(state.pxFolder ? { folder: state.pxFolder } : {}) });
  await run(async () => { const r = await api('/proxies/check', { method: 'POST', body }); toast('Checking ' + r.check.total + ' proxies…'); });
}
async function checkOne(id) {
  toast('Checking proxy…');
  await run(async () => {
    const h = await api('/proxies/' + id + '/check', { method: 'POST' });
    toast('Check done: ' + (GRADES[h.grade] || GRADES.untested)[1] + (h.error && h.grade !== 'good' && h.grade !== 'slow' ? ' (' + h.error + ')' : ''), h.grade === 'dead' || h.grade === 'timeout');
  });
}
async function bulkProxies(action) {
  const ids = [...pxSelected];
  const go = async () => { const r = await api('/proxies/bulk', { method: 'POST', body: { ids, action } }); pxSelected.clear(); toast(r.changed + ' proxies ' + action + 'd' + (r.revokedLeases ? ', ' + r.revokedLeases + ' leases ended' : '')); };
  if (action === 'enable') return run(go);
  confirmAction((action === 'delete' ? 'Delete ' : 'Disable ') + ids.length + ' proxies?', 'Anyone holding them loses the lease.' + (action === 'delete' ? ' This can’t be undone.' : ''), action === 'delete' ? 'Delete' : 'Disable', go);
}
const sourceFields = (s) => [
  [{ name: 'name', label: 'Name', required: true, maxlength: 60, value: s ? s.name : '', placeholder: 'e.g. Webshare residential' }],
  ...(s ? [] : [[{ name: 'provider', label: 'Provider', type: 'select', value: 'webshare', options: [['webshare', 'Webshare (sync with API key)'], ['manual', 'Manual (paste proxies)']] }]]),
  [{ name: 'protocol', label: 'Protocol', type: 'select', value: s ? s.protocol : 'http', options: [['http', 'HTTP'], ['socks5', 'SOCKS5']], help: 'Webshare proxies speak both; pasted lines without a scheme use this.' },
   { name: 'accountsPerProxy', label: 'Accounts per proxy', type: 'select', value: s && s.accountsPerProxy != null ? String(s.accountsPerProxy) : '', options: [['', 'Use default'], ...Array.from({ length: 10 }, (_, i) => [String(i + 1), String(i + 1)])] }],
  ...(!s || s.provider === 'webshare' ? [[{ name: 'apiKey', label: 'Webshare API key', type: 'password', mono: true, autocomplete: 'new-password', placeholder: s ? 'Leave blank to keep the current key' : 'Only for Webshare sources', help: 'Stored encrypted; shown only by its last four characters.' }]] : []),
];
function addSource() {
  openForm({ title: 'Add a proxy source', submit: 'Add source', rows: sourceFields(), onSubmit: async (v) => {
    const r = await api('/proxies/sources', { method: 'POST', body: { name: v.name.trim(), provider: v.provider, protocol: v.protocol, accountsPerProxy: v.accountsPerProxy ? Number(v.accountsPerProxy) : null, apiKey: v.apiKey ? v.apiKey.trim() : undefined } });
    state.pxSource = r.id; state.pxFolder = null; pxExpanded.add(r.id);
    toast('Source added');
    setTimeout(() => v.provider === 'webshare' ? syncSource(r.id) : importInto(r.id), 50);
  } });
}
function editSource(id) {
  const s = px.sources.find((x) => x.id === id); if (!s) return;
  openForm({ title: 'Source settings', rows: [...sourceFields(s), [{ name: 'enabled', label: 'Status', type: 'select', value: String(s.enabled), options: [['true', 'Enabled: its proxies can be leased'], ['false', 'Disabled: no new leases or syncs']] }]],
    onSubmit: async (v) => {
      const body = { name: v.name.trim(), protocol: v.protocol, accountsPerProxy: v.accountsPerProxy ? Number(v.accountsPerProxy) : null, enabled: v.enabled === 'true' };
      if (v.apiKey && v.apiKey.trim()) body.apiKey = v.apiKey.trim();
      await api('/proxies/sources/' + id, { method: 'PATCH', body }); toast('Source saved');
    } });
}
function removeSource(id) {
  const s = px.sources.find((x) => x.id === id); if (!s) return;
  confirmAction('Delete ' + s.name + '?', 'This deletes the source and its ' + s.counts.total + ' proxies' + (s.counts.used ? ', and ends the leases on ' + s.counts.used + ' of them' : '') + '. This can’t be undone.', 'Delete source', async () => {
    await api('/proxies/sources/' + id, { method: 'DELETE' }); if (state.pxSource === id) state.pxSource = null;
  });
}
async function syncSource(id) {
  toast('Syncing from Webshare…');
  await run(async () => {
    const r = await api('/proxies/sources/' + id + '/sync', { method: 'POST' });
    if (!r.found) return toast('Webshare listed no working proxies on this account’s default plan.', true);
    toast('Synced ' + r.found + ' proxies' + (r.mode === 'backbone' ? ' (backbone, via p.webshare.io)' : '') + ': ' + r.added + ' new' + (r.missing ? ', ' + r.missing + ' no longer listed' : ''));
  });
}
function importInto(id) {
  const s = px.sources.find((x) => x.id === id) || { name: 'this source', protocol: 'http' };
  openForm({ title: 'Paste proxies into ' + s.name, submit: 'Import',
    text: 'One per line: <span class="mono">host:port:user:pass</span>, <span class="mono">user:pass@host:port</span>, <span class="mono">host:port</span>, or a full URL. Lines without a scheme use ' + esc(s.protocol) + '.',
    rows: [[{ name: 'text', label: 'Proxies', type: 'textarea', mono: true, required: true }], [{ name: 'country', label: 'Country code (optional)', maxlength: 2, placeholder: 'Filled in by the check if empty' }]],
    onSubmit: async (v) => {
      const r = await api('/proxies/sources/' + id + '/import', { method: 'POST', body: { text: v.text, country: v.country.trim() || undefined } });
      toast('Imported ' + r.added + (r.alreadyPresent ? ', ' + r.alreadyPresent + ' already saved' : '') + (r.invalid ? ', ' + r.invalid + ' lines not understood' : ''));
    } });
}
function importProxies() {
  const { source } = pxScope();
  if (source) return source.provider === 'webshare' ? syncSource(source.id) : importInto(source.id);
  if (!px.sources.length) return addSource();
  openForm({ title: 'Import proxies', submit: 'Continue', text: 'Choose where the proxies go. Webshare sources sync from their account; manual sources take pasted proxies.',
    fields: [{ name: 'source', label: 'Source', type: 'select', value: String(px.sources[0].id), options: [...px.sources.map((s) => [String(s.id), s.name + ' (' + (s.provider === 'webshare' ? 'Webshare' : 'manual') + ')']), ['new', 'New source…']] }],
    onSubmit: async (v) => {
      if (v.source === 'new') return void setTimeout(addSource, 50);
      const s = px.sources.find((x) => String(x.id) === v.source);
      setTimeout(() => s.provider === 'webshare' ? syncSource(s.id) : importInto(s.id), 50);
    } });
}
function editProxy(id) {
  const p = px.proxies.find((x) => x.id === id); if (!p) return;
  openForm({ title: 'Edit proxy', text: '<span class="mono">' + esc(p.origin) + '</span>',
    rows: [[{ name: 'label', label: 'Label', value: p.label, maxlength: 100 }, { name: 'country', label: 'Country code', value: p.countryCode || '', maxlength: 2 }, { name: 'priority', label: 'Priority', type: 'number', value: p.priority, help: 'Higher is leased first.' }],
      [{ name: 'cityCode', label: 'City code for names', value: p.cityCode || '', maxlength: 5, placeholder: 'from the check', help: 'Such as NY. Empty: taken from the checked city through the city codes table.' + (p.name ? ' Its name ' + esc(p.name) + ' keeps its city.' : '') }]],
    onSubmit: async (v) => { await api('/proxies/' + id, { method: 'PATCH', body: { label: v.label.trim(), priority: Number(v.priority || 0), country: v.country.trim() || null, cityCode: v.cityCode.trim() || null } }); toast('Proxy saved'); } });
}
function toggleProxy(id, enabled) {
  const p = px.proxies.find((x) => x.id === id);
  const action = () => api('/proxies/' + id, { method: 'PATCH', body: { enabled } });
  if (!enabled && p && p.holder) return confirmAction('Disable this proxy?', esc(p.holder.user.name) + ' is using it on ' + p.holder.profiles.length + ' profile(s). ' +
    (p.name ? 'Its name ' + esc(p.name) + ' moves to a spare in the same city if there is one; otherwise those leases end.' : 'Disabling it ends those leases.'), 'Disable', action);
  run(action, enabled ? 'Proxy enabled' : 'Proxy disabled');
}
function deleteProxy(id) {
  const p = px.proxies.find((x) => x.id === id);
  confirmAction('Delete this proxy?', (p && p.name ? 'Its name ' + esc(p.name) + ' moves to a spare in the same city if there is one. ' : '') +
    (p && p.holder ? esc(p.holder.user.name) + ' is using it; without a spare their leases end. ' : '') + 'This can’t be undone.', 'Delete proxy', () => api('/proxies/' + id, { method: 'DELETE' }));
}
function revokeProxy(id) {
  const p = px.proxies.find((x) => x.id === id); if (!p || !p.holder) return;
  confirmAction('Revoke ' + p.holder.profiles.length + ' lease(s)?', esc(p.holder.user.name) + ' loses this proxy on every profile. It rests before another user can lease it.', 'Revoke', async () => {
    for (const h of p.holder.profiles) await api('/leases/' + h.leaseId + '/revoke', { method: 'POST', body: {} });
  });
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
      if (e.kind === 'leased') return 'Leased to profile ' + esc(d.profile_id || '—') + (d.name ? ' (asked for ' + esc(d.name) + ')' : d.city ? ' (asked for any ' + esc(d.city) + ')' : d.country ? ' (asked for ' + esc(d.country) + ')' : '') + (d.swapped_from ? ', replacing ' + esc(d.swapped_from) : '');
      if (e.kind === 'moved') return 'Moved from profile ' + esc(d.from && d.from.profile_id) + ' to ' + esc(d.to && d.to.profile_id) + (d.from && d.to && d.from.device_id !== d.to.device_id ? ' on another device' : '');
      if (e.kind === 'released') return d.reason === 'swapped' ? 'Released for a swap' : 'Released by the user';
      if (e.kind === 'revoked') return 'Ended: ' + esc(d.reason) + (d.note ? ' (' + esc(d.note) + ')' : '');
      if (e.kind === 'replaced') return 'New upstream behind ' + esc(d.name) + ': proxy #' + esc(d.from_proxy) + ' → #' + esc(d.to_proxy) + (d.forced ? ' (forced by admin)' : '');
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


// ---- proxy names ------------------------------------------------------------------
let nm = null;
pages.names = async () => {
  nm = await api('/names');
  state.counts.names = nm.names.length;
  const st = nm.settings;
  const cityRows = nm.cities.map((c) => '<tr><td><b>' + esc(c.city) + '</b></td><td class="num">' + c.names + '</td><td class="num">' + c.free + '</td><td class="num">' + c.held + '</td>' +
    '<td class="num">' + (c.down ? '<span class="bad-text">' + c.down + '</span>' : '0') + '</td><td class="num">' + (c.spares ? c.spares : '<span class="warn-text">0</span>') + '</td>' +
    '<td>' + acts([btn('Name a proxy', "createName('" + c.city + "')")]) + '</td></tr>').join('');
  const unmapped = nm.unmappedCities.map((u) => '<tr><td>' + esc(u.city) + '</td><td class="num">' + u.count + '</td><td>' + acts([btn('Set code', 'setCityCode(' + JSON.stringify(u.city).replace(/"/g, '&quot;') + ')')]) + '</td></tr>').join('');
  const status = (n) => {
    if (n.down) return pill('bad', 'down') + (n.replaceRequestedAt ? ' <span class="faint small">waiting for a spare</span>' : '');
    if (n.replaceRequestedAt) return pill('warn', 'replacement pending');
    if (n.holder) return pill('ok', 'in use');
    return n.resting ? pill('warn', 'resting') : '<span class="faint">Free</span>';
  };
  const rows = nm.names.map((n) => {
    const more = [['Replace when idle', "replaceName('" + n.name + "', false)"], ['Replace now', "replaceName('" + n.name + "', true)"]];
    if (!n.holder) more.push(null, ['Delete name', "deleteName('" + n.name + "')", 'danger']);
    const up = n.upstream;
    return '<tr><td><b>' + esc(n.name) + '</b></td>' +
      '<td>' + (n.holder ? '<b>' + esc(n.holder.user.name) + '</b> <span class="faint small">' + n.holder.profiles + ' profile(s)</span>' : '<span class="faint">—</span>') + '</td>' +
      '<td><span class="mono"' + tip([up.source, up.label, up.city].filter(Boolean).join(' · ')) + '>' + esc(up.origin.replace(/^[a-z0-9]+:\/\//, '')) + '</span> ' + pill((GRADES[up.grade] || GRADES.untested)[0], (GRADES[up.grade] || GRADES.untested)[1]) + '</td>' +
      '<td>' + status(n) + '</td><td class="nowrap">' + (n.lastTrafficAt ? esc(ago(n.lastTrafficAt)) : '<span class="faint">never</span>') + '</td>' +
      '<td>' + acts([], more) + '</td></tr>';
  }).join('');
  const settings = '<div class="toolbar">' + btn('Spares per city: ' + st.sparesPerCity, 'editNameSettings()') + btn('Auto naming: ' + (st.autoName ? 'on' : 'off'), 'toggleAutoName(' + !st.autoName + ')') +
    btn('City codes (' + Object.keys(st.cityCodes).length + ')', 'editCityCodes()') + btn('Run now', 'runNameMaintenance()') + '</div>';
  return '<p class="page-intro">Users see only names such as NY-2, never the IP. A name is permanent and never reused. When the proxy behind it dies or you replace it, ' +
    'the name moves to a spare of the same city once its user has been idle for a while, and the user keeps the same login. Names never move to another city.</p>' +
    card('Cities', 'Spares are healthy unnamed proxies kept to replace dead ones.', settings, table(['City', ['Names', 'num'], ['Free', 'num'], ['In use', 'num'], ['Down', 'num'], ['Spares', 'num'], ''], cityRows || emptyRow(7, 'No names yet. Check proxies so their city is known, then run naming.'))) +
    (unmapped ? card('Cities without a code', 'Healthy proxies in these cities get no name until the city has a code.', '', table(['City', ['Proxies', 'num'], ''], unmapped)) : '') +
    card('Names', '', '', table(['Name', 'Held by', 'Proxy behind it', 'Status', 'Last traffic', ''], rows || emptyRow(6, 'No names yet.')));
};
function createName(city) {
  openForm({ title: 'Name a proxy in ' + city, text: 'The best healthy unnamed ' + esc(city) + ' proxy gets the next number. Spares are used too, so the city may be left without one.', submit: 'Create name',
    onSubmit: async () => { const out = await api('/names', { method: 'POST', body: { city } }); toast(out.name + ' created'); } });
}
function setCityCode(city) {
  openForm({ title: 'Code for ' + city, fields: [{ name: 'code', label: 'City code', maxlength: 5, required: true, placeholder: 'such as NY', help: 'Two to five letters. Names in this city look like CODE-1.' }],
    onSubmit: async (v) => { await api('/names/settings', { method: 'PATCH', body: { cityCodes: { ...nm.settings.cityCodes, [city]: v.code.trim().toUpperCase() } } }); toast('City code saved'); } });
}
function editCityCodes() {
  const text = Object.entries(nm.settings.cityCodes).map(([c, code]) => c + ' = ' + code).join('\n');
  openForm({ title: 'City codes', text: 'One per line: the city as the location check spells it, then its code. Changing a code never renames existing names.',
    fields: [{ name: 'codes', label: 'Cities', type: 'textarea', value: text, mono: true }],
    onSubmit: async (v) => {
      const cityCodes = {};
      for (const line of v.codes.split('\n')) {
        if (!line.trim()) continue;
        const at = line.lastIndexOf('=');
        if (at < 1) throw new Error('Write each line as City = CODE: ' + line);
        cityCodes[line.slice(0, at).trim()] = line.slice(at + 1).trim().toUpperCase();
      }
      await api('/names/settings', { method: 'PATCH', body: { cityCodes } }); toast('City codes saved');
    } });
}
function editNameSettings() {
  openForm({ title: 'Spares per city', fields: [{ name: 'spares', label: 'Spares kept per city', type: 'number', value: nm.settings.sparesPerCity, help: 'Healthy unnamed proxies kept to replace dead names. Only proxies beyond these get names automatically.' }],
    onSubmit: async (v) => { await api('/names/settings', { method: 'PATCH', body: { sparesPerCity: Number(v.spares) } }); toast('Saved'); } });
}
const toggleAutoName = (on) => run(() => api('/names/settings', { method: 'PATCH', body: { autoName: on } }), on ? 'Auto naming on' : 'Auto naming off');
const runNameMaintenance = () => run(async () => {
  const out = await api('/names/maintain', { method: 'POST', body: {} });
  toast(out.replaced.length + ' replaced, ' + out.named.length + ' new name(s)' + (out.waiting.length ? ', waiting: ' + out.waiting.join(', ') : ''));
});
function replaceName(name, force) {
  const n = nm.names.find((x) => x.name === name);
  const go = async () => {
    const out = await api('/names/' + name + '/replace', { method: 'POST', body: { force } });
    toast(out.moved ? name + ' now runs through another proxy' : out.message || 'Replacement pending');
  };
  if (force && n && n.holder) return confirmAction('Replace ' + name + ' now?', esc(n.holder.user.name) + ' is using it. Their open connections drop and reconnect through the new proxy, with a new IP.', 'Replace now', go);
  run(go);
}
const deleteName = (name) => confirmAction('Delete ' + name + '?', 'The proxy behind it stays as a spare. The number ' + esc(name) + ' is never given again.', 'Delete name', () => api('/names/' + name, { method: 'DELETE' }));

// ---- render loop -------------------------------------------------------------
let rendering = false;
let lastRendered = null;
async function render() {
  if (rendering) return; rendering = true;
  const id = current();
  $('title').textContent = id === 'user' ? 'User' : PAGES.find((p) => p.id === id).label;
  $('topActions').innerHTML = '';
  // Redrawing replaces the page; a search box being typed in keeps its focus and cursor.
  const typing = document.activeElement && document.activeElement.id && $('page').contains(document.activeElement) ? document.activeElement : null;
  const caret = typing && typing.selectionStart;
  // The tree scrolls on its own; a redraw of the same page keeps its place.
  const oldTree = $('page').querySelector('.tree');
  const treeTop = id === lastRendered && oldTree ? oldTree.scrollTop : 0;
  try {
    $('page').innerHTML = await pages[id]();
    lastRendered = id;
    const newTree = $('page').querySelector('.tree');
    if (newTree && treeTop) newTree.scrollTop = treeTop;
    const again = typing && $(typing.id);
    if (again) { again.focus(); if (caret != null && again.setSelectionRange) again.setSelectionRange(caret, caret); }
    $('updated').textContent = 'Updated ' + new Date().toLocaleTimeString();
  } catch (error) {
    if (error.message !== 'unauthorized') $('page').innerHTML = card('Could not load this page', '', '', '<div class="card-body">' + esc(error.message) + '<p class="muted">If you just updated the server, check that the database schema is up to date.</p></div>');
  } finally { rendering = false; renderNav(); }
}
async function loadCounts() {
  try {
    const [keys, users, proxies, leases, clients] = await Promise.all([api('/keys'), api('/users'), api('/proxies'), api('/leases?state=active'), api('/clients')]);
    Object.assign(state.counts, { keys: keys.length, users: users.length, proxies: proxies.totals.total, leases: leases.length, tokens: clients.length });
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
