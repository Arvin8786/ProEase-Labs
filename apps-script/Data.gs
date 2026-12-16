/**
 * ProEase Labs: data-access layer.
 *
 * Every sheet read and write goes through this file. New modules (Registry.gs and later ones) call only the `DB`
 * facade below and never touch SpreadsheetApp themselves, so the sheet can be swapped for a database later by
 * rewriting this one file. The primitives that older modules still call directly (sheetObjects_, appendObject_ ...)
 * live here too, moved verbatim from Code.gs, so there is a single place to replace.
 *
 * Tabs and columns are documented in docs/DATA_MODEL.md.
 */

function ss_() {
  return CONFIG.SPREADSHEET_ID ? SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}

function getOrCreateTab_(name, headers) {
  var ss = ss_();
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight('bold').setBackground('#1e1b4b').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  } else {
    // Append any missing headers (never removes or reorders yours).
    var existing = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0];
    var missing = headers.filter(function (h) { return existing.indexOf(h) === -1; });
    if (missing.length) {
      sheet.getRange(1, existing.length + 1, 1, missing.length).setValues([missing])
        .setFontWeight('bold').setBackground('#1e1b4b').setFontColor('#ffffff');
    }
  }
  return sheet;
}

function sheetObjects_(tabName, limit) {
  var sheet = ss_().getSheetByName(tabName);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var values = sheet.getDataRange().getDisplayValues();
  var headers = values.shift().map(function (h) { return String(h).trim(); });
  return values.slice(-limit).reverse().map(function (row) {
    var item = {};
    headers.forEach(function (h, i) { if (h) item[h] = row[i] == null ? '' : row[i]; });
    return item;
  });
}

function appendObject_(sheet, obj) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  sheet.appendRow(headers.map(function (h) { var v = obj[h]; return v instanceof Date ? v : safeCell_(v); }));
}

function writeObjectRow_(sheet, rowNumber, obj) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var existing = sheet.getRange(rowNumber, 1, 1, headers.length).getValues()[0];
  sheet.getRange(rowNumber, 1, 1, headers.length).setValues([headers.map(function (h, i) {
    if (!Object.prototype.hasOwnProperty.call(obj, h)) return existing[i];
    var v = obj[h]; return v instanceof Date ? v : safeCell_(v);
  })]);
}

function findQuote_(id) {
  var sheet = ss_().getSheetByName(CONFIG.TAB_QUOTES);
  if (!sheet) return null;
  var row = findRowByValue_(sheet, 'Quote_ID', id);
  if (!row) return null;
  return rowObject_(sheet, row);
}

function updateQuoteFields_(id, fields) {
  var sheet = ss_().getSheetByName(CONFIG.TAB_QUOTES), row = findRowByValue_(sheet, 'Quote_ID', id);
  if (!row) return;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  Object.keys(fields).forEach(function (key) {
    var col = headers.indexOf(key) + 1;
    if (col) sheet.getRange(row, col).setValue(fields[key]);
  });
}

function setRequestStatus_(reference, status) {
  var sheet = ss_().getSheetByName(CONFIG.TAB_ENQUIRIES);
  if (!sheet) return;
  var row = findRowByValue_(sheet, 'Reference', reference);
  if (!row) return;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var col = headers.indexOf('Status') + 1;
  if (col) sheet.getRange(row, col).setValue(status);
}

function findRowByValue_(sheet, columnName, value) {
  if (sheet.getLastRow() < 2) return 0;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var column = headers.indexOf(columnName) + 1;
  if (!column) return 0;
  var cells = sheet.getRange(2, column, sheet.getLastRow() - 1, 1).getDisplayValues();
  for (var i = 0; i < cells.length; i++) if (String(cells[i][0]) === String(value)) return i + 2;
  return 0;
}

function rowObject_(sheet, rowNumber) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var values = sheet.getRange(rowNumber, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var result = {};
  headers.forEach(function (h, i) { if (h) result[h] = values[i]; });
  return result;
}

/** Facade used by new modules. `tab` is the sheet name; `headers` the full column list the tab must have. */
var DB = {
  /** Create the tab if missing and append any missing columns (never removes or reorders). Returns the sheet handle. */
  ensure: function (tab, headers) { return getOrCreateTab_(tab, headers); },
  /** True when the tab exists. */
  has: function (tab) { return !!ss_().getSheetByName(tab); },
  /** Rows as objects, newest first, at most `limit`. Missing tab gives []. */
  list: function (tab, limit) { return sheetObjects_(tab, limit || 10000); },
  /** Rows in sheet order (oldest first). Used for ordered lookups such as templates. */
  listInOrder: function (tab, limit) { return sheetObjects_(tab, limit || 10000).reverse(); },
  /** First row whose column equals value, or null. */
  find: function (tab, column, value) {
    var sheet = ss_().getSheetByName(tab);
    if (!sheet) return null;
    var row = findRowByValue_(sheet, column, value);
    return row ? rowObject_(sheet, row) : null;
  },
  /** Append one row. `headers` is used only to create the tab when it does not exist yet. */
  insert: function (tab, headers, obj) { appendObject_(getOrCreateTab_(tab, headers), obj); return obj; },
  /** Update the columns given in `fields` on the first row where column === value. Returns true when a row was found. */
  update: function (tab, column, value, fields) {
    var sheet = ss_().getSheetByName(tab);
    if (!sheet) return false;
    var row = findRowByValue_(sheet, column, value);
    if (!row) return false;
    writeObjectRow_(sheet, row, fields);
    return true;
  },
  /**
   * Update the columns in `fields` on every row where ALL columns in `match` equal their value (trimmed, case-insensitive).
   * Returns how many rows changed. Used where a row is identified by more than one column (plan = slug + id).
   */
  updateWhere: function (tab, match, fields) {
    var sheet = ss_().getSheetByName(tab);
    if (!sheet || sheet.getLastRow() < 2) return 0;
    var values = sheet.getDataRange().getDisplayValues(), headers = values[0].map(function (h) { return String(h).trim(); }), n = 0;
    for (var i = 1; i < values.length; i++) {
      var ok = Object.keys(match).every(function (k) {
        var c = headers.indexOf(k);
        return c !== -1 && String(values[i][c] == null ? '' : values[i][c]).trim().toLowerCase() === String(match[k]).trim().toLowerCase();
      });
      if (ok) { writeObjectRow_(sheet, i + 1, fields); n++; }
    }
    return n;
  }
};
