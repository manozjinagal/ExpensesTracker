// Kharcha — Expense Tracker
// Runs inside the Android app's WebView. Bank SMS reach the app through
// Android's Share menu (Messages → Share → Kharcha) or by pasting; the app
// does not ask for SMS permission, which Play Protect blocks for sideloaded apps.

// ---- State ----
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const now = new Date();
let activeMonth = now.getMonth();
let activeYear = now.getFullYear();
const IS_APP = typeof window.AndroidApp !== 'undefined';

function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem('kharcha_state') || 'null');
    if (s && Array.isArray(s.expenses)) return s;
  } catch (e) {}
  return null;
}

let state = loadState() || { expenses: [], incomeByMonth: {} };
state.incomeByMonth = state.incomeByMonth || {};
state.smsSeen = state.smsSeen || {};

function saveState() {
  try { localStorage.setItem('kharcha_state', JSON.stringify(state)); }
  catch (e) { showToast('Could not save data', true); }
}

// ---- Helpers ----
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function fmt(n) {
  return Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

// 'YYYY-MM-DD' in local time (avoids the UTC shift of toISOString in IST)
function localDateStr(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function parseLocalDate(str) {
  const [y, m, d] = String(str).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function inActiveMonth(e) {
  const d = parseLocalDate(e.date);
  return d.getMonth() === activeMonth && d.getFullYear() === activeYear;
}

// ---- Month bar ----
function buildMonthBar() {
  const bar = document.getElementById('monthBar');
  bar.innerHTML = '';
  let activeChip = null;
  // Last 11 months + current
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const m = d.getMonth(), y = d.getFullYear();
    const chip = document.createElement('div');
    const isActive = m === activeMonth && y === activeYear;
    chip.className = 'month-chip' + (isActive ? ' active' : '');
    chip.textContent = MONTHS[m] + "'" + String(y).slice(2);
    chip.onclick = () => { activeMonth = m; activeYear = y; buildMonthBar(); renderAll(); };
    bar.appendChild(chip);
    if (isActive) activeChip = chip;
  }
  if (activeChip) activeChip.scrollIntoView({ inline: 'center', block: 'nearest' });
}

// ---- Summary ----
function updateSummary() {
  const key = `${activeYear}-${activeMonth}`;
  const income = state.incomeByMonth[key] || 0;
  const total = state.expenses.filter(inActiveMonth).reduce((s, e) => s + Number(e.amount), 0);
  const balance = income - total;

  document.getElementById('sumIncome').textContent = '₹' + fmt(income);
  document.getElementById('sumExpense').textContent = '₹' + fmt(total);
  const el = document.getElementById('sumBalance');
  el.textContent = (balance < 0 ? '-₹' : '₹') + fmt(Math.abs(balance));
  el.className = 'sum-value balance ' + (balance >= 0 ? 'positive' : 'negative');

  document.getElementById('incomeInput').value = income || '';
}

// ---- Income ----
function saveIncome() {
  const key = `${activeYear}-${activeMonth}`;
  const val = parseFloat(document.getElementById('incomeInput').value) || 0;
  state.incomeByMonth[key] = val;
  saveState();
  updateSummary();
  document.getElementById('incomeInput').blur();
  showToast('Income updated!');
}

// ---- Expense list ----
const catMeta = {
  food: { icon: '🍽️', cls: 'cat-food', label: 'Food & Grocery' },
  home: { icon: '🏠', cls: 'cat-home', label: 'Home & Rent' },
  transport: { icon: '🚗', cls: 'cat-transport', label: 'Transport & Fuel' },
  health: { icon: '💊', cls: 'cat-health', label: 'Health & Medicine' },
  utility: { icon: '💡', cls: 'cat-utility', label: 'Utilities & Bills' },
  savings: { icon: '🏦', cls: 'cat-savings', label: 'Savings & EMI' },
  other: { icon: '📦', cls: 'cat-other', label: 'Other' }
};

function renderExpenses() {
  const list = document.getElementById('expenseList');
  const monthExpenses = state.expenses.filter(inActiveMonth)
    .sort((a, b) => parseLocalDate(b.date) - parseLocalDate(a.date));

  if (monthExpenses.length === 0) {
    list.innerHTML = `<div class="empty-state"><div class="icon">📋</div><p>No expenses for this month yet.<br/>Tap + to add your first entry.</p></div>`;
    return;
  }

  const groups = {};
  monthExpenses.forEach(e => {
    const label = parseLocalDate(e.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', weekday: 'short' });
    (groups[label] = groups[label] || []).push(e);
  });

  list.innerHTML = '';
  for (const [date, items] of Object.entries(groups)) {
    const grp = document.createElement('div');
    grp.className = 'date-group';
    grp.innerHTML = `<div class="date-label">${esc(date)}</div>`;
    items.forEach(e => {
      const m = catMeta[e.category] || catMeta.other;
      const div = document.createElement('div');
      div.className = 'expense-item';
      div.innerHTML = `
        <div class="expense-left">
          <div class="expense-icon ${m.cls}">${m.icon}</div>
          <div style="min-width:0">
            <div class="expense-desc">${esc(e.desc)}</div>
            <div class="expense-cat">${m.label}</div>
          </div>
        </div>
        <div class="expense-amount">₹${fmt(e.amount)}</div>
        <button class="expense-delete" aria-label="Delete">✕</button>
      `;
      div.querySelector('.expense-delete').onclick = () => deleteExpense(e.id);
      grp.appendChild(div);
    });
    list.appendChild(grp);
  }
}

function deleteExpense(id) {
  const e = state.expenses.find(x => x.id === id);
  if (!e) return;
  if (!confirm(`Delete "${e.desc}" (₹${fmt(e.amount)})?`)) return;
  state.expenses = state.expenses.filter(x => x.id !== id);
  saveState();
  renderAll();
  showToast('Expense removed');
}

// ---- Add Expense ----
function openModal() {
  document.getElementById('modalOverlay').classList.add('open');
  // Default to today, or the 1st of the selected month if viewing a past month
  const today = new Date();
  const d = (today.getMonth() === activeMonth && today.getFullYear() === activeYear)
    ? today : new Date(activeYear, activeMonth, 1);
  document.getElementById('fDate').value = localDateStr(d);
}

function closeModal() {
  document.getElementById('modalOverlay').classList.remove('open');
  document.getElementById('fDesc').value = '';
  document.getElementById('fAmount').value = '';
}

function closeModalOutside(e) {
  if (e.target === document.getElementById('modalOverlay')) closeModal();
}

function addExpense() {
  const desc = document.getElementById('fDesc').value.trim();
  const amount = parseFloat(document.getElementById('fAmount').value);
  const date = document.getElementById('fDate').value;
  const category = document.getElementById('fCat').value;

  if (!desc || !amount || amount <= 0 || !date) { showToast('Please fill all fields', true); return; }

  state.expenses.push({ id: uid(), desc, amount, date, category });
  saveState();
  // Jump to the month the expense belongs to
  const d = parseLocalDate(date);
  activeMonth = d.getMonth(); activeYear = d.getFullYear();
  buildMonthBar();
  renderAll();
  closeModal();
  showToast('Expense added! ✓');
}

// ---- SMS parsing ----
const CATEGORY_RULES = [
  ['savings',   /\bemi\b|loan|\bsip\b|mutual fund|insurance|\blic\b|\bppf\b|\brd\b|\bfd\b|nps/i],
  ['food',      /swiggy|zomato|grofers|blinkit|zepto|bigbasket|big basket|dmart|grocer|kirana|restaurant|cafe|food|milk|dairy|bakery|instamart/i],
  ['transport', /petrol|diesel|fuel|hpcl|bpcl|iocl|indian ?oil|uber|\bola\b|rapido|irctc|railway|fastag|metro|redbus|parking/i],
  ['health',    /pharma|medic|apollo|hospital|clinic|chemist|1mg|netmeds|diagnostic|\blab\b|dawai/i],
  ['utility',   /electricity|recharge|airtel|\bjio\b|vodafone|\bvi\b|bsnl|broadband|wi-?fi|\bdth\b|water bill|bill ?pay|postpaid|prepaid/i],
  ['home',      /\brent\b|\bgas\b|\blpg\b|indane|bharat ?gas|furniture|hostel/i],
];

function guessCategory(text) {
  for (const [cat, re] of CATEGORY_RULES) if (re.test(text)) return cat;
  return 'other';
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
  return { desc, amount, bank, category: guessCategory(merchant + ' ' + t) };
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
  return state.expenses.some(e => Number(e.amount) === det.amount && e.date === det.date);
}

function categoryOptions(selected) {
  return Object.entries(catMeta).map(([k, m]) =>
    `<option value="${k}"${k === selected ? ' selected' : ''}>${m.icon} ${m.label}</option>`).join('');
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
        <select class="form-select sm full" data-f="category">${categoryOptions(d.category)}</select>
      </div>
      <div class="sms-actions">
        <button class="btn-add">✓ Add to Expenses</button>
        <button class="btn-ignore">Ignore</button>
      </div>
    `;
    sms.dup = dup;
    card.querySelector('.btn-add').onclick = () => addSMSExpense(sms.id);
    card.querySelector('.btn-ignore').onclick = () => ignoreSMS(sms.id);
    list.appendChild(card);
  });
}

function readCard(id, fallback) {
  const card = document.getElementById('smscard_' + id);
  if (!card) return fallback;
  const v = f => card.querySelector(`[data-f="${f}"]`).value;
  return { desc: v('desc').trim(), amount: parseFloat(v('amount')), date: v('date'), category: v('category') };
}

function commitSMS(sms) {
  const d = readCard(sms.id, sms.detected);
  if (!d.desc || !d.amount || d.amount <= 0 || !d.date) return false;
  state.expenses.push({ id: uid(), desc: d.desc, amount: d.amount, date: d.date, category: d.category || 'other' });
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
  renderAll();
  showToast('Added to expenses ✓');
}

function addAllSMS() {
  let n = 0;
  smsResults.filter(s => s.status === 'pending' && !s.dup).forEach(s => { if (commitSMS(s)) n++; });
  saveState();
  renderSMS();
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
function showView(id, tab) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.getElementById('view-' + id).classList.add('active');
  (tab || document.querySelector(`.tab[onclick*="'${id}'"]`)).classList.add('active');
}

// Android back button: close the modal / return to Expenses before exiting
window.handleBack = function () {
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); return true; }
  if (document.getElementById('view-sms').classList.contains('active')) { showView('expenses'); return true; }
  return false;
};

// ---- Toast ----
let toastTimer;
function showToast(msg, error) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.background = error ? '#e05252' : '#5db87a';
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

// ---- Render all ----
function renderAll() {
  updateSummary();
  renderExpenses();
}

// ---- First run: load March 2026 expenses ----
if (!state.seeded && state.expenses.length === 0) {
  const Y = 2026;
  const marchData = [
    { desc: 'Mobile EMI, Electricity Credit Card', amount: 15593, date: `${Y}-02-27`, category: 'utility' },
    { desc: 'Manoj Saving Account PFF', amount: 5000, date: `${Y}-02-27`, category: 'savings' },
    { desc: 'Apple Subscription', amount: 119, date: `${Y}-02-27`, category: 'other' },
    { desc: 'Mukesh Hostel Fee', amount: 17000, date: `${Y}-03-01`, category: 'home' },
    { desc: 'Rajender Mama ji Medicine', amount: 170, date: `${Y}-03-01`, category: 'health' },
    { desc: 'Gas Cylinder', amount: 886, date: `${Y}-03-01`, category: 'home' },
    { desc: 'Manoj Shoes', amount: 3523, date: `${Y}-03-01`, category: 'other' },
    { desc: 'Home Loan EMI', amount: 16000, date: `${Y}-03-02`, category: 'savings' },
    { desc: 'Doodh ka hisab + Cash', amount: 7000, date: `${Y}-03-02`, category: 'food' },
    { desc: 'BHagi 3pp', amount: 1200, date: `${Y}-03-03`, category: 'other' },
    { desc: 'Bhagi Baag ki Spre', amount: 7000, date: `${Y}-03-04`, category: 'home' },
    { desc: 'Papa ji', amount: 500, date: `${Y}-03-04`, category: 'other' },
    { desc: 'Bhagi Baag ki Khaad', amount: 6200, date: `${Y}-03-04`, category: 'home' },
    { desc: 'Mobile Data Recharge', amount: 161, date: `${Y}-03-04`, category: 'utility' },
    { desc: 'Bhagi Vegetables', amount: 300, date: `${Y}-03-04`, category: 'food' },
    { desc: 'Data Add on Wi-Fi', amount: 119, date: `${Y}-03-04`, category: 'utility' },
    { desc: 'Mama ji + Manoj Dawai + Groceries + Diesel', amount: 2000, date: `${Y}-03-07`, category: 'other' },
    { desc: 'Grocery - 13Q Home Credit Card', amount: 1127, date: `${Y}-03-07`, category: 'food' },
    { desc: 'Electricity Bill Credit Card', amount: 1142, date: `${Y}-03-15`, category: 'utility' },
    { desc: 'Petrol', amount: 110, date: `${Y}-03-21`, category: 'transport' },
    { desc: 'Manoj Pant', amount: 1704, date: `${Y}-03-24`, category: 'other' },
    { desc: 'Kavi Brother Marriage Baan', amount: 500, date: `${Y}-03-28`, category: 'other' },
    { desc: 'Petrol', amount: 100, date: `${Y}-03-28`, category: 'transport' },
    { desc: 'Manoj Mobile Recharge', amount: 1029, date: `${Y}-03-28`, category: 'utility' },
  ];
  marchData.forEach(e => state.expenses.push({ id: uid(), ...e }));
  state.incomeByMonth[`${Y}-2`] = 80706;
  activeMonth = 2; activeYear = Y;
}
state.seeded = true;
saveState();

// ---- Init ----
buildMonthBar();
renderAll();
updateBadge();
