const { SS, load, serialToDate } = require('./mock');
const assert = require('assert');
const ss = new SS();
const linked = ss.add('Linked tabs', 40, 4);
const asText = (sh, r, c, n) => { for (let i = 0; i < n; i++) sh.fmt[sh.key(r + i, c)] = '@'; }; // cells that are plain text in the real sheet
asText(linked, 2, 2, 1);
linked.getRange(1, 1, 2, 3).setValues([['Tab name', 'Month', 'First entry row'], ["November'26", 'Nov 2026', 7]]);
linked.getRange('A5').setValue('How this works: ...'); linked.getRange('A6').setValue('New month: ...');
linked.refStart = 2; // Transactions reads 'Linked tabs'!A2:C
const cats = ss.add('Categories', 40, 5);
cats.getRange(1, 1, 4, 3).setValues([['Category', 'What', 'Counted'], ['Loans & EMIs', '', 'Yes'], ['Other', '', 'Yes'], ['Credit card bill', '', 'No']]);
const mbm = ss.add('Month by month', 60, 22);
asText(mbm, 2, 1, 3);
mbm.getRange(1, 1, 4, 3).setValues([['Month', 'Income', 'Paid'], ['Oct 2026', 84573, '=f'], ['Nov 2026', 84573, '=f'], ['Dec 2026', '', '=f']]);
const tx = ss.add('Transactions', 2000, 6);
asText(tx, 2, 2, 2);
tx.getRange(1, 1, 3, 6).setValues([['Date', 'Month', 'Description', 'Category', 'Paid by', 'Amount'], ['', 'Oct 2025', 'Mobile EMI', 'Loans & EMIs', 'Bank / UPI', 12835], [serialToDate(46326), 'Nov 2026', 'Papa ji shoes', 'Shopping', 'Bank / UPI', 490]]);
const nov = ss.add("November'26", 1016, 26);
nov.getRange(1, 1, 4, 8).setValues([['', 'Description', 'Amount', 'Category', 'Date', 'Credit Card Spendings', 'Amount', 'Category'], ['', 'Monthly Income', 84573, '', '', 'Total Spend', '=sum'], ['', 'Total Expenses', '=sum(C6:C82)'], ['', 'Remaining balance', '=C2-C3']]);
nov.getRange(7, 1, 3, 4).setValues([[serialToDate(46326), 'Papa ji shoes', 490, 'Shopping'], [serialToDate(46326), 'sabji, petrol', 200, 'Travel & fuel'], [serialToDate(46327), 'Home Loan EMI', 16000, 'Loans & EMIs']]);
ss.add('Oct\'26', 1000, 26);

const { ctx, props } = load(ss);
const call = p => ctx.handle_(p);
const KEY = 'k'.repeat(30);

// pairing
assert.equal(call({ action: 'sync', key: KEY }).ok, false, 'unpaired must fail');
let r = call({ action: 'pair', key: KEY, ops: [] });
assert.ok(r.ok, r.error); assert.equal(r.transactions.length, 2); assert.equal(r.income['2026-11'], 84573);
assert.equal(r.transactions[0].month, '2025-10'); assert.equal(r.transactions[1].date, '2026-10-31');
assert.equal(call({ action: 'pair', key: 'x'.repeat(30) }).ok, false, 'second phone must be refused');
assert.equal(call({ action: 'sync', key: 'wrong' }).ok, false);
assert.equal(r.categories.find(c => c.name === 'Credit card bill').counted, false);

// add bank + card entries to November
r = call({ action: 'sync', key: KEY, ops: [
  { type: 'add', opId: 'a1', date: '2026-11-30', desc: 'Test sabji', amount: 150, category: 'Groceries & household', paidBy: 'Bank / UPI' },
  { type: 'add', opId: 'a2', date: '2026-11-29', desc: 'Amazon', amount: 999, category: 'Loans & EMIs', paidBy: 'Credit card' }] });
assert.ok(r.ok, r.error);
assert.deepEqual(r.results.map(x => [x.ok, x.row]), [[true, 10], [true, 7]]);
assert.equal(nov.get(10, 2), 'Test sabji'); assert.equal(nov.get(10, 3), 150);
assert.equal(nov.get(10, 4), 'Other', 'category not in list falls back to Other');
assert.equal(nov.get(10, 1).toISOString().slice(0, 10), '2026-11-30');
assert.equal(nov.get(7, 6), 'Amazon'); assert.equal(nov.get(7, 5).toISOString().slice(0, 10), '2026-11-29'); assert.equal(nov.get(7, 8), 'Loans & EMIs');
assert.equal(nov.get(7, 2), 'Papa ji shoes', 'bank side untouched');

// duplicate opId is not written twice
r = call({ action: 'sync', key: KEY, ops: [{ type: 'add', opId: 'a1', date: '2026-11-30', desc: 'Test sabji', amount: 150, category: 'Other', paidBy: 'Bank / UPI' }] });
assert.ok(r.results[0].dup); assert.equal(nov.get(11, 2), '');

// December: creates tab like the sheet's instructions
r = call({ action: 'sync', key: KEY, ops: [{ type: 'add', opId: 'd1', date: '2026-12-01', desc: 'Home Loan EMI', amount: 16000, category: 'Loans & EMIs', paidBy: 'Bank / UPI' }] });
assert.ok(r.results[0].ok, r.results[0].error); assert.ok(r.results[0].created);
const dec = ss.getSheetByName("December'26");
assert.ok(dec, 'December tab created');
assert.equal(dec.get(7, 2), 'Home Loan EMI'); assert.equal(dec.get(8, 2), '', 'old November entries cleared');
assert.equal(dec.get(7, 6), '', 'card entries cleared');
assert.equal(dec.get(2, 3), 84573, 'income carried'); assert.equal(dec.get(3, 3), '=sum(C6:C82)', 'formulas kept');
assert.deepEqual([linked.get(2, 1), linked.get(2, 2)], ["November'26", 'Nov 2026'], 'existing row untouched');
assert.deepEqual([linked.get(3, 1), linked.get(3, 2), linked.get(3, 3)], ["December'26", 'Dec 2026', 7], 'Dec listed below Nov as text');
assert.equal(typeof linked.get(3, 2), 'string', 'label stays text, not a date');
assert.equal(linked.refStart, 2, 'Transactions range not shifted');
assert.equal(linked.get(5, 1), 'How this works: ...', 'notes untouched');
// a second December entry goes to the same tab (no duplicate)
r = call({ action: 'sync', key: KEY, ops: [{ type: 'add', opId: 'd2', date: '2026-12-02', desc: 'Hostel fee', amount: 299, category: 'Education', paidBy: 'Bank / UPI' }] });
assert.ok(r.results[0].ok, r.results[0].error); assert.equal(r.results[0].tab, "December'26"); assert.ok(!r.results[0].created);
assert.equal(dec.get(8, 2), 'Hostel fee');
assert.equal(ss.sheets.filter(s => /Dec/.test(s.name)).length, 1, 'only one December tab');
// January: list now touches the blank gap before the notes -> a row is inserted below the list, not at row 2
r = call({ action: 'sync', key: KEY, ops: [{ type: 'add', opId: 'j1', date: '2027-01-03', desc: 'Jan EMI', amount: 16000, category: 'Loans & EMIs', paidBy: 'Bank / UPI' }] });
assert.ok(r.results[0].created, r.results[0].error);
assert.equal(linked.get(4, 1), "January'27"); assert.equal(linked.get(5, 1), '', 'blank gap kept'); assert.equal(linked.get(6, 1), 'How this works: ...');
assert.equal(linked.refStart, 2, 'still not shifted'); assert.ok(linked.inserts.every(x => x > 2));
// A tab you created yourself but did not list gets linked, not duplicated
ss.getSheetByName("January'27").copyTo(ss).setName("February'27");
r = call({ action: 'sync', key: KEY, ops: [{ type: 'add', opId: 'f1', date: '2027-02-01', desc: 'Feb EMI', amount: 16000, category: 'Loans & EMIs', paidBy: 'Bank / UPI' }] });
assert.ok(r.results[0].ok && r.results[0].linked, JSON.stringify(r.results[0]));
assert.equal(ss.sheets.filter(s => /Feb/.test(s.name)).length, 1, 'no duplicate February');
assert.ok([4, 5, 6].some(i => linked.get(i, 1) === "February'27"));
// A label Sheets already turned into a date (like your current sheet) is still recognised
const lab = ss.getSheetByName('Linked tabs'); lab.fmt[lab.key(3, 2)] = undefined; lab.set(3, 2, 'Dec 2026');
assert.ok(lab.get(3, 2) instanceof Date);
r = call({ action: 'sync', key: KEY, ops: [{ type: 'add', opId: 'd3', date: '2026-12-05', desc: 'Sabji', amount: 100, category: 'Other', paidBy: 'Bank / UPI' }] });
assert.equal(r.results[0].tab, "December'26", 'date-typed label still matched');
assert.equal(mbm.get(4, 2), 84573, 'Dec income filled in Month by month');
assert.ok(ss.sheets.indexOf(dec) < ss.sheets.indexOf(nov), 'new tab placed before November');
assert.equal(nov.get(10, 2), 'Test sabji', 'November untouched');

// a month beyond Month by month rows gets a row appended
r = call({ action: 'sync', key: KEY, ops: [{ type: 'income', opId: 'i1', month: '2027-03', income: 90000 }] });
assert.ok(r.results[0].ok); { const rr = [5,6,7].find(i => mbm.get(i,1) === 'Mar 2027'); assert.ok(rr, 'Mar 2027 row added as text'); assert.equal(mbm.get(rr, 2), 90000); assert.equal(mbm.get(rr, 3), '=f'); }

// income for a linked month writes both places
r = call({ action: 'sync', key: KEY, ops: [{ type: 'income', opId: 'i2', month: '2026-11', income: 85000 }] });
assert.equal(mbm.get(3, 2), 85000); assert.equal(nov.get(2, 3), 85000);

// delete
r = call({ action: 'sync', key: KEY, ops: [{ type: 'delete', opId: 'x1', date: '2026-11-29', month: '2026-11', desc: 'Amazon', amount: 999, paidBy: 'Credit card' }] });
assert.ok(r.results[0].ok, r.results[0].error); assert.equal(nov.get(7, 6), '');
r = call({ action: 'sync', key: KEY, ops: [{ type: 'delete', opId: 'x2', month: '2026-03', desc: 'Petrol', amount: 110, paidBy: 'Bank / UPI' }] });
assert.equal(r.results[0].ok, false); assert.match(r.results[0].error, /History/);
// adding to an old (History) month is refused rather than creating an old tab
r = call({ action: 'sync', key: KEY, ops: [{ type: 'add', opId: 'o1', date: '2026-03-05', desc: 'old', amount: 5, paidBy: 'Bank / UPI' }] });
assert.equal(r.results[0].ok, false); assert.match(r.results[0].error, /older/);
// next card add reuses the cleared row? (appends after last used: row 7 cleared -> lastUsed none -> row 7)
r = call({ action: 'sync', key: KEY, ops: [{ type: 'add', opId: 'c2', date: '2026-11-30', desc: 'Card 2', amount: 10, category: 'Other', paidBy: 'Credit card' }] });
assert.equal(r.results[0].row, 7);
// resetPairing lets a new phone pair
ctx.resetPairing(); assert.ok(call({ action: 'pair', key: 'n'.repeat(30) }).ok);
console.log('ALL APPS SCRIPT TESTS PASSED');
