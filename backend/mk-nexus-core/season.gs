/**
 * ============================================================
 * MK NEXUS BACKEND — LIVE SEASON (Daily report)
 * NEW FILE. Behind the "Daily report" side of Geo Intelligence:
 *
 *   getSeason        Admin — one season: its departments/areas/farmers and
 *                    every daily figure. ?season= picks an older one.
 *   saveSeasonUnits  Admin (POST) — the "Departments" screen.
 *   saveSeasonDaily  Admin (POST) — the "Enter day" screen.
 *
 * Kept apart from Governorates/Administrations/Districts/KPI on purpose: a
 * season has its own departments, and the season-results map must not move.
 *
 * Sheets (both auto-created):
 *   Season_Units  Season | ID | ParentID | Sector | NameArabic | NameEnglish |
 *                 SubtotalGroup | SeasonPlan | ShapeID | Lat | Lng | InTotal |
 *                 SortOrder | Closed | UpdatedAt | UpdatedBy
 *                 No ParentID = a department; otherwise an area (traditional)
 *                 or a farmer (mechanical) inside it.
 *   Season_Daily  Season | Date | UnitID | Plan | Actual | Trucks |
 *                 UpdatedAt | UpdatedBy | Sugar | Tare
 *                 Sugar and Tare are percentages (17.5 = 17.5%). They stand
 *                 last so that sheets made before them keep their columns;
 *                 their titles are added on the next save.
 *                 One row per unit per day. The plan can be there before the
 *                 day comes. Campaign to date is always the sum of the days,
 *                 never stored. Date 0000-00-00 is the opening balance.
 * ============================================================
 */

const SEASON_UNIT_HEADERS_ = ['Season', 'ID', 'ParentID', 'Sector', 'NameArabic', 'NameEnglish', 'SubtotalGroup', 'SeasonPlan', 'ShapeID', 'Lat', 'Lng', 'InTotal', 'SortOrder', 'Closed', 'UpdatedAt', 'UpdatedBy'];
const SEASON_DAILY_HEADERS_ = ['Season', 'Date', 'UnitID', 'Plan', 'Actual', 'Trucks', 'UpdatedAt', 'UpdatedBy', 'Sugar', 'Tare'];
const SEASON_DAILY_FIELDS_ = { plan: 3, actual: 4, trucks: 5, sugar: 8, tare: 9 }; // field -> place in the row
const SEASON_OPENING_ = '0000-00-00';
const SEASON_MAX_UNITS_ = 1000;
const SEASON_MAX_ENTRIES_ = 3000;

function seasonSheet_(name, headers, textColumns) {
  const ss = geoSpreadsheet_(); // geo-data.gs
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    textColumns.forEach(column => sheet.getRange(column + ':' + column).setNumberFormat('@')); // keep dates and codes as typed
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}
function seasonUnitsSheet_() { return seasonSheet_(CONFIG.SHEETS.SEASON_UNITS, SEASON_UNIT_HEADERS_, ['A', 'B', 'C', 'I']); }
function seasonDailySheet_() {
  const sheet = seasonSheet_(CONFIG.SHEETS.SEASON_DAILY, SEASON_DAILY_HEADERS_, ['A', 'B', 'C']);
  const width = SEASON_DAILY_HEADERS_.length;
  if (sheet.getLastColumn() < width) { // made before Sugar and Tare
    if (sheet.getMaxColumns() < width) sheet.insertColumnsAfter(sheet.getMaxColumns(), width - sheet.getMaxColumns());
    sheet.getRange(1, 1, 1, width).setValues([SEASON_DAILY_HEADERS_]);
  }
  return sheet;
}

function seasonRows_(sheet, width) {
  return sheet.getLastRow() < 2 ? [] : sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues();
}
function isTrue_(value) { return value === true || String(value).toUpperCase() === 'TRUE'; }

function validateSeasonName_(value) {
  const season = String(value === undefined || value === null ? '' : value).trim();
  if (!/^[0-9A-Za-z\u0600-\u06FF][0-9A-Za-z\u0600-\u06FF \/_-]{0,29}$/.test(season)) throw new AppError_('INVALID_SEASON', 'The season needs a name of up to 30 letters or digits.');
  return season;
}

/** Plain text for a cell: never long, never read by Sheets as a formula. */
function seasonText_(value, max) {
  return String(value === undefined || value === null ? '' : value).trim().replace(/^[=+@\-]+/, '').trim().slice(0, max);
}

function seasonNumber_(value, label, min, max) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'number' || !isFinite(value)) throw new AppError_('INVALID_NUMBER', label + ' is not a number.');
  if (value < min || value > max) throw new AppError_('INVALID_NUMBER', label + ' is out of range.');
  return value;
}

function handleGetSeason_(context) {
  const ss = geoSpreadsheet_();
  const unitsSheet = ss.getSheetByName(CONFIG.SHEETS.SEASON_UNITS);
  const dailySheet = ss.getSheetByName(CONFIG.SHEETS.SEASON_DAILY);
  const unitRows = unitsSheet ? seasonRows_(unitsSheet, SEASON_UNIT_HEADERS_.length) : [];
  const seasons = [];
  unitRows.forEach(row => { const s = String(row[0]); if (s && seasons.indexOf(s) === -1) seasons.push(s); });
  const asked = String((context.params && context.params.season) || '');
  // Seasons are listed in the order they were created; the last is the live one.
  const season = seasons.indexOf(asked) !== -1 ? asked : (seasons[seasons.length - 1] || '');
  const blank = value => (value === '' || value === undefined ? null : value);
  return {
    season: season,
    seasons: seasons,
    units: unitRows.filter(row => String(row[0]) === season && row[1]).map(row => ({
      id: String(row[1]), parent: String(row[2] || '') || null, sector: String(row[3]), ar: String(row[4]), en: String(row[5]), group: String(row[6]),
      plan: blank(row[7]), shape: String(row[8] || '') || null, lat: blank(row[9]), lng: blank(row[10]), inTotal: isTrue_(row[11]), order: Number(row[12] || 0), closed: isTrue_(row[13])
    })),
    quality: true, // this server keeps sugar and tare
    // Arrays, not objects: a season is thousands of these.
    daily: (dailySheet ? seasonRows_(dailySheet, Math.min(SEASON_DAILY_HEADERS_.length, dailySheet.getLastColumn())) : []).filter(row => String(row[0]) === season && row[2])
      .map(row => [kpiDay_(row[1]), String(row[2]), blank(row[3]), blank(row[4]), blank(row[5]), blank(row[8]), blank(row[9])])
  };
}

/** body: { season, units: [...], removed: [ids] }. Replaces the season's list. */
function handleSaveSeasonUnits_(context) {
  const season = validateSeasonName_(context.body.season);
  const units = context.body.units;
  if (!Array.isArray(units) || !units.length) throw new AppError_('MISSING_FIELDS', 'Add at least one department.');
  if (units.length > SEASON_MAX_UNITS_) throw new AppError_('TOO_MANY_ROWS', 'At most ' + SEASON_MAX_UNITS_ + ' departments, areas and farmers.');

  const byId = {};
  units.forEach(unit => {
    const id = String(unit.id || '');
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(id) || byId[id]) throw new AppError_('INVALID_ID', 'A row has a missing or repeated code.');
    byId[id] = unit;
  });
  const now = new Date();
  const user = String(context.user.username || '');
  const rows = units.map((unit, i) => {
    const ar = seasonText_(unit.ar, 120);
    const en = seasonText_(unit.en, 120);
    const name = ar || en;
    if (!name) throw new AppError_('MISSING_FIELDS', 'Row ' + (i + 1) + ' has no name.');
    const parent = unit.parent ? byId[String(unit.parent)] : null;
    if (unit.parent && (!parent || parent.parent)) throw new AppError_('INVALID_PARENT', '"' + name + '" is not inside a department.');
    const sector = parent ? parent.sector : unit.sector;
    if (['trad', 'mech'].indexOf(sector) === -1) throw new AppError_('INVALID_SECTOR', '"' + name + '" must be Traditional or Mechanical.');
    return [season, String(unit.id), unit.parent ? String(unit.parent) : '', sector, ar, en, seasonText_(unit.group, 60),
      seasonNumber_(unit.plan, 'The season plan of ' + name, 0, 1e9), seasonText_(unit.shape, 40),
      seasonNumber_(unit.lat, 'The map point of ' + name, -90, 90), seasonNumber_(unit.lng, 'The map point of ' + name, -180, 180),
      unit.inTotal !== false, i + 1, unit.closed === true, now, user];
  });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    // Tons already received must never disappear with a deleted row.
    const used = {};
    const places = Object.keys(SEASON_DAILY_FIELDS_).map(field => SEASON_DAILY_FIELDS_[field]);
    seasonRows_(seasonDailySheet_(), SEASON_DAILY_HEADERS_.length).forEach(row => { if (String(row[0]) === season && places.some(at => row[at] !== '')) used[String(row[2])] = true; });
    const sheet = seasonUnitsSheet_();
    const all = seasonRows_(sheet, SEASON_UNIT_HEADERS_.length);
    const old = all.filter(row => String(row[0]) === season);
    old.forEach(row => { if (!byId[String(row[1])] && used[String(row[1])]) throw new AppError_('UNIT_IN_USE', '"' + (row[4] || row[5]) + '" already has daily figures. Close it instead of deleting it.'); });

    // Older seasons keep their place, so the live one stays last.
    const next = [];
    let placed = false;
    all.forEach(row => {
      if (String(row[0]) !== season) next.push(row);
      else if (!placed) { placed = true; rows.forEach(r => next.push(r)); }
    });
    if (!placed) rows.forEach(r => next.push(r));
    const blank = SEASON_UNIT_HEADERS_.map(() => '');
    const size = next.length;
    while (next.length < all.length) next.push(blank); // clears rows left over from a longer list
    sheet.getRange(2, 1, next.length, SEASON_UNIT_HEADERS_.length).setValues(next);
    auditUpdate_(user, 'SeasonUnits', season, { rows: old.length }, { rows: rows.length, total: size });
    return { season: season, saved: rows.length };
  } finally {
    lock.releaseLock();
  }
}

/**
 * body: { season, entries: [{ date, unit, plan, actual, trucks, sugar, tare }] }.
 * null clears a figure; a figure that isn't sent is left as it is.
 */
function handleSaveSeasonDaily_(context) {
  const season = validateSeasonName_(context.body.season);
  const entries = context.body.entries;
  if (!Array.isArray(entries) || !entries.length) throw new AppError_('MISSING_FIELDS', 'There is nothing to save.');
  if (entries.length > SEASON_MAX_ENTRIES_) throw new AppError_('TOO_MANY_ROWS', 'At most ' + SEASON_MAX_ENTRIES_ + ' rows per save.');

  const names = {};
  seasonRows_(seasonUnitsSheet_(), SEASON_UNIT_HEADERS_.length).forEach(row => { if (String(row[0]) === season) names[String(row[1])] = row[4] || row[5]; });
  const fields = Object.keys(SEASON_DAILY_FIELDS_);
  entries.forEach(entry => {
    if (!entry || !names[String(entry.unit)]) throw new AppError_('NOT_FOUND', 'A row belongs to a department that is not in this season. Save the departments first.');
    if (entry.date !== SEASON_OPENING_ && (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date) || isNaN(new Date(entry.date + 'T00:00:00Z').getTime()))) throw new AppError_('INVALID_DATE', 'Invalid date.');
    fields.forEach(field => { if (field in entry) seasonNumber_(entry[field], field + ' of ' + names[entry.unit], 0, field === 'sugar' || field === 'tare' ? 100 : 1e8); });
  });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = seasonDailySheet_();
    const width = SEASON_DAILY_HEADERS_.length;
    const rows = seasonRows_(sheet, width);
    const existing = rows.length;
    const at = {};
    rows.forEach((row, i) => { at[row[0] + '|' + kpiDay_(row[1]) + '|' + row[2]] = i; });
    const now = new Date();
    const user = String(context.user.username || '');
    let first = Infinity;
    let last = -1;
    const before = [];
    entries.forEach(entry => {
      const key = season + '|' + entry.date + '|' + entry.unit;
      if (at[key] === undefined) { at[key] = rows.length; rows.push([season, entry.date, String(entry.unit), '', '', '', now, user, '', '']); }
      const i = at[key];
      const row = rows[i];
      before.push([entry.date, entry.unit, row[3], row[4], row[5], row[8], row[9]]);
      row[1] = entry.date;
      fields.forEach(field => { if (field in entry) row[SEASON_DAILY_FIELDS_[field]] = entry[field] === null ? '' : entry[field]; });
      row[6] = now;
      row[7] = user;
      if (i < existing) { first = Math.min(first, i); last = Math.max(last, i); }
    });
    if (last >= 0) sheet.getRange(first + 2, 1, last - first + 1, width).setValues(rows.slice(first, last + 1));
    if (rows.length > existing) sheet.getRange(existing + 2, 1, rows.length - existing, width).setValues(rows.slice(existing));
    // The audit cell has a size limit; a long paste is logged by its size.
    const log = list => (list.length <= 80 ? list : { rows: list.length });
    auditUpdate_(user, 'SeasonDaily', season, log(before), log(entries));
    return { saved: entries.length };
  } finally {
    lock.releaseLock();
  }
}
