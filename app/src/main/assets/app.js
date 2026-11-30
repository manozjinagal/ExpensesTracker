// Kharcha — Expense Tracker
// Runs inside the Android app's WebView (also works in a desktop browser).
// - Expenses can sync two-way with the user's Google Sheet through their own
//   Apps Script web app (apps-script/Code.gs). The sheet is the source of truth;
//   changes made here are queued and sent whenever the phone is online.
// - Bank SMS arrive through Android's Share menu or by pasting (no SMS permission).

'use strict';

// ---- Constants ----
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const IS_APP = typeof window.AndroidApp !== 'undefined';
const BANK = 'Bank / UPI';
const CARD = 'Credit card';
const SETUP_GUIDE_URL = 'https://github.com/manozjinagal/ExpensesTracker/blob/main/SHEET_SYNC.md';

// Categories from the "Categories" tab; replaced by the sheet's list on every sync
const DEFAULT_CATEGORIES = [
  ['Loans & EMIs', true], ['Family support', true], ['Groceries & household', true],
  ['Bills & recharges', true], ['Travel & fuel', true], ['Food & eating out', true],
  ['Shopping', true], ['Health & personal care', true], ['Education', true], ['Farm', true],
  ['Savings & investments', true], ['Gifts & occasions', true], ['Udhaar (borrowed/lent)', true],
  ['Other', true], ['Card bill (older, not split)', true], ['Credit card bill', false],
].map(([name, counted]) => ({ name, counted }));

const CAT_ICONS = {
  'Loans & EMIs': '🏦', 'Family support': '👪', 'Groceries & household': '🛒',
  'Bills & recharges': '💡', 'Travel & fuel': '⛽', 'Food & eating out': '🍽️',
  'Shopping': '🛍️', 'Health & personal care': '💊', 'Education': '🎓', 'Farm': '🌾',
  'Savings & investments': '💰', 'Gifts & occasions': '🎁', 'Udhaar (borrowed/lent)': '🤝',
  'Other': '📦', 'Card bill (older, not split)': '💳', 'Credit card bill': '💳',
};
const catIcon = name => CAT_ICONS[name] || '📦';

// Chart colors: validated categorical palette (dark steps) for this app's surface
const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef'];
const REST_COLOR = '#6b6862';

// ---- Helpers ----
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmt(n) { return Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }

function fmtShort(n) {
  const a = Math.abs(n);
  if (a >= 100000) return (n / 100000).toFixed(a >= 1000000 ? 0 : 1).replace(/\.0$/, '') + 'L';
  if (a >= 1000) return (n / 1000).toFixed(a >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
}

function localDateStr(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function parseLocalDate(str) {
  const [y, m, d] = String(str).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

const monthKey = (y, m0) => y + '-' + String(m0 + 1).padStart(2, '0');
const monthLabel = key => { const [y, m] = key.split('-').map(Number); return MONTHS[m - 1] + ' ' + y; };
function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return monthKey(d.getFullYear(), d.getMonth());
}

function timeAgo(ts) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

// ---- State ----
const now = new Date();
let activeMonth = monthKey(now.getFullYear(), now.getMonth());

function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem('kharcha_state') || 'null');
    if (s && Array.isArray(s.expenses)) return s;
  } catch (e) {}
  return null;
}

let state; // loaded at the bottom of the file, after SEED is defined

function saveState() {
  try { localStorage.setItem('kharcha_state', JSON.stringify(state)); }
  catch (e) { showToast('Could not save data', true); }
}

// v1 → v2: sheet-style categories, "paid by", month keys "YYYY-MM"
function migrate() {
  state.smsSeen = state.smsSeen || {};
  state.queue = state.queue || [];
  state.categories = state.categories && state.categories.length ? state.categories : DEFAULT_CATEGORIES;
  if (state.version === 2) return;
  const catMap = {
    food: 'Groceries & household', home: 'Bills & recharges', transport: 'Travel & fuel',
    health: 'Health & personal care', utility: 'Bills & recharges', savings: 'Loans & EMIs', other: 'Other',
  };
  const seedKeys = new Set(SEED.map(e => e.date + '|' + e.desc + '|' + e.amount));
  state.expenses = (state.expenses || []).map(e => ({
    id: e.id || uid(),
    date: e.date,
    month: e.month || String(e.date).slice(0, 7),
    desc: e.desc,
    amount: Number(e.amount),
    category: catMap[e.category] || e.category || 'Other',
    paidBy: e.paidBy || BANK,
    seed: e.seed || seedKeys.has(e.date + '|' + e.desc + '|' + e.amount),
  }));
  const inc = {};
  Object.entries(state.incomeByMonth || {}).forEach(([k, v]) => {
    const m = k.match(/^(\d{4})-(\d{1,2})$/);
    if (m && +m[2] <= 11) inc[monthKey(+m[1], +m[2])] = v; // v1 keys were "YYYY-<0-based month>"
  });
  state.incomeByMonth = inc;
  state.version = 2;
}

// ---- Data access (local list, or sheet data + pending changes) ----
const isSynced = () => !!(state.sync && state.sync.url);

function sameEntry(a, b) {
  return a.month === b.month && a.desc.trim() === String(b.desc).trim() && Number(a.amount) === Number(b.amount)
    && (a.paidBy || BANK) === (b.paidBy || BANK) && (!a.date || !b.date || a.date === b.date);
}

function allExpenses() {
  if (!isSynced()) return state.expenses;
  const list = (state.sheetTx || []).slice();
  state.queue.forEach(op => {
    if (op.type === 'add') list.push({ ...op.entry, id: 'q' + op.opId, pending: true });
    if (op.type === 'delete') {
      const i = list.findIndex(e => !e.pending && sameEntry(e, op.entry));
      if (i >= 0) list.splice(i, 1);
    }
  });
  return list;
}

function incomeFor(month) {
  if (isSynced()) {
    for (let i = state.queue.length - 1; i >= 0; i--) {
      const op = state.queue[i];
      if (op.type === 'income' && op.month === month) return op.income;
    }
  }
  return state.incomeByMonth[month] || 0;
}

function categoryList() { return state.categories && state.categories.length ? state.categories : DEFAULT_CATEGORIES; }
function isCounted(cat) { const c = categoryList().find(x => x.name === cat); return c ? c.counted : true; }

// Same arithmetic as the sheet's "Month by month" tab
function monthStats(month) {
  const items = allExpenses().filter(e => e.month === month);
  let paidBank = 0, card = 0, spent = 0;
  items.forEach(e => {
    const a = Number(e.amount) || 0;
    if (e.paidBy === CARD) card += a; else paidBank += a;
    if (isCounted(e.category)) spent += a;
  });
  const income = incomeFor(month);
  return { items, income, paidBank, card, spent, leftOver: income - paidBank };
}

// ---- Month bar ----
function monthRange() {
  const cur = monthKey(now.getFullYear(), now.getMonth());
  let min = shiftMonth(cur, -11), max = cur;
  allExpenses().forEach(e => { if (e.month && e.month < min) min = e.month; if (e.month && e.month > max) max = e.month; });
  const out = [];
  for (let k = min; k <= max && out.length < 120; k = shiftMonth(k, 1)) out.push(k);
  return out;
}

function buildMonthBar() {
  const bar = document.getElementById('monthBar');
  bar.innerHTML = '';
  let activeChip = null;
  monthRange().forEach(k => {
    const [y, m] = k.split('-').map(Number);
    const chip = document.createElement('div');
    chip.className = 'month-chip' + (k === activeMonth ? ' active' : '');
    chip.textContent = MONTHS[m - 1] + "'" + String(y).slice(2);
    chip.onclick = () => { activeMonth = k; buildMonthBar(); renderAll(); };
    bar.appendChild(chip);
    if (k === activeMonth) activeChip = chip;
  });
  if (activeChip) activeChip.scrollIntoView({ inline: 'center', block: 'nearest' });
}

// ---- Summary ----
function updateSummary() {
  const s = monthStats(activeMonth);
  document.getElementById('sumIncome').textContent = '₹' + fmt(s.income);
  document.getElementById('sumExpense').textContent = '₹' + fmt(s.spent);
  document.getElementById('sumCard').textContent = s.card ? `incl. ₹${fmt(s.card)} card` : '';
  const el = document.getElementById('sumBalance');
  el.textContent = (s.leftOver < 0 ? '-₹' : '₹') + fmt(Math.abs(s.leftOver));
  el.className = 'sum-value balance ' + (s.leftOver >= 0 ? 'positive' : 'negative');
  document.getElementById('sumSaved').textContent = s.income ? `${(s.leftOver / s.income * 100).toFixed(1)}% saved` : '';
  const inp = document.getElementById('incomeInput');
  if (document.activeElement !== inp) inp.value = s.income || '';
}

// ---- Income ----
function saveIncome() {
  const val = parseFloat(document.getElementById('incomeInput').value) || 0;
  if (isSynced()) {
    queueOp({ type: 'income', month: activeMonth, income: val });
  } else {
    state.incomeByMonth[activeMonth] = val;
    saveState();
  }
  updateSummary();
  if (document.getElementById('view-charts').classList.contains('active')) renderCharts();
  document.getElementById('incomeInput').blur();
  showToast(isSynced() ? 'Income saved — syncing to sheet' : 'Income updated!');
}

// ---- Expense list ----
function renderExpenses() {
  const list = document.getElementById('expenseList');
  const items = allExpenses().filter(e => e.month === activeMonth);

  if (items.length === 0) {
    list.innerHTML = `<div class="empty-state"><div class="icon">📋</div><p>No expenses for ${monthLabel(activeMonth)} yet.<br/>Tap + to add your first entry.</p></div>`;
    return;
  }

  // Newest first; entries without a date (older history) go last
  items.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const groups = new Map();
  items.forEach(e => {
    const label = e.date
      ? parseLocalDate(e.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', weekday: 'short' })
      : 'No date';
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(e);
  });

  list.innerHTML = '';
  groups.forEach((rows, label) => {
    const grp = document.createElement('div');
    grp.className = 'date-group';
    const total = rows.reduce((s, e) => s + Number(e.amount), 0);
    grp.innerHTML = `<div class="date-label">${esc(label)}<span class="date-total">₹${fmt(total)}</span></div>`;
    rows.forEach(e => {
      const div = document.createElement('div');
      div.className = 'expense-item';
      div.innerHTML = `
        <div class="expense-left">
          <div class="expense-icon">${catIcon(e.category)}</div>
          <div style="min-width:0">
            <div class="expense-desc">${esc(e.desc)}</div>
            <div class="expense-cat">${esc(e.category)}${e.paidBy === CARD ? '<span class="tag-card">Card</span>' : ''}${e.pending ? '<span class="pending-dot">⏳ syncing</span>' : ''}</div>
          </div>
        </div>
        <div class="expense-amount">₹${fmt(e.amount)}</div>
        <button class="expense-delete" aria-label="Delete">✕</button>
      `;
      div.querySelector('.expense-delete').onclick = () => deleteExpense(e);
      grp.appendChild(div);
    });
    list.appendChild(grp);
  });
}

function deleteExpense(e) {
  if (!confirm(`Delete "${e.desc}" (₹${fmt(e.amount)})?` + (isSynced() && !e.pending ? '\n\nIt will also be removed from your Google Sheet.' : ''))) return;
  if (!isSynced()) {
    state.expenses = state.expenses.filter(x => x.id !== e.id);
    saveState();
  } else if (e.pending) {
    // Not in the sheet yet: just drop the queued add
    state.queue = state.queue.filter(op => 'q' + op.opId !== e.id);
    saveState();
  } else {
    queueOp({ type: 'delete', month: e.month, entry: { date: e.date, month: e.month, desc: e.desc, amount: e.amount, paidBy: e.paidBy } });
  }
  renderAll();
  showToast('Expense removed');
}

// ---- Add expense ----
function categoryOptions(selected) {
  return categoryList().map(c =>
    `<option value="${esc(c.name)}"${c.name === selected ? ' selected' : ''}>${catIcon(c.name)} ${esc(c.name)}</option>`).join('');
}

function openModal() {
  document.getElementById('fCat').innerHTML = categoryOptions('Other');
  const today = new Date();
  const cur = monthKey(today.getFullYear(), today.getMonth());
  document.getElementById('fDate').value = activeMonth === cur ? localDateStr(today) : activeMonth + '-01';
  document.getElementById('modalOverlay').classList.add('open');
}

function closeModal() {
  document.getElementById('modalOverlay').classList.remove('open');
  document.getElementById('fDesc').value = '';
  document.getElementById('fAmount').value = '';
}

function addEntry(entry) {
  const e = {
    date: entry.date,
    month: entry.date.slice(0, 7),
    desc: String(entry.desc).trim(),
    amount: Math.round(Number(entry.amount) * 100) / 100,
    category: entry.category || 'Other',
    paidBy: entry.paidBy === CARD ? CARD : BANK,
  };
  if (isSynced()) queueOp({ type: 'add', entry: e }, true);
  else { state.expenses.push({ id: uid(), ...e }); saveState(); }
  return e;
}

function addExpenseFromForm() {
  const desc = document.getElementById('fDesc').value.trim();
  const amount = parseFloat(document.getElementById('fAmount').value);
  const date = document.getElementById('fDate').value;
  if (!desc || !(amount > 0) || !date) { showToast('Please fill all fields', true); return; }
  const e = addEntry({ desc, amount, date, category: document.getElementById('fCat').value, paidBy: document.getElementById('fPaid').value });
  activeMonth = e.month;
  closeModal();
  buildMonthBar();
  renderAll();
  showToast(isSynced() ? 'Added — syncing to sheet' : 'Expense added! ✓');
}

// ---- Google Sheet sync ----
let syncing = false, syncAgain = false, syncTimer = null, syncError = '';
let reqSeq = 0;
const pendingReq = {};

function queueOp(op, quiet) {
  op.opId = uid();
  state.queue.push(op);
  saveState();
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow(false), 600);
  updateSyncPill();
}

window.__httpDone = function (id, status, text) {
  const p = pendingReq[id];
  if (!p) return;
  delete pendingReq[id];
  if (status >= 200 && status < 300) {
    try { p.resolve(JSON.parse(text)); }
    catch (e) {
      p.reject(new Error(/<html|<!doctype/i.test(text)
        ? 'The link returned a Google page instead of data. Check the deployment has access "Anyone" and that you authorised the script.'
        : 'Unexpected response from the sheet'));
    }
  } else {
    p.reject(new Error(status === 0 ? (text || 'No internet connection') : 'Sheet returned error ' + status));
  }
};

function api(url, payload) {
  if (IS_APP && AndroidApp.http) {
    return new Promise((resolve, reject) => {
      const id = ++reqSeq;
      pendingReq[id] = { resolve, reject };
      AndroidApp.http(id, url, JSON.stringify(payload));
      setTimeout(() => { if (pendingReq[id]) { delete pendingReq[id]; reject(new Error('Timed out. Check your internet.')); } }, 90000);
    });
  }
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) })
    .then(r => r.text()).then(t => {
      try { return JSON.parse(t); } catch (e) { throw new Error('Unexpected response from the sheet'); }
    });
}

function applySheetData(res) {
  if (Array.isArray(res.categories) && res.categories.length) state.categories = res.categories;
  state.sheetTx = (res.transactions || []).map((t, i) => ({ ...t, amount: Number(t.amount) || 0, id: 's' + i }));
  state.incomeByMonth = res.income || {};
  state.sync.sheetName = res.sheetName || state.sync.sheetName;
  state.sync.lastSync = Date.now();
}

async function syncNow(manual) {
  if (!isSynced()) { if (manual) openSettings(); return; }
  if (syncing) { syncAgain = true; return; }
  syncing = true; syncError = '';
  updateSyncPill();
  const ops = state.queue.slice();
  try {
    const res = await api(state.sync.url, { action: 'sync', key: state.sync.key, ops: ops.map(opPayload) });
    if (!res || !res.ok) throw new Error(res && res.error || 'Sync failed');
    const sent = new Set(ops.map(o => o.opId));
    state.queue = state.queue.filter(o => !sent.has(o.opId));
    (res.results || []).filter(r => !r.ok).forEach(r => showToast('Sheet: ' + r.error, true));
    const created = (res.results || []).find(r => r.created);
    applySheetData(res);
    saveState();
    if (created) showToast(`Created tab "${created.tab}" in your sheet`);
    else if (manual) showToast('Synced with Google Sheet ✓');
  } catch (e) {
    syncError = e.message || String(e);
    if (manual) showToast(syncError, true);
  }
  syncing = false;
  buildMonthBar();
  renderAll();
  if (syncAgain) { syncAgain = false; syncNow(false); }
}

function opPayload(op) {
  if (op.type === 'add') return { type: 'add', opId: op.opId, ...op.entry };
  if (op.type === 'delete') return { type: 'delete', opId: op.opId, ...op.entry };
  return { type: op.type, opId: op.opId, month: op.month, income: op.income };
}

function updateSyncPill() {
  const pill = document.getElementById('syncPill');
  const text = document.getElementById('syncText');
  const q = state.queue.length;
  let cls = '', label;
  if (!isSynced()) label = 'Connect sheet';
  else if (syncing) { cls = 'busy'; label = 'Syncing…'; }
  else if (syncError) { cls = 'err'; label = q ? `${q} not synced` : 'Offline'; }
  else if (q) { cls = 'busy'; label = `${q} pending`; }
  else { cls = 'ok'; label = 'Synced'; }
  pill.className = 'sync-pill ' + cls;
  text.textContent = label;
  if (document.getElementById('settingsOverlay').classList.contains('open')) renderSettings();
}

function openSettings() {
  renderSettings();
  document.getElementById('settingsOverlay').classList.add('open');
}

function closeSettings() { document.getElementById('settingsOverlay').classList.remove('open'); }

function renderSettings() {
  const box = document.getElementById('syncStatusBox');
  const on = isSynced();
  document.getElementById('syncSetup').style.display = on ? 'none' : 'block';
  document.getElementById('syncConnected').style.display = on ? 'block' : 'none';
  if (!on) {
    box.innerHTML = 'Not connected. Expenses are saved on this phone only.';
    return;
  }
  const q = state.queue.length;
  box.innerHTML = `Connected to <b>${esc(state.sync.sheetName || 'your sheet')}</b><br/>
    Last synced: <b>${timeAgo(state.sync.lastSync)}</b>${q ? `<br/>Waiting to sync: <b>${q} change${q > 1 ? 's' : ''}</b>` : ''}
    ${syncError ? `<br/><span style="color:var(--red)">${esc(syncError)}</span>` : ''}
    <br/>${(state.sheetTx || []).length} entries from the sheet`;
}

function openSetupGuide() {
  if (IS_APP && AndroidApp.openUrl) AndroidApp.openUrl(SETUP_GUIDE_URL);
  else window.open(SETUP_GUIDE_URL, '_blank');
}

async function connectSheet() {
  const url = document.getElementById('syncUrl').value.trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/.test(url)) {
    showToast('Paste the Web app URL ending in /exec', true);
    return;
  }
  const btn = document.getElementById('connectBtn');
  btn.disabled = true; btn.textContent = 'Connecting…';
  const key = uid() + uid() + uid();
  try {
    const res = await api(url, { action: 'pair', key, ops: [] });
    if (!res || !res.ok) throw new Error(res && res.error || 'Could not connect');

    // Entries typed into the app before connecting (not the built-in March sample)
    const localOnly = state.expenses.filter(e => !e.seed);
    state.sync = { url, key, sheetName: res.sheetName, lastSync: Date.now() };
    applySheetData(res);
    if (localOnly.length && confirm(`Upload ${localOnly.length} expense${localOnly.length > 1 ? 's' : ''} you added in the app to the sheet?`)) {
      localOnly.forEach(e => state.queue.push({ type: 'add', opId: uid(), entry: { date: e.date, month: e.month, desc: e.desc, amount: e.amount, category: e.category, paidBy: e.paidBy } }));
    }
    state.expenses = [];
    saveState();
    activeMonth = monthKey(now.getFullYear(), now.getMonth());
    buildMonthBar();
    renderAll();
    renderSettings();
    showToast(`Connected to ${res.sheetName || 'your sheet'} ✓`);
    if (state.queue.length) syncNow(false);
  } catch (e) {
    showToast(e.message || 'Could not connect', true);
  }
  btn.disabled = false; btn.textContent = 'Connect';
}

function disconnectSheet() {
  const q = state.queue.length;
  if (!confirm('Disconnect from the Google Sheet?' + (q ? `\n\n${q} change${q > 1 ? 's' : ''} not yet synced will be lost.` : '') +
    '\n\nThe app keeps a copy of the sheet data on this phone.')) return;
  // Keep a local copy so the app isn't empty
  state.expenses = allExpenses().map(e => ({ ...e, id: uid(), pending: false, seed: true }));
  state.sync = null;
  state.queue = [];
  saveState();
  updateSyncPill();
  renderSettings();
  renderAll();
}

window.onAppResume = function () {
  if (isSynced() && (!state.sync.lastSync || Date.now() - state.sync.lastSync > 60000 || state.queue.length)) syncNow(false);
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && !IS_APP) window.onAppResume(); });

// ---- Charts ----
let donutSel = null;
let barSel = null;
let showTable = false;

// The 7 biggest categories over all data keep their color everywhere; the rest fold into "Everything else"
function colorCategories() {
  const totals = {};
  allExpenses().forEach(e => { if (isCounted(e.category)) totals[e.category] = (totals[e.category] || 0) + Number(e.amount); });
  return Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, SERIES.length).map(x => x[0]);
}

function renderCharts() {
  const root = document.getElementById('charts');
  const s = monthStats(activeMonth);
  const fixed = colorCategories();

  // Category breakdown for the month (counted categories only, like the sheet)
  const byCat = {};
  s.items.forEach(e => { if (isCounted(e.category)) byCat[e.category] = (byCat[e.category] || 0) + Number(e.amount); });
  const slices = [];
  fixed.forEach((c, i) => { if (byCat[c]) slices.push({ name: c, value: byCat[c], color: SERIES[i] }); });
  const restCats = Object.keys(byCat).filter(c => !fixed.includes(c));
  const restVal = restCats.reduce((t, c) => t + byCat[c], 0);
  slices.sort((a, b) => b.value - a.value);
  if (restVal) slices.push({ name: 'Everything else', value: restVal, color: REST_COLOR, detail: restCats.join(', ') });
  const total = slices.reduce((t, x) => t + x.value, 0);
  if (donutSel && !slices.find(x => x.name === donutSel)) donutSel = null;

  // Months for the bar chart: 12 months ending at the selected one
  const months = [];
  for (let i = 11; i >= 0; i--) months.push(shiftMonth(activeMonth, -i));
  const monthData = months.map(m => { const st = monthStats(m); return { m, income: st.income, paid: st.paidBank, spent: st.spent, left: st.leftOver }; })
    .filter((d, i, arr) => d.income || d.paid || arr.slice(0, i).some(x => x.income || x.paid));

  const savedPct = s.income ? (s.leftOver / s.income * 100) : 0;
  const top = slices.find(x => x.name !== 'Everything else');

  root.innerHTML = `
    <div class="kpis">
      <div class="kpi"><div class="kpi-label">Saved</div><div class="kpi-val" style="color:${savedPct >= 0 ? 'var(--gold)' : 'var(--red)'}">${s.income ? savedPct.toFixed(1) + '%' : '—'}</div></div>
      <div class="kpi"><div class="kpi-label">Biggest spend</div><div class="kpi-val" style="font-size:15px;padding-top:4px">${top ? esc(top.name) : '—'}</div></div>
    </div>

    <div class="chart-card">
      <div class="chart-title">Where the money went</div>
      <div class="chart-sub">${monthLabel(activeMonth)} · tap a slice or row</div>
      ${total ? donutSvg(slices, total) : '<div class="sms-done">No spending this month</div>'}
      <div class="legend-list">${slices.map(x => `
        <div class="legend-row${donutSel && donutSel !== x.name ? ' dim' : ''}${donutSel === x.name ? ' sel' : ''}" data-cat="${esc(x.name)}">
          <span class="swatch" style="background:${x.color}"></span>
          <span class="legend-name">${catIcon(x.name)} ${esc(x.name)}</span>
          <span class="legend-val">₹${fmt(x.value)}</span>
          <span class="legend-pct">${Math.round(x.value / total * 100)}%</span>
        </div>`).join('')}
      </div>
      ${restCats.length ? `<div class="chart-sub" style="margin:6px 4px 0">Everything else: ${esc(restCats.join(', '))}</div>` : ''}
    </div>

    <div class="chart-card">
      <div class="chart-title">Income vs money paid out</div>
      <div class="chart-sub">By month · paid out = bank / UPI / cash</div>
      <div class="legend-inline"><span><i class="swatch" style="background:${SERIES[0]}"></i>Income</span><span><i class="swatch" style="background:${SERIES[1]}"></i>Paid out</span></div>
      ${monthData.length ? barsSvg(monthData) : '<div class="sms-done">No data yet</div>'}
      <div class="bar-tip" id="barTip">${barTipHtml(monthData.find(d => d.m === (barSel || activeMonth)))}</div>
      <button class="toggle-link" onclick="showTable=!showTable;renderCharts()">${showTable ? 'Hide table' : 'Show as table'}</button>
      ${showTable ? `<table class="mini-table"><tr><th>Month</th><th>Income</th><th>Paid out</th><th>Spent</th><th>Left</th></tr>
        ${monthData.slice().reverse().map(d => `<tr><td>${monthLabel(d.m)}</td><td>₹${fmt(d.income)}</td><td>₹${fmt(d.paid)}</td><td>₹${fmt(d.spent)}</td><td class="${d.left < 0 ? 'neg' : ''}">${d.left < 0 ? '-' : ''}₹${fmt(Math.abs(d.left))}</td></tr>`).join('')}
      </table>` : ''}
    </div>
  `;

  root.querySelectorAll('[data-cat]').forEach(el => {
    el.onclick = () => { const c = el.getAttribute('data-cat'); donutSel = donutSel === c ? null : c; renderCharts(); };
  });
  root.querySelectorAll('[data-month]').forEach(el => {
    el.onclick = () => { barSel = el.getAttribute('data-month'); renderCharts(); };
  });
}

function barTipHtml(d) {
  if (!d) return 'Tap a month to see its numbers.';
  return `<b>${monthLabel(d.m)}</b> · Income <b>₹${fmt(d.income)}</b> · Paid out <b>₹${fmt(d.paid)}</b><br/>
    Left over <b style="color:${d.left < 0 ? 'var(--red)' : 'var(--gold)'}">${d.left < 0 ? '-' : ''}₹${fmt(Math.abs(d.left))}</b>`;
}

function donutSvg(slices, total) {
  const W = 300, H = 210, cx = W / 2, cy = H / 2, R = 96, r = 62;
  let a0 = -Math.PI / 2;
  const sel = slices.find(x => x.name === donutSel);
  const paths = slices.map(x => {
    const frac = x.value / total;
    const a1 = a0 + frac * Math.PI * 2;
    const d = frac >= 0.9999 ? ringPath(cx, cy, R, r) : arcPath(cx, cy, R, r, a0, a1);
    a0 = a1;
    const dim = donutSel && donutSel !== x.name;
    return `<path d="${d}" fill="${x.color}" stroke="#1a1916" stroke-width="2" stroke-linejoin="round" opacity="${dim ? 0.3 : 1}" data-cat="${esc(x.name)}" style="cursor:pointer"/>`;
  }).join('');
  const label = sel ? sel.name : 'Total spent';
  const value = sel ? sel.value : total;
  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Spending by category">
    ${paths}
    <text x="${cx}" y="${cy - 6}" text-anchor="middle" font-size="11" fill="#8a8680">${esc(label.length > 22 ? label.slice(0, 21) + '…' : label)}</text>
    <text x="${cx}" y="${cy + 16}" text-anchor="middle" font-size="19" font-weight="700" fill="#f0ece4" style="font-family:'Playfair Display',serif">₹${fmt(value)}</text>
    ${sel ? `<text x="${cx}" y="${cy + 32}" text-anchor="middle" font-size="11" fill="#8a8680">${Math.round(value / total * 100)}% of spending</text>` : ''}
  </svg>`;
}

function arcPath(cx, cy, R, r, a0, a1) {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const p = (rad, a) => `${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`;
  return `M${p(R, a0)} A${R},${R} 0 ${large} 1 ${p(R, a1)} L${p(r, a1)} A${r},${r} 0 ${large} 0 ${p(r, a0)} Z`;
}

function ringPath(cx, cy, R, r) {
  return `M${cx - R},${cy} a${R},${R} 0 1,0 ${2 * R},0 a${R},${R} 0 1,0 ${-2 * R},0 Z M${cx - r},${cy} a${r},${r} 0 1,1 ${2 * r},0 a${r},${r} 0 1,1 ${-2 * r},0 Z`;
}

function barsSvg(data) {
  const W = 340, H = 210, padL = 34, padB = 32, padT = 8;
  const plotW = W - padL - 4, plotH = H - padB - padT;
  const max = Math.max(1, ...data.map(d => Math.max(d.income, d.paid)));
  const step = niceStep(max / 3);
  const top = Math.ceil(max / step) * step;
  const y = v => padT + plotH - (v / top) * plotH;
  const slot = plotW / data.length;
  const bw = Math.max(3, Math.min(12, (slot - 6) / 2));
  const sel = barSel || activeMonth;

  let grid = '';
  for (let v = 0; v <= top + 1; v += step) {
    grid += `<line x1="${padL}" x2="${W - 4}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#2e2c29" stroke-width="1"/>
      <text x="${padL - 6}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#8a8680">${v ? '₹' + fmtShort(v) : '0'}</text>`;
  }
  const bars = data.map((d, i) => {
    const x0 = padL + i * slot + slot / 2;
    const dim = d.m !== sel ? 0.55 : 1;
    const [yy, mm] = d.m.split('-').map(Number);
    const lbl = MONTHS[mm - 1].slice(0, 1);
    const yearLbl = (mm === 1 || i === 0) ? "'" + String(yy).slice(2) : '';
    return `<g data-month="${d.m}" style="cursor:pointer">
      <rect x="${x0 - slot / 2}" y="${padT}" width="${slot}" height="${plotH + padB}" fill="transparent"/>
      ${barRect(x0 - bw - 1, y(d.income), bw, padT + plotH - y(d.income), SERIES[0], dim)}
      ${barRect(x0 + 1, y(d.paid), bw, padT + plotH - y(d.paid), SERIES[1], dim)}
      <text x="${x0}" y="${padT + plotH + 14}" text-anchor="middle" font-size="10" fill="${d.m === sel ? '#f0ece4' : '#8a8680'}">${lbl}</text>
      ${yearLbl ? `<text x="${x0}" y="${padT + plotH + 26}" text-anchor="middle" font-size="9" fill="#4a4844">${yearLbl}</text>` : ''}
    </g>`;
  }).join('');
  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Income and money paid out by month">${grid}${bars}</svg>`;
}

// Bar with a 4px rounded top, square at the baseline
function barRect(x, y, w, h, color, opacity) {
  if (h <= 0.5) return '';
  const r = Math.min(4, w / 2, h);
  return `<path d="M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z" fill="${color}" opacity="${opacity}"/>`;
}

function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

// ---- SMS parsing ----
const CATEGORY_RULES = [
  ['Loans & EMIs',           /\bemi\b|loan/i],
  ['Savings & investments',  /\bsip\b|mutual fund|\bppf\b|\bpf\b|\brd\b|\bfd\b|\bnps\b|insurance|\blic\b/i],
  ['Food & eating out',      /swiggy|zomato|restaurant|cafe|dhaba|pizza|domino|kfc|mcdonald|burger|eatsure/i],
  ['Groceries & household',  /grofers|blinkit|zepto|bigbasket|big basket|dmart|grocer|kirana|milk|dairy|doodh|sabji|bakery|instamart|jiomart/i],
  ['Travel & fuel',          /petrol|diesel|fuel|hpcl|bpcl|iocl|indian ?oil|uber|\bola\b|rapido|irctc|railway|fastag|metro|redbus|parking|cab/i],
  ['Health & personal care', /pharma|medic|apollo|hospital|clinic|chemist|1mg|netmeds|diagnostic|\blab\b|dawai|salon|haircut/i],
  ['Bills & recharges',      /electricity|recharge|airtel|\bjio\b|vodafone|\bvi\b|bsnl|broadband|wi-?fi|\bdth\b|water bill|bill ?pay|postpaid|prepaid|\bgas\b|\blpg\b|indane|bharat ?gas|subscription|netflix|spotify|apple|google ?play/i],
  ['Education',              /hostel|school|college|tuition|fees?\b/i],
  ['Shopping',               /amazon|flipkart|myntra|ajio|meesho|bata|shoes|cloth|kapde|decathlon|croma|reliance digital/i],
];

function guessCategory(text) {
  for (const [cat, re] of CATEGORY_RULES) if (re.test(text)) return cat;
  return 'Other';
}

const STOP_START = /^(your|a\/?c|ac|acct|account|upi|txn|transaction|the|ref|card|bank|mobile banking|net ?banking|date|\d)/i;
const END_WORDS = '(?:on|via|ref\\w*|txn|avl|avail|available|using|from|upi|with|thru|through|is|has|bal|info)';
const MERCHANT_PATTERNS = [
  new RegExp(`\\bat\\s+([A-Za-z][A-Za-z0-9&'.\\-* ]{1,40}?)(?=\\s+${END_WORDS}\\b|[.,;:]|$)`, 'i'),
  new RegExp(`\\btowards\\s+([A-Za-z][A-Za-z0-9&'.\\-* ]{1,40}?)(?=\\s+(?:${END_WORDS}|payment)\\b|[.,;:]|$)`, 'i'),
  new RegExp(`\\bto\\s+(?:VPA\\s+)?([A-Za-z0-9][A-Za-z0-9@&'.\\-_* ]{1,40}?)(?=\\s+${END_WORDS}\\b|[,;:]|\\.\\s|$)`, 'i'),
  new RegExp(`\\bfor\\s+([A-Za-z][A-Za-z0-9&'.\\-* ]{1,40}?)(?=\\s+${END_WORDS}\\b|[.,;:]|$)`, 'i'),
  /\bInfo:?\s*([A-Za-z0-9*&'.\-\/ ]{2,40})/i,
  /\bon\s+([A-Z][A-Z0-9*&'.\- ]{2,40}?)(?=\.\s|\.?$|\s+Avl)/,  // "... on IND*AMAZON."
];

function titleCase(s) {
  return s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
}

function bankFromSender(sender, body) {
  if (!sender) {
    // Pasted text has no sender: look for a bank name in the message itself
    const m = String(body || '').match(/\b(HDFC|ICICI|SBI|Axis|Kotak|Paytm|PNB|Canara|IDFC|IndusInd|PhonePe|Google ?Pay|GPay|BoB|Bank of Baroda|Union Bank|Yes Bank)\b/i);
    if (!m) return 'Bank';
    sender = m[1].replace(/\s+/g, '').replace(/bankofbaroda/i, 'BOB').replace(/googlepay/i, 'GPAY').replace(/yesbank/i, 'YES').replace(/unionbank/i, 'UNION');
  }
  // Headers look like "VM-HDFCBK" / "AX-ICICIT"; keep the last part
  const s = String(sender).split('-').pop().toUpperCase();
  const map = { HDFC: 'HDFC', ICICI: 'ICICI', SBI: 'SBI', AXIS: 'Axis', KOTAK: 'Kotak', KOTK: 'Kotak', PAYTM: 'Paytm', PNB: 'PNB', BOB: 'BoB', CANARA: 'Canara', UNION: 'Union Bank', YES: 'Yes Bank', IDFC: 'IDFC', INDUS: 'IndusInd', PHONEPE: 'PhonePe', GPAY: 'GPay' };
  for (const k in map) if (s.includes(k)) return map[k];
  return s || 'Bank';
}

// Returns { desc, amount, category } for a debit/spend SMS, or null
function parseBankSms(body, sender) {
  const t = String(body || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  // Real bank/UPI alerts come from alphanumeric headers, not phone numbers
  if (sender && /^\+?\d[\d\s-]{5,}$/.test(sender)) return null;
  if (/\botp\b|one.time.password|verification code|\bcode is\b/i.test(t)) return null;
  // Skip reminders, requests, offers, statements
  if (/will be debited|is due|due on|due date|reminder|requested|request from|collect request|min(imum)? (amt|amount)|statement|offer|cashback of|pre-?approved|eligible|apply now|win\b/i.test(t)) return null;

  const debitRe = /\b(debited|spent|paid|payment of|purchase|withdrawn|sent|deducted|txn of|transaction of|used for|debit)\b/i;
  const creditRe = /\b(credited|received|refund(ed)?|reversed|deposited)\b/i;
  const dm = t.match(debitRe);
  if (!dm) return null;
  const cm = t.match(creditRe);
  if (cm && cm.index < dm.index) return null; // a credit alert that merely mentions a debit

  const amtM = t.match(/(?:INR|Rs\.?|₹)\s*([\d,]+(?:\.\d{1,2})?)/i)
    || t.match(/\b(?:debited|spent|paid|sent|withdrawn|deducted)\s+(?:by|for|of|with)?\s*([\d,]+(?:\.\d{1,2})?)\b/i);
  if (!amtM) return null;
  const amount = Math.round(parseFloat(amtM[1].replace(/,/g, '')) * 100) / 100;
  if (!amount || amount <= 0) return null;

  let merchant = '';
  for (const re of MERCHANT_PATTERNS) {
    const m = t.match(re);
    if (!m) continue;
    let cand = m[1].trim().replace(/[*.\-\s]+$/, '');
    if (cand.length < 2 || STOP_START.test(cand) || /^\d[\d:\s]*(am|pm)?$/i.test(cand)) continue;
    merchant = cand;
    break;
  }

  const bank = bankFromSender(sender, t);
  let desc;
  if (merchant) {
    desc = (merchant.includes('@') || merchant !== merchant.toUpperCase()) ? merchant : titleCase(merchant);
    desc += ` (${bank})`;
  } else {
    desc = `${bank} payment`;
  }
  const paidBy = /credit card|\bcc\b/i.test(t) ? 'Credit card' : 'Bank / UPI';
  return { desc, amount, bank, paidBy, category: guessCategory(merchant + ' ' + t) };
}

// ---- SMS Scan ----
const SAMPLE_SMS = [
  { sender: 'HDFCBK', date: '2026-03-02', body: 'INR 16,000.00 debited from A/c XX4821 on 02-Mar-26 towards Home Loan EMI. Available Bal: INR 14,832.00. Ref No 8847261' },
  { sender: 'ICICIT', date: '2026-03-07', body: 'Your credit card ending 5231 has been used for INR 1,127.00 at GROFERS on 07-Mar-26. Total outstanding: INR 4,380.00' },
  { sender: 'SBIINB', date: '2026-03-15', body: 'Dear Customer, INR 1,142.00 debited from your SB A/c XX7711 on 15-Mar towards Electricity Bill payment. Txn ID: 99238847' },
  { sender: 'PAYTMB', date: '2026-03-01', body: 'Payment of ₹886 done to HP Gas via Paytm on 01-Mar-26. UPI Ref: 6142877001. Your Paytm Balance: ₹214.00' },
  { sender: 'AXISBK', date: '2026-03-28', body: 'Rs.1,029 debited from A/c XX9912 on 28-Mar-26 for Mobile Recharge via Axis Mobile App. Avl Bal: Rs.3,410.00' },
  { sender: 'KOTKBK', date: '2026-03-01', body: 'Alert: INR 3,523.00 spent on your Debit Card ending 4561 at BATA SHOES on 01-MAR-26 10:42 AM. If not done by you, call 1860-266-2666' },
];

let smsResults = [];
let smsScanned = false;

function hashStr(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// Split shared/pasted text into individual messages. Messages are usually
// separated by blank lines; within a block, a new line that carries its own
// amount after we already have one starts a new message.
function splitMessages(text) {
  const out = [];
  String(text || '').replace(/\r/g, '').split(/\n\s*\n+/).forEach(block => {
    let cur = [], curHasAmt = false;
    block.split('\n').forEach(line => {
      const hasAmt = /(?:INR|Rs\.?|₹)\s*[\d,]+|\b(?:debited|credited|spent|paid|sent)\s+(?:by|for|of|with)?\s*[\d,]+/i.test(line);
      if (hasAmt && curHasAmt) { out.push(cur.join(' ')); cur = []; curHasAmt = false; }
      if (line.trim()) cur.push(line.trim());
      curHasAmt = curHasAmt || hasAmt;
    });
    if (cur.length) out.push(cur.join(' '));
  });
  return out.map(x => x.trim()).filter(x => x.length > 10);
}

const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function mkDate(d, mo, y) {
  const today = new Date();
  let yr = y ? (+y < 100 ? 2000 + +y : +y) : today.getFullYear();
  let dt = new Date(yr, mo, d);
  if (!y && dt > today) dt = new Date(yr - 1, mo, d); // "15-Mar" with no year: most recent past one
  if (isNaN(dt) || dt.getDate() !== d || dt.getMonth() !== mo) return null;
  return localDateStr(dt);
}

// Transaction date written in the SMS text; falls back to today
function dateFromText(t) {
  let m = t.match(/\b(\d{1,2})[-\/ ]?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?:[-\/ ,]+(\d{4}|\d{2})(?!\d|:))?/i);
  let r = m && mkDate(+m[1], MON[m[2].toLowerCase()], m[3]);
  if (r) return r;
  m = t.match(/\b(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4}|\d{2})(?!\d)/);
  r = m && mkDate(+m[1], +m[2] - 1, m[3]);
  return r || localDateStr(new Date());
}

// Parse shared or pasted text and add any expenses found to the review list
function importText(text) {
  const msgs = splitMessages(text);
  smsResults = smsResults.filter(s => s.status === 'pending');
  let found = 0;
  msgs.forEach(body => {
    const id = 'txt_' + hashStr(body);
    if (smsResults.some(s => s.id === id)) return;
    const det = parseBankSms(body, '');
    if (!det) return;
    det.date = dateFromText(body);
    smsResults.unshift({ id, sender: det.bank, body, detected: det, status: 'pending' });
    found++;
  });
  smsScanned = true;
  renderSMS();
  if (found) showToast(`Found ${found} expense${found > 1 ? 's' : ''}`);
  else showToast(msgs.length ? 'No expense found in that text' : 'Paste a bank SMS first', true);
  return found;
}

function importFromBox() {
  const box = document.getElementById('smsInput');
  if (importText(box.value)) box.value = '';
  box.blur();
}

function pasteClipboard() {
  const box = document.getElementById('smsInput');
  const fill = t => { if (t) { box.value = (box.value ? box.value + '\n\n' : '') + t; } else showToast('Clipboard is empty', true); };
  if (IS_APP) fill(AndroidApp.getClipboard());
  else if (navigator.clipboard) navigator.clipboard.readText().then(fill).catch(() => box.focus());
  else box.focus();
}

// Text shared into Kharcha from Messages (or any app) via Android's Share menu
window.onSharedText = function (text) {
  if (!text) return;
  showView('sms');
  document.getElementById('smsInput').value = text;
  if (importText(text)) document.getElementById('smsInput').value = '';
};

function runDemoScan() {
  importText(SAMPLE_SMS.map(s => s.body).join('\n\n'));
}

function isDuplicate(det) {
  return allExpenses().some(e => Number(e.amount) === det.amount && e.date === det.date);
}

function renderSMS() {
  const list = document.getElementById('smsList');
  const pending = smsResults.filter(s => s.status === 'pending');
  updateBadge();

  if (!smsScanned) { list.innerHTML = ''; return; }
  if (pending.length === 0) {
    list.innerHTML = `<div class="sms-done">✅ All detected expenses have been reviewed!</div>`;
    return;
  }

  list.innerHTML = `<div class="sms-hint">Found <strong>${pending.length} possible expense${pending.length > 1 ? 's' : ''}</strong>. Edit if needed, then add or ignore each one.
    <div class="sms-bulk">
      <button class="btn-add" onclick="addAllSMS()">Add all new</button>
      <button class="btn-ignore" onclick="ignoreAllSMS()">Ignore all</button>
    </div></div>`;

  pending.forEach(sms => {
    const d = sms.detected;
    const dup = isDuplicate(d);
    sms.dup = dup;
    const card = document.createElement('div');
    card.className = 'sms-card';
    card.id = 'smscard_' + sms.id;
    card.innerHTML = `
      <div class="sms-sender">${esc(sms.sender)}</div>
      <div class="sms-body">${esc(sms.body)}</div>
      ${dup ? '<div class="sms-dup">⚠ Looks like this is already in your expenses</div>' : ''}
      <div class="sms-edit">
        <input class="form-input sm full" data-f="desc" value="${esc(d.desc)}" />
        <input class="form-input sm" data-f="amount" type="number" inputmode="decimal" value="${d.amount}" />
        <input class="form-input sm" data-f="date" type="date" value="${esc(d.date)}" />
        <select class="form-select sm" data-f="category">${categoryOptions(d.category)}</select>
        <select class="form-select sm" data-f="paidBy">
          <option value="${BANK}"${d.paidBy !== CARD ? ' selected' : ''}>🏦 Bank / UPI</option>
          <option value="${CARD}"${d.paidBy === CARD ? ' selected' : ''}>💳 Credit card</option>
        </select>
      </div>
      <div class="sms-actions">
        <button class="btn-add">✓ Add to Expenses</button>
        <button class="btn-ignore">Ignore</button>
      </div>
    `;
    card.querySelector('.btn-add').onclick = () => addSMSExpense(sms.id);
    card.querySelector('.btn-ignore').onclick = () => ignoreSMS(sms.id);
    list.appendChild(card);
  });
}

function readCard(sms) {
  const card = document.getElementById('smscard_' + sms.id);
  if (!card) return sms.detected;
  const v = f => card.querySelector(`[data-f="${f}"]`).value;
  return { desc: v('desc').trim(), amount: parseFloat(v('amount')), date: v('date'), category: v('category'), paidBy: v('paidBy') };
}

function commitSMS(sms) {
  const d = readCard(sms);
  if (!d.desc || !(d.amount > 0) || !d.date) return false;
  addEntry(d);
  sms.status = 'added';
  state.smsSeen[sms.id] = 1;
  return true;
}

function addSMSExpense(id) {
  const sms = smsResults.find(s => s.id === id);
  if (!sms) return;
  if (!commitSMS(sms)) { showToast('Please fill all fields', true); return; }
  saveState();
  renderSMS();
  buildMonthBar();
  renderAll();
  showToast('Added to expenses ✓');
}

function addAllSMS() {
  let n = 0;
  smsResults.filter(s => s.status === 'pending' && !s.dup).forEach(s => { if (commitSMS(s)) n++; });
  saveState();
  renderSMS();
  buildMonthBar();
  renderAll();
  showToast(n ? `Added ${n} expense${n > 1 ? 's' : ''} ✓` : 'Nothing new to add');
}

function ignoreSMS(id) {
  const sms = smsResults.find(s => s.id === id);
  if (!sms) return;
  sms.status = 'ignored';
  state.smsSeen[id] = 1;
  saveState();
  renderSMS();
  showToast('Ignored');
}

function ignoreAllSMS() {
  smsResults.filter(s => s.status === 'pending').forEach(s => { s.status = 'ignored'; state.smsSeen[s.id] = 1; });
  saveState();
  renderSMS();
}

function updateBadge() {
  const pending = smsResults.filter(s => s.status === 'pending').length;
  const badge = document.getElementById('smsBadge');
  badge.textContent = pending;
  badge.style.display = pending > 0 ? 'inline' : 'none';
}

// ---- View switching ----
function showView(id) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + id));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === id));
  document.querySelector('.fab').style.display = id === 'charts' ? 'none' : 'flex';
  if (id === 'charts') renderCharts();
}

// Android back button: close dialogs / return to Expenses before exiting
window.handleBack = function () {
  if (document.getElementById('settingsOverlay').classList.contains('open')) { closeSettings(); return true; }
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); return true; }
  if (!document.getElementById('view-expenses').classList.contains('active')) { showView('expenses'); return true; }
  return false;
};

// ---- Toast ----
let toastTimer;
function showToast(msg, error) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.background = error ? '#e05252' : '#5db87a';
  t.style.whiteSpace = msg.length > 40 ? 'normal' : 'nowrap';
  t.style.width = msg.length > 40 ? '86%' : '';
  t.style.textAlign = 'center';
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), error ? 4000 : 2200);
}

// ---- Render all ----
function renderAll() {
  updateSummary();
  renderExpenses();
  updateSyncPill();
  if (document.getElementById('view-charts').classList.contains('active')) renderCharts();
}

// ---- First run sample: March 2026 (used only until a sheet is connected) ----
const SEED = [
  ['Mobile EMI, Electricity Credit Card', 15593, '2026-02-27', 'Card bill (older, not split)'],
  ['Manoj Saving Account PFF', 5000, '2026-02-27', 'Savings & investments'],
  ['Apple Subscription', 119, '2026-02-27', 'Bills & recharges'],
  ['Mukesh Hostel Fee', 17000, '2026-03-01', 'Education'],
  ['Rajender Mama ji Medicine', 170, '2026-03-01', 'Health & personal care'],
  ['Gas Cylinder', 886, '2026-03-01', 'Bills & recharges'],
  ['Manoj Shoes', 3523, '2026-03-01', 'Shopping'],
  ['Home Loan EMI', 16000, '2026-03-02', 'Loans & EMIs'],
  ['Doodh ka hisab + Cash', 7000, '2026-03-02', 'Groceries & household'],
  ['BHagi 3pp', 1200, '2026-03-03', 'Family support'],
  ['Bhagi Baag ki Spre', 7000, '2026-03-04', 'Farm'],
  ['Papa ji', 500, '2026-03-04', 'Family support'],
  ['Bhagi Baag ki Khaad', 6200, '2026-03-04', 'Farm'],
  ['Mobile Data Recharge', 161, '2026-03-04', 'Bills & recharges'],
  ['Bhagi Vegetables', 300, '2026-03-04', 'Groceries & household'],
  ['Data Add on Wi-Fi', 119, '2026-03-04', 'Bills & recharges'],
  ['Mama ji + Manoj Dawai + Groceries + Diesel', 2000, '2026-03-07', 'Other'],
  ['Grocery - 13Q Home Credit Card', 1127, '2026-03-07', 'Groceries & household'],
  ['Electricity Bill Credit Card', 1142, '2026-03-15', 'Bills & recharges'],
  ['Petrol', 110, '2026-03-21', 'Travel & fuel'],
  ['Manoj Pant', 1704, '2026-03-24', 'Shopping'],
  ['Kavi Brother Marriage Baan', 500, '2026-03-28', 'Gifts & occasions'],
  ['Petrol', 100, '2026-03-28', 'Travel & fuel'],
  ['Manoj Mobile Recharge', 1029, '2026-03-28', 'Bills & recharges'],
].map(([desc, amount, date, category]) => ({ desc, amount, date, category }));

// ---- Init ----
state = loadState() || { expenses: [], incomeByMonth: {} };
const firstRun = !state.seeded && state.expenses.length === 0 && !isSyncedRaw();
migrate();
function isSyncedRaw() { return !!(state.sync && state.sync.url); }

if (firstRun) {
  SEED.forEach(e => state.expenses.push({ id: uid(), ...e, month: e.date.slice(0, 7), paidBy: BANK, seed: true }));
  state.incomeByMonth['2026-03'] = 80706;
  activeMonth = '2026-03';
}
state.seeded = true;
saveState();

buildMonthBar();
renderAll();
updateBadge();
if (isSynced()) syncNow(false);
