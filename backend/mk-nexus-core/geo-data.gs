/**
 * ============================================================
 * MK NEXUS BACKEND — GEO DATA
 * NEW FILE. The two actions behind the Geo Intelligence module:
 *
 *   getGeoBundle  Admin — names, shapes, KPIs and KPI history in ONE
 *                 response. Opening the module used to cost about 75
 *                 requests (one getPolygon + one getKPIs per region).
 *   saveKPIs      Admin (POST) — the "Enter data" screen. Creates or
 *                 updates one KPI row per region, all-or-nothing.
 *
 * Wired in config.gs (SHEETS.KPI_HISTORY, two ACTIONS) and router.gs.
 *
 * Sheets:
 *   KPI          existing. Columns are found by header name (a few
 *                spellings accepted, see KPI_COLUMNS_); a missing one is
 *                added at the end. Cells formatted as a percentage are
 *                read and written as percentages (17.2, not 0.172).
 *   KPI_History  auto-created. One row per region per day — saving twice
 *                on the same day updates that day's row. Feeds the trend.
 * ============================================================
 */

const KPI_COLUMNS_ = {
  Area: ['Area', 'AreaFeddan', 'Area_Feddan', 'AreaInFeddan', 'Feddan', 'CultivatedArea'],
  OriginalPlan: ['OriginalPlan', 'Original Plan'],
  BeetTons: ['BeetTons', 'BeetTon', 'Beet_Tons', 'Beet Tons'],
  TruckCount: ['TruckCount', 'Truck Count'],
  SugarPercent: ['SugarPercent', 'SugarPct', 'SugarPercentage', 'Sugar', 'Sugar %'],
  TarePercent: ['TarePercent', 'TarePct', 'TarePercentage', 'Tare', 'Tare %'],
  Achievement: ['Achievement', 'AchievementPercent', 'AchievementPercentage', 'Achievement %'],
  ShippingAverage: ['ShippingAverage', 'Shipping Average']
};
const KPI_PERCENT_FIELDS_ = ['SugarPercent', 'TarePercent'];
const KPI_HISTORY_HEADERS_ = ['Date', 'BoundaryID', 'BoundaryType'].concat(Object.keys(KPI_COLUMNS_), ['UpdatedAt', 'UpdatedBy']);
const KPI_HISTORY_MAX_ROWS_ = 5000; // newest rows sent to the browser

function geoSpreadsheet_() {
  return SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
}

function ensureKpiHistorySheet_() {
  const ss = geoSpreadsheet_();
  let sheet = ss.getSheetByName(CONFIG.SHEETS.KPI_HISTORY);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.SHEETS.KPI_HISTORY);
    sheet.getRange(1, 1, 1, KPI_HISTORY_HEADERS_.length).setValues([KPI_HISTORY_HEADERS_]);
    sheet.setFrozenRows(1);
    sheet.getRange('A:A').setNumberFormat('@'); // keep yyyy-MM-dd as text
  }
  return sheet;
}

/** 0-based column of a KPI field, or -1. */
function kpiColumn_(headers, field) {
  const names = KPI_COLUMNS_[field] || [field];
  for (let i = 0; i < names.length; i++) {
    const at = headers.indexOf(names[i]);
    if (at !== -1) return at;
  }
  return -1;
}

/** Reads the KPI sheet once: headers, values and number formats. */
function readKpiSheet_() {
  const sheet = geoSpreadsheet_().getSheetByName(CONFIG.SHEETS.KPI);
  if (!sheet) throw new AppError_('NOT_FOUND', `Sheet "${CONFIG.SHEETS.KPI}" was not found.`);
  const range = sheet.getDataRange();
  const values = range.getValues();
  return { sheet: sheet, headers: values[0].map(h => String(h).trim()), values: values, formats: range.getNumberFormats() };
}

function isPercentFormat_(format) { return String(format || '').indexOf('%') !== -1; }

/** One sheet row -> the canonical field names the frontend reads. */
function toKpiDto_(headers, row, formats) {
  const get = name => { const at = headers.indexOf(name); return at === -1 ? '' : row[at]; };
  const dto = { BoundaryID: String(get('BoundaryID')).trim(), BoundaryType: String(get('BoundaryType')) };
  Object.keys(KPI_COLUMNS_).forEach(field => {
    const at = kpiColumn_(headers, field);
    let value = at === -1 ? '' : row[at];
    if (typeof value === 'number' && isPercentFormat_(formats[at])) value = Math.round(value * 1e6) / 1e4;
    dto[field] = value;
  });
  const updated = get('UpdatedAt') || get('LastUpdated');
  dto.UpdatedAt = updated instanceof Date ? updated.toISOString() : String(updated || '');
  dto.UpdatedBy = String(get('UpdatedBy') || '');
  return dto;
}

/** Newest saved shape per region. Rows switched off by hand are skipped. */
function latestGeometries_() {
  const latest = {};
  readSheetAsObjects_(CONFIG.SHEETS.GEOJSON).forEach(row => {
    if (!row.EntityID || !row.Geometry) return;
    const flag = row.IsActive !== undefined ? row.IsActive : row.Active;
    if (flag === false || String(flag).toUpperCase() === 'FALSE') return;
    const key = row.EntityType + '|' + row.EntityID;
    if (!latest[key] || Number(row.Version || 0) >= Number(latest[key].Version || 0)) latest[key] = row;
  });
  return Object.keys(latest).map(key => ({
    EntityType: latest[key].EntityType, EntityID: String(latest[key].EntityID), Geometry: latest[key].Geometry,
    Center: latest[key].Center || '', Area: latest[key].Area || '', Version: Number(latest[key].Version || 0)
  }));
}

function readKpiHistory_() {
  const sheet = geoSpreadsheet_().getSheetByName(CONFIG.SHEETS.KPI_HISTORY);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const count = Math.min(sheet.getLastRow() - 1, KPI_HISTORY_MAX_ROWS_);
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  return sheet.getRange(sheet.getLastRow() - count + 1, 1, count, headers.length).getValues().map(row => {
    const out = {};
    headers.forEach((h, i) => { out[h] = row[i]; });
    out.Date = kpiDay_(out.Date);
    return out;
  });
}

function kpiDay_(value) {
  return value instanceof Date ? Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd') : String(value || '').slice(0, 10);
}

/** Everything the Geo Intelligence module needs to open. */
function handleGetGeoBundle_() {
  const kpi = readKpiSheet_();
  return {
    governorates: readSheetAsObjects_(CONFIG.SHEETS.GOVERNORATES),
    administrations: readSheetAsObjects_(CONFIG.SHEETS.ADMINISTRATIONS),
    districts: readSheetAsObjects_(CONFIG.SHEETS.DISTRICTS),
    zones: readSheetAsObjects_(CONFIG.SHEETS.AGRICULTURAL_ZONES),
    geometries: latestGeometries_(),
    kpis: kpi.values.slice(1).map((row, i) => toKpiDto_(kpi.headers, row, kpi.formats[i + 1])).filter(dto => dto.BoundaryID),
    history: readKpiHistory_()
  };
}

/**
 * Checks one submitted entry. null clears a figure; a field that isn't sent
 * is left as it is.
 */
function validateKpiEntry_(entry) {
  if (!entry || typeof entry !== 'object') throw new AppError_('INVALID_ENTRY', 'Invalid data row.');
  validateIdParam_(entry.BoundaryID, 'BoundaryID');
  validateBoundaryType_(entry.BoundaryType);
  Object.keys(KPI_COLUMNS_).forEach(field => {
    if (!(field in entry) || entry[field] === null) return;
    const value = entry[field];
    if (typeof value !== 'number' || !isFinite(value)) throw new AppError_('INVALID_NUMBER', `${field} for ${entry.BoundaryID} is not a number.`);
    if (value < 0) throw new AppError_('INVALID_NUMBER', `${field} for ${entry.BoundaryID} can't be negative.`);
    if (KPI_PERCENT_FIELDS_.indexOf(field) !== -1 && value > 100) throw new AppError_('INVALID_NUMBER', `${field} for ${entry.BoundaryID} can't be more than 100.`);
  });
}

/**
 * Every region ID a figure may be saved for: the three region sheets, plus
 * any region that already has a KPI row (its figures are on screen, so they
 * must be editable). The ID column is "ID" or, in some sheets, "DistrictID"
 * and the like — the same names the frontend accepts.
 */
function knownRegionIds_() {
  const known = {};
  const add = value => { const id = String(value === undefined || value === null ? '' : value).trim(); if (id) known[id] = true; };
  [[CONFIG.SHEETS.GOVERNORATES, 'GovernorateID'], [CONFIG.SHEETS.ADMINISTRATIONS, 'AdministrationID'], [CONFIG.SHEETS.DISTRICTS, 'DistrictID']].forEach(pair => {
    readSheetAsObjects_(pair[0]).forEach(row => add([row.ID, row.id, row[pair[1]], row.BoundaryID, row.EntityID].filter(Boolean)[0]));
  });
  const kpi = readKpiSheet_();
  const at = kpi.headers.indexOf('BoundaryID');
  if (at !== -1) kpi.values.slice(1).forEach(row => add(row[at]));
  return known;
}

/**
 * Saves the "Enter data" screen.
 * @param {Object} context - body.entries: [{ BoundaryID, BoundaryType, <fields> }]
 * @returns {Object} { saved, kpis } — the stored rows
 */
function handleSaveKPIs_(context) {
  const entries = context.body.entries;
  if (!Array.isArray(entries) || !entries.length) throw new AppError_('MISSING_FIELDS', 'There is nothing to save.');
  if (entries.length > CONFIG.SYSTEM.MAX_BATCH_SIZE) throw new AppError_('TOO_MANY_ROWS', `At most ${CONFIG.SYSTEM.MAX_BATCH_SIZE} regions per save.`);

  // Every row is checked before the first one is written.
  entries.forEach(validateKpiEntry_);
  const known = knownRegionIds_();
  const unknown = entries.map(entry => String(entry.BoundaryID).trim()).filter(id => !known[id]);
  if (unknown.length) throw new AppError_('NOT_FOUND', `These regions are not in the Districts/Administrations/Governorates sheets or the KPI sheet: ${unknown.join(', ')}.`);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const kpi = readKpiSheet_();
    const headers = kpi.headers;
    ['BoundaryID', 'BoundaryType'].concat(Object.keys(KPI_COLUMNS_), ['UpdatedAt', 'UpdatedBy']).forEach(field => {
      if (kpiColumn_(headers, field) !== -1) return;
      headers.push(field);
      kpi.sheet.getRange(1, headers.length).setValue(field);
    });
    const idAt = headers.indexOf('BoundaryID');
    const now = new Date();
    const user = String(context.user.username || '');

    const saved = entries.map(entry => {
      const id = String(entry.BoundaryID).trim();
      let at = -1;
      for (let i = 1; i < kpi.values.length; i++) if (String(kpi.values[i][idAt]).trim() === id) { at = i; break; }
      const isNew = at === -1;
      if (isNew) {
        const blank = headers.map(() => '');
        blank[idAt] = id;
        blank[headers.indexOf('BoundaryType')] = entry.BoundaryType;
        if (headers.indexOf('ID') !== -1) blank[headers.indexOf('ID')] = generateId_('KPI');
        if (headers.indexOf('CreatedAt') !== -1) blank[headers.indexOf('CreatedAt')] = now;
        kpi.values.push(blank);
        kpi.formats.push(headers.map(() => ''));
        at = kpi.values.length - 1;
        kpi.sheet.getRange(at + 1, 1, 1, headers.length).setValues([blank]);
      }
      const row = kpi.values[at];
      const formats = kpi.formats[at];
      const before = isNew ? null : toKpiDto_(headers, row, formats);
      const put = (column, value) => { row[column] = value; kpi.sheet.getRange(at + 1, column + 1).setValue(value); };

      Object.keys(KPI_COLUMNS_).forEach(field => {
        if (!(field in entry)) return;
        const column = kpiColumn_(headers, field);
        const value = entry[field];
        put(column, value === null ? '' : isPercentFormat_(formats[column]) ? value / 100 : value);
      });
      put(headers.indexOf('UpdatedAt'), now);
      put(headers.indexOf('UpdatedBy'), user);

      const after = toKpiDto_(headers, row, formats);
      if (isNew) auditCreate_(user, CONFIG.ENTITY_TYPES.KPI, id, after);
      else auditUpdate_(user, CONFIG.ENTITY_TYPES.KPI, id, before, after);
      return after;
    });

    writeKpiHistory_(saved, now);
    return { saved: saved.length, kpis: saved };
  } finally {
    lock.releaseLock();
  }
}

/** One row per region per day; a second save the same day replaces it. */
function writeKpiHistory_(dtos, now) {
  const sheet = ensureKpiHistorySheet_();
  const today = kpiDay_(now);
  const existing = {};
  if (sheet.getLastRow() > 1) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach((row, i) => {
      if (kpiDay_(row[0]) === today) existing[String(row[1])] = i + 2;
    });
  }
  const fresh = [];
  dtos.forEach(dto => {
    const row = KPI_HISTORY_HEADERS_.map(h => (h === 'Date' ? today : dto[h]));
    if (existing[dto.BoundaryID]) sheet.getRange(existing[dto.BoundaryID], 1, 1, row.length).setValues([row]);
    else fresh.push(row);
  });
  if (fresh.length) sheet.getRange(sheet.getLastRow() + 1, 1, fresh.length, KPI_HISTORY_HEADERS_.length).setValues(fresh);
}
