window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Season Store: the live season behind the Daily report.

   units  departments, and inside them areas (traditional) or farmers
          (mechanical). Each season has its own list.
   daily  plan / actual / trucks per unit per day. The plan of a day is
          usually set two days ahead, so rows can exist for days to come.

   Campaign to date = the sum of the days up to the report date, for the plan
   as much as for the actual. The pre-season plan (unit.plan) is a separate,
   fixed figure. A department's own figure wins over the sum of its areas,
   per day and per figure (Fayoum has one plan for the whole department). */
MKNexus.SeasonStore = (function () {
  const CACHE_KEY = 'mknexus_season_v1';
  const OPENING = '0000-00-00';
  const FIELDS = ['plan', 'actual', 'trucks', 'sugar', 'tare']; // the last two are percentages: averaged by tons, never added up
  const RATE = 3; // the first of them
  const GOOD = 95;
  const NEAR = 90;

  let state = { season: '', seasons: [], units: [], daily: [] };
  let days = new Map(); // date -> Map(unitId -> one value per field)

  function index() {
    days = new Map();
    state.daily.forEach(([date, unit, ...values]) => {
      if (!days.has(date)) days.set(date, new Map());
      days.get(date).set(unit, FIELDS.map((_, f) => values[f] ?? null));
    });
  }
  function keep() { try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch { /* too big or blocked: it just loads from the server next time */ } }
  function adopt(data) {
    state = { season: data.season || '', seasons: data.seasons || [], units: (data.units || []).slice().sort((a, b) => a.order - b.order), daily: data.daily || [], quality: Boolean(data.quality) };
    index();
  }
  function showCached() { try { const data = JSON.parse(localStorage.getItem(CACHE_KEY)); if (data) adopt(data); } catch { /* unreadable cache = no cache */ } }

  async function load(season) {
    adopt(await MKNexus.ApiClient.getSeason(season ? { season } : {}));
    keep();
  }
  async function saveUnits(season, units) {
    await MKNexus.ApiClient.saveSeasonUnits({ season, units });
    const same = season === state.season;
    adopt({ season, seasons: state.seasons.includes(season) ? state.seasons : [...state.seasons, season], units: units.map((unit, i) => ({ ...unit, order: i + 1 })), daily: same ? state.daily : [], quality: state.quality });
    keep();
  }
  async function saveDaily(entries) {
    // A server without these two would drop them without a word.
    if (!state.quality && entries.some((entry) => 'sugar' in entry || 'tare' in entry)) throw new Error('sugar and tare need the new season.gs on the server. Update it, then refresh this page.');
    const result = await MKNexus.ApiClient.saveSeasonDaily({ season: state.season, entries });
    entries.forEach((entry) => {
      let row = state.daily.find((item) => item[0] === entry.date && item[1] === entry.unit);
      if (!row) { row = [entry.date, entry.unit, ...FIELDS.map(() => null)]; state.daily.push(row); }
      FIELDS.forEach((field, i) => { if (field in entry) row[i + 2] = entry[field]; });
    });
    index();
    keep();
    return result;
  }

  const departments = () => state.units.filter((unit) => !unit.parent);
  const children = (id) => state.units.filter((unit) => unit.parent === id);
  const raw = (date, id) => days.get(date)?.get(id) || FIELDS.map(() => null);
  const hasData = (id) => state.daily.some((row) => row[1] === id && row.slice(2).some((value) => value != null));
  const name = (unit) => unit.ar || unit.en;

  const add = (a, b) => (b == null ? a : (a || 0) + b);
  // Several rows as one: tons and trucks add up; sugar and tare are averages
  // weighted by the tons received, so a small delivery counts for little.
  function combine(list) {
    return FIELDS.map((_, f) => {
      if (f < RATE) return list.reduce((sum, row) => add(sum, row[f]), null);
      const known = list.filter((row) => row[f] != null && row[1] > 0);
      return known.length ? known.reduce((sum, row) => sum + row[f] * row[1], 0) / known.reduce((sum, row) => sum + row[1], 0) : null;
    });
  }
  // One day, areas added up into their departments.
  function dayFigures(date) {
    const out = {};
    departments().forEach((dep) => {
      const own = raw(date, dep.id);
      const kids = children(dep.id);
      kids.forEach((kid) => { out[kid.id] = raw(date, kid.id); });
      const sum = combine(kids.map((kid) => out[kid.id]));
      out[dep.id] = own.map((value, f) => value ?? sum[f]);
    });
    return out;
  }
  function toDate(date) {
    const out = {};
    const list = [...days.keys()].filter((day) => day <= date).map(dayFigures);
    state.units.forEach((unit) => { out[unit.id] = combine(list.map((one) => one[unit.id]).filter(Boolean)); });
    return out;
  }
  function seasonPlan(dep) {
    if (dep.plan != null) return dep.plan;
    return children(dep.id).reduce((sum, kid) => add(sum, kid.plan), null);
  }
  // sector: 'trad' | 'mech' | 'all'. Departments kept out of the total are skipped.
  function total(figures, sector = 'all', only) {
    return combine(departments().filter((dep) => dep.inTotal && (sector === 'all' || dep.sector === sector) && (!only || only(dep))).map((dep) => figures[dep.id]));
  }
  function totalSeasonPlan(sector = 'all', only) {
    return departments().filter((dep) => dep.inTotal && (sector === 'all' || dep.sector === sector) && (!only || only(dep))).reduce((sum, dep) => add(sum, seasonPlan(dep)), null);
  }

  const realDays = () => [...days.keys()].filter((day) => day !== OPENING).sort();
  const daysWithActual = () => realDays().filter((day) => [...days.get(day).values()].some((values) => values[1] != null));
  const lastDay = () => daysWithActual().pop() || null;

  const percent = (actual, plan) => (plan ? ((actual || 0) / plan) * 100 : null);
  // Judged on the rounded figure, so a "95%" on screen is never the colour of 94.
  const level = (pct) => (pct == null ? 'none' : Math.round(pct) >= GOOD ? 'good' : Math.round(pct) >= NEAR ? 'near' : 'bad');

  const pad = (n) => String(n).padStart(2, '0');
  function shift(date, by) {
    const d = new Date(`${date}T12:00:00`);
    d.setDate(d.getDate() + by);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const label = (date, year) => (date === OPENING ? 'Opening balance' : new Date(`${date}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) }));
  const newId = () => `U${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;

  return {
    OPENING, FIELDS, RATE, combine, get season() { return state.season; }, get seasons() { return state.seasons; }, get units() { return state.units; },
    showCached, load, saveUnits, saveDaily, departments, children, raw, hasData, name, dayFigures, toDate, seasonPlan, total, totalSeasonPlan,
    daysWithActual, realDays, lastDay, percent, level, shift, today, label, newId,
  };
})();
