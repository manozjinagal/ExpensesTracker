// Wealfy (formerly Kharcha) — Expense Tracker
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
// Play Store build: no Google Sheet sync (the personal build on 'main' has it).
// Data stays on the phone; Settings offers Excel export, backup and restore.
const SHEET_SYNC = false;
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
const REST_COLOR = '#8e8e93';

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
const isSynced = () => SHEET_SYNC && !!(state.sync && state.sync.url);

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

const MONTHS_LONG = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const collapsedYears = new Set();

function buildMonthBar() {
  const [y, m] = activeMonth.split('-').map(Number);
  document.getElementById('navMonth').textContent = MONTHS_LONG[m - 1];
  document.getElementById('navYear').textContent = y;
  document.getElementById('heroMonth').textContent = MONTHS_LONG[m - 1];
  if (typeof updateNavTitle === 'function') updateNavTitle();
  renderDrawer();
}

function renderDrawer() {
  const body = document.getElementById('drawerBody');
  const months = monthRange().slice().reverse();
  const stats = {};
  months.forEach(k => { stats[k] = monthStats(k); });
  const max = Math.max(1, ...months.map(k => stats[k].spent));
  const byYear = new Map();
  months.forEach(k => {
    const y = k.slice(0, 4);
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push(k);
  });
  const activeYear = activeMonth.slice(0, 4);
  document.getElementById('drawerSub').textContent = isSynced()
    ? (state.sync.sheetName || 'Google Sheet').trim() + ' · synced ' + timeAgo(state.sync.lastSync)
    : 'Saved on this phone';
  body.innerHTML = [...byYear.entries()].map(([y, ks]) => {
    const total = ks.reduce((t, k) => t + stats[k].spent, 0);
    const collapsed = collapsedYears.has(y) && y !== activeYear;
    return `<div class="year${collapsed ? ' collapsed' : ''}" data-year="${y}">
      <button class="year-head" onclick="toggleYear('${y}')"><span class="yt">${y}</span><span class="ys">₹${fmt(Math.round(total))}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></button>
      <div class="months">${ks.map(k => {
        const st = stats[k];
        const mi = +k.slice(5) - 1;
        return `<button class="mrow${k === activeMonth ? ' active' : ''}${st.items.length ? '' : ' empty'}" onclick="pickMonth('${k}')">
          <span class="mn">${MONTHS_LONG[mi]}</span>
          <span class="mbar"><i style="width:${Math.round(st.spent / max * 100)}%"></i></span>
          <span class="mv">${st.items.length ? '₹' + fmt(Math.round(st.spent)) : '—'}</span>
        </button>`;
      }).join('')}</div>
    </div>`;
  }).join('');
}

function toggleYear(y) {
  if (collapsedYears.has(y)) collapsedYears.delete(y); else collapsedYears.add(y);
  const el = document.querySelector(`.year[data-year="${y}"]`);
  if (el) el.classList.toggle('collapsed');
}

function pickMonth(k) {
  activeMonth = k;
  buildMonthBar();
  renderAll();
  closeDrawer();
  window.scrollTo(0, 0);
}

function openDrawer() {
  renderDrawer();
  document.getElementById('drawer').classList.add('open');
  document.getElementById('scrim').classList.add('open');
  const act = document.querySelector('.mrow.active');
  if (act) act.scrollIntoView({ block: 'center' });
}

function closeDrawer() {
  document.getElementById('drawer').classList.remove('open');
  document.getElementById('scrim').classList.remove('open');
}

// Swipe from the left edge opens the drawer; swipe left on it closes
(function edgeSwipe() {
  let sx = null, sy = 0, fromEdge = false;
  document.addEventListener('touchstart', e => {
    const t = e.touches[0]; sx = t.clientX; sy = t.clientY;
    fromEdge = sx < 24 && !document.getElementById('drawer').classList.contains('open');
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (sx === null) return;
    const t = e.changedTouches[0], dx = t.clientX - sx, dy = Math.abs(t.clientY - sy);
    if (fromEdge && dx > 60 && dy < 50) openDrawer();
    else if (document.getElementById('drawer').classList.contains('open') && dx < -60 && dy < 50) closeDrawer();
    sx = null;
  }, { passive: true });
})();

// ---- Summary ----
function updateSummary() {
  const s = monthStats(activeMonth);
  document.getElementById('sumExpense').innerHTML = '<small>₹</small>' + fmt(Math.round(s.spent));
  document.getElementById('sumCard').textContent = s.card ? `includes ₹${fmt(s.card)} on credit card` : '';
  document.getElementById('sumIncome').textContent = '₹' + fmt(s.income);
  const el = document.getElementById('sumBalance');
  el.textContent = (s.leftOver < 0 ? '−₹' : '₹') + fmt(Math.abs(s.leftOver));
  el.className = 'stat-val ' + (s.leftOver >= 0 ? 'pos' : 'neg');
  const saved = document.getElementById('sumSaved');
  saved.textContent = s.income ? (s.leftOver / s.income * 100).toFixed(1) + '%' : '—';
  saved.className = 'stat-val ' + (!s.income ? '' : s.leftOver >= 0 ? 'pos' : 'neg');
  const meter = document.getElementById('meter');
  const pct = s.income ? Math.min(100, s.paidBank / s.income * 100) : 0;
  meter.firstElementChild.style.width = pct + '%';
  meter.classList.toggle('over', s.income > 0 && s.paidBank > s.income);
}

// ---- Income ----
function openIncome() {
  const [y, m] = activeMonth.split('-').map(Number);
  document.getElementById('incomeTitle').textContent = MONTHS_LONG[m - 1] + ' income';
  document.getElementById('incomeInput').value = incomeFor(activeMonth) || '';
  document.getElementById('incomeOverlay').classList.add('open');
  setTimeout(() => document.getElementById('incomeInput').focus(), 300);
}

function closeIncome() {
  document.getElementById('incomeOverlay').classList.remove('open');
  document.getElementById('incomeInput').blur();
}

function saveIncome() {
  const val = parseFloat(document.getElementById('incomeInput').value) || 0;
  if (isSynced()) queueOp({ type: 'income', month: activeMonth, income: val });
  else { state.incomeByMonth[activeMonth] = val; saveState(); }
  closeIncome();
  renderAll();
  showToast(isSynced() ? 'Income saved · syncing' : 'Income saved');
}

// ---- Expense list ----
function density() { return ['a', 'b', 'c'].includes(state.density) ? state.density : 'b'; }

function renderExpenses() {
  const list = document.getElementById('expenseList');
  const d = density();
  list.className = 'list dens-' + d;
  const items = allExpenses().filter(e => e.month === activeMonth);

  if (items.length === 0) {
    list.innerHTML = `<div class="empty"><div class="big">🧾</div>No expenses in ${monthLabel(activeMonth)} yet.<br/>Tap + to add one.</div>`;
    return;
  }
  // Newest first; entries without a date (older history) go last
  items.sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  const rowHtml = (e, i, extra, hideDate) => {
    const dt = e.date && !hideDate ? parseLocalDate(e.date) : null;
    const tags = (e.paidBy === CARD ? '<span class="chip-card">Card</span>' : '') + (e.pending ? '<span class="chip-pending">⏳</span>' : '');
    return `<div class="row-wrap${extra || ''}" data-i="${i}">
      <button class="row-del" data-del="${i}">Delete</button>
      <div class="row">
        ${d === 'c' ? `<div class="row-date">${dt ? `<b>${dt.getDate()}</b> ${MONTHS[dt.getMonth()]}` : (hideDate ? '' : '—')}</div>` : ''}
        <div class="ico"${d === 'a' ? ` style="background:${catTint(e.category)}"` : ''}>${catIcon(e.category)}</div>
        <div class="row-main">
          <div class="row-title">${esc(e.desc)}${d !== 'a' ? tags : ''}</div>
          <div class="row-sub">${esc(e.category)}${d === 'a' ? tags : ''}</div>
        </div>
        <div class="row-amt">₹${fmt(e.amount)}</div>
      </div>
    </div>`;
  };

  if (d === 'c') {
    let prev = null;
    list.innerHTML = `<div class="ledger-head"><span>Date</span><span>Description</span><span>Amount</span></div>
      <div class="group">${items.map((e, i) => { const same = i > 0 && e.date === prev; const nd = i > 0 && !same; prev = e.date; return rowHtml(e, i, nd ? ' newday' : '', same); }).join('')}</div>`;
  } else {
    const groups = new Map();
    items.forEach((e, i) => {
      const label = e.date ? parseLocalDate(e.date).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : 'No date';
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push([e, i]);
    });
    list.innerHTML = [...groups.entries()].map(([label, rows]) => {
      const total = rows.reduce((t, [e]) => t + Number(e.amount), 0);
      return `<div class="day-head"><span>${esc(label)}</span><span>₹${fmt(total)}</span></div>
        <div class="group">${rows.map(([e, i]) => rowHtml(e, i)).join('')}</div>`;
    }).join('');
  }

  list.querySelectorAll('.row-wrap').forEach(w => attachSwipe(w, items[+w.dataset.i]));
}

const CAT_TINT = {
  'Loans & EMIs': '10,132,255', 'Family support': '191,90,242', 'Groceries & household': '48,209,88',
  'Bills & recharges': '255,214,10', 'Travel & fuel': '255,159,10', 'Food & eating out': '255,69,58',
  'Shopping': '255,55,95', 'Health & personal care': '100,210,255', 'Education': '94,92,230', 'Farm': '52,199,89',
  'Savings & investments': '102,212,207', 'Gifts & occasions': '255,100,130', 'Udhaar (borrowed/lent)': '172,142,104',
};
function catTint(c) { return `rgba(${CAT_TINT[c] || '142,142,147'},0.2)`; }

// iOS-style swipe-left to reveal Delete
let openSwipe = null;
function attachSwipe(wrap, e) {
  const row = wrap.querySelector('.row');
  const del = wrap.querySelector('.row-del');
  let sx = 0, sy = 0, dx = 0, base = 0, tracking = false, horiz = null;
  const set = x => { row.style.transform = x ? `translateX(${x}px)` : ''; if (x) wrap.classList.add('reveal'); };
  const close = () => {
    set(0);
    if (openSwipe === wrap) openSwipe = null;
    setTimeout(() => { if (openSwipe !== wrap && !row.style.transform) wrap.classList.remove('reveal'); }, 250);
  };
  wrap._close = close;
  row.addEventListener('touchstart', ev => {
    if (openSwipe && openSwipe !== wrap) openSwipe._close();
    const t = ev.touches[0]; sx = t.clientX; sy = t.clientY; dx = 0; horiz = null; tracking = true;
    base = openSwipe === wrap ? -84 : 0;
    row.classList.add('dragging');
  }, { passive: true });
  row.addEventListener('touchmove', ev => {
    if (!tracking) return;
    const t = ev.touches[0];
    const mx = t.clientX - sx, my = t.clientY - sy;
    if (horiz === null && (Math.abs(mx) > 8 || Math.abs(my) > 8)) horiz = Math.abs(mx) > Math.abs(my);
    if (!horiz) return;
    dx = Math.max(-110, Math.min(0, base + mx));
    set(dx);
  }, { passive: true });
  row.addEventListener('touchend', () => {
    tracking = false;
    row.classList.remove('dragging');
    if (!horiz) { if (openSwipe === wrap) close(); return; }
    if (dx < -42) { set(-84); openSwipe = wrap; } else close();
  });
  del.onclick = () => { close(); deleteExpense(e); };
}
document.addEventListener('scroll', () => { if (openSwipe) openSwipe._close(); }, { passive: true });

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
  setPaid(document.querySelector('#fPaidSeg button'));
  document.getElementById('modalOverlay').classList.add('open');
}

function setPaid(btn) {
  document.querySelectorAll('#fPaidSeg button').forEach(b => b.classList.toggle('on', b === btn));
  document.getElementById('fPaid').value = btn.dataset.v;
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
  if (!isSynced()) label = 'Local';
  else if (syncing) { cls = 'busy'; label = 'Syncing'; }
  else if (syncError) { cls = 'err'; label = q ? `${q} waiting` : 'Offline'; }
  else if (q) { cls = 'busy'; label = `${q} pending`; }
  else { cls = 'ok'; label = 'Synced'; }
  pill.className = 'sync-chip ' + cls;
  text.textContent = label;
  if (document.getElementById('view-settings').classList.contains('active')) renderSettings();
}

function openSettings() { showView('settings'); }

function closeSettings() { showView('expenses'); }

function sheetSettingsHtml(on, q, urlVal) {
  return `
    <div class="group-label">Google Sheet</div>
    ${on ? `
      <div class="status-card">Connected to <b>${esc((state.sync.sheetName || 'your sheet').trim())}</b><br/>
        Last synced <b>${timeAgo(state.sync.lastSync)}</b> · ${(state.sheetTx || []).length} entries
        ${q ? `<br/>Waiting to sync: <b>${q} change${q > 1 ? 's' : ''}</b>` : ''}
        ${syncError ? `<br/><span style="color:var(--red-text)">${esc(syncError)}</span>` : ''}</div>
      <button class="btn" onclick="syncNow(true)">Sync now</button>
      <button class="btn danger" onclick="disconnectSheet()">Disconnect</button>`
    : `
      <div class="note">Connect your expense sheet once. Every expense you add here is written to the sheet, and the sheet's full history shows here and in Charts.
        <ol><li>Follow <a href="#" onclick="openSetupGuide();return false">the setup guide</a> to add the script to your Google account.</li>
        <li>Deploy it as a Web app (Execute as: Me, Access: Anyone).</li><li>Paste the Web app URL below.</li></ol></div>
      <div class="form-card"><div class="field block"><input id="syncUrl" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(urlVal)}" /></div></div>
      <button class="btn" id="connectBtn" onclick="connectSheet()">Connect</button>`}
`;
}

function dataSettingsHtml() {
  const n = allExpenses().length;
  const last = state.lastBackup ? timeAgo(state.lastBackup) : 'never';
  const stale = !state.lastBackup || Date.now() - state.lastBackup > 30 * 86400000;
  return `
    <div class="group-label">Your data</div>
    <div class="status-card">${n} expense${n === 1 ? '' : 's'} saved on this phone only.<br/>
      Last backup: <b${stale && n ? ' style="color:var(--orange-text)"' : ''}>${last}</b>
      ${stale && n ? '<br/>Back up now and then, for example to Google Drive, so a new phone or reinstall doesn\'t lose your expenses.' : ''}</div>
    <button class="btn" onclick="backupData()">Back up</button>
    <button class="btn secondary" onclick="exportCSV('month')">Export ${monthLabel(activeMonth)} to Excel</button>
    <button class="btn secondary" onclick="exportCSV('all')">Export everything to Excel</button>
    <button class="btn secondary" onclick="pickFile()">Restore a backup or import a CSV</button>
    <div class="note" style="margin-top:10px">Back up and export open Android's file picker, so you choose where the file goes: your phone, Google Drive, or another app. Excel and Google Sheets open the exported file directly.</div>`;
}

function renderSettings() {
  const body = document.getElementById('settingsBody');
  const on = isSynced();
  const q = state.queue.length;
  const d = density();
  const densOpt = (k, name, lines) => `<button class="dens-opt${d === k ? ' on' : ''}" onclick="setDensity('${k}')">
      <div class="lines">${lines.map(h => `<i style="height:${h}px"></i>`).join('')}</div>${name}</button>`;
  const urlVal = document.getElementById('syncUrl') ? document.getElementById('syncUrl').value : '';
  body.innerHTML = `
    <div class="group-label" style="margin-top:8px">Appearance</div>
    <div class="seg" role="group" aria-label="Appearance">
      ${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([k, n]) =>
        `<button class="${themeChoice() === k ? 'on' : ''}" aria-pressed="${themeChoice() === k}" onclick="setTheme('${k}')">${n}</button>`).join('')}
    </div>
    <div class="group-label">Expense rows</div>
    <div class="dens-pick">
      ${densOpt('a', 'Comfortable', [12, 12, 12])}
      ${densOpt('b', 'Compact', [7, 7, 7, 7, 7])}
      ${densOpt('c', 'Ledger', [4, 4, 4, 4, 4, 4, 4])}
    </div>
    ${SHEET_SYNC ? sheetSettingsHtml(on, q, urlVal) : dataSettingsHtml()}
    <div class="note" style="margin-top:22px;text-align:center">Wealfy · ${SHEET_SYNC && on ? 'data stays on your phone and in your sheet' : 'no account, no internet: your data never leaves this phone'}</div>`;
}

function setDensity(k) {
  state.density = k;
  saveState();
  renderSettings();
  renderExpenses();
  showToast({ a: 'Comfortable rows', b: 'Compact rows', c: 'Ledger rows' }[k]);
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


// ---- Backup, restore and Excel/CSV ----
function todayStamp() { return localDateStr(new Date()); }

function csvCell(v) {
  const t = String(v == null ? '' : v);
  return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}

function buildCSV(items) {
  const rows = [['Date', 'Month', 'Description', 'Category', 'Paid by', 'Amount']];
  items.slice().sort((a, b) => (a.month + (a.date || '')).localeCompare(b.month + (b.date || '')))
    .forEach(e => rows.push([e.date || '', monthLabel(e.month), e.desc, e.category, e.paidBy || BANK, e.amount]));
  // BOM so Excel reads ₹ and Hindi text correctly
  return '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

let pendingSave = null;

function saveFile(name, mime, content, okMessage) {
  pendingSave = okMessage;
  if (IS_APP && AndroidApp.saveFile) { AndroidApp.saveFile(name, mime, content); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: mime }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  window.onFileSaved(true, '');
}

window.onFileSaved = function (ok, err) {
  const msg = pendingSave; pendingSave = null;
  if (ok) {
    if (msg === 'backup') { state.lastBackup = Date.now(); saveState(); showToast('Backup saved'); }
    else showToast(msg || 'Saved');
    if (document.getElementById('view-settings').classList.contains('active')) renderSettings();
  } else if (err !== 'cancelled') showToast('Could not save: ' + err, true);
};

function exportCSV(scope) {
  const items = scope === 'month' ? allExpenses().filter(e => e.month === activeMonth) : allExpenses();
  if (!items.length) { showToast(scope === 'month' ? `No expenses in ${monthLabel(activeMonth)}` : 'No expenses to export', true); return; }
  const name = scope === 'month' ? `wealfy-${activeMonth}.csv` : `wealfy-all-${todayStamp()}.csv`;
  saveFile(name, 'text/csv', buildCSV(items), `Exported ${items.length} expense${items.length > 1 ? 's' : ''}`);
}

function backupData() {
  const data = {
    app: 'wealfy', kind: 'backup', version: 1, savedAt: new Date().toISOString(),
    expenses: allExpenses().map(({ id, date, month, desc, amount, category, paidBy }) => ({ id, date, month, desc, amount, category, paidBy })),
    incomeByMonth: state.incomeByMonth, categories: state.categories, density: state.density,
  };
  saveFile(`wealfy-backup-${todayStamp()}.json`, 'application/json', JSON.stringify(data, null, 1), 'backup');
}

function pickFile() {
  if (IS_APP && AndroidApp.openFile) { AndroidApp.openFile(); return; }
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.json,.csv,text/csv,application/json';
  inp.onchange = () => { const f = inp.files[0]; if (!f) return; const r = new FileReader(); r.onload = () => window.onFileOpened(String(r.result), ''); r.readAsText(f); };
  inp.click();
}

window.onFileOpened = function (text, err) {
  if (text == null) { if (err !== 'cancelled') showToast('Could not open the file: ' + err, true); return; }
  text = String(text).replace(/^﻿/, '');
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) restoreBackup(trimmed);
  else importCSV(text);
};

function restoreBackup(json) {
  let d;
  try { d = JSON.parse(json); } catch (e) { showToast('That file isn\'t a Wealfy backup', true); return; }
  if (!d || d.app !== 'wealfy' || !Array.isArray(d.expenses)) { showToast('That file isn\'t a Wealfy backup', true); return; }
  const when = d.savedAt ? new Date(d.savedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'an earlier date';
  if (!confirm(`Restore the backup from ${when}?\n\nIt has ${d.expenses.length} expenses. This replaces the ${allExpenses().length} expenses on this phone.`)) return;
  state.expenses = d.expenses.filter(e => e && e.desc && Number(e.amount) && (e.month || e.date)).map(e => ({
    id: e.id || uid(), date: e.date || '', month: e.month || String(e.date).slice(0, 7), desc: String(e.desc),
    amount: Number(e.amount), category: e.category || 'Other', paidBy: e.paidBy === CARD ? CARD : BANK,
  }));
  state.incomeByMonth = d.incomeByMonth && typeof d.incomeByMonth === 'object' ? d.incomeByMonth : {};
  if (Array.isArray(d.categories) && d.categories.length) state.categories = d.categories;
  if (d.density) state.density = d.density;
  saveState();
  buildMonthBar(); renderAll(); renderSettings();
  showToast(`Restored ${state.expenses.length} expenses`);
}

// Minimal CSV parser: quotes, escaped quotes, commas and newlines in fields
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = ''; if (row.some(x => x.trim())) rows.push(row); row = [];
    } else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  return rows;
}

// "2026-11-30", "30-11-2026", "30/11/2026", "30-Nov-2026", "30 Nov 2026"
function parseAnyDate(t) {
  t = String(t || '').trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return mkDate(+m[3], +m[2] - 1, m[1]);
  m = t.match(/^(\d{1,2})[-\/. ]([A-Za-z]{3})[a-z]*[-\/. ,]+(\d{2,4})$/);
  if (m && MON[m[2].toLowerCase()] !== undefined) return mkDate(+m[1], MON[m[2].toLowerCase()], m[3]);
  m = t.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})$/);
  if (m) return mkDate(+m[1], +m[2] - 1, m[3]);
  return null;
}

function parseMonthLabel(t) {
  const m = String(t || '').trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/);
  if (m && MON[m[1].toLowerCase()] !== undefined) return monthKey(+m[2], MON[m[1].toLowerCase()]);
  const k = String(t || '').trim().match(/^(\d{4})-(\d{2})$/);
  return k ? k[0] : null;
}

function importCSV(text) {
  const rows = parseCSV(text);
  if (rows.length < 2) { showToast('No rows found in that file', true); return; }
  const head = rows[0].map(h => h.trim().toLowerCase());
  const col = (...names) => head.findIndex(h => names.some(n => h.startsWith(n)));
  const iDate = col('date'), iMonth = col('month'), iDesc = col('description', 'desc', 'purpose', 'name', 'details'),
    iCat = col('category'), iPaid = col('paid by', 'paid', 'payment'), iAmt = col('amount', 'amt', 'value', 'rs', '₹');
  if (iDesc < 0 || iAmt < 0 || (iDate < 0 && iMonth < 0)) {
    showToast('Need columns for Date (or Month), Description and Amount', true);
    return;
  }
  const known = new Set(categoryList().map(c => c.name));
  // Skip only entries already on the phone (counted, so real repeats inside the file still import)
  const existing = new Map();
  allExpenses().forEach(e => { const k = (e.date || e.month) + '|' + e.desc.trim() + '|' + Number(e.amount); existing.set(k, (existing.get(k) || 0) + 1); });
  let added = 0, skipped = 0, bad = 0;
  rows.slice(1).forEach(r => {
    const desc = String(r[iDesc] || '').trim();
    const amount = parseFloat(String(r[iAmt] || '').replace(/[₹,\s]|Rs\.?|INR/gi, ''));
    const date = iDate >= 0 ? parseAnyDate(r[iDate]) : null;
    // The Month column wins (a sheet may file a 31 Oct payment under November)
    const month = (iMonth >= 0 && parseMonthLabel(r[iMonth])) || (date ? date.slice(0, 7) : null);
    if (!desc || !isFinite(amount) || amount === 0 || !month) { bad++; return; }
    const key = (date || month) + '|' + desc + '|' + amount;
    if (existing.get(key) > 0) { existing.set(key, existing.get(key) - 1); skipped++; return; }
    const cat = iCat >= 0 ? String(r[iCat] || '').trim() : '';
    const paid = iPaid >= 0 && /card/i.test(r[iPaid] || '') ? CARD : BANK;
    state.expenses.push({ id: uid(), date: date || '', month, desc, amount, category: known.has(cat) ? cat : (cat ? 'Other' : guessCategory(desc)), paidBy: paid });
    added++;
  });
  saveState();
  buildMonthBar(); renderAll();
  if (document.getElementById('view-settings').classList.contains('active')) renderSettings();
  showToast(`Imported ${added}` + (skipped ? `, skipped ${skipped} already here` : '') + (bad ? `, ${bad} row${bad > 1 ? 's' : ''} unreadable` : ''), !added && !skipped);
}
// ---- Appearance: System (follow the phone), Light or Dark ----
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
function themeChoice() { return ['light', 'dark'].includes(state.theme) ? state.theme : 'system'; }
function isDarkNow() { const t = themeChoice(); return t === 'dark' || (t === 'system' && darkQuery.matches); }

function applyTheme() {
  const t = themeChoice();
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
  const dark = isDarkNow();
  document.querySelectorAll('meta[name="theme-color"]').forEach(m => m.setAttribute('content', dark ? '#000000' : '#F2F2F7'));
  // Status and navigation bars follow the app, not just the phone
  if (IS_APP && AndroidApp.setBars) AndroidApp.setBars(dark);
}

function setTheme(t) {
  state.theme = t;
  saveState();
  applyTheme();
  renderSettings();
  if (document.getElementById('view-charts').classList.contains('active')) renderCharts();
}

// When following the phone, switch live if the phone changes
(darkQuery.addEventListener ? darkQuery.addEventListener.bind(darkQuery, 'change') : darkQuery.addListener.bind(darkQuery))(() => { if (themeChoice() === 'system') applyTheme(); });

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
      <div class="kpi surface"><div class="kpi-label">Saved</div><div class="kpi-val" style="color:${savedPct >= 0 ? 'var(--green-text)' : 'var(--red-text)'}">${s.income ? savedPct.toFixed(1) + '%' : '—'}</div></div>
      <div class="kpi surface"><div class="kpi-label">Biggest spend</div><div class="kpi-val small">${top ? esc(top.name) : '—'}</div></div>
    </div>

    <div class="card surface">
      <div class="card-title">Where the money went</div>
      <div class="card-sub">${monthLabel(activeMonth)} · tap a category to see its spends</div>
      ${total ? donutSvg(slices, total) : '<div class="muted-center">No spending this month</div>'}
      <div class="legend-list">${slices.map(x => `
        <div class="legend-row${donutSel && donutSel !== x.name ? ' dim' : ''}${donutSel === x.name ? ' sel' : ''}" data-cat="${esc(x.name)}" role="button" aria-expanded="${donutSel === x.name}">
          <span class="swatch" style="background:${x.color}"></span>
          <span class="legend-name">${catIcon(x.name)} ${esc(x.name)}</span>
          <span class="legend-val">₹${fmt(x.value)}</span>
          <span class="legend-pct">${Math.round(x.value / total * 100)}%</span>
        </div>${donutSel === x.name ? categorySpendsHtml(s.items, x.name === 'Everything else' ? restCats : [x.name], x.name === 'Everything else') : ''}`).join('')}
      </div>
      ${restCats.length ? `<div class="card-sub" style="margin:8px 2px 0">Everything else: ${esc(restCats.join(', '))}</div>` : ''}
    </div>

    <div class="card surface">
      <div class="card-title">Income vs money paid out</div>
      <div class="card-sub">By month · paid out = bank / UPI / cash</div>
      <div class="legend-inline"><span><i class="swatch" style="background:${SERIES[0]}"></i>Income</span><span><i class="swatch" style="background:${SERIES[1]}"></i>Paid out</span></div>
      ${monthData.length ? barsSvg(monthData) : '<div class="muted-center">No data yet</div>'}
      <div class="tip" id="barTip">${barTipHtml(monthData.find(d => d.m === (barSel || activeMonth)))}</div>
      <button class="toggle" onclick="showTable=!showTable;renderCharts()">${showTable ? 'Hide table' : 'Show as table'}</button>
      ${showTable ? `<table class="mini-table"><tr><th>Month</th><th>Income</th><th>Paid out</th><th>Spent</th><th>Left</th></tr>
        ${monthData.slice().reverse().map(d => `<tr><td>${monthLabel(d.m)}</td><td>₹${fmt(d.income)}</td><td>₹${fmt(d.paid)}</td><td>₹${fmt(d.spent)}</td><td class="${d.left < 0 ? 'neg' : ''}">${d.left < 0 ? '-' : ''}₹${fmt(Math.abs(d.left))}</td></tr>`).join('')}
      </table>` : ''}
    </div>
  `;

  root.querySelectorAll('[data-cat]').forEach(el => {
    el.onclick = () => {
      const c = el.getAttribute('data-cat');
      donutSel = donutSel === c ? null : c;
      renderCharts();
      // Tapped on the ring: bring the opened list into view
      const row = donutSel && el.tagName.toLowerCase() === 'path' && root.querySelector('.legend-row.sel');
      if (row) row.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    };
  });
  root.querySelectorAll('[data-month]').forEach(el => {
    el.onclick = () => { barSel = el.getAttribute('data-month'); renderCharts(); };
  });
}

// Every spend in the chosen category (or categories, for "Everything else"), newest first
function categorySpendsHtml(items, cats, showCat) {
  const list = items.filter(e => cats.includes(e.category))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || Number(b.amount) - Number(a.amount));
  if (!list.length) return '';
  return `<div class="cat-detail">
    <div class="cat-sum">${list.length} spend${list.length > 1 ? 's' : ''}, newest first</div>
    ${list.map(e => {
      const d = e.date ? parseLocalDate(e.date) : null;
      return `<div class="cat-item">
        <span class="cat-date">${d ? d.getDate() + ' ' + MONTHS[d.getMonth()] : '—'}</span>
        <span class="cat-main"><span class="cat-desc">${esc(e.desc)}${e.paidBy === CARD ? '<span class="chip-card">Card</span>' : ''}${e.pending ? ' ⏳' : ''}</span>${showCat ? `<span class="cat-sub">${esc(e.category)}</span>` : ''}</span>
        <span class="cat-amt">₹${fmt(e.amount)}</span>
      </div>`;
    }).join('')}
  </div>`;
}

function barTipHtml(d) {
  if (!d) return 'Tap a month to see its numbers.';
  return `<b>${monthLabel(d.m)}</b> · Income <b>₹${fmt(d.income)}</b> · Paid out <b>₹${fmt(d.paid)}</b><br/>
    Left over <b style="color:${d.left < 0 ? 'var(--red-text)' : 'var(--green-text)'}">${d.left < 0 ? '-' : ''}₹${fmt(Math.abs(d.left))}</b>`;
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
    return `<path d="${d}" fill="${x.color}" class="slice" stroke-width="2" stroke-linejoin="round" opacity="${dim ? 0.3 : 1}" data-cat="${esc(x.name)}" style="cursor:pointer"/>`;
  }).join('');
  const label = sel ? sel.name : 'Total spent';
  const value = sel ? sel.value : total;
  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Spending by category">
    ${paths}
    <text x="${cx}" y="${cy - 6}" text-anchor="middle" font-size="13" class="t2">${esc(label.length > 22 ? label.slice(0, 21) + '…' : label)}</text>
    <text x="${cx}" y="${cy + 16}" text-anchor="middle" font-size="22" font-weight="700" class="t1" style="letter-spacing:0.35px">₹${fmt(value)}</text>
    ${sel ? `<text x="${cx}" y="${cy + 32}" text-anchor="middle" font-size="13" class="t2">${Math.round(value / total * 100)}% of spending</text>` : ''}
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
    grid += `<line x1="${padL}" x2="${W - 4}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="grid" stroke-width="0.5"/>
      <text x="${padL - 6}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end" font-size="11" class="t2">${v ? '₹' + fmtShort(v) : '0'}</text>`;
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
      <text x="${x0}" y="${padT + plotH + 14}" text-anchor="middle" font-size="10" class="${d.m === sel ? 't1' : 't2'}"${d.m === sel ? ' font-weight="600"' : ''}>${lbl}</text>
      ${yearLbl ? `<text x="${x0}" y="${padT + plotH + 26}" text-anchor="middle" font-size="10" class="t3">${yearLbl}</text>` : ''}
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
  { sender: 'HDFCBK', date: '2026-03-02', body: 'INR 12,500.00 debited from A/c XX1234 on 02-Mar-26 towards Home Loan EMI. Available Bal: INR 20,000.00. Ref No 8847261' },
  { sender: 'ICICIT', date: '2026-03-07', body: 'Your credit card ending 9012 has been used for INR 940.00 at GROFERS on 07-Mar-26. Total outstanding: INR 4,380.00' },
  { sender: 'SBIINB', date: '2026-03-15', body: 'Dear Customer, INR 1,310.00 debited from your SB A/c XX5678 on 15-Mar towards Electricity Bill payment. Txn ID: 99238847' },
  { sender: 'PAYTMB', date: '2026-03-01', body: 'Payment of ₹905 done to HP Gas via Paytm on 01-Mar-26. UPI Ref: 6142877001. Your Paytm Balance: ₹214.00' },
  { sender: 'AXISBK', date: '2026-03-28', body: 'Rs.799 debited from A/c XX4321 on 28-Mar-26 for Mobile Recharge via Axis Mobile App. Avl Bal: Rs.3,410.00' },
  { sender: 'KOTKBK', date: '2026-03-01', body: 'Alert: INR 2,499.00 spent on your Debit Card ending 8765 at BATA SHOES on 01-MAR-26 10:42 AM. If not done by you, call 1860-266-2666' },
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
  if (pending.length === 0) { list.innerHTML = `<div class="sms-done">✓ All detected expenses reviewed</div>`; return; }

  list.innerHTML = `<div class="sms-hint surface">Found <b>${pending.length} possible expense${pending.length > 1 ? 's' : ''}</b>. Check the details, then add or ignore.
    <div class="sms-bulk"><button class="b-add" onclick="addAllSMS()">Add all new</button><button class="b-ign" onclick="ignoreAllSMS()">Ignore all</button></div></div>`;

  pending.forEach(sms => {
    const d = sms.detected;
    const dup = isDuplicate(d);
    sms.dup = dup;
    const card = document.createElement('div');
    card.className = 'sms-card surface';
    card.id = 'smscard_' + sms.id;
    card.innerHTML = `
      <div class="sms-sender">${esc(sms.sender)}</div>
      <div class="sms-body">${esc(sms.body)}</div>
      ${dup ? '<div class="sms-dup">⚠︎ Looks like this is already in your expenses</div>' : ''}
      <div class="sms-edit">
        <div class="field"><label>Name</label><input data-f="desc" value="${esc(d.desc)}" /></div>
        <div class="field"><label>Amount</label><input data-f="amount" type="number" inputmode="decimal" value="${d.amount}" /></div>
        <div class="field"><label>Date</label><input data-f="date" type="date" value="${esc(d.date)}" /></div>
        <div class="field"><label>Category</label><select data-f="category">${categoryOptions(d.category)}</select></div>
        <div class="field"><label>Paid by</label><select data-f="paidBy">
          <option value="${BANK}"${d.paidBy !== CARD ? ' selected' : ''}>Bank / UPI</option>
          <option value="${CARD}"${d.paidBy === CARD ? ' selected' : ''}>Credit card</option></select></div>
      </div>
      <div class="sms-actions"><button class="b-add">Add</button><button class="b-ign">Ignore</button></div>`;
    card.querySelector('.b-add').onclick = () => addSMSExpense(sms.id);
    card.querySelector('.b-ign').onclick = () => ignoreSMS(sms.id);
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
  badge.style.display = pending > 0 ? 'flex' : 'none';
}

// ---- View switching ----
function showView(id) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + id));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === id));
  if (id === 'charts') renderCharts();
  if (id === 'settings') renderSettings();
  document.body.dataset.view = id;
  window.scrollTo(0, 0);
  updateNavTitle();
}

// Large title collapses into the nav bar once it scrolls away; the bar turns
// to glass only when content sits under it (scroll edge effect)
function updateNavTitle() {
  const v = document.body.dataset.view;
  const lt = (v === 'sms' || v === 'settings') ? document.querySelector('#view-' + v + ' .large-title') : document.getElementById('monthTitle');
  document.getElementById('navInline').textContent = lt === document.getElementById('monthTitle')
    ? document.getElementById('navMonth').textContent + ' ' + document.getElementById('navYear').textContent
    : (lt ? lt.textContent.trim() : '');
  document.getElementById('nav').classList.toggle('scrolled', window.scrollY > 4);
  document.body.classList.toggle('collapsed', window.scrollY > 40);
}
window.addEventListener('scroll', updateNavTitle, { passive: true });

window.handleBack = function () {
  if (document.getElementById('drawer').classList.contains('open')) { closeDrawer(); return true; }
  if (document.getElementById('incomeOverlay').classList.contains('open')) { closeIncome(); return true; }
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); return true; }
  if (openSwipe) { openSwipe._close(); return true; }
  if (!document.getElementById('view-expenses').classList.contains('active')) { showView('expenses'); return true; }
  return false;
};

// ---- Toast ----
let toastTimer;
function showToast(msg, error) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.toggle('error', !!error);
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

// No built-in sample data: a new install starts empty
const SEED = [
].map(([desc, amount, date, category]) => ({ desc, amount, date, category }));

// ---- Init ----
state = loadState() || { expenses: [], incomeByMonth: {} };
const firstRun = !state.seeded && state.expenses.length === 0 && !isSyncedRaw();
migrate();
function isSyncedRaw() { return !!(state.sync && state.sync.url); }

state.seeded = true;
saveState();

applyTheme();
buildMonthBar();
renderAll();
updateBadge();
if (isSynced()) syncNow(false);
if (!SHEET_SYNC) document.getElementById('syncPill').style.display = 'none';
