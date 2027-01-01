window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Geo module: registers 'geo' with the Router. The container
   node is built once and kept alive — the router clears the shell's content
   on every navigate, so it is detached/reattached rather than recreated and
   the MapLibre instance bound to it survives.

   Everything on screen is drawn from memory (MKNexus.Boundaries +
   MKNexus.KPI); the server is only talked to in the background by
   syncNow(). Selection arrives through MKNexus.GeoState events:
     select/clear -> the KPI deck (straight away, not after the flight)
     drill        -> colours, labels, ranking, insights */
MKNexus.GeoModule = (function () {
  const esc = MKNexus.Utils.escapeHtml;
  const KPI = MKNexus.KPI;
  const METRIC_KEY = 'mknexus_geo_metric';
  const RESYNC_AFTER_MS = 5 * 60 * 1000;

  let initialized = false;
  let ready = false; // map layers exist
  let root = null;
  let keysBound = false;
  let metricKey = localStorage.getItem(METRIC_KEY) || 'achievement';
  let lastSyncAt = 0;
  let syncing = false;
  let reliefOn = false;

  const $ = (selector) => root.querySelector(selector);
  const getMap = () => MKNexus.MapEngine.getMap();
  const selected = () => MKNexus.Boundaries.getById(MKNexus.GeoState.getSelectedId());

  function build() {
    if (root) return root;
    root = document.createElement('div');
    root.className = 'geo-module';
    const action = (id, icon, label, title, extra = '') => `<button class="geo-command-btn ${extra}" id="${id}" type="button" title="${title}"><i class="fa-solid ${icon}"></i><span>${label}</span></button>`;
    root.innerHTML = `
      <div id="mkMapContainer" class="geo-module__map"></div>
      <div class="geo-module__vignette" aria-hidden="true"></div>

      <section class="geo-command-deck" aria-label="Region figures">
        <div class="geo-modes-slot"></div>
        <h1 class="geo-command-deck__title" id="geoSelectionName" dir="auto">Canal Sugar</h1>
        <p class="geo-command-deck__subtitle" id="geoSelectionMeta"></p>
        <div class="geo-kpi-grid" id="geoKpiGrid"></div>
        <div class="geo-trend" id="geoTrend" hidden></div>
        <div class="geo-command-deck__extras">
          <div class="geo-legend" aria-label="Boundary legend">
            <span class="geo-legend__title">Map Legend</span>
            <div class="geo-legend__item"><span class="geo-legend__swatch geo-legend__swatch--governorate"></span>Governorate</div>
            <div class="geo-legend__item"><span class="geo-legend__swatch geo-legend__swatch--administration"></span>Administration</div>
            <div class="geo-legend__item"><span class="geo-legend__swatch geo-legend__swatch--district"></span>District</div>
            <div class="geo-legend__opacity">
              <label for="geoLineOpacity"><i class="fa-solid fa-slash"></i> Line visibility</label>
              <input type="range" id="geoLineOpacity" min="0" max="100" value="100" step="1" aria-label="Boundary line opacity">
            </div>
          </div>
          <div class="geo-minimap" aria-label="Overview map">
            <div class="geo-minimap__frame" id="geoMinimap"></div>
            <span class="geo-minimap__name" id="geoMinimapName" dir="auto">Canal Sugar</span>
          </div>
        </div>
      </section>

      <div class="geo-metricbar" role="group" aria-label="Colour the map by">
        <div class="geo-metricbar__tabs">${KPI.METRICS.map((metric) => `<button type="button" data-metric="${metric.key}"><i class="${metric.icon}"></i>${metric.label}</button>`).join('')}</div>
        <div class="geo-metricbar__scale" id="geoScale"></div>
      </div>

      <aside class="geo-side" aria-label="Ranking and insights">
        <div class="geo-search">
          <i class="fa-solid fa-magnifying-glass"></i>
          <input type="search" id="geoSearch" placeholder="Find a region…" aria-label="Find a region" autocomplete="off" dir="auto">
          <ul class="geo-search__results" id="geoSearchResults" hidden></ul>
        </div>
        <div class="geo-side__head"><h2 id="geoRankTitle">Ranking</h2><span id="geoRankMeta"></span></div>
        <ol class="geo-rank" id="geoRank"></ol>
        <div class="geo-insights" id="geoInsights"></div>
      </aside>

      <div class="geo-story" id="geoStory" hidden aria-live="polite"></div>

      <div class="geo-map-status"><span id="geoMapStatus">STARTING</span><span class="geo-map-status__sep">/</span><span id="geoCoordReadout"></span><span class="geo-map-status__sep">/</span><span>© Esri</span></div>

      <div class="geo-command-actions" aria-label="Map controls">
        ${action('geoUpBtn', 'fa-arrow-up', 'Level up', 'Back up one level')}
        ${action('geoResetBtn', 'fa-crosshairs', 'Overview', 'Show the whole company')}
        ${action('geo3dBtn', 'fa-cube', '3D', 'Show the indicator as 3D columns')}
        ${action('geoReliefBtn', 'fa-mountain', 'Relief', 'Show real ground elevation (heavier on the computer)')}
        <span class="geo-command-actions__sep"></span>
        ${action('geoStoryBtn', 'fa-play', 'Story', 'Tour the governorates one by one')}
        ${action('geoPresentationBtn', 'fa-display', 'Present', 'Full-screen presentation (P)')}
        <span class="geo-command-actions__sep"></span>
        ${action('geoDataBtn', 'fa-table-cells', 'Enter data', 'Type or paste tons, area, sugar, tare…', 'geo-command-btn--primary')}
        ${action('geoGisToolsBtn', 'fa-pen-ruler', 'Edit borders', 'Draw and edit region borders')}
        <span class="geo-command-actions__sep"></span>
        ${action('geoZoomInBtn', 'fa-plus', 'In', 'Zoom in')}
        ${action('geoZoomOutBtn', 'fa-minus', 'Out', 'Zoom out')}
      </div>

      <button class="geo-presentation-exit" id="geoPresentationExit" type="button"><i class="fa-solid fa-compress"></i><span>Exit presentation</span></button>`;
    root.querySelector('.geo-modes-slot').append(MKNexus.SeasonReport.modeSwitch('results'));
    return root;
  }

  /* ---- KPI deck --------------------------------------------------------- */
  const fmt = KPI.format;

  // Numbers count up to their value; a missing one is a dash, never a zero.
  function valueTag(value, decimals, className = 'geo-kpi__value') {
    return `<strong class="${className}"${value != null ? ` data-count-to="${value}" data-decimals="${decimals}"` : ''}>${fmt(value, decimals)}</strong>`;
  }

  function heroCard(kpi) {
    const pct = kpi.achievement;
    const radius = 30;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference * (1 - Math.max(0, Math.min(100, pct || 0)) / 100);
    return `<article class="geo-kpi geo-kpi--hero">
      <div>
        <span class="geo-kpi__label">Beet Tons</span>
        ${valueTag(kpi.beetTons, 0)}
        <span class="geo-kpi__unit">${kpi.originalPlan != null ? `of ${fmt(kpi.originalPlan)} t plan` : 'Ton'}</span>
      </div>
      <div class="geo-kpi__ring" title="Achievement = beet tons ÷ original plan">
        <svg viewBox="0 0 76 76" aria-hidden="true">
          <circle class="geo-kpi__ring-track" cx="38" cy="38" r="${radius}"></circle>
          <circle class="geo-kpi__ring-progress" cx="38" cy="38" r="${radius}" stroke-dasharray="${circumference}" stroke-dashoffset="${circumference}" data-ring-to="${offset}"></circle>
        </svg>
        <span class="geo-kpi__ring-label">${pct != null ? `${fmt(pct, 1)}%` : '—'}<small>Achievement</small></span>
      </div>
    </article>`;
  }

  function card({ label, value, decimals = 0, unit, icon, title = '' }) {
    return `<article class="geo-kpi"${title ? ` title="${title}"` : ''}>
      <span class="geo-kpi__label"><i class="${icon}"></i>${label}</span>
      <div class="geo-kpi__value-wrap">${valueTag(value, decimals)}<span class="geo-kpi__unit">${unit}</span></div>
    </article>`;
  }

  function kpiCards(kpi) {
    if (!kpi) {
      return `<div class="geo-kpi-panel__empty">No figures for this region yet.
        <button type="button" class="geo-link" data-open-data>Enter its data</button></div>`;
    }
    const remaining = kpi.originalPlan != null && kpi.beetTons != null ? Math.max(0, kpi.originalPlan - kpi.beetTons) : null;
    const when = kpi.updatedAt && !Number.isNaN(new Date(kpi.updatedAt).getTime())
      ? `Updated ${new Date(kpi.updatedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}` : 'Update time not recorded';
    return `${heroCard(kpi)}
      ${card({ label: 'Original Plan', value: kpi.originalPlan, unit: 'ton', icon: 'fa-solid fa-chart-line' })}
      ${card({ label: 'Left to plan', value: remaining, unit: 'ton', icon: 'fa-solid fa-flag-checkered' })}
      ${card({ label: 'Sugar %', value: kpi.sugarPercent, decimals: 2, unit: '%', icon: 'fa-solid fa-cubes-stacked' })}
      ${card({ label: 'Tare %', value: kpi.tarePercent, decimals: 2, unit: '%', icon: 'fa-solid fa-weight-hanging' })}
      ${card({ label: 'Area', value: kpi.area, unit: 'feddan', icon: 'fa-solid fa-draw-polygon' })}
      ${card({ label: 'Yield', value: kpi.yieldPerFeddan, decimals: 1, unit: 't / feddan', icon: 'fa-solid fa-seedling', title: 'Beet tons ÷ area' })}
      ${card({ label: 'Truck Count', value: kpi.truckCount, unit: 'trucks', icon: 'fa-solid fa-truck-fast' })}
      ${card({ label: 'Shipping Avg', value: kpi.shippingAverage, decimals: 2, unit: 't / truck', icon: 'fa-solid fa-scale-balanced', title: 'Beet tons ÷ trucks' })}
      ${card({ label: 'Est. sugar', value: kpi.estimatedSugarTons, unit: 'ton', icon: 'fa-solid fa-gem', title: 'Estimate: beet tons less tare, × sugar %. Before factory losses.' })}
      ${card({ label: 'Clean beet', value: kpi.cleanTons, unit: 'ton', icon: 'fa-solid fa-leaf', title: 'Beet tons less tare' })}
      <div class="geo-kpi-footer"><span>${when}${kpi.leaves > 1 ? ` · ${kpi.leavesWithData} of ${kpi.leaves} regions reported` : ''}</span>
        <button type="button" id="geoKpiRefreshBtn" title="Refresh from the server" aria-label="Refresh"><i class="fa-solid fa-arrows-rotate"></i></button></div>`;
  }

  function animateCards(container) {
    if (MKNexus.Utils.prefersReducedMotion()) {
      container.querySelectorAll('[data-ring-to]').forEach((circle) => { circle.style.strokeDashoffset = circle.dataset.ringTo; });
      return;
    }
    container.querySelectorAll('[data-count-to]').forEach((element) => {
      MKNexus.MapAnimation.countUp(element, { to: Number(element.dataset.countTo), decimals: Number(element.dataset.decimals), duration: 0.6 });
    });
    container.querySelectorAll('[data-ring-to]').forEach((circle) => requestAnimationFrame(() => requestAnimationFrame(() => { circle.style.strokeDashoffset = circle.dataset.ringTo; })));
  }

  // Every ancestor is a way back up; only the current region is plain text.
  function breadcrumb(boundary) {
    const chain = [];
    for (let current = boundary; current; current = current.parentId ? MKNexus.Boundaries.getById(current.parentId) : null) chain.unshift(current);
    return ['<button type="button" class="geo-breadcrumb-link" data-crumb="root">Canal Sugar</button>',
      ...chain.map((item, index) => (index === chain.length - 1
        ? `<span class="geo-breadcrumb-current" dir="auto">${esc(item.name)}</span>`
        : `<button type="button" class="geo-breadcrumb-link" data-crumb="${esc(item.id)}" dir="auto">${esc(item.name)}</button>`))].join(' <span class="geo-breadcrumb-sep">/</span> ');
  }

  function updateDeck(boundary = selected(), { animate = true } = {}) {
    if (!root) return;
    $('#geoSelectionName').textContent = boundary?.name || 'Canal Sugar';
    if (boundary) $('#geoSelectionMeta').innerHTML = breadcrumb(boundary);
    else $('#geoSelectionMeta').textContent = 'All governorates · click a region to open it';
    const grid = $('#geoKpiGrid');
    grid.innerHTML = kpiCards(KPI.getForBoundary(boundary?.id));
    if (animate) animateCards(grid);
    else grid.querySelectorAll('[data-ring-to]').forEach((circle) => { circle.style.strokeDashoffset = circle.dataset.ringTo; });
    drawTrend(boundary);
    drawMinimap(boundary);
    updateCoordReadout(boundary);
    $('#geoUpBtn').disabled = !boundary;
  }

  /* ---- Trend (daily snapshots written by the server on every save) ------ */
  function drawTrend(boundary) {
    const el = $('#geoTrend');
    const metric = KPI.metric(metricKey);
    const points = KPI.historyFor(boundary?.id).map(({ date, kpi }) => ({ date, value: kpi[metric.key] })).filter((point) => point.value != null).slice(-90);
    el.hidden = points.length < 2;
    if (el.hidden) return;
    const W = 288; const H = 56; const pad = 5;
    const values = points.map((point) => point.value);
    const min = Math.min(...values); const max = Math.max(...values);
    const times = points.map((point) => new Date(point.date).getTime());
    const x = (i) => pad + ((times[i] - times[0]) / (times[times.length - 1] - times[0] || 1)) * (W - pad * 2);
    const y = (value) => H - pad - ((value - min) / (max - min || 1)) * (H - pad * 2);
    const day = (date) => new Date(date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
    const show = (point) => `${day(point.date)} · <b>${fmt(point.value, metric.decimals)} ${metric.unit}</b>`;
    const last = points.length - 1;
    el.innerHTML = `<div class="geo-trend__head"><span>${metric.label} trend</span><span class="geo-trend__read">${show(points[last])}</span></div>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${metric.label} from ${day(points[0].date)} to ${day(points[last].date)}">
        <polyline points="${points.map((point, i) => `${x(i).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ')}"></polyline>
        <circle r="4" cx="${x(last)}" cy="${y(points[last].value)}"></circle>
      </svg>
      <div class="geo-trend__axis"><span>${day(points[0].date)}</span><span>${day(points[last].date)}</span></div>`;
    const svg = el.querySelector('svg'); const dot = svg.querySelector('circle'); const read = el.querySelector('.geo-trend__read');
    const put = (i) => { dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(points[i].value)); read.innerHTML = show(points[i]); };
    svg.addEventListener('pointermove', (event) => {
      const at = ((event.clientX - svg.getBoundingClientRect().left) / svg.getBoundingClientRect().width) * W;
      put(points.reduce((best, _, i) => (Math.abs(x(i) - at) < Math.abs(x(best) - at) ? i : best), 0));
    });
    svg.addEventListener('pointerleave', () => put(last));
  }

  /* ---- Minimap: the governorates' real outlines ------------------------- */
  function drawMinimap(boundary) {
    const regions = MKNexus.Boundaries.getByType('governorate-group').filter((item) => item.geometry);
    $('#geoMinimapName').textContent = boundary?.name || 'Canal Sugar';
    if (!regions.length) { $('#geoMinimap').innerHTML = ''; return; }
    const { west, east, south, north } = MKNexus.Camera.boundsOf(...regions);
    const squeeze = Math.cos((((south + north) / 2) * Math.PI) / 180);
    const path = (item) => MKNexus.Camera.ringsOf(item.geometry).map((ring) => `M${ring.map(([lng, lat]) => `${((lng - west) * squeeze).toFixed(3)},${(north - lat).toFixed(3)}`).join('L')}Z`).join('');
    let top = boundary;
    while (top?.parentId && MKNexus.Boundaries.getById(top.parentId)) top = MKNexus.Boundaries.getById(top.parentId);
    $('#geoMinimap').innerHTML = `<svg viewBox="-0.05 -0.05 ${(east - west) * squeeze + 0.1} ${north - south + 0.1}" preserveAspectRatio="xMidYMid meet">
      ${regions.map((item) => `<path d="${path(item)}" data-region="${esc(item.id)}" class="${item.id === top?.id ? 'is-active' : ''}"><title>${esc(item.name)}</title></path>`).join('')}
      ${boundary && boundary !== top && boundary.geometry ? `<path d="${path(boundary)}" class="is-current"></path>` : ''}</svg>`;
  }

  function updateCoordReadout(boundary) {
    let point = MKNexus.Config.MAP_DEFAULTS.center;
    if (boundary?.geometry) {
      const { west, east, south, north } = MKNexus.Camera.boundsOf(boundary);
      point = { lat: (south + north) / 2, lng: (west + east) / 2 };
    }
    $('#geoCoordReadout').textContent = `${Math.abs(point.lat).toFixed(4)}° ${point.lat >= 0 ? 'N' : 'S'} ${Math.abs(point.lng).toFixed(4)}° ${point.lng >= 0 ? 'E' : 'W'}`;
  }

  /* ---- Indicator: colours, labels, ranking, insights -------------------- */
  function scopeRows() {
    const metric = KPI.metric(metricKey);
    return MKNexus.Layers.visibleBoundaries().map((boundary) => {
      const kpi = KPI.getForBoundary(boundary.id);
      return { boundary, kpi, value: kpi?.[metric.key] ?? null };
    }).sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
  }

  function refreshScope() {
    if (!ready) return;
    const metric = KPI.metric(metricKey);
    const rows = scopeRows();
    const currentId = MKNexus.GeoState.getSelectedId();
    const show = (value) => `${fmt(value, metric.decimals)}${metric.unit === '%' ? '%' : ` ${metric.unit}`}`;
    const { min, max } = MKNexus.Layers.setMetricPaint(getMap(), metric, new Map(rows.map((row) => [row.boundary.id, row.value])));

    MKNexus.GeoLabels.render(getMap(), rows.map((row, index) => ({
      boundary: row.boundary, text: row.value == null ? '' : show(row.value), selected: row.boundary.id === currentId, priority: rows.length - index,
    })));

    root.querySelectorAll('[data-metric]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.metric === metric.key);
      button.setAttribute('aria-pressed', String(button.dataset.metric === metric.key));
    });
    $('#geoScale').innerHTML = min == null ? '<span>No data for this indicator yet</span>'
      : `<span>${show(min)}</span><i style="background:linear-gradient(90deg,${MKNexus.Layers.rampFor(metric).join(',')})"></i><span>${show(max)}</span>`;

    const parent = MKNexus.Boundaries.getById(MKNexus.Layers.getDrillState().parentId);
    $('#geoRankTitle').textContent = `${metric.label} ranking`;
    $('#geoRankMeta').textContent = parent ? parent.name : 'All governorates';
    $('#geoRank').innerHTML = rows.map((row, index) => `<li><button type="button" data-region="${esc(row.boundary.id)}" class="${row.boundary.id === currentId ? 'is-selected' : ''}">
        <span class="geo-rank__n">${row.value == null ? '' : index + 1}</span><span class="geo-rank__name" dir="auto">${esc(row.boundary.name)}</span>
        <span class="geo-rank__value">${row.value == null ? 'No data' : show(row.value)}</span>
        <span class="geo-rank__bar"><i class="${metric.lowerIsBetter ? 'is-tare' : ''}" style="width:${row.value > 0 && max > 0 ? (row.value / max) * 100 : 0}%"></i></span></button></li>`).join('')
      || '<li class="geo-kpi-panel__empty">No regions drawn at this level yet.</li>';
    const insights = buildInsights(rows, parent);
    $('#geoInsights').innerHTML = insights.length ? `<h3>Key points</h3>${insights.map(([icon, html]) => `<p><i class="fa-solid ${icon}"></i><span>${html}</span></p>`).join('')}` : '';
  }

  // Plain statements worked out from the numbers on screen.
  function buildInsights(rows, parent) {
    const name = (row) => `<b dir="auto">${esc(row.boundary.name)}</b>`;
    const by = (key) => rows.filter((row) => row.kpi?.[key] != null).sort((a, b) => b.kpi[key] - a.kpi[key]);
    const out = [];
    const achieved = by('achievement');
    if (achieved.length > 1) out.push(['fa-trophy', `${name(achieved[0])} leads the plan at ${fmt(achieved[0].kpi.achievement, 1)}%.`]);
    const short = rows.filter((row) => row.kpi?.originalPlan != null && row.kpi.beetTons != null && row.kpi.originalPlan > row.kpi.beetTons)
      .map((row) => ({ ...row, gap: row.kpi.originalPlan - row.kpi.beetTons })).sort((a, b) => b.gap - a.gap);
    const totalGap = short.reduce((sum, row) => sum + row.gap, 0);
    if (short.length > 1) out.push(['fa-flag', `${name(short[0])} has the largest gap: ${fmt(short[0].gap)} t, ${fmt((short[0].gap / totalGap) * 100)}% of everything still short here.`]);
    const tare = by('tarePercent');
    const average = KPI.getForBoundary(parent?.id)?.tarePercent;
    if (tare.length > 1 && average != null) {
      const lost = tare[0].kpi.beetTons != null ? ` (about ${fmt((tare[0].kpi.beetTons * tare[0].kpi.tarePercent) / 100)} t of soil and trash)` : '';
      out.push(['fa-weight-hanging', `${name(tare[0])} has the highest tare, ${fmt(tare[0].kpi.tarePercent, 2)}% against an average of ${fmt(average, 2)}%${lost}.`]);
    }
    const sugar = by('sugarPercent');
    if (sugar.length > 1) out.push(['fa-cubes-stacked', `Best sugar: ${name(sugar[0])} at ${fmt(sugar[0].kpi.sugarPercent, 2)}%; lowest ${name(sugar[sugar.length - 1])} at ${fmt(sugar[sugar.length - 1].kpi.sugarPercent, 2)}%.`]);
    const total = rows.reduce((sum, row) => sum + (row.kpi?.leaves || MKNexus.Boundaries.getChildren(row.boundary.id).length || 1), 0);
    const filled = rows.reduce((sum, row) => sum + (row.kpi?.leavesWithData || 0), 0);
    if (rows.length && filled < total) out.push(['fa-circle-exclamation', `${total - filled} of ${total} regions have no tons entered yet. <button type="button" class="geo-link" data-open-data>Enter data</button>`]);
    return out;
  }

  function setMetric(key) {
    metricKey = key;
    localStorage.setItem(METRIC_KEY, key);
    refreshScope();
    drawTrend(selected());
  }

  /* ---- Search ----------------------------------------------------------- */
  const LEVEL_NAME = { 'governorate-group': 'Governorate', administration: 'Administration', district: 'District' };
  function runSearch(text) {
    const list = $('#geoSearchResults');
    const query = text.trim().toLowerCase();
    const hits = query ? MKNexus.Boundaries.getAll().filter((item) => item.geometry && item.name.toLowerCase().includes(query)).slice(0, 8) : [];
    list.hidden = !query;
    list.innerHTML = hits.map((item) => `<li><button type="button" data-region="${esc(item.id)}"><span dir="auto">${esc(item.name)}</span><small>${LEVEL_NAME[item.type] || ''}</small></button></li>`).join('') || '<li class="geo-kpi-panel__empty">No region with that name.</li>';
  }

  function openRegion(id) {
    MKNexus.Camera.stopStory();
    $('#geoSearch').value = '';
    runSearch('');
    MKNexus.GISEditor.selectBoundary(id);
    backToMap();
  }

  /* ---- Modes ------------------------------------------------------------ */
  function setPresentation(active) {
    const was = root?.classList.contains('is-presentation');
    document.getElementById('app-shell')?.classList.toggle('is-presentation', active);
    root?.classList.toggle('is-presentation', active);
    if (Boolean(was) === active) return;
    // The living-map effects (breathing borders, slow drift) belong to the
    // big screen only — see MapAnimation.setAmbient.
    const daily = MKNexus.SeasonReport.isOpen(); // the Daily report only borrows the full screen
    if (!daily) MKNexus.MapAnimation.setAmbient(active && !MKNexus.Utils.prefersReducedMotion(), getMap());
    if (active) {
      setGisTools(false);
      document.documentElement.requestFullscreen?.().catch(() => {});
      if (!daily) MKNexus.Camera.startIdleDrift();
    } else {
      MKNexus.SeasonReport.endMeeting();
      MKNexus.Camera.stopStory();
      MKNexus.Camera.stopIdleDrift();
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    }
  }

  function setGisTools(active) {
    if (!root) return;
    root.classList.toggle('is-gis-tools-open', active);
    const button = $('#geoGisToolsBtn');
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
    if (!active && ready && MKNexus.GISEditor.isEditMode()) MKNexus.GISEditor.toggleEditMode();
  }

  function set3D(active) {
    MKNexus.Layers.set3D(getMap(), active);
    $('#geo3dBtn').classList.toggle('is-active', active);
    MKNexus.Camera.setPitch(active ? 56 : 0);
  }

  function playStory() {
    if (MKNexus.Camera.isStoryPlaying()) { MKNexus.Camera.stopStory(); return; }
    const governorates = MKNexus.Boundaries.getByType('governorate-group').filter((item) => item.geometry)
      .sort((a, b) => (KPI.getForBoundary(b.id)?.beetTons || 0) - (KPI.getForBoundary(a.id)?.beetTons || 0));
    if (!governorates.length) return;
    const stops = [{ boundary: null }, ...governorates.map((boundary) => ({ boundary }))];
    const caption = $('#geoStory');
    const button = $('#geoStoryBtn');
    const setButton = (playing) => {
      button.classList.toggle('is-active', playing);
      button.innerHTML = playing ? '<i class="fa-solid fa-stop"></i><span>Stop</span>' : '<i class="fa-solid fa-play"></i><span>Story</span>';
    };
    setButton(true);
    root.classList.add('is-story');
    MKNexus.Camera.playStory(stops, {
      onStop({ boundary }, index) {
        const kpi = KPI.getForBoundary(boundary?.id);
        const facts = kpi ? [
          kpi.beetTons != null && `${fmt(kpi.beetTons)} t of beet`,
          kpi.achievement != null && `${fmt(kpi.achievement, 1)}% of plan`,
          kpi.sugarPercent != null && `sugar ${fmt(kpi.sugarPercent, 2)}%`,
          kpi.tarePercent != null && `tare ${fmt(kpi.tarePercent, 2)}%`,
        ].filter(Boolean).join(' · ') : 'No figures entered yet';
        caption.hidden = false;
        caption.innerHTML = `<small>${index + 1} / ${stops.length}</small><h2 dir="auto">${esc(boundary?.name || 'Canal Sugar — all governorates')}</h2><p>${facts}</p>`;
        MKNexus.Utils.animateIn(caption);
      },
      onEnd() {
        caption.hidden = true;
        root.classList.remove('is-story');
        setButton(false);
        if (MKNexus.GeoState.getSelectedId() === stops[stops.length - 1].boundary?.id) MKNexus.GeoState.goToOverview();
      },
    });
  }

  // On a phone the figures scroll under the map: bring the map back up.
  function backToMap(smooth = true) { root.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' }); }

  function openData() {
    backToMap(false);
    MKNexus.Camera.stopStory();
    MKNexus.GeoDataCenter.open(root, { focusId: MKNexus.GeoState.getSelectedId(), onSaved: redrawData });
  }

  /* ---- Server sync ------------------------------------------------------ */
  function setStatus(text, state) {
    const el = $('#geoMapStatus');
    el.textContent = text;
    el.dataset.state = state;
  }

  // Data changed under an unchanged selection.
  function redrawData() {
    if (!ready) return;
    updateDeck(selected(), { animate: false });
    refreshScope();
    MKNexus.GISEditorUI.refreshList();
    MKNexus.GeoDataCenter.reload();
  }

  async function syncNow() {
    if (syncing) return;
    syncing = true;
    setStatus('SYNCING…', 'busy');
    let known = MKNexus.Boundaries.getByType('governorate-group').length;
    const result = await MKNexus.Boundaries.sync({
      onChange() {
        if (!ready) return;
        // Never swap shapes under someone who is in the middle of drawing.
        if (MKNexus.GISEditor.getMode() === 'idle') MKNexus.Layers.refreshBoundaries(getMap());
        redrawData();
        const now = MKNexus.Boundaries.getByType('governorate-group').length;
        if (!known && now && !selected()) MKNexus.Camera.overview();
        known = now;
      },
    });
    syncing = false;
    if (result.ok) {
      lastSyncAt = Date.now();
      setStatus(`SYNCED ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`, 'ok');
    } else {
      console.error('[MK Nexus] Geo sync failed', result.error);
      setStatus('OFFLINE — LAST SAVED DATA', 'error');
      MKNexus.Toast?.error(`Couldn't refresh from the server, showing the last data saved on this device. ${result.error?.message || ''}`.trim(), { duration: 7000 });
    }
  }

  /* ---- Wiring ----------------------------------------------------------- */
  function bind() {
    MKNexus.GeoState.on('select', (boundary) => updateDeck(boundary));
    MKNexus.GeoState.on('clear', () => updateDeck(null));
    MKNexus.GeoState.on('drill', refreshScope);

    const on = (id, handler) => $(id).addEventListener('click', handler);
    on('#geoUpBtn', () => { MKNexus.Camera.stopStory(); MKNexus.GeoState.goUp(); });
    on('#geoResetBtn', () => { MKNexus.Camera.stopStory(); MKNexus.GeoState.goToOverview(); });
    on('#geo3dBtn', () => set3D(!MKNexus.Layers.is3D()));
    on('#geoReliefBtn', () => {
      reliefOn = !reliefOn;
      MKNexus.MapEngine.setRelief(reliefOn);
      $('#geoReliefBtn').classList.toggle('is-active', reliefOn);
    });
    on('#geoStoryBtn', playStory);
    on('#geoPresentationBtn', () => setPresentation(!root.classList.contains('is-presentation')));
    on('#geoPresentationExit', () => setPresentation(false));
    on('#geoDataBtn', openData);
    on('#geoGisToolsBtn', () => setGisTools(!root.classList.contains('is-gis-tools-open')));
    on('#geoZoomInBtn', () => getMap()?.zoomIn({ duration: 300 }));
    on('#geoZoomOutBtn', () => getMap()?.zoomOut({ duration: 300 }));
    $('#geoLineOpacity').addEventListener('input', (event) => MKNexus.Layers.setBoundaryLineOpacity(getMap(), Number(event.target.value) / 100));
    $('#geoSearch').addEventListener('input', (event) => runSearch(event.target.value));
    $('#geoSearch').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') $('#geoSearchResults [data-region]')?.click();
      if (event.key === 'Escape') { event.target.value = ''; runSearch(''); }
    });

    root.addEventListener('click', (event) => {
      if (event.target.closest('#geoKpiRefreshBtn')) { syncNow(); return; }
      if (event.target.closest('[data-open-data]')) { openData(); return; }
      const metricButton = event.target.closest('[data-metric]');
      if (metricButton) { setMetric(metricButton.dataset.metric); return; }
      const region = event.target.closest('[data-region]');
      if (region) { openRegion(region.dataset.region); return; }
      const crumb = event.target.closest('[data-crumb]');
      if (crumb) {
        if (crumb.dataset.crumb === 'root') { MKNexus.Camera.stopStory(); MKNexus.GeoState.goToOverview(); } else openRegion(crumb.dataset.crumb);
      }
    });

    if (keysBound) return;
    keysBound = true;
    document.addEventListener('keydown', (event) => {
      if (MKNexus.Router.current() !== 'geo' || event.target.matches?.('input, textarea, select') || MKNexus.SeasonReport.isOpen()) return;
      if (event.key === 'Escape' && root.classList.contains('is-presentation')) setPresentation(false);
      if (event.key.toLowerCase() === 'p' && !event.ctrlKey && !event.metaKey && !MKNexus.GeoDataCenter.isOpen()) setPresentation(!root.classList.contains('is-presentation'));
    });
    // Esc in full screen is swallowed by the browser; this is how we hear it.
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && root.classList.contains('is-presentation')) setPresentation(false);
    });
  }

  function mount(container) {
    const firstTime = !root;
    build();
    container.classList.add('shell-content--flush');
    container.innerHTML = '';
    container.appendChild(root);
    if (firstTime) {
      bind();
      MKNexus.SeasonReport.attach(root);
    }
    MKNexus.AnimationTicker.setPaused(MKNexus.SeasonReport.isOpen());
    MKNexus.SeasonReport.resume();

    if (!initialized) {
      initialized = true;
      MKNexus.Boundaries.showCached(); // whatever is known already, before any request
      updateDeck(null);
      MKNexus.MapEngine.init('mkMapContainer', {
        onLoad: (map) => {
          MKNexus.Layers.ensureSources(map);
          MKNexus.Layers.ensureLayers(map);
          MKNexus.GISEditor.init(map);
          MKNexus.GISEditorUI.render(root);
          MKNexus.GISEditorUI.setEditMode(MKNexus.GISEditor.isEditMode());
          ready = true;
          // A sync may have finished before the map was ready to show it.
          redrawData();
        },
      });
      syncNow();
      return;
    }
    requestAnimationFrame(() => getMap()?.resize());
    if (Date.now() - lastSyncAt > RESYNC_AFTER_MS) syncNow();
  }

  // The node (and its map) stays alive — see header — but nothing may keep
  // animating it while another module is on screen.
  function unmount() {
    MKNexus.SeasonReport.suspend();
    setPresentation(false);
    MKNexus.Camera.stopStory();
    getMap()?.stop();
    MKNexus.AnimationTicker.setPaused(true);
  }

  // The Daily report covers this map: nothing under it may keep moving.
  function pauseResults(paused) {
    if (paused) { setPresentation(false); MKNexus.Camera.stopStory(); getMap()?.stop(); } else requestAnimationFrame(() => getMap()?.resize());
    MKNexus.AnimationTicker.setPaused(paused);
  }

  return { mount, unmount, pauseResults, updateSelection: updateDeck, setPresentation };
})();
