window.MKNexus = window.MKNexus || {};

/* KPI repository.

   ENTERED values (what someone typed: tons, plan, trucks, sugar, tare, area)
   are kept per boundary ID. Everything on screen is COMPUTED from them:

   - Achievement, average load and yield are always worked out from the
     entered numbers, so they can never disagree with them.
   - A region with no entered value of its own shows the total of the regions
     under it (sugar and tare as an average weighted by tons). Entering a
     value on the region itself overrides that total.
   - A number nobody entered stays null and is drawn as "—". It used to be
     drawn as 0.00, which reads as a real measurement. */
MKNexus.KPI = (function () {
  const STORAGE_KEY = 'mknexus_kpi_v2';
  const ROOT = '__company__';

  // What the Data Center lets people type. `aliases` are the column names the
  // KPI sheet has been seen to use.
  const FIELD_DEFS = [
    { key: 'area', wire: 'Area', label: 'Area', unit: 'Feddan', decimals: 0, sum: true, aliases: ['Area', 'area', 'AreaFeddan', 'Area_Feddan', 'AreaInFeddan', 'Feddan', 'CultivatedArea'] },
    { key: 'originalPlan', wire: 'OriginalPlan', label: 'Original Plan', unit: 'Ton', decimals: 0, sum: true, aliases: ['OriginalPlan', 'originalPlan', 'Original Plan'] },
    { key: 'beetTons', wire: 'BeetTons', label: 'Beet Tons', unit: 'Ton', decimals: 0, sum: true, aliases: ['BeetTons', 'beetTons', 'BeetTon', 'Beet_Tons', 'Beet Tons'] },
    { key: 'truckCount', wire: 'TruckCount', label: 'Truck Count', unit: 'Trucks', decimals: 0, sum: true, aliases: ['TruckCount', 'truckCount', 'Truck Count'] },
    { key: 'sugarPercent', wire: 'SugarPercent', label: 'Sugar %', unit: '%', decimals: 2, max: 100, aliases: ['SugarPercent', 'sugarPercent', 'SugarPct', 'SugarPercentage', 'Sugar', 'Sugar %'] },
    { key: 'tarePercent', wire: 'TarePercent', label: 'Tare %', unit: '%', decimals: 2, max: 100, aliases: ['TarePercent', 'tarePercent', 'TarePct', 'TarePercentage', 'Tare', 'Tare %'] },
  ];
  const ACHIEVEMENT_ALIASES = ['Achievement', 'achievement', 'AchievementPercent', 'AchievementPercentage', 'achievementPct', 'Achievement %'];
  const SHIPPING_ALIASES = ['ShippingAverage', 'shippingAverage', 'Shipping Average'];

  // What the map, ranking and trend can be coloured/sorted by.
  const METRICS = [
    { key: 'achievement', label: 'Achievement', unit: '%', decimals: 1, icon: 'fa-solid fa-bullseye' },
    { key: 'beetTons', label: 'Beet tons', unit: 't', decimals: 0, icon: 'fa-solid fa-leaf' },
    { key: 'sugarPercent', label: 'Sugar', unit: '%', decimals: 2, icon: 'fa-solid fa-cubes-stacked' },
    { key: 'tarePercent', label: 'Tare', unit: '%', decimals: 2, icon: 'fa-solid fa-weight-hanging', lowerIsBetter: true },
    { key: 'area', label: 'Area', unit: 'fed', decimals: 0, icon: 'fa-solid fa-draw-polygon' },
    { key: 'yieldPerFeddan', label: 'Yield', unit: 't/fed', decimals: 1, icon: 'fa-solid fa-seedling' },
  ];

  let raw = load();
  let history = []; // [{ date: 'YYYY-MM-DD', id, values }]
  let computed = null; // memo, dropped on every change
  let historyMemo = new Map();

  function load() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { return {}; }
  }
  function invalidate() {
    computed = null;
    historyMemo = new Map();
  }
  function changed() {
    invalidate();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(raw)); } catch (error) { console.warn('[MK Nexus] KPI cache not saved', error); }
  }

  function firstValue(row, keys) {
    return keys.map((key) => row?.[key]).find((value) => value !== undefined && value !== null && value !== '');
  }

  // "1,234.5", "85%", "١٢٫٥" and "17,5" all mean a number to whoever typed them.
  function parseNumber(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    let text = String(value)
      .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660)
      .replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x06f0)
      .replace(/٫/g, '.').replace(/[٬%\s]/g, '');
    if (/^-?\d+,\d{1,2}$/.test(text)) text = text.replace(',', '.');
    else text = text.replace(/,/g, '');
    if (!text) return null;
    const number = Number(text);
    return Number.isFinite(number) ? number : NaN;
  }
  function cleanNumber(value) {
    const number = parseNumber(value);
    return Number.isNaN(number) ? null : number;
  }

  function normalize(row) {
    const out = {};
    FIELD_DEFS.forEach((field) => { out[field.key] = cleanNumber(firstValue(row, field.aliases)); });
    out.enteredAchievement = cleanNumber(firstValue(row, ACHIEVEMENT_ALIASES));
    out.enteredShippingAverage = cleanNumber(firstValue(row, SHIPPING_ALIASES));
    // Percent-formatted sheet cells arrive as 0.1725 instead of 17.25. Beet
    // sugar is never below 1%, so that is a safe tell for the whole row.
    if (out.sugarPercent != null && out.sugarPercent > 0 && out.sugarPercent < 1) {
      ['sugarPercent', 'tarePercent', 'enteredAchievement'].forEach((key) => { if (out[key] != null) out[key] = Math.round(out[key] * 1e6) / 1e4; });
    }
    out.updatedAt = firstValue(row, ['UpdatedAt', 'updatedAt', 'lastUpdated', 'LastUpdated']) || null;
    out.updatedBy = firstValue(row, ['UpdatedBy', 'updatedBy']) || null;
    return out;
  }

  function idOf(row) { return firstValue(row, ['BoundaryID', 'boundaryId', 'BoundaryId']); }

  // Replaces everything with the server's rows. First row per boundary wins.
  function ingest(rows, historyRows) {
    const next = {};
    rows.forEach((row) => { const id = idOf(row); if (id && !next[id]) next[id] = normalize(row); });
    raw = next;
    if (historyRows) {
      history = historyRows.map((row) => ({ date: String(row.Date || '').slice(0, 10), id: String(idOf(row) || ''), values: normalize(row) }))
        .filter((entry) => entry.id && /^\d{4}-\d{2}-\d{2}$/.test(entry.date));
    }
    changed();
  }

  function merge(rows) {
    rows.forEach((row) => { const id = idOf(row); if (id) raw[id] = normalize(row); });
    changed();
  }

  // For a server without getGeoBundle: one request for every row; only if it
  // insists on an ID does this go one boundary at a time.
  async function loadAllFromServer() {
    let rows = null;
    try {
      const data = await MKNexus.ApiClient.getKPIs({});
      rows = Array.isArray(data) ? data : data?.items || data?.rows || data?.kpis || data?.data || null;
    } catch (error) {
      if (error.code !== 'BACKEND_ERROR') throw error;
    }
    if (Array.isArray(rows) && rows.some(idOf)) { ingest(rows); return; }
    const ids = MKNexus.Boundaries.getAll().map((boundary) => boundary.id);
    let cursor = 0;
    const worker = async () => {
      while (cursor < ids.length) {
        const id = ids[cursor++];
        try {
          const data = await MKNexus.ApiClient.getKPIs({ BoundaryID: id });
          const list = Array.isArray(data) ? data : [data?.kpi || data?.data || data];
          const row = list.find((item) => String(idOf(item)) === String(id));
          if (row) raw[id] = normalize(row); else delete raw[id];
        } catch { /* keep the cached value for this one */ }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    changed();
  }

  /* ---- Computation ------------------------------------------------------ */
  const ratio = (a, b) => (a != null && b ? a / b : null);

  // rawById -> { id: effective KPI }, plus ROOT for the whole company.
  function compute(rawById) {
    const all = MKNexus.Boundaries.getAll().filter((boundary) => boundary.type !== 'agricultural-zone');
    const known = new Set(all.map((boundary) => boundary.id));
    const children = new Map();
    all.forEach((boundary) => {
      const parent = boundary.parentId && known.has(boundary.parentId) ? boundary.parentId : ROOT;
      if (parent === ROOT && boundary.type !== 'governorate-group') return; // orphan: shown on its own, never in a total
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(boundary.id);
    });
    const result = {};

    function visit(id, trail) {
      if (result[id]) return result[id];
      const kids = trail.has(id) ? [] : (children.get(id) || []).map((kid) => visit(kid, new Set([...trail, id])));
      const own = rawById[id] || {};
      const kpi = { id, source: {}, updatedAt: own.updatedAt || null, updatedBy: own.updatedBy || null };

      FIELD_DEFS.filter((field) => field.sum).forEach(({ key }) => {
        const values = kids.map((kid) => kid[key]).filter((value) => value != null);
        const total = values.length ? values.reduce((a, b) => a + b, 0) : null;
        kpi[key] = own[key] ?? total;
        kpi.source[key] = own[key] != null ? 'entered' : total != null ? 'total' : null;
      });
      ['sugarPercent', 'tarePercent'].forEach((key) => {
        const withValue = kids.filter((kid) => kid[key] != null);
        const weighted = withValue.filter((kid) => kid.beetTons > 0);
        const weight = weighted.reduce((sum, kid) => sum + kid.beetTons, 0);
        const average = weight
          ? weighted.reduce((sum, kid) => sum + kid[key] * kid.beetTons, 0) / weight
          : withValue.length ? withValue.reduce((sum, kid) => sum + kid[key], 0) / withValue.length : null;
        kpi[key] = own[key] ?? average;
        kpi.source[key] = own[key] != null ? 'entered' : average != null ? 'total' : null;
      });

      // A ratio only counts the regions that have both of its numbers, so one
      // missing plan doesn't inflate its parent's achievement.
      const pair = (top, bottom) => {
        if (own[top] != null || own[bottom] != null || !kids.length) return [kpi[top], kpi[bottom]];
        const both = kids.map((kid) => kid.pairs[`${top}/${bottom}`]).filter(([a, b]) => a != null && b);
        return both.length ? both.reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]) : [null, null];
      };
      kpi.pairs = {
        'beetTons/originalPlan': pair('beetTons', 'originalPlan'),
        'beetTons/truckCount': pair('beetTons', 'truckCount'),
        'beetTons/area': pair('beetTons', 'area'),
      };
      const achieved = ratio(...kpi.pairs['beetTons/originalPlan']);
      kpi.achievement = achieved != null ? achieved * 100 : own.enteredAchievement ?? null;
      kpi.shippingAverage = ratio(...kpi.pairs['beetTons/truckCount']) ?? own.enteredShippingAverage ?? null;
      kpi.yieldPerFeddan = ratio(...kpi.pairs['beetTons/area']);
      kpi.cleanTons = kpi.beetTons != null && kpi.tarePercent != null ? kpi.beetTons * (1 - kpi.tarePercent / 100) : null;
      kpi.estimatedSugarTons = kpi.cleanTons != null && kpi.sugarPercent != null ? kpi.cleanTons * (kpi.sugarPercent / 100) : null;

      const hasTons = kpi.beetTons != null;
      kpi.leaves = kids.length ? kids.reduce((sum, kid) => sum + kid.leaves, 0) : 1;
      kpi.leavesWithData = kids.length ? kids.reduce((sum, kid) => sum + kid.leavesWithData, 0) : Number(hasTons);
      if (!kpi.updatedAt) kpi.updatedAt = kids.map((kid) => kid.updatedAt).filter(Boolean).sort((a, b) => new Date(a) - new Date(b)).pop() || null;
      kpi.hasData = [...FIELD_DEFS.map((field) => field.key), 'achievement'].some((key) => kpi[key] != null);
      result[id] = kpi;
      return kpi;
    }

    all.forEach((boundary) => visit(boundary.id, new Set()));
    visit(ROOT, new Set());
    return result;
  }

  function getAllComputed() { return (computed = computed || compute(raw)); }
  function getForBoundary(boundaryId) {
    const kpi = getAllComputed()[boundaryId || ROOT];
    return kpi?.hasData ? kpi : null;
  }
  function getForBoundaryAsync(boundaryId) { return Promise.resolve(getForBoundary(boundaryId)); }

  // One point per day that has a snapshot; a region keeps its last known
  // values on the days in between.
  function historyFor(boundaryId) {
    const id = boundaryId || ROOT;
    if (historyMemo.has(id)) return historyMemo.get(id);
    if (!historyMemo.has('*')) {
      const days = [...new Set(history.map((entry) => entry.date))].sort();
      const running = {};
      historyMemo.set('*', days.map((date) => {
        history.filter((entry) => entry.date === date).forEach((entry) => { running[entry.id] = entry.values; });
        return { date, all: compute({ ...running }) };
      }));
    }
    const points = historyMemo.get('*').map(({ date, all }) => ({ date, kpi: all[id] })).filter((point) => point.kpi?.hasData);
    historyMemo.set(id, points);
    return points;
  }

  function format(value, decimals = 0) {
    if (value === undefined || value === null || !Number.isFinite(Number(value))) return '—';
    return Number(value).toLocaleString('en-US', { maximumFractionDigits: decimals, minimumFractionDigits: decimals });
  }
  function metric(key) { return METRICS.find((entry) => entry.key === key) || METRICS[0]; }

  return {
    ROOT, FIELD_DEFS, METRICS, metric, format, parseNumber, compute,
    ingest, merge, invalidate, loadAllFromServer, getForBoundary, getForBoundaryAsync, historyFor,
    getRaw: () => raw,
  };
})();
