/**
 * ============================================================
 * MK NEXUS BACKEND — FAMILY PHONES
 * NEW FILE. Collects the Etisalat "Family" lines each engineer took
 * through the company: just the phone number, keyed to the engineer.
 * Used by the Operations module (modules/operations.js).
 *
 * Four actions, wired in config.gs/router.gs:
 *   getMyFamilyPhones      any account   — the caller's own numbers
 *   addFamilyPhones        any account   — add 1..10 numbers (POST)
 *   deleteFamilyPhone      any account   — remove one of the caller's own (POST)
 *   getFamilyPhonesReport  Admin only    — every number, for the Excel export
 *
 * WHO the number belongs to always comes from the authenticated session
 * (context.user, set by router.gs before the handler runs) — never from
 * the request. Nobody can register or delete numbers under someone
 * else's ID, same rule as avatar.gs.
 *
 * Rules (enforced here, and mirrored in the frontend for instant
 * feedback — the frontend copy is a convenience, this one is the check):
 *   - Etisalat mobile: exactly 11 digits, starting with 011.
 *   - At most FAMILY_PHONES_MAX_PER_USER_ (10) numbers per engineer, in
 *     total (not per submission).
 *   - A number can be registered once across the whole company — the
 *     same line can't sit on two engineers' family plans.
 *
 * Sheet (auto-created on first use):
 *   Family_Phones  ID | UserID | EngineerID | Name | Phone | CreatedAt
 * The Phone column is formatted as plain text so Sheets keeps the
 * leading 0 (otherwise 01112345678 is stored as the number 1112345678).
 * ============================================================
 */

const FAMILY_PHONES_MAX_PER_USER_ = 10;
const FAMILY_PHONES_HEADERS_ = ['ID', 'UserID', 'EngineerID', 'Name', 'Phone', 'CreatedAt'];

/**
 * Returns the Family_Phones sheet, creating it (with headers and a
 * plain-text Phone column) the first time it's needed.
 * @returns {Sheet}
 */
function ensureFamilyPhonesSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  let sheet = ss.getSheetByName(CONFIG.SHEETS.FAMILY_PHONES);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.SHEETS.FAMILY_PHONES);
    sheet.getRange(1, 1, 1, FAMILY_PHONES_HEADERS_.length).setValues([FAMILY_PHONES_HEADERS_]);
    sheet.setFrozenRows(1);
    sheet.getRange('E:E').setNumberFormat('@');
  }
  return sheet;
}

/**
 * Reads every Family_Phones row as an object. Self-contained (doesn't go
 * through readSheetAsObjects_) so it can repair the Phone value: a row
 * typed into the sheet by hand without the text format loses its leading
 * zero, which is put back here.
 * @returns {Array<Object>} rows with a 1-based `_row` sheet index
 */
function readFamilyPhones_() {
  const sheet = ensureFamilyPhonesSheet_();
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0].map(h => String(h).trim());
  return values.slice(1).map((row, i) => {
    const obj = { _row: i + 2 };
    headers.forEach((h, c) => { obj[h] = row[c]; });
    obj.Phone = normalizePhone_(obj.Phone);
    if (/^1\d{9}$/.test(obj.Phone)) obj.Phone = '0' + obj.Phone;
    return obj;
  }).filter(r => r.ID !== '' && r.ID !== null && r.ID !== undefined);
}

/**
 * Converts Arabic-Indic digits (٠-٩) to 0-9 and drops spaces, dashes and
 * any other non-digit. Phones on an Arabic keyboard type ٠١١… by default.
 * @param {*} value
 * @returns {string}
 */
function normalizePhone_(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
    .replace(/\D/g, '');
}

/**
 * @param {string} phone - already normalized
 * @returns {string} an Arabic error message, or '' if valid
 */
function familyPhoneError_(phone) {
  if (!phone) return 'من فضلك اكتب رقم التليفون.';
  if (phone.indexOf('011') !== 0) return `الرقم ${phone} لازم يبدأ بـ 011 (رقم اتصالات).`;
  if (phone.length !== 11) return `الرقم ${phone} لازم يكون 11 رقم بالظبط.`;
  return '';
}

/** Maps a sheet row to what the frontend gets back. */
function toFamilyPhoneDto_(r) {
  return {
    id: String(r.ID),
    userId: String(r.UserID || ''),
    engineerId: String(r.EngineerID || ''),
    name: String(r.Name || ''),
    phone: r.Phone,
    createdAt: r.CreatedAt instanceof Date
      ? Utilities.formatDate(r.CreatedAt, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm')
      : String(r.CreatedAt || '')
  };
}

/**
 * The caller's own numbers.
 * @param {Object} context
 * @returns {Object} { phones, max }
 */
function handleGetMyFamilyPhones_(context) {
  const userId = String(context.user.id);
  const phones = readFamilyPhones_()
    .filter(r => String(r.UserID) === userId)
    .map(toFamilyPhoneDto_);
  return { phones: phones, max: FAMILY_PHONES_MAX_PER_USER_ };
}

/**
 * Adds one or more numbers for the caller. All-or-nothing: if any number
 * is invalid, a duplicate, or the total would pass the limit, nothing is
 * saved and the message says which number and why.
 * @param {Object} context - body.phones: Array<string>
 * @returns {Object} { phones, max } — the caller's full list after saving
 */
function handleAddFamilyPhones_(context) {
  const raw = context.body.phones;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new AppError_('MISSING_FIELDS', 'من فضلك اكتب رقم واحد على الأقل.');
  }
  if (raw.length > FAMILY_PHONES_MAX_PER_USER_) {
    throw new AppError_('TOO_MANY_PHONES', `أقصى عدد ${FAMILY_PHONES_MAX_PER_USER_} أرقام.`);
  }

  const phones = raw.map(normalizePhone_);
  phones.forEach(p => {
    const error = familyPhoneError_(p);
    if (error) throw new AppError_('INVALID_PHONE', error);
  });
  const seen = {};
  phones.forEach(p => {
    if (seen[p]) throw new AppError_('DUPLICATE_PHONE', `الرقم ${p} مكتوب أكتر من مرة.`);
    seen[p] = true;
  });

  // Serializes the check-then-append below, so two quick submissions (or
  // two tabs) can't both pass the 10-number limit or register the same line.
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const userId = String(context.user.id);
    const all = readFamilyPhones_();
    const mine = all.filter(r => String(r.UserID) === userId);

    if (mine.length + phones.length > FAMILY_PHONES_MAX_PER_USER_) {
      const left = FAMILY_PHONES_MAX_PER_USER_ - mine.length;
      throw new AppError_('TOO_MANY_PHONES', left > 0
        ? `مسجّل عندك ${mine.length} أرقام، تقدر تضيف ${left} بس (الحد ${FAMILY_PHONES_MAX_PER_USER_}).`
        : `وصلت للحد الأقصى (${FAMILY_PHONES_MAX_PER_USER_} أرقام). امسح رقم الأول لو عايز تضيف.`);
    }

    phones.forEach(p => {
      const existing = all.find(r => r.Phone === p);
      if (!existing) return;
      throw new AppError_('DUPLICATE_PHONE', String(existing.UserID) === userId
        ? `الرقم ${p} متسجّل عندك قبل كده.`
        : `الرقم ${p} متسجّل قبل كده على مهندس تاني.`);
    });

    const sheet = ensureFamilyPhonesSheet_();
    const now = new Date();
    const engineerId = String(context.user.engineerId || '').trim();
    const name = String(context.user.name || context.user.username || '');
    const rows = phones.map(p => [Utilities.getUuid(), userId, engineerId, name, p, now]);

    const startRow = sheet.getLastRow() + 1;
    const range = sheet.getRange(startRow, 1, rows.length, FAMILY_PHONES_HEADERS_.length);
    sheet.getRange(startRow, 5, rows.length, 1).setNumberFormat('@'); // keep the leading 0
    range.setValues(rows);

    rows.forEach(r => writeAuditLog_({
      user: context.user.username,
      action: CONFIG.AUDIT_ACTIONS.CREATE,
      entity: CONFIG.ENTITY_TYPES.FAMILY_PHONE,
      entityId: r[0],
      oldValue: null,
      newValue: r[4]
    }));
  } finally {
    lock.releaseLock();
  }

  return handleGetMyFamilyPhones_(context);
}

/**
 * Removes one of the caller's own numbers. A number registered by
 * someone else reads as "not found" — the caller can't delete it, and
 * isn't told whose it is.
 * @param {Object} context - body.id
 * @returns {Object} { phones, max }
 */
function handleDeleteFamilyPhone_(context) {
  const id = String(context.body.id || context.params.id || '').trim();
  if (!id) throw new AppError_('MISSING_FIELDS', 'رقم السجل مطلوب.');

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const userId = String(context.user.id);
    const row = readFamilyPhones_().find(r => String(r.ID) === id && String(r.UserID) === userId);
    if (!row) throw new AppError_('NOT_FOUND', 'الرقم ده مش موجود أو اتمسح قبل كده.');

    ensureFamilyPhonesSheet_().deleteRow(row._row);

    writeAuditLog_({
      user: context.user.username,
      action: CONFIG.AUDIT_ACTIONS.DELETE,
      entity: CONFIG.ENTITY_TYPES.FAMILY_PHONE,
      entityId: id,
      oldValue: row.Phone,
      newValue: null
    });
  } finally {
    lock.releaseLock();
  }

  return handleGetMyFamilyPhones_(context);
}

/**
 * Every registered number, for the Admin report + Excel export.
 * @returns {Array<Object>}
 */
function handleGetFamilyPhonesReport_() {
  return readFamilyPhones_().map(toFamilyPhoneDto_);
}
