/**
 * Wealfy ⇄ Google Sheets sync
 *
 * Paste this into a new Apps Script project (script.google.com → New project),
 * set SHEET_ID below if it differs, then Deploy → New deployment → Web app:
 *   Execute as: Me      Who has access: Anyone
 * Copy the Web app URL into Wealfy → ⚙ Sync.
 *
 * Pairing: the first phone that connects gets a secret key that every later
 * request must carry. To pair a new phone, run resetPairing() once from the editor.
 *
 * What it does (matching the sheet's own rules in "Linked tabs"):
 *  - read:   Transactions (History + linked month tabs), Categories, Month by month income
 *  - add:    appends to the month tab for the entry's month — Bank / UPI in A:D,
 *            Credit card in E:H — creating the month tab if it doesn't exist yet
 *  - delete: clears the matching entry in its month tab
 *  - income: sets the month's income in "Month by month" and the month tab (C2)
 */

const SHEET_ID = '1I3Y6c4jI7-Q4fdL2dMQsJ2qja-rGBA2mOB74ejPSZW0';

const TAB_TX = 'Transactions';
const TAB_CATS = 'Categories';
const TAB_MONTHS = 'Month by month';
const TAB_LINKED = 'Linked tabs';
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const CARD = 'Credit card';
const DONE_OPS_KEY = 'doneOps';

function doGet(e) {
  return respond(handle_(e && e.parameter ? e.parameter : {}));
}

function doPost(e) {
  let p = {};
  try { p = JSON.parse(e.postData.contents); } catch (err) { }
  return respond(handle_(p));
}

function respond(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Run from the editor to let a new phone pair. */
function resetPairing() {
  PropertiesService.getScriptProperties().deleteProperty('key');
  Logger.log('Pairing reset. The next phone that connects will be paired.');
}

function handle_(p) {
  try {
    const props = PropertiesService.getScriptProperties();
    const stored = props.getProperty('key');

    if (p.action === 'pair') {
      if (!p.key || String(p.key).length < 16) return { ok: false, error: 'Bad pairing key' };
      if (stored && stored !== p.key) {
        return { ok: false, error: 'This sheet is already paired with another phone. In the Apps Script editor, run resetPairing() and try again.' };
      }
      props.setProperty('key', p.key);
    } else if (!stored || p.key !== stored) {
      return { ok: false, error: 'Not paired. Reconnect from Wealfy → Sync.' };
    }

    const ss = SpreadsheetApp.openById(SHEET_ID);
    const results = [];
    const ops = Array.isArray(p.ops) ? p.ops : [];

    if (ops.length) {
      const lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try {
        const done = JSON.parse(props.getProperty(DONE_OPS_KEY) || '[]');
        ops.forEach(op => {
          if (op.opId && done.indexOf(op.opId) !== -1) { results.push({ opId: op.opId, ok: true, dup: true }); return; }
          let r;
          try {
            if (op.type === 'add') r = addEntry_(ss, op);
            else if (op.type === 'delete') r = deleteEntry_(ss, op);
            else if (op.type === 'income') r = setIncome_(ss, op);
            else r = { ok: false, error: 'Unknown op ' + op.type };
          } catch (err) {
            r = { ok: false, error: String(err && err.message || err) };
          }
          r.opId = op.opId;
          results.push(r);
          if (r.ok && op.opId) done.push(op.opId);
        });
        props.setProperty(DONE_OPS_KEY, JSON.stringify(done.slice(-300)));
        SpreadsheetApp.flush();
      } finally {
        lock.releaseLock();
      }
    }

    const data = readAll_(ss);
    data.ok = true;
    data.results = results;
    return data;
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}

// ---------- read ----------

function readAll_(ss) {
  const tz = ss.getSpreadsheetTimeZone();

  const catSheet = ss.getSheetByName(TAB_CATS);
  const categories = catSheet.getRange(2, 1, Math.max(1, catSheet.getLastRow() - 1), 3).getValues()
    .filter(r => String(r[0]).trim())
    .map(r => ({ name: String(r[0]).trim(), counted: String(r[2]).trim().toLowerCase() !== 'no' }));

  const tx = ss.getSheetByName(TAB_TX);
  const n = Math.max(0, tx.getLastRow() - 1);
  const transactions = [];
  if (n) {
    const vals = tx.getRange(2, 1, n, 6).getValues();
    const disp = tx.getRange(2, 2, n, 1).getDisplayValues();
    vals.forEach((r, i) => {
      const desc = String(r[2]).trim();
      const amount = Number(r[5]);
      if (!desc && !amount) return;
      const month = monthKey_(r[1], disp[i][0], tz);
      if (!month) return;
      transactions.push({
        date: r[0] instanceof Date ? Utilities.formatDate(r[0], tz, 'yyyy-MM-dd') : '',
        month: month,
        desc: desc,
        category: String(r[3]).trim() || 'Other',
        paidBy: String(r[4]).trim() || 'Bank / UPI',
        amount: isNaN(amount) ? 0 : amount
      });
    });
  }

  const mSheet = ss.getSheetByName(TAB_MONTHS);
  const mVals = mSheet.getRange(2, 1, Math.max(1, mSheet.getLastRow() - 1), 2).getValues();
  const mDisp = mSheet.getRange(2, 1, Math.max(1, mSheet.getLastRow() - 1), 1).getDisplayValues();
  const income = {};
  mVals.forEach((r, i) => {
    const k = monthKey_(r[0], mDisp[i][0], tz);
    if (k && r[1] !== '' && !isNaN(Number(r[1]))) income[k] = Number(r[1]);
  });

  return { categories: categories, transactions: transactions, income: income, sheetName: ss.getName(), syncedAt: new Date().toISOString() };
}

// "Nov 2026" (or a Date) → "2026-11"
function monthKey_(raw, display, tz) {
  if (raw instanceof Date) return Utilities.formatDate(raw, tz, 'yyyy-MM');
  const m = String(display || raw).trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/);
  if (!m) return '';
  const idx = MONTHS_SHORT.map(x => x.toLowerCase()).indexOf(m[1].toLowerCase());
  return idx < 0 ? '' : m[2] + '-' + String(idx + 1).padStart(2, '0');
}

function monthLabel_(key) {           // "2026-11" → "Nov 2026"
  const [y, m] = key.split('-').map(Number);
  return MONTHS_SHORT[m - 1] + ' ' + y;
}

// ---------- month tabs ----------

function linkedTabs_(ss) {
  const sh = ss.getSheetByName(TAB_LINKED);
  const last = sh.getLastRow();
  if (last < 2) return [];
  // Display values: Sheets may have turned a typed "Dec 2026" into a date
  const disp = sh.getRange(2, 1, last - 1, 3).getDisplayValues();
  return disp
    .map((r, i) => ({ row: i + 2, tab: String(r[0]).trim(), label: String(r[1]).trim(), first: Number(r[2]) || 7 }))
    .filter(r => r.tab && ss.getSheetByName(r.tab) && monthKeyFromLabel_(r.label));
}

/** Writes a value as plain text so Sheets doesn't turn "Dec 2026" into a date. */
function setText_(range, text) {
  range.setNumberFormat('@');
  range.setValue(text);
}

/** Adds a tab to "Linked tabs" just below the last listed one.
 *  Never inserts at row 2: that would shift the Transactions formula's range. */
function linkTab_(ss, name, label, first) {
  const sh = ss.getSheetByName(TAB_LINKED);
  const col = sh.getRange(2, 1, Math.max(1, sh.getMaxRows() - 1), 1).getDisplayValues();
  let row = 2;
  while (row - 2 < col.length && String(col[row - 2][0]).trim()) row++;   // first blank after the list
  // Keep a blank line before the notes below the list
  const next = row - 2 + 1 < col.length ? String(col[row - 2 + 1][0]).trim() : '';
  if (next && row > 2) sh.insertRowAfter(row - 1);
  sh.getRange(row, 1).setValue(name);
  setText_(sh.getRange(row, 2), label);
  sh.getRange(row, 3).setValue(first);
}

function findMonthTab_(ss, key) {
  const label = monthLabel_(key);
  return linkedTabs_(ss).find(t => t.label.toLowerCase() === label.toLowerCase()) || null;
}

/** The month tab for `key`, created like the sheet's own instructions if missing. */
function ensureMonthTab_(ss, key) {
  const found = findMonthTab_(ss, key);
  if (found) return found;

  const linked = linkedTabs_(ss);
  if (!linked.length) throw new Error('No month tab is listed in "Linked tabs" to copy from.');
  const template = linked.reduce((a, b) => (monthKeyFromLabel_(b.label) > monthKeyFromLabel_(a.label) ? b : a));
  const label = monthLabel_(key);
  const [y, m] = key.split('-').map(Number);
  const yy = String(y).slice(2);

  // A tab you made yourself but haven't listed in "Linked tabs": link it instead of making another
  const existing = [MONTHS_LONG[m - 1] + "'" + yy, MONTHS_SHORT[m - 1] + "'" + yy, m === 2 ? "Fab'" + yy : '']
    .map(n => n && ss.getSheetByName(n)).find(Boolean);
  if (existing) {
    linkTab_(ss, existing.getName(), label, template.first);
    return { tab: existing.getName(), label: label, first: template.first, linked: true };
  }

  if (key < monthKeyFromLabel_(template.label)) {
    throw new Error(label + ' is older than the linked month tabs; add it to History in the sheet.');
  }

  const name = MONTHS_LONG[m - 1] + "'" + yy;
  const src = ss.getSheetByName(template.tab);
  const copy = src.copyTo(ss).setName(name);
  ss.setActiveSheet(copy);
  ss.moveActiveSheet(src.getIndex());          // newest month sits before the previous one
  const rows = copy.getMaxRows() - template.first + 1;
  if (rows > 0) copy.getRange(template.first, 1, rows, 8).clearContent();

  linkTab_(ss, name, label, template.first);

  // Make sure Month by month has the row and an income (carry the template's)
  const mSheet = ss.getSheetByName(TAB_MONTHS);
  const r = monthRow_(ss, key, true);
  if (r && mSheet.getRange(r, 2).getValue() === '') mSheet.getRange(r, 2).setValue(copy.getRange('C2').getValue());

  return { tab: name, label: label, first: template.first, created: true };
}

function monthKeyFromLabel_(label) {
  return monthKey_(label, label, 'UTC');
}

/** Row in "Month by month" for `key`; optionally appends one by copying the last row. */
function monthRow_(ss, key, create) {
  const sh = ss.getSheetByName(TAB_MONTHS);
  const last = sh.getLastRow();
  const disp = sh.getRange(2, 1, Math.max(1, last - 1), 1).getDisplayValues();
  for (let i = 0; i < disp.length; i++) if (monthKeyFromLabel_(disp[i][0]) === key) return i + 2;
  if (!create) return 0;
  sh.getRange(last, 1, 1, sh.getLastColumn()).copyTo(sh.getRange(last + 1, 1));
  setText_(sh.getRange(last + 1, 1), monthLabel_(key));
  sh.getRange(last + 1, 2).setValue('');
  return last + 1;
}

// ---------- ops ----------

function dateSerial_(ymd) {             // "2026-11-30" → Sheets serial number
  const [y, m, d] = ymd.split('-').map(Number);
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000;
}

function validCategory_(ss, name) {
  const cats = ss.getSheetByName(TAB_CATS).getRange('A2:A40').getValues().map(r => String(r[0]).trim()).filter(String);
  return cats.indexOf(name) !== -1 ? name : 'Other';
}

function addEntry_(ss, op) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(op.date || '')) return { ok: false, error: 'Missing date' };
  const amount = Number(op.amount);
  if (!op.desc || !(amount > 0)) return { ok: false, error: 'Missing description or amount' };

  const t = ensureMonthTab_(ss, op.date.slice(0, 7));
  const sh = ss.getSheetByName(t.tab);
  const col = op.paidBy === CARD ? 5 : 1;

  // Append after the last used row in this block (keeps the order you see in the sheet)
  const height = Math.max(1, sh.getMaxRows() - t.first + 1);
  const block = sh.getRange(t.first, col, height, 4).getValues();
  let lastUsed = -1;
  block.forEach((r, i) => { if (r.some(v => v !== '' && v !== null)) lastUsed = i; });
  const row = t.first + lastUsed + 1;
  if (row > 1000) return { ok: false, error: t.tab + ' is full (row 1000).' };

  const target = sh.getRange(row, col, 1, 4);
  target.setValues([[dateSerial_(op.date), String(op.desc).trim(), amount, validCategory_(ss, op.category)]]);
  sh.getRange(row, col).setNumberFormat('d-mmm');
  return { ok: true, tab: t.tab, row: row, created: !!t.created, linked: !!t.linked };
}

function deleteEntry_(ss, op) {
  const key = op.month || (op.date || '').slice(0, 7);
  const t = findMonthTab_(ss, key);
  if (!t) return { ok: false, error: 'Entries for ' + monthLabel_(key) + ' are in History. Delete it in the sheet.' };
  const sh = ss.getSheetByName(t.tab);
  const col = op.paidBy === CARD ? 5 : 1;
  const tz = ss.getSpreadsheetTimeZone();
  const height = Math.max(1, sh.getMaxRows() - t.first + 1);
  const block = sh.getRange(t.first, col, height, 4).getValues();
  for (let i = 0; i < block.length; i++) {
    const r = block[i];
    const d = r[0] instanceof Date ? Utilities.formatDate(r[0], tz, 'yyyy-MM-dd') : '';
    if (String(r[1]).trim() === String(op.desc).trim() && Number(r[2]) === Number(op.amount) && (!op.date || !d || d === op.date)) {
      sh.getRange(t.first + i, col, 1, 4).clearContent();
      return { ok: true, tab: t.tab, row: t.first + i };
    }
  }
  return { ok: false, error: 'Not found in ' + t.tab + ' (maybe already deleted).' };
}

function setIncome_(ss, op) {
  const key = op.month;
  const val = Number(op.income) || 0;
  const r = monthRow_(ss, key, true);
  ss.getSheetByName(TAB_MONTHS).getRange(r, 2).setValue(val);
  const t = findMonthTab_(ss, key);
  if (t) ss.getSheetByName(t.tab).getRange('C2').setValue(val);
  return { ok: true };
}
