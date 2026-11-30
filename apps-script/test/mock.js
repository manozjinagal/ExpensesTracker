// Minimal in-memory mock of the Apps Script services used by Code.gs
const fs = require('fs'), vm = require('vm');
const toA1 = s => { const m = s.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/); const col = c => c.split('').reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
  const r = +m[2], c = col(m[1]); return m[3] ? [r, c, +m[4] - r + 1, col(m[3]) - c + 1] : [r, c, 1, 1]; };
const serialToDate = s => new Date(Date.UTC(1899, 11, 30) + s * 86400000);
class Sheet {
  constructor(ss, name, rows, cols) { this.ss = ss; this.name = name; this.maxRows = rows; this.maxCols = cols; this.cells = {}; this.fmt = {}; }
  key(r, c) { return r + ',' + c; }
  get(r, c) { const v = this.cells[this.key(r, c)]; return v === undefined ? '' : v; }
  set(r, c, v) {
    // Like Google Sheets: "Dec 2026" typed into a non-text cell becomes a date
    if (typeof v === 'string' && /^[A-Z][a-z]{2} \d{4}$/.test(v) && this.fmt[this.key(r, c)] !== '@') {
      const d = new Date(v + ' 1 UTC'); d._disp = v; v = d;
    }
    if (v === '' || v === null) delete this.cells[this.key(r, c)]; else this.cells[this.key(r, c)] = v; if (r > this.maxRows) this.maxRows = r;
  }
  getName() { return this.name; } setName(n) { this.name = n; return this; }
  getMaxRows() { return this.maxRows; }
  getLastRow() { let m = 0; for (const k in this.cells) m = Math.max(m, +k.split(',')[0]); return m; }
  getLastColumn() { let m = 0; for (const k in this.cells) m = Math.max(m, +k.split(',')[1]); return m; }
  getIndex() { return this.ss.sheets.indexOf(this) + 1; }
  getRange(a, b, c, d) { if (typeof a === 'string') { const [r, col, nr, nc] = toA1(a); return new Range(this, r, col, nr, nc); } return new Range(this, a, b, c || 1, d || 1); }
  insertRowAfter(row) { this.insertRowBefore(row + 1); }
  insertRowBefore(row) {
    this.inserts = (this.inserts || []).concat(row);
    // Formulas elsewhere that start their range at or below this row get shifted, like real Sheets
    if (this.refStart && row <= this.refStart) this.refStart++;
    const nc = {}; for (const k in this.cells) { const [r, c] = k.split(',').map(Number); nc[(r >= row ? r + 1 : r) + ',' + c] = this.cells[k]; } this.cells = nc; this.maxRows++; }
  copyTo(ss) { const s = new Sheet(ss, 'Copy of ' + this.name, this.maxRows, this.maxCols); s.cells = { ...this.cells }; ss.sheets.push(s); return s; }
}
class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  map(f) { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(f(this.r + i, this.c + j)); out.push(row); } return out; }
  getValues() { return this.map((r, c) => this.sh.get(r, c)); }
  getDisplayValues() { return this.map((r, c) => { const v = this.sh.get(r, c); return v instanceof Date ? (v._disp || v.toISOString()) : String(v); }); }
  getValue() { return this.sh.get(this.r, this.c); }
  setValues(v) { v.forEach((row, i) => row.forEach((x, j) => this.sh.set(this.r + i, this.c + j, x))); return this; }
  setValue(v) { this.sh.set(this.r, this.c, v); return this; }
  setNumberFormat(f) { if (f === '@') { this.map((r, c) => { this.sh.fmt[this.sh.key(r, c)] = '@'; }); return this; } const v = this.sh.get(this.r, this.c); if (typeof v === 'number' && /m/.test(f)) this.sh.set(this.r, this.c, serialToDate(v)); return this; }
  clearContent() { this.map((r, c) => this.sh.set(r, c, '')); return this; }
  copyTo(dest) { this.map((r, c) => dest.sh.set(dest.r + (r - this.r), dest.c + (c - this.c), this.sh.get(r, c))); }
}
class SS {
  constructor() { this.sheets = []; this.active = null; }
  add(name, rows, cols) { const s = new Sheet(this, name, rows, cols); this.sheets.push(s); return s; }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  getSpreadsheetTimeZone() { return 'UTC'; } getName() { return 'Monthly Expenses '; }
  setActiveSheet(s) { this.active = s; } moveActiveSheet(pos) { this.sheets.splice(this.sheets.indexOf(this.active), 1); this.sheets.splice(pos - 1, 0, this.active); }
}
function load(ss) {
  const props = {};
  const ctx = {
    SpreadsheetApp: { openById: () => ss, flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { formatDate: (d, tz, f) => f === 'yyyy-MM-dd' ? d.toISOString().slice(0, 10) : d.toISOString().slice(0, 7) },
    ContentService: { createTextOutput: t => ({ t, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
    Logger: { log() {} }, JSON, Date, Math, Number, String, Array, isNaN, Error,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(require('path').join(__dirname, '..', 'Code.gs'), 'utf8'), ctx);
  return { ctx, props };
}
module.exports = { SS, load, serialToDate };
