window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Season Report: the "Daily report" side of Geo Intelligence, used
   during the season for the 3 o'clock meeting and the management picture.

   It is a layer over the season-results map, with its own map instance and
   its own departments (MKNexus.SeasonStore), so that side is never touched.
   Everything follows three choices: the report date, last 24 hours or
   campaign to date, and traditional / mechanical / all. */
MKNexus.SeasonReport = (function () {
  const esc = MKNexus.Utils.escapeHtml;
  const { modeSwitch } = MKNexus.SeasonReport; // from season-gate.js, which this file replaces
  const S = MKNexus.SeasonStore;
  const F = MKNexus.SeasonForms;
  const COLOR = { good: '#52c99b', near: '#e9ad45', bad: '#ef6f63', none: '#8fa79d' };
  // The same on the map, stronger: they must stand out on a satellite picture.
  const ON_MAP = { good: '#22e07f', near: '#ffb52e', bad: '#ff6252', none: '#17a866' };
  const EDGE = { good: '#6dffae', near: '#ffdc8f', bad: '#ffb0a6', none: '#4dffa0' };
  const WORD = { good: 'On plan', near: 'Slightly behind', bad: 'Behind plan', none: 'No plan' };
  const SECTOR = { trad: 'Traditional', mech: 'Mechanical' };

  let host = null; // the geo module's root
  let root = null;
  let map = null;
  let mapReady = false;
  let markers = [];
  let date = null;
  let period = 'day';
  let sector = 'all';
  let openId = null;
  let step = -1;
  let picking = null;
  let loading = false;
  let status = '';
  let now = null; // figures for the current date: { day, ctd }

  const $ = (selector) => root.querySelector(selector);
  const fmt = (v) => (v == null ? '—' : Math.round(v).toLocaleString('en-US'));
  const signed = (v) => { const r = Math.round(v); return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toLocaleString('en-US')}`; };
  // Tons above (+) or below (−) the plan; nothing to say without a plan or a delivery.
  const diff = ([plan, actual]) => (plan && actual != null ? `${signed(actual - plan)} t` : '');
  const rate = (v) => (v == null ? '—' : `${v.toFixed(2)}%`);
  // Sugar and tare in words, when they were entered.
  const quality = (v, sep = ' · ') => [v[3] == null ? '' : `Sugar ${rate(v[3])}`, v[4] == null ? '' : `Tare ${rate(v[4])}`].filter(Boolean).join(sep);
  const pct = ([plan, actual]) => S.percent(actual, plan);
  const pctText = (p) => (p == null ? '—' : `${Math.round(p)}%`);
  const color = (p) => COLOR[S.level(p)];
  const figures = () => (period === 'day' ? now.day : now.ctd);
  const inSector = (dep) => sector === 'all' || dep.sector === sector;
  const deps = () => S.departments().filter((dep) => inSector(dep) && (!dep.closed || now.ctd[dep.id].some((v) => v != null)));
  const bar = (p) => `<div class="season-bar"><b style="width:${Math.min(100, (p || 0) / 1.3)}%;background:${color(p)}"></b><u></u></div>`;

  function compute() {
    date = date || S.lastDay() || S.today();
    now = { day: S.dayFigures(date), ctd: S.toDate(date) };
  }

  /* ---- Build --------------------------------------------------------------- */
  function build() {
    root = document.createElement('section');
    root.className = 'season';
    root.setAttribute('aria-label', 'Daily report');
    root.innerHTML = `<div class="season-map" id="seasonMap"></div>
      <div class="season-top season-panel">
        <div class="season-date"><button type="button" data-shift="-1" aria-label="Day before"><i class="fa-solid fa-chevron-left"></i></button><label><span id="seasonDate"></span><input type="date" id="seasonDateInput" aria-label="Report date"></label><button type="button" data-shift="1" aria-label="Day after"><i class="fa-solid fa-chevron-right"></i></button></div>
        <div class="season-seg" role="group" aria-label="Period"><button type="button" data-period="day">Last 24 hours</button><button type="button" data-period="ctd">Campaign to date</button></div>
        <div class="season-seg" role="group" aria-label="Type"><button type="button" data-sector="all">All</button><button type="button" data-sector="trad">Traditional</button><button type="button" data-sector="mech">Mechanical</button></div>
        <span class="season-gap"></span>
        <div class="season-tools"><button type="button" data-go="day" title="Enter day" aria-label="Enter day"><i class="fa-solid fa-table-cells"></i><span>Enter day</span></button><button type="button" data-go="units" title="Departments" aria-label="Departments"><i class="fa-solid fa-sitemap"></i><span>Departments</span></button><button type="button" data-go="present" title="Present" aria-label="Present"><i class="fa-solid fa-display"></i><span>Present</span></button><button type="button" class="is-primary" data-go="picture" title="Report picture" aria-label="Report picture"><i class="fa-solid fa-image"></i><span>Report picture</span></button></div>
      </div>
      <section class="season-left season-panel"><div class="geo-modes-slot"></div><div id="seasonFigures"></div></section>
      <section class="season-right season-panel" id="seasonList"></section>
      <div class="season-key season-panel"><div class="season-seg" role="group" aria-label="Map view"><button type="button" data-view="3d">3D</button><button type="button" data-view="2d">2D</button></div><p><span><i class="season-dot is-good"></i>95% or more</span><span><i class="season-dot is-near"></i>90 to 94%</span><span><i class="season-dot is-bad"></i>Below 90%</span><span class="season-key__note" id="seasonNote"></span></p></div>
      <div class="season-caption season-panel" id="seasonCaption" hidden aria-live="polite"></div>
      <div class="season-pick season-panel" id="seasonPick" hidden></div>
      <div class="season-empty season-panel" id="seasonEmpty" hidden></div>`;
    root.querySelector('.geo-modes-slot').append(modeSwitch('daily'));
    host.appendChild(root);
    root.addEventListener('click', onClick);
    $('#seasonDateInput').addEventListener('change', (event) => { if (event.target.value) setDate(event.target.value); });
    document.addEventListener('keydown', onKey);
  }

  /* ---- Open / close -------------------------------------------------------- */
  function open(container) {
    host = container;
    if (!root) { build(); S.showCached(); }
    host.classList.add('is-season');
    host.scrollTop = 0;
    root.hidden = false;
    MKNexus.GeoModule.pauseResults(true);
    if (date === S.today()) date = null; // the latest day with deliveries
    compute();
    ensureMap();
    draw();
    refresh();
  }
  function close() {
    endMeeting();
    F.close();
    stopPicking(null);
    root.hidden = true;
    host.classList.remove('is-season');
    MKNexus.GeoModule.pauseResults(false);
  }
  const isOpen = () => Boolean(root && !root.hidden);

  async function refresh(season) {
    if (loading) return;
    loading = true;
    status = 'Updating…';
    drawStatus();
    const first = !S.units.length;
    const followLast = !date || date === S.lastDay() || date === S.today();
    try {
      await S.load(season);
      status = `Updated ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
      if (followLast || season) date = null;
    } catch (error) {
      status = /unknown action/i.test(error.message || '') ? 'The server needs the Daily report update (season.gs)' : `Showing saved data. ${error.message || ''}`;
    }
    loading = false;
    compute();
    if (step >= 0) { steps = planMeeting(); goStep(Math.min(step, steps.length - 1)); } // new figures: new words too
    else if (!F.isOpen()) draw(); else drawStatus();
    if (root.querySelector('.season-picture')) openPicture();
    if (first && S.units.length) fit();
  }

  /* ---- Map -----------------------------------------------------------------
     Flat: coloured areas. 3D: each department stands on a low dark base and
     rises as high as the tons it delivered; the clear glass on top is what the
     plan still misses. Before the first delivery of a season everything is
     green glass, as high as the plan, with dashed routes to the factory.
     Heights are feature states, so a new day or period grows the same blocks
     in place without reloading any geometry. */
  const FACTORY = [30.54759, 27.81498];
  const calm = () => MKNexus.Utils.prefersReducedMotion();
  const wideScreen = () => MKNexus.ScreenFit.layoutWidth() > 900;
  let solid3d = wideScreen(); // phones start flat
  const TURNS = [-96, -74, -112, -62]; // 3D looks west: the valley lies side-on in front, the desert behind; the meeting moves between these
  let turn = TURNS[0];
  let moved = false; // the user dragged or zoomed the map since it was last framed
  let swung = false; // the press on the compass was a drag, not a click
  const BLOCKS = ['base', 'solid-1', 'solid-2', 'solid-3', 'lid']; // from the ground up: darker below, lighter above
  const heights = new Map(); // id -> [actual, plan] in metres, as drawn now
  let stand = 0; // metres: the base under every block
  let waiting = false; // nothing delivered yet this season
  let beacon = 0; // metres: in 3D the factory shines above the blocks around it
  let factory = null;
  let goals = new Map(); // the same, when they have settled
  let rising = 0;

  function ensureMap() {
    if (map) { requestAnimationFrame(() => map.resize()); flow(); return; }
    map = new maplibregl.Map({
      container: root.querySelector('#seasonMap'),
      style: {
        version: 8,
        sources: { sat: { type: 'raster', tileSize: 256, tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'] } },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': '#06170f' } },
          { id: 'sat', type: 'raster', source: 'sat', paint: { 'raster-saturation': -0.35, 'raster-brightness-max': 0.4, 'raster-contrast': 0.3, 'raster-fade-duration': 150 } },
          { id: 'tint', type: 'background', paint: { 'background-color': '#00332b', 'background-opacity': 0.34 } },
        ],
      },
      center: [29.8, 26], zoom: 5, attributionControl: false, maxZoom: 16, renderWorldCopies: false, pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5), canvasContextAttributes: { antialias: true },
    });
    map.once('style.load', () => {
      const empty = { type: 'FeatureCollection', features: [] };
      const shown = ['==', ['get', 'active'], 1];
      const high = (name) => ['number', ['feature-state', name], 0];
      map.addSource('shapes', { type: 'geojson', data: empty, promoteId: 'id', tolerance: 0.15 });
      map.addSource('points', { type: 'geojson', data: empty });
      map.setLight({ anchor: 'viewport', color: '#ffffff', intensity: 0.34, position: [1.4, 205, 42] });
      const line = (id, paint) => map.addLayer({ id, type: 'line', source: 'shapes', filter: ['!=', ['get', 'round'], 1], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint });
      map.addLayer({ id: 'shapes-fill', type: 'fill', source: 'shapes', filter: ['!=', ['get', 'round'], 1], paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['get', 'opacity'], 'fill-antialias': false } });
      line('shapes-glow', { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 11, 9, 30], 'line-blur': ['interpolate', ['linear'], ['zoom'], 5, 8, 9, 24], 'line-opacity': ['*', ['get', 'active'], 0.85] });
      line('shapes-edge', { 'line-color': '#01140c', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 9, 7], 'line-opacity': ['*', ['get', 'active'], 0.7] });
      line('shapes-line', { 'line-color': ['get', 'rim'], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 2, 9, 4], 'line-opacity': ['case', shown, 1, 0.3] });
      map.addLayer({ id: 'points', type: 'circle', source: 'points', paint: { 'circle-radius': ['get', 'radius'], 'circle-color': ['get', 'color'], 'circle-opacity': ['get', 'opacity'], 'circle-stroke-color': ['get', 'rim'], 'circle-stroke-width': 2.5 } });
      const block = (id, from, to, paint) => map.addLayer({ id, type: 'fill-extrusion', source: 'shapes', filter: shown, paint: { 'fill-extrusion-base': from, 'fill-extrusion-height': to, ...paint } });
      const level = (k) => ['+', high('stand'), ['*', ['-', high('actual'), high('stand')], k]];
      block('base', 0, high('stand'), { 'fill-extrusion-color': ['get', 'deep'] });
      [[0, 0.34, 'low'], [0.34, 0.68, 'mid'], [0.68, 1, 'color']].forEach(([from, to, tone], i) => block(`solid-${i + 1}`, level(from), level(to), { 'fill-extrusion-color': ['get', tone] }));
      block('lid', high('lid0'), high('lid1'), { 'fill-extrusion-color': ['get', 'top'], 'fill-extrusion-vertical-gradient': false });
      block('glass', high('glass0'), high('glass1'), { 'fill-extrusion-color': '#dffdf2', 'fill-extrusion-opacity': 0.26, 'fill-extrusion-vertical-gradient': false });
      sky = map.getContainer().querySelector('.maplibregl-canvas').insertAdjacentElement('afterend', document.createElement('canvas'));
      sky.className = 'season-sky';
      const sign = document.createElement('div');
      sign.className = 'season-factory';
      sign.title = 'Canal Sugar factory';
      sign.innerHTML = '<i class="fa-solid fa-industry"></i><span>Canal Sugar factory</span>';
      factory = new maplibregl.Marker({ element: sign, anchor: 'center' }).setLngLat(FACTORY).addTo(map);
      map.getContainer().appendChild(compass());
      map.on('dragstart', () => { moved = true; });
      map.on('zoomstart', (event) => { if (event.originalEvent) moved = true; });
      map.on('rotateend', (event) => { if (event.originalEvent) turn = map.getBearing(); });
      map.on('move', hangLabels);
      map.on('moveend', declutter);
      map.on('resize', declutter);
      mapReady = true;
      setView(solid3d, true);
      drawMap();
      if (calm()) { fit(0); return; }
      map.jumpTo({ center: [30, 26.4], zoom: 4.6, pitch: 0, bearing: 0 });
      fit(2600);
      flow();
    });
    map.on('click', (event) => {
      if (picking) { stopPicking(event.lngLat); return; }
      const hit = map.queryRenderedFeatures(event.point, { layers: solid3d ? [...BLOCKS, 'glass', 'shapes-fill'] : ['points', 'shapes-fill'] })[0];
      const unit = hit && S.units.find((item) => item.id === hit.properties.id);
      if (unit && !unit.parent) select(unit.id);
    });
  }

  /* ---- Turning the 3D view: two arrows, and a compass to drag. A click on
     the compass goes back to the opening view. */
  function compass() {
    const el = document.createElement('div');
    el.className = 'season-turn season-panel';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Turn the map');
    el.innerHTML = '<button type="button" data-rotate="30" title="Turn left" aria-label="Turn left"><i class="fa-solid fa-rotate-left"></i></button><button type="button" class="season-dial" data-rotate="0" title="Drag to turn, click for the opening view" aria-label="Back to the opening view"><span>N</span></button><button type="button" data-rotate="-30" title="Turn right" aria-label="Turn right"><i class="fa-solid fa-rotate-right"></i></button>';
    const dial = el.querySelector('.season-dial');
    let from = null;
    dial.addEventListener('pointerdown', (event) => { from = { x: event.clientX, bearing: map.getBearing() }; swung = false; dial.setPointerCapture(event.pointerId); });
    dial.addEventListener('pointermove', (event) => {
      if (!from) return;
      const by = event.clientX - from.x;
      if (!swung && Math.abs(by) < 5) return;
      swung = true;
      map.jumpTo({ bearing: from.bearing + by * 0.6 });
    });
    ['pointerup', 'pointercancel'].forEach((name) => dial.addEventListener(name, () => { from = null; if (swung) turn = map.getBearing(); }));
    return el;
  }
  function rotate(by) {
    if (!by) { if (swung) { swung = false; return; } turn = TURNS[0]; fit(700); return; }
    turn += by;
    if (moved) map.easeTo({ bearing: turn, duration: calm() ? 0 : 600 }); else fit(700); // never undo the user's own zoom
  }

  function setView(to3d, first = false) {
    solid3d = to3d;
    root.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('is-active', (button.dataset.view === '3d') === solid3d));
    root.classList.toggle('is-3d', solid3d);
    if (!mapReady) return;
    [...BLOCKS, 'glass'].forEach((id) => map.setLayoutProperty(id, 'visibility', solid3d ? 'visible' : 'none'));
    map.setLayoutProperty('points', 'visibility', solid3d ? 'none' : 'visible');
    ['dragRotate', 'touchPitch'].forEach((tool) => map[tool][solid3d ? 'enable' : 'disable']());
    map.touchZoomRotate[solid3d ? 'enableRotation' : 'disableRotation']();
    if (first) return;
    if (solid3d) heights.clear(); // rise again from the ground
    drawMap();
    fit();
  }

  const shapeOf = (unit) => MKNexus.SeasonShapes.geometryOf(unit);
  function boxOf(unit) {
    const geometry = shapeOf(unit);
    if (geometry) { const b = MKNexus.Camera.boundsOf({ geometry }); return [[b.west, b.south], [b.east, b.north]]; }
    return unit.lat != null ? [[unit.lng - 0.5, unit.lat - 0.5], [unit.lng + 0.5, unit.lat + 0.5]] : null;
  }
  // Departments; once one is opened, the areas or farmers inside it that have a place.
  function onMap() {
    const inside = openId ? S.children(openId).filter((kid) => shapeOf(kid) || kid.lat != null) : [];
    const gone = (dep) => dep.closed && !now.ctd[dep.id].some((v) => v != null);
    return [...S.departments().filter((dep) => !gone(dep) && !(inside.length && dep.id === openId)), ...inside];
  }
  // share of another colour (white: a lighter rim; the dark ground: a department that is not the subject)
  const mixed = (hex, other = '#ffffff', share = 0.55) => `#${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - share) + parseInt(other.slice(i, i + 2), 16) * share).toString(16).padStart(2, '0')).join('')}`;

  function drawMap() {
    if (!mapReady) return;
    const values = figures();
    const biggest = Math.max(1, ...S.units.map((unit) => now.ctd[unit.id]?.[1] || 0));
    const shapes = [];
    const points = [];
    const goal = new Map();
    const active = onMap().filter((unit) => inSector(unit) && (shapeOf(unit) || unit.lat != null));
    waiting = !S.departments().some((dep) => now.ctd[dep.id][1]);
    // Before the first delivery there is only the plan: the pre-season one, or the period's own.
    const seasonPlan = (unit) => (unit.parent ? unit.plan : S.seasonPlan(unit));
    const bySeason = waiting && active.some(seasonPlan);
    const planOf = (unit) => (bySeason ? seasonPlan(unit) : values[unit.id][0]) || 0;
    const peak = Math.max(1, ...active.flatMap((unit) => [planOf(unit), values[unit.id][1] || 0]));
    const subject = active.filter((unit) => unit.id === openId || unit.parent === openId);
    const tall = subject.length && openId ? Math.min(reach(subject) * 2, reach(active)) : reach(active); // metres for the biggest figure on screen; the scale always starts at zero
    stand = solid3d ? tall * 0.05 : 0;
    drawNote(active, bySeason ? 'season plan' : active.some(planOf) ? 'plan' : '');
    markers.forEach((marker) => marker.remove());
    markers = [];
    const shared = new Map(); // units at one place share one label
    onMap().forEach((unit) => {
      const figure = values[unit.id];
      const p = pct(figure);
      const on = active.includes(unit);
      const level = figure[1] ? S.level(p) : 'none';
      const tone = level === 'none' && figure[1] ? ON_MAP.good : ON_MAP[level];
      const rim = EDGE[level];
      const aside = Boolean(subject.length && openId) && !subject.includes(unit);
      // The higher, the brighter: neighbours of one colour stay apart.
      const top = mixed(rim, aside ? '#17352c' : tone, aside ? 0.7 : (1 - Math.min(1, ((waiting ? planOf(unit) : figure[1]) || 0) / peak)));
      const properties = { id: unit.id, top, ...Object.fromEntries([['color', 0], ['mid', 0.24], ['low', 0.46], ['deep', 0.68]].map(([name, dark]) => [name, mixed(aside ? mixed(tone, '#17352c', 0.68) : tone, '#032016', dark)])), rim: aside ? mixed(tone, '#2b473e', 0.5) : rim, active: on ? 1 : 0, opacity: !on ? 0.05 : solid3d ? 0.34 : figure[1] ? 0.58 : 0.36, radius: 7 + 17 * Math.sqrt((now.ctd[unit.id]?.[1] || 0) / biggest) };
      const geometry = shapeOf(unit);
      let spot = unit.lat != null && !MKNexus.SeasonShapes.isMiddle(unit) ? [unit.lng, unit.lat] : null;
      if (geometry) { shapes.push({ type: 'Feature', properties, geometry }); spot = spot || middle(geometry); } else if (spot) {
        points.push({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: spot } });
        // In 3D a point is a round tower; the second one at the same place stands inside the first, narrower.
        const same = points.filter((other) => other.geometry.coordinates.join() === spot.join()).length;
        shapes.push({ type: 'Feature', properties: { ...properties, round: 1 }, geometry: MKNexus.SeasonShapes.disc(spot, (unit.parent ? 6 : 25) / same) });
      }
      if (!spot || !on) return;
      goal.set(unit.id, [stand + ((figure[1] || 0) / peak) * tall, stand + (planOf(unit) / peak) * tall]);
      const planned = waiting && planOf(unit);
      const words = `<div data-id="${unit.id}"><span dir="auto">${esc(S.name(unit))}</span><b style="color:${level === 'none' ? EDGE.none : tone}">${planned ? (planned < 1000 ? fmt(planned) : `${Number((planned / 1000).toPrecision(3))}K`) : figure[1] == null ? '—' : p == null ? `${fmt(figure[1])} t` : pctText(p)}</b>${!waiting && diff(figure) ? `<small>${diff(figure)}</small>` : ''}</div>`;
      const before = !geometry && shared.get(spot.join());
      if (before) { before.classList.add('is-pair'); before.insertAdjacentHTML('beforeend', words); return; }
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `season-tag ${aside ? 'is-aside' : ''}`;
      el.style.setProperty('--tone', tone);
      el.innerHTML = words;
      if (!geometry) shared.set(spot.join(), el);
      el.addEventListener('click', (event) => { event.stopPropagation(); const id = event.target.closest('[data-id]')?.dataset.id || unit.id; if (!picking && S.departments().some((dep) => dep.id === id)) select(id); });
      el.dataset.unit = unit.id;
      el.dataset.home = solid3d ? -34 : geometry ? 0 : -Math.round(properties.radius + 26);
      const marker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(spot).addTo(map);
      marker.season = { id: unit.id, tone, tons: figure[1] || 0, tie: [0, Number(el.dataset.home)], far: false, pole: 0 };
      markers.push(marker);
    });
    map.getSource('shapes').setData({ type: 'FeatureCollection', features: shapes });
    points.sort((a, b) => b.properties.radius - a.properties.radius); // two at one place: the smaller stays visible
    map.getSource('points').setData({ type: 'FeatureCollection', features: points });
    goals = goal;
    map.setPaintProperty('glass', 'fill-extrusion-color', waiting ? '#25f08a' : '#dffdf2');
    map.setPaintProperty('glass', 'fill-extrusion-opacity', waiting ? 0.5 : 0.26);
    beacon = solid3d ? tall * 1.3 : 0;
    rise(goal);
    declutter();
    flow();
  }

  // What the map shows right now, in words beside the 3D switch.
  function drawNote(active, plan) {
    const idle = active.some((unit) => !figures()[unit.id][1]);
    $('#seasonNote').textContent = [
      waiting ? 'No deliveries yet' : '',
      waiting && plan ? `${solid3d ? 'Height and number' : 'Number'} = ${plan}, tons` : '',
      solid3d && !waiting ? 'Height = tons. Clear glass = short of plan' : '',
      idle ? `Dashed line = ${waiting ? 'route to the factory' : 'no deliveries'}` : '',
    ].filter(Boolean).join('. ');
    root.classList.toggle('is-waiting', waiting);
  }

  /* ---- Height ---- */
  // The tallest block is a fixed share of what is on screen, so it reads the same at any distance.
  function reach(units) {
    const boxes = units.map(boxOf).filter(Boolean);
    if (!boxes.length) return 1;
    const all = boxes.reduce((bounds, box) => bounds.extend(box), new maplibregl.LngLatBounds());
    return Math.hypot((all.getEast() - all.getWest()) * 99000, (all.getNorth() - all.getSouth()) * 110570) * 0.16;
  }
  function rise(goal) {
    cancelAnimationFrame(rising);
    const from = new Map([...goal.keys()].map((id) => [id, heights.get(id) || [0, 0]]));
    heights.clear();
    const LAST = 1100 + 90 * goal.size; // one after the other, like a wave
    const set = (time) => {
      let n = 0;
      goal.forEach((to, id) => {
        const t = 1 - (1 - Math.min(1, Math.max(0, (time - 90 * n) / 1100))) ** 4;
        n += 1;
        const was = from.get(id);
        const [actual, plan] = [0, 1].map((i) => was[i] + (to[i] - was[i]) * t);
        heights.set(id, [actual, plan]);
        const top = waiting ? Math.max(actual, plan) : actual; // the bright lid
        const lid = Math.max(stand * 0.2, (top - stand) * 0.015);
        map.setFeatureState({ source: 'shapes', id }, { stand: Math.min(stand, actual), actual, lid0: top, lid1: top + lid, glass0: waiting ? actual : actual + lid, glass1: waiting ? plan : Math.max(actual + lid, plan) });
      });
      hangLabels();
    };
    if (!solid3d || calm()) { set(LAST); return; }
    const start = performance.now();
    const frame = (time) => {
      set(time - start);
      if (time - start < LAST) rising = requestAnimationFrame(frame); else declutter();
    };
    set(0);
    rising = requestAnimationFrame(frame);
  }
  const hasSize = () => map.getCanvas().clientHeight > 0; // not while the other side is on screen
  const topOf = (id) => (solid3d ? Math.max(...(heights.get(id) || [0])) : 0);
  // A low block behind a high one: its label stands on a pole that clears what is in front.
  function raisePoles(view) {
    markers.forEach(({ season }, i) => {
      const ground = map.project(markers[i].getLngLat());
      season.pole = 0;
      const covered = () => { const p = lift(view, ground, topOf(season.id) + season.pole); const front = map.queryRenderedFeatures([p.x, p.y], { layers: BLOCKS })[0]; return front && front.properties.id !== season.id; };
      while (solid3d && beacon && season.pole < beacon && covered()) season.pole += beacon / 8;
    });
  }

  /* Where a point that many metres above the ground lands on the screen.
     MapLibre only projects the ground, so this redoes its camera: a point on
     the screen back to the ground plane, then up, then to the screen. */
  function camera() {
    const canvas = map.getCanvas();
    const centre = map.getCenter();
    const pitch = (map.getPitch() * Math.PI) / 180;
    return { at: map.project(centre), far: (0.5 / Math.tan((map.getVerticalFieldOfView() * Math.PI) / 360)) * canvas.clientHeight, sin: Math.sin(pitch), cos: Math.cos(pitch), metre: (512 * 2 ** map.getZoom()) / (40075016.7 * Math.cos((centre.lat * Math.PI) / 180)) };
  }
  function lift(view, ground, metres) {
    if (!metres || !view.sin) return ground;
    const up = view.at.y - ground.y;
    const y = (up * view.far) / (view.far * view.cos - up * view.sin);
    const depth = view.far + y * view.sin;
    const x = ((ground.x - view.at.x) * depth) / view.far;
    const z = metres * view.metre;
    const near = Math.max(1, depth - z * view.cos);
    return { x: view.at.x + (view.far * x) / near, y: view.at.y - (view.far * (y * view.cos + z * view.sin)) / near };
  }

  // Area-weighted middle of the largest outline.
  function middle(geometry) {
    const ring = MKNexus.Camera.ringsOf(geometry).slice().sort((a, b) => b.length - a.length)[0];
    let area = 0; let x = 0; let y = 0;
    ring.forEach(([lng, lat], i) => { const [lng2, lat2] = ring[(i + 1) % ring.length]; const cross = lng * lat2 - lng2 * lat; area += cross; x += (lng + lng2) * cross; y += (lat + lat2) * cross; });
    return area ? [x / (3 * area), y / (3 * area)] : ring[0];
  }

  /* ---- Labels ----
     Every department counts here, so a label without room is moved, never
     hidden: to the nearest free spot, tied to its place by a thin line. */
  // Keeps each label at its distance from its place, or from the top of its block, while things move.
  function hangLabels() {
    if (!hasSize()) return;
    root.style.setProperty('--north', `${-map.getBearing()}deg`);
    const view = camera();
    const base = map.project(FACTORY);
    const light = lift(view, base, beacon);
    factory.setOffset([light.x - base.x, light.y - base.y]);
    markers.forEach((marker) => {
      const ground = map.project(marker.getLngLat());
      const top = lift(view, ground, topOf(marker.season.id) + marker.season.pole);
      marker.season.top = top;
      marker.setOffset([top.x - ground.x + marker.season.tie[0], top.y - ground.y + marker.season.tie[1]]);
    });
    paintSky();
  }
  function inside(ring, x, y) {
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) if ((ring[i][1] > y) !== (ring[j][1] > y) && x < ((ring[j][0] - ring[i][0]) * (y - ring[i][1])) / (ring[j][1] - ring[i][1]) + ring[i][0]) hit = !hit;
    return hit;
  }
  const side = (a, b, c) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  const crossing = ([a, b], [c, d]) => side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b);
  // [distance, direction], nearest first; turning away from straight out costs a little.
  const TRIES = Array.from({ length: 18 * 16 }, (_, i) => [46 + Math.floor(i / 16) * 16, i % 16]).sort((a, b) => a[0] + a[1] * 12 - b[0] - b[1] * 12);
  function declutter() {
    if (!mapReady || !hasSize() || map.isMoving()) return; // moveend comes back here
    const narrow = !wideScreen();
    // In 3D a label stands above its block, so what lies behind it does not matter.
    const areas = solid3d ? [] : onMap().filter((unit) => shapeOf(unit)).map((unit) => ({ id: unit.id, rings: MKNexus.Camera.ringsOf(shapeOf(unit)).map((ring) => ring.map((point) => { const p = map.project(point); return [p.x, p.y]; })) }));
    const canvas = map.getContainer();
    const frame = canvas.getBoundingClientRect();
    const scale = frame.width / canvas.offsetWidth || 1;
    const edge = (selector, where, from) => (root.querySelector(selector).getBoundingClientRect()[where] - frame[from]) / scale;
    const room = narrow ? [0, canvas.offsetWidth, 0] : [edge('.season-left', 'right', 'left'), edge('.season-right', 'left', 'left'), edge('.season-top', 'bottom', 'top')];
    const view = camera();
    raisePoles(view);
    const spots = markers.map((marker) => lift(view, map.project(marker.getLngLat()), topOf(marker.season.id) + marker.season.pole));
    const sign = lift(view, map.project(FACTORY), beacon);
    const placed = [{ x: sign.x - 17, y: sign.y - 17, w: 34, h: 34 }, ...(MKNexus.ScreenFit.layoutWidth() > 1500 ? [{ x: sign.x - 70, y: sign.y + 18, w: 140, h: 20 }] : [])];
    if (solid3d) { const box = root.querySelector('.season-turn').getBoundingClientRect(); placed.push({ x: (box.left - frame.left) / scale, y: (box.top - frame.top) / scale, w: box.width / scale, h: box.height / scale }); }
    const lines = [];
    const corners = areas.length ? areas.flatMap((area) => area.rings.flat()).map(([x]) => x) : spots.map((p) => p.x);
    const middleX = corners.length ? (Math.min(...corners) + Math.max(...corners)) / 2 : 0;
    markers.forEach((marker, i) => {
      const el = marker.getElement();
      const at = spots[i];
      const w = el.offsetWidth; const h = el.offsetHeight;
      const home = Number(el.dataset.home); // a circle's or a block's label sits above it, an area's on it
      if (at.x < room[0] - 20 || at.x > room[1] + 20 || at.y < room[2] - 20) { marker.season.tie = [0, home]; marker.season.far = false; return; } // its place is out of view
      const own = el.dataset.unit;
      // On its own area, or on open ground: never on a neighbour.
      const onOthers = (x, y) => [0.1, 0.5, 0.9].some((a) => [0.15, 0.5, 0.85].some((b) => areas.some((area) => (area.id !== own || x !== at.x - w / 2) && area.rings.some((ring) => inside(ring, x + w * a, y + h * b)))));
      const bad = (dx, dy, loose = false) => {
        const x = at.x + dx - w / 2; const y = at.y + dy - h / 2;
        if (x < room[0] + 4 || x + w > room[1] - 4 || y < room[2] + 4) return true;
        if (onOthers(x, y)) return true;
        if (placed.some((o) => x < o.x + o.w + 5 && x + w + 5 > o.x && y < o.y + o.h + 5 && y + h + 5 > o.y)) return true;
        return !loose && spots.some((p, j) => j !== i && p.x > x - 8 && p.x < x + w + 8 && p.y > y - 8 && p.y < y + h + 8);
      };
      let best = [0, home];
      let moved = false;
      if (bad(0, home)) {
        const start = at.x > middleX ? 0 : Math.PI; // outwards: east of the middle goes east, west goes west
        // A tight corner: rather a line that crosses another than a label on a label.
        for (const strict of [true, false]) {
          if (moved) break;
          for (const [far, way] of TRIES) {
            if (solid3d && strict && far > 110) continue; // rather near its block than far away
            const angle = start + (way % 2 ? 1 : -1) * Math.ceil(way / 2) * (Math.PI / 8);
            const dx = Math.cos(angle) * (far + w / 2 - 20); const dy = Math.sin(angle) * far;
            const tie = [at, { x: at.x + dx, y: at.y + dy }];
            const over = [0.2, 0.35, 0.5, 0.65, 0.8].some((t) => placed.some((o) => at.x + dx * t > o.x && at.x + dx * t < o.x + o.w && at.y + dy * t > o.y && at.y + dy * t < o.y + o.h));
            if (!bad(dx, dy, !strict && solid3d) && (!strict || (!over && !lines.some((other) => crossing(tie, other))))) { best = [dx, dy]; lines.push(tie); moved = true; break; }
          }
        }
      }
      marker.season.tie = best;
      marker.season.far = moved || solid3d; // needs its line
      placed.push({ x: at.x + best[0] - w / 2, y: at.y + best[1] - h / 2, w, h });
    });
    hangLabels();
  }

  /* ---- The drawing over the map: label lines, and beet on its way to the factory ----
     One small canvas; the map under it is not redrawn for it. The flow runs
     for a while after something changes, all the time in the meeting, and
     never in a hidden tab. */
  let sky = null;
  let flowing = 0;
  let flowUntil = 0;
  let painted = 0;
  function flow() {
    if (!mapReady || calm()) return;
    flowUntil = performance.now() + 25000;
    if (flowing) return;
    const frame = (time) => {
      if (!isOpen() || !root.isConnected || (step < 0 && time > flowUntil)) { flowing = 0; paintSky(); return; }
      if (time - painted > 30 && !map.isMoving()) paintSky();
      flowing = requestAnimationFrame(frame);
    };
    flowing = requestAnimationFrame(frame);
  }
  function paintSky() {
    if (!sky || !hasSize()) return;
    painted = performance.now();
    const box = map.getContainer();
    const dense = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(box.offsetWidth * dense); const h = Math.round(box.offsetHeight * dense);
    if (sky.width !== w || sky.height !== h) { sky.width = w; sky.height = h; }
    const g = sky.getContext('2d');
    g.setTransform(dense, 0, 0, dense, 0, 0);
    g.clearRect(0, 0, box.offsetWidth, box.offsetHeight);
    const view = camera();
    const to = map.project(FACTORY);
    const most = Math.max(1, ...markers.map((marker) => marker.season.tons));
    const run = flowing ? painted / 1000 : 0;
    if (flowing && solid3d) { // rings spreading over the ground from the factory
      for (let k = 0; k < 3; k += 1) {
        const t = (run * 0.22 + k / 3) % 1;

        g.globalAlpha = (1 - t) ** 2 * 0.8; g.strokeStyle = EDGE.none; g.lineWidth = 2.2 - t;
        g.beginPath();
        MKNexus.SeasonShapes.disc(FACTORY, 6 + t * 70).coordinates[0].forEach((point, i) => { const p = map.project(point); if (i) g.lineTo(p.x, p.y); else g.moveTo(p.x, p.y); });
        g.stroke();
      }
    }
    if (beacon) { // the beam under the factory sign
      const head = lift(view, to, beacon);
      const beam = g.createLinearGradient(head.x, head.y, to.x, to.y);
      beam.addColorStop(0, 'rgba(196, 255, 233, 0.95)'); beam.addColorStop(1, 'rgba(196, 255, 233, 0.05)');
      [[9, 0.22], [2, 1]].forEach(([width, alpha]) => { g.globalAlpha = alpha; g.strokeStyle = beam; g.lineWidth = width; g.beginPath(); g.moveTo(head.x, head.y); g.lineTo(to.x, to.y); g.stroke(); });
    }
    markers.forEach((marker, n) => {
      const { tons, tone, top, tie, far, pole } = marker.season;
      if (pole && top) {
        const foot = lift(view, map.project(marker.getLngLat()), topOf(marker.season.id));
        const fade = g.createLinearGradient(top.x, top.y, foot.x, foot.y);
        fade.addColorStop(0, 'rgba(255, 255, 255, 0.9)'); fade.addColorStop(0.8, 'rgba(255, 255, 255, 0)'); // it goes behind
        g.globalAlpha = 1; g.strokeStyle = fade; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(top.x, top.y); g.lineTo(foot.x, foot.y); g.stroke();
      }
      if (far && top) {
        g.globalAlpha = 0.75; g.strokeStyle = '#ffffff'; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(top.x, top.y); g.lineTo(top.x + tie[0], top.y + tie[1]); g.stroke();
        g.globalAlpha = 1; g.fillStyle = '#ffffff';
        g.beginPath(); g.arc(top.x, top.y, 2.2, 0, 7); g.fill();
      }
      const from = map.project(marker.getLngLat());
      const dx = to.x - from.x; const dy = to.y - from.y;
      const long = Math.hypot(dx, dy);
      if (long < 40) return; // next to the factory: no room for a line
      // An arch: up in 3D, sideways when flat.
      const start = topOf(marker.season.id);
      const arch = (long / view.metre) * 0.28;
      const bow = (1 - view.sin) * 0.14;
      const at = (t) => {
        const swell = 4 * t * (1 - t);
        return lift(view, { x: from.x + dx * t - dy * bow * swell, y: from.y + dy * t + dx * bow * swell }, solid3d ? start * (1 - t) + beacon * t + arch * swell : 0);
      };
      const share = Math.sqrt(tons / most);
      const path = new Path2D();
      for (let i = 0; i <= 36; i += 1) { const p = at(i / 36); if (i) path.lineTo(p.x, p.y); else path.moveTo(p.x, p.y); }
      g.strokeStyle = tons ? tone : EDGE.none;
      if (!tons) { // nothing on the road: only the route
        g.globalAlpha = 0.14; g.lineWidth = 6; g.stroke(path);
        g.globalAlpha = 0.85; g.lineWidth = 1.7; g.setLineDash([8, 8]); g.lineDashOffset = -run * 24; g.stroke(path); g.setLineDash([]);
        return;
      }
      g.globalAlpha = 0.2; g.lineWidth = 6 + 5 * share; g.stroke(path);
      g.globalAlpha = 0.85; g.lineWidth = 1.5 + 1.8 * share; g.stroke(path);
      if (!flowing) return;
      const count = 1 + Math.round(4 * share); // more tons, more trucks on the way
      for (let k = 0; k < count; k += 1) {
        const head = (run * (90 / (long + 260)) + k / count + n * 0.17) % 1;
        for (let tail = 0; tail < 7; tail += 1) {
          const t = head - tail * 0.011;
          if (t < 0) break;
          const p = at(t);
          g.globalAlpha = (1 - tail / 7) * Math.min(1, head * 8, (1 - head) * 8);
          g.fillStyle = tail ? tone : '#ffffff';
          g.beginPath(); g.arc(p.x, p.y, (tail ? 3.6 : 3.8) * (1 - tail * 0.1), 0, 7); g.fill();
        }
      }
    });
    g.globalAlpha = 1;
  }

  /* MapLibre fits a box as if seen from straight above. Seen at an angle the
     near side is larger and the blocks need room above the ground, so this
     projects the outlines and the tops of the blocks itself and moves the
     camera until they fill the space between the panels. */
  function fit(duration = 1200) {
    if (!mapReady) return;
    const unit = openId && S.units.find((item) => item.id === openId);
    const placed = (units) => units.filter((item) => boxOf(item));
    let units = unit ? placed([unit, ...S.children(unit.id)]) : [];
    if (!units.length) units = placed(S.departments().filter(inSector)); // also for a department with no place yet
    if (!units.length) return;
    moved = false;
    const frame = map.getContainer();
    const [w, h] = [frame.offsetWidth, frame.offsetHeight];
    const edge = (selector) => root.querySelector(selector).offsetWidth + 50;
    const pad = !wideScreen() ? { top: 40, bottom: 34, left: 34, right: 34 } : { top: solid3d ? 135 : 100, bottom: step >= 0 ? 190 : 84, left: edge('.season-left'), right: edge('.season-right') };
    const turned = ((solid3d ? turn : 0) * Math.PI) / 180;
    const pitch = solid3d ? 54 : 0;
    const [sin, cos] = [Math.sin((pitch * Math.PI) / 180), Math.cos((pitch * Math.PI) / 180)];
    const far = (0.5 / Math.tan((map.getVerticalFieldOfView() * Math.PI) / 360)) * h;
    const points = units.flatMap((item) => {
      const geometry = shapeOf(item);
      const [[west, south], [east, north]] = boxOf(item);
      const ring = geometry ? MKNexus.Camera.ringsOf(geometry).flat() : [[west, south], [east, south], [east, north], [west, north]];
      const top = solid3d ? Math.max(...(goals.get(item.id) || [0])) : 0;
      return ring.flatMap((point) => {
        const { x, y } = maplibregl.MercatorCoordinate.fromLngLat(point);
        const at = [x * Math.cos(turned) + y * Math.sin(turned), y * Math.cos(turned) - x * Math.sin(turned)];
        return top ? [[...at, 0], [...at, top]] : [[...at, 0]];
      });
    });
    if (beacon && !unit) { const { x, y } = maplibregl.MercatorCoordinate.fromLngLat(FACTORY); points.push([x * Math.cos(turned) + y * Math.sin(turned), y * Math.cos(turned) - x * Math.sin(turned), beacon]); }
    const mean = (i) => points.reduce((sum, point) => sum + point[i], 0) / points.length;
    let [x, y, world] = [mean(0), mean(1), 512 * 2 ** 5];
    const centre = () => new maplibregl.MercatorCoordinate(x * Math.cos(turned) - y * Math.sin(turned), x * Math.sin(turned) + y * Math.cos(turned)).toLngLat();
    for (let round = 0; round < 24; round += 1) {
      const metre = world / (40075016.7 * Math.cos((centre().lat * Math.PI) / 180));
      let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
      points.forEach(([px, py, metres]) => {
        const up = (y - py) * world; const z = metres * metre;
        const depth = Math.max(far * 0.2, far + up * sin - z * cos);
        const sx = (far * (px - x) * world) / depth; const sy = (-far * (up * cos + z * sin)) / depth;
        left = Math.min(left, sx); right = Math.max(right, sx); top = Math.min(top, sy); bottom = Math.max(bottom, sy);
      });
      x += ((left + right) / 2 - (pad.left - pad.right) / 2) / world;
      y += ((top + bottom) / 2 - (pad.top - pad.bottom) / 2) / world / cos;
      world = Math.min(512 * 2 ** 9.5, world * Math.min((w - pad.left - pad.right) / (right - left), (h - pad.top - pad.bottom) / (bottom - top)) ** 0.7);
    }
    map.easeTo({ center: centre(), zoom: Math.log2(world / 512), bearing: solid3d ? turn : 0, pitch, duration: calm() ? 0 : duration, easing: (t) => 1 - (1 - t) ** 3 });
  }

  /* ---- Words --------------------------------------------------------------- */
  // What a manager would ask first, worked out from the figures.
  const who = (dep) => `<bdi>${esc(S.name(dep))}</bdi>`; // an Arabic name must not reorder the sentence
  function keyPoints() {
    const list = deps().filter((dep) => dep.inTotal);
    const out = [];
    const short = list.filter((dep) => now.ctd[dep.id][0] && (now.ctd[dep.id][1] || 0) < now.ctd[dep.id][0]).sort((a, b) => gap(a, now.ctd) - gap(b, now.ctd));
    if (period === 'day') {
      const received = list.filter((dep) => now.day[dep.id][1]).sort((a, b) => now.day[b.id][1] - now.day[a.id][1]);
      const planned = list.filter((dep) => now.day[dep.id][0]);
      if (!received.length) out.push(['none', 'No deliveries recorded for this day.']);
      else out.push(['good', received.length === 1 ? `All deliveries came from ${who(received[0])}: ${fmt(now.day[received[0].id][1])} t.` : `${who(received[0])} delivered the most: ${fmt(now.day[received[0].id][1])} t.`]);
      const missed = planned.filter((dep) => S.level(pct(now.day[dep.id])) === 'bad').sort((a, b) => gap(a, now.day) - gap(b, now.day));
      if (missed.length && received.length) out.push(['bad', `${missed.length} of ${planned.length} departments missed the day’s plan; the largest gap is ${who(missed[0])}, ${fmt(-gap(missed[0], now.day))} t.`]);
    }
    if (short[0]) { const p = pct(now.ctd[short[0].id]); out.push([S.level(p), `${who(short[0])} has the largest shortfall to date: ${fmt(-gap(short[0], now.ctd))} t (${pctText(p)} of plan).`]); }
    if (period === 'ctd') {
      if (short[1]) { const p = pct(now.ctd[short[1].id]); out.push([S.level(p), `${who(short[1])} is ${fmt(-gap(short[1], now.ctd))} t short, at ${pctText(p)} of plan.`]); }
      const ahead = list.filter((dep) => now.ctd[dep.id][0]).sort((a, b) => gap(b, now.ctd) - gap(a, now.ctd))[0];
      if (ahead && gap(ahead, now.ctd) > 0) out.push(['good', `${who(ahead)} is furthest ahead: ${signed(gap(ahead, now.ctd))} t.`]);
    }
    const tare = list.map((dep) => [dep, figures()[dep.id][4]]).filter(([, v]) => v != null).sort((a, b) => b[1] - a[1]);
    if (tare.length > 1) out.push(['none', `${who(tare[0][0])} has the highest tare: ${rate(tare[0][1])}.`]);
    const sugar = list.map((dep) => [dep, figures()[dep.id][3]]).filter(([, v]) => v != null).sort((a, b) => b[1] - a[1]);
    if (sugar.length > 1) out.push(['none', `${who(sugar[0][0])} has the highest sugar: ${rate(sugar[0][1])}.`]);
    return out;
  }
  const gap = (dep, values) => (values[dep.id][1] || 0) - (values[dep.id][0] || 0);
  const comingPlans = () => [1, 2].map((by) => { const day = S.shift(date, by); return [day, S.total(S.dayFigures(day), sector)[0]]; }).filter(([, plan]) => plan);

  function trend() {
    const list = S.realDays().filter((day) => day <= date).slice(-14).map((day) => [day, ...S.total(S.dayFigures(day), sector)]);
    if (list.length < 2) return '';
    const top = Math.max(1, ...list.flatMap(([, plan, actual]) => [plan || 0, actual || 0]));
    return `<div class="season-trend"><h3>Daily tons, last ${list.length} days</h3><div class="season-trend__bars" role="img" aria-label="Daily actual tons against plan">${list.map(([day, plan, actual]) => `<button type="button" data-date="${day}" class="${day === date ? 'is-active' : ''}" title="${S.label(day)}: ${fmt(actual)} t of ${fmt(plan)} t plan (${pctText(S.percent(actual, plan))})" aria-label="${S.label(day)}: ${fmt(actual)} tons of ${fmt(plan)} planned"><b style="height:${((actual || 0) / top) * 100}%"></b>${plan ? `<u style="bottom:${(plan / top) * 100}%"></u>` : ''}</button>`).join('')}</div><div class="season-row"><span>${S.label(list[0][0])}</span><span>White line = plan</span><span>${S.label(date)}</span></div></div>`;
  }

  /* ---- Draw ---------------------------------------------------------------- */
  function drawStatus() { const el = root?.querySelector('#seasonStatus'); if (el) el.textContent = status; }

  function draw() {
    if (!root) return;
    root.querySelectorAll('[data-period]').forEach((button) => button.classList.toggle('is-active', button.dataset.period === period));
    root.querySelectorAll('[data-sector]').forEach((button) => button.classList.toggle('is-active', button.dataset.sector === sector));
    $('#seasonDate').textContent = S.label(date, true);
    $('#seasonDateInput').value = date;
    drawEmpty();
    if (openId && !S.units.some((unit) => unit.id === openId)) openId = null;

    const total = S.total(figures(), sector);
    const toDate = S.total(now.ctd, sector);
    const seasonPlan = S.totalSeasonPlan(sector);
    const p = pct(total);
    const coming = comingPlans();
    const tile = (label, value) => `<div><span>${label}</span><b>${value}</b></div>`;
    $('#seasonFigures').innerHTML = `<p class="season-label">${period === 'day' ? `Received in 24 hours, ${S.label(date)}` : `Received up to ${S.label(date)}`}</p>
      <p class="season-big">${fmt(total[1])} <small>t</small></p>
      <p class="season-state"><i class="season-dot is-${S.level(p)}"></i>${p == null ? 'No plan entered' : `${pctText(p)} of plan · ${WORD[S.level(p)]}`}</p>${bar(p)}
      <div class="season-row"><span>Plan ${fmt(total[0])} t</span><span>${total[0] == null ? '' : `${signed((total[1] || 0) - total[0])} t`}</span></div>
      <div class="season-tiles">${tile('Trucks', fmt(total[2]))}${tile('Average load', total[2] && total[1] ? `${(total[1] / total[2]).toFixed(1)} t` : '—')}${tile('Sugar', rate(total[3]))}${tile('Tare', rate(total[4]))}${period === 'day' ? tile('Campaign to date', fmt(toDate[1])) + tile('Campaign vs plan', pctText(pct(toDate))) : tile('Pre-season plan', fmt(seasonPlan)) + tile('Of pre-season plan', pctText(S.percent(toDate[1], seasonPlan)))}</div>
      ${coming.length ? `<p class="season-next"><i class="fa-regular fa-calendar"></i> Planned next: ${coming.map(([day, plan]) => `<b>${fmt(plan)} t</b> on ${S.label(day)}`).join(', ')}</p>` : ''}
      <div class="season-points"><h3>Key points</h3>${keyPoints().map(([level, words]) => `<p style="border-color:${COLOR[level]}">${words}</p>`).join('') || '<p>Nothing to report yet.</p>'}</div>${trend()}
      <p class="season-status"><span id="seasonStatus">${esc(status)}</span></p>`;
    drawList(total);
    drawMap();
  }

  function drawList(total) {
    const values = figures();
    const scroll = root.querySelector('.season-list')?.scrollTop || 0;
    const kidRow = (kid) => {
      const v = values[kid.id];
      const p = v[0] ? pct(v) : period === 'ctd' ? S.percent(v[1], kid.plan) : null;
      return `<li class="season-kid"><span dir="auto">${esc(S.name(kid))}</span><span>${fmt(v[1])} t${diff(v) ? ` · ${diff(v)}` : ''}${p == null ? '' : ` · <i class="season-dot is-${S.level(p)}"></i><b>${pctText(p)}</b>${v[0] ? '' : ' of pre-season'}`}${quality(v) ? `<small>${quality(v)}</small>` : ''}</span></li>`;
    };
    const row = (dep) => {
      const v = values[dep.id];
      const p = pct(v);
      const kids = S.children(dep.id).filter((kid) => !kid.closed || now.ctd[kid.id].some((x) => x != null)).sort((a, b) => (dep.sector === 'mech' ? (values[b.id][1] || 0) - (values[a.id][1] || 0) : a.order - b.order));
      const isOpenRow = openId === dep.id;
      const noPlace = !shapeOf(dep) && dep.lat == null;
      return `<li><button type="button" class="season-dep ${isOpenRow ? 'is-active' : ''}" data-unit="${dep.id}" aria-expanded="${isOpenRow}">
        <span class="season-dep__top"><span dir="auto"><b>${esc(S.name(dep))}</b>${dep.ar && dep.en ? ` <small dir="auto">${esc(dep.en)}</small>` : ''}</span><b>${v[1] == null ? '—' : fmt(v[1])}</b></span>
        ${v[1] == null && v[0] == null ? '<span class="season-row"><span>No deliveries</span></span>' : `${bar(p)}<span class="season-row"><span>Plan ${fmt(v[0])} · ${fmt(v[2])} trucks</span><span class="season-pct">${diff(v) ? `<b class="season-diff">${diff(v)}</b>` : ''}<i class="season-dot is-${S.level(p)}"></i>${pctText(p)}</span></span>`}${quality(v) ? `<span class="season-row season-quality">${quality(v)}</span>` : ''}</button>
        ${isOpenRow ? `<ul class="season-kids">${kids.map(kidRow).join('') || `<li class="season-kid season-muted">${dep.sector === 'mech' ? 'No farmers added yet' : 'No areas inside it'}</li>`}${noPlace ? '<li class="season-kid season-muted">Not placed on the map yet (Departments)</li>' : ''}</ul>` : ''}</li>`;
    };
    const block = (key) => {
      const list = deps().filter((dep) => dep.sector === key && dep.inTotal);
      if (!list.length) return '';
      const sum = S.total(values, key);
      return `<li class="season-row season-head"><span>${SECTOR[key]}</span><span>${fmt(sum[1])} t${diff(sum) ? ` · <b>${diff(sum)}</b>` : ''} · ${pctText(pct(sum))}</span></li>${list.map(row).join('')}`;
    };
    const outside = deps().filter((dep) => !dep.inTotal);
    $('#seasonList').innerHTML = `<h2>Departments against plan</h2><ul class="season-list">${block('trad')}${block('mech')}${outside.length ? `<li class="season-row season-head"><span>Not in the total</span></li>${outside.map(row).join('')}` : ''}</ul>
      <div class="season-total"><span>${sector === 'all' ? 'OBS grand total' : `${SECTOR[sector]} total`}</span><span>${fmt(total[1])} t · ${pctText(pct(total))}${diff(total) ? `<small>${diff(total)} against plan</small>` : ''}${quality(total) ? `<small>${quality(total)}</small>` : ''}</span></div>`;
    const ul = $('.season-list');
    ul.scrollTop = scroll;
    const active = ul.querySelector('.season-dep.is-active')?.closest('li');
    if (active && (active.offsetTop + active.offsetHeight > ul.offsetTop + ul.scrollTop + ul.clientHeight || active.offsetTop - ul.offsetTop < ul.scrollTop)) ul.scrollTop = active.offsetTop - ul.offsetTop - 60;
  }

  function drawEmpty() {
    const el = $('#seasonEmpty');
    const empty = !S.units.length;
    el.hidden = !empty;
    root.classList.toggle('is-empty', empty);
    if (!empty) return;
    el.innerHTML = `<h2>Set up the season</h2><p>The Daily report has its own departments, separate from the season results. Start from the list in the 2026 report and change what you need: names, new departments, farmers.</p>
      <label>Season name<input id="seasonName" value="${new Date().getFullYear()}" maxlength="30"></label>
      <div><button type="button" class="btn btn--primary" data-go="starter"><span>Use the 2026 list</span></button><button type="button" class="btn btn--ghost" data-go="blank">Start empty</button></div>${status ? `<small>${esc(status)}</small>` : ''}`;
  }

  /* ---- Actions ------------------------------------------------------------- */
  function setDate(next) { date = next; compute(); draw(); }
  function select(id) { openId = openId === id ? null : id; draw(); fit(); }

  function openUnits(season, units, isNew) {
    F.openUnits(root, { season, units, isNew, pickPoint: startPicking, onSaved: () => { compute(); draw(); fit(); } });
  }
  function startPicking(name, done) {
    picking = done;
    root.classList.add('is-picking');
    const el = $('#seasonPick');
    el.hidden = false;
    el.innerHTML = `<span>Click the place of <b dir="auto">${esc(name)}</b> on the map</span><button type="button" data-go="cancel-pick">Cancel</button>`;
  }
  function stopPicking(point) {
    if (!picking) return;
    const done = picking;
    picking = null;
    root.classList.remove('is-picking');
    $('#seasonPick').hidden = true;
    done(point);
  }
  function seasonMenu() {
    // One season: its departments. Several, or a new one: ask which.
    const el = $('#seasonPick');
    if (!el.hidden) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `<label>Season <select data-season>${S.seasons.map((name) => `<option ${name === S.season ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label><button type="button" data-go="edit-units">Edit departments</button><button type="button" data-go="new-season">New season</button><button type="button" data-go="close-menu">Close</button>`;
    el.querySelector('[data-season]').addEventListener('change', (event) => { el.hidden = true; openId = null; refresh(event.target.value).then(() => fit()); });
  }

  function onClick(event) {
    const button = event.target.closest('button');
    if (!button || button.closest('.geo-data')) return;
    root.style.setProperty('--season-y', `${Math.max(0, root.getBoundingClientRect().top)}px`); // on a phone, forms open below the top bar
    const { shift, go } = button.dataset;
    if (shift) setDate(S.shift(date, Number(shift)));
    else if (button.dataset.date) setDate(button.dataset.date);
    else if (button.dataset.period) { period = button.dataset.period; draw(); }
    else if (button.dataset.sector) { sector = button.dataset.sector; openId = null; draw(); fit(); }
    else if (button.dataset.unit) select(button.dataset.unit);
    else if (button.dataset.rotate) rotate(Number(button.dataset.rotate));
    else if (button.dataset.view) setView(button.dataset.view === '3d');
    else if (go === 'day') F.openDay(root, { date, onSaved: (day) => { if (day !== S.OPENING && day <= S.today()) date = day; compute(); draw(); } });
    else if (go === 'units') seasonMenu();
    else if (go === 'edit-units') { $('#seasonPick').hidden = true; openUnits(S.season, S.units); }
    else if (go === 'new-season') {
      $('#seasonPick').hidden = true;
      const name = (window.prompt('Name of the new season. Its departments are copied from this one and its figures start empty.', String(new Date().getFullYear() + 1)) || '').trim();
      if (!name) return;
      if (S.seasons.includes(name)) { MKNexus.Toast.error('There is already a season with this name.'); return; }
      openUnits(name, F.copyForNewSeason(), true);
    } else if (go === 'close-menu') $('#seasonPick').hidden = true;
    else if (go === 'cancel-pick') stopPicking(null);
    else if (go === 'starter' || go === 'blank') openUnits($('#seasonName').value.trim() || String(new Date().getFullYear()), go === 'starter' ? F.starter() : [], go === 'starter');
    else if (go === 'present') { if (step >= 0) goStep(step + 1); else startMeeting(); }
    else if (go === 'stop') endMeeting();
    else if (go === 'prev') goStep(step - 1);
    else if (go === 'picture') openPicture();
  }

  /* ---- Meeting: one click, one point ---------------------------------------- */
  let steps = [];
  function planMeeting() {
    const has = (key) => S.departments().some((dep) => dep.sector === key && dep.inTotal && now.ctd[dep.id][1] != null);
    const line = (values) => `${fmt(values[1])} t · ${pctText(pct(values))} of plan${values[0] == null ? '' : ` · ${signed((values[1] || 0) - values[0])} t`}${quality(values) ? ` · ${quality(values)}` : ''}`;
    const view = (p, s, id = null) => { period = p; sector = s; openId = id; };
    const worst = S.departments().filter((dep) => dep.inTotal && now.ctd[dep.id][0] && S.level(pct(now.ctd[dep.id])) !== 'good').sort((a, b) => gap(a, now.ctd) - gap(b, now.ctd)).slice(0, 2);
    const received = S.total(now.day);
    sector = 'all';
    const coming = comingPlans();
    return [
      [() => view('day', 'all'), `Last 24 hours, ${S.label(date)}`, `${line(received)} · ${fmt(received[2])} trucks`],
      [() => view('ctd', 'all'), 'Campaign to date', line(S.total(now.ctd))],
      ...(has('trad') && has('mech') ? ['trad', 'mech'].map((key) => [() => view('ctd', key), SECTOR[key], line(S.total(now.ctd, key))]) : []),
      ...worst.map((dep) => [() => view('ctd', 'all', dep.id), `\u2068${S.name(dep)}\u2069 needs attention`, line(now.ctd[dep.id])]),
      ...(coming.length ? [[() => view('day', 'all'), 'Coming days', coming.map(([day, plan]) => `${S.label(day)}: ${fmt(plan)} t planned`).join(' · ')]] : []),
    ];
  }
  function startMeeting() {
    steps = planMeeting();
    MKNexus.GeoModule.setPresentation(true);
    goStep(0);
  }
  function goStep(next) {
    if (next < 0) return;
    if (next >= steps.length) { endMeeting(); return; }
    step = next;
    turn = TURNS[step % TURNS.length];
    const [view, title, words] = steps[step];
    view();
    draw();
    const el = $('#seasonCaption');
    el.hidden = false;
    el.innerHTML = `<small>${step + 1} / ${steps.length}</small><h2>${esc(title)}</h2><p>${words}</p><div><button type="button" data-go="prev" ${step ? '' : 'disabled'}>Back</button><button type="button" class="is-primary" data-go="present">${step === steps.length - 1 ? 'Finish' : 'Next'}</button><button type="button" data-go="stop">Exit</button></div>`;
    fit();
  }
  function endMeeting() {
    if (step < 0) return;
    step = -1;
    $('#seasonCaption').hidden = true;
    turn = TURNS[0];
    sector = 'all';
    openId = null;
    if (host.classList.contains('is-presentation')) MKNexus.GeoModule.setPresentation(false);
    draw();
    fit();
  }
  function onKey(event) {
    if (!isOpen() || !root.isConnected || event.target.matches?.('input, select, textarea')) return;
    if (event.key === 'Escape') { if (picking) stopPicking(null); else if (root.querySelector('.season-picture')) closePicture(); else endMeeting(); }
    if (step < 0) return;
    if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') { event.preventDefault(); goStep(step + 1); }
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); goStep(step - 1); }
  }

  /* ---- Report picture --------------------------------------------------------
     Drawn from the figures, not captured from the screen, so it is sharp and
     the same on every device. Always wider than tall: the day and the campaign
     share one row per department. With areas there are twice the rows, so it
     shows one of the two, in two columns. */
  let detailed = false;
  let part = 'day'; // with areas: day | ctd
  function picture() {
    // Two more columns in a table that has sugar or tare; without them the picture keeps its size.
    const more = (values) => (S.departments().some((dep) => [dep, ...S.children(dep.id)].some((unit) => values[unit.id][3] != null || values[unit.id][4] != null)) ? 270 : 0);
    const [moreDay, moreCtd] = [more(now.day), more(now.ctd)];
    const W = detailed ? 2100 + 2 * (part === 'day' ? moreDay : moreCtd) : 1900 + moreDay + moreCtd;
    const M = 32;
    const out = [];
    const text = (x, y, value, size, { fill = '#f1f5f3', weight = 500, anchor = 'start', rtl = false } = {}) => out.push(`<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}"${rtl ? ' direction="rtl"' : ''}>${esc(String(value))}</text>`);
    const box = (x, y, w, h, fill, r = 0) => out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`);
    const arabic = /[\u0600-\u06FF]/;
    const has = (values) => values.some((v) => v != null);
    const plan = S.totalSeasonPlan();
    const DAY = { key: 'day', title: 'Last 24 hours', values: now.day, heads: ['Plan', 'Actual', '%', 'Trucks', ...(moreDay ? ['Sugar %', 'Tare %'] : [])], more: moreDay };
    const CTD = { key: 'ctd', title: 'Campaign to date', values: now.ctd, heads: ['Plan', 'Actual', 'Variance', '%', ...(moreCtd ? ['Sugar %', 'Tare %'] : [])], more: moreCtd };
    const tables = !detailed ? [DAY, CTD] : part === 'day' ? [DAY] : [CTD];

    /* Top band: title, date and coming plans on the left, the totals beside them. */
    box(0, 0, W, 290, '#0d3328');
    text(44, 82, 'Daily Beet Report', 56, { weight: 700 });
    text(44, 146, S.label(date, true), 48, { fill: '#c4ffe9', weight: 600 });
    const coming = [1, 2].map((by) => { const day = S.shift(date, by); return [day, S.total(S.dayFigures(day))[0]]; }).filter(([, value]) => value);
    coming.forEach(([day, value], i) => text(44, 212 + i * 42, `Plan for ${S.label(day)}: ${fmt(value)} t`, 32, { fill: '#cfdcd6' }));
    const left = 580;
    const cardW = (W - left - M - 20 * (tables.length - 1)) / tables.length;
    tables.forEach(({ key, title, values }, i) => {
      const total = S.total(values);
      const p = pct(total);
      const x = left + i * (cardW + 20); const from = x + 26; const wide = cardW - 52;
      box(x, 22, cardW, 246, '#082219', 18);
      text(from, 66, title, 33, { fill: '#c4ffe9', weight: 600 });
      text(from + wide, 66, `${fmt(total[2])} trucks`, 31, { anchor: 'end', fill: '#cfdcd6' });
      text(from, 140, `${fmt(total[1])} t`, 68, { weight: 700 });
      text(from + wide, 140, pctText(p), 64, { weight: 700, anchor: 'end', fill: color(p) });
      box(from, 162, wide, 14, '#1d3a31', 7);
      box(from, 162, Math.min(wide, (wide * (p || 0)) / 130), 14, color(p), 7);
      box(from + wide / 1.3, 156, 4, 26, '#ffffff');
      text(from, 216, `Plan ${fmt(total[0])} t${total[0] == null ? '' : ` · ${signed((total[1] || 0) - total[0])} t`}`, 32, { weight: 600 });
      if (quality(total)) text(from + wide, 253, quality(total), 30, { anchor: 'end', weight: 600 });
      if (key === 'ctd' && plan) text(from, 253, `${pctText(S.percent(total[1], plan))} of pre-season plan`, 29, { fill: '#cfdcd6' });
    });

    /* Rows: every department with figures in what is shown, and the totals. */
    const rows = []; // { name, kind: dep | kid | sub | total | grand, get(values) }
    const shown = (id) => tables.some(({ values }) => has(values[id]));
    const live = S.departments().filter((dep) => shown(dep.id));
    const addDep = (dep) => {
      rows.push({ name: S.name(dep), kind: 'dep', get: (values) => values[dep.id] });
      if (detailed) S.children(dep.id).filter((kid) => shown(kid.id)).forEach((kid) => rows.push({ name: S.name(kid), kind: 'kid', get: (values) => values[kid.id] }));
    };
    ['trad', 'mech'].forEach((key) => {
      const list = live.filter((dep) => dep.sector === key && dep.inTotal);
      if (!list.length) return;
      [...new Set(list.map((dep) => dep.group || ''))].forEach((group) => {
        const members = list.filter((dep) => (dep.group || '') === group);
        members.forEach(addDep);
        if (group && members.length > 1) rows.push({ name: arabic.test(group) ? `إجمالي ${group}` : `${group} total`, kind: 'sub', get: (values) => S.total(values, key, (dep) => dep.group === group) });
      });
      rows.push({ name: `${SECTOR[key]} total`, kind: 'total', get: (values) => S.total(values, key) });
    });
    if (live.length) rows.push({ name: 'OBS grand total', kind: 'grand', get: (values) => S.total(values) });
    live.filter((dep) => !dep.inTotal).forEach(addDep);

    // x = left edge, w = width, name = right edge of the names; cols = right edges of each table's figures.
    const HIGH = detailed ? 52 : 54;
    const SIZE = detailed ? 35 : 41;
    const drawRow = (row, y, x, w, name, cols, odd) => {
      const strong = row.kind !== 'dep' && row.kind !== 'kid';
      const fill = { sub: '#12382d', total: '#1a4f40', grand: '#25735c' }[row.kind] || (row.kind === 'dep' && detailed ? '#0e2b23' : odd ? '#0a231c' : '');
      if (fill) box(x, y + 2, w, HIGH - 4, fill, 9);
      const size = row.kind === 'kid' ? SIZE - 2 : SIZE;
      const at = y + HIGH / 2 + size * 0.35;
      const ar = arabic.test(row.name);
      const inList = ar || !strong; // names line up on the right, totals on the left
      // A long name is squeezed to its column, never run into the figures.
      const fits = Math.min(size, ((name - x - 14) / Math.max(1, row.name.length)) * (ar ? 2.28 : 1.85));
      text(inList ? name - (row.kind === 'kid' ? 20 : 0) : x + 14, at, row.name, fits, { weight: row.kind === 'kid' ? 500 : 700, rtl: ar, anchor: inList && !ar ? 'end' : 'start' });
      tables.forEach(({ key, values, more: extra }, t) => {
        const v = row.get(values);
        const p = pct(v);
        const quiet = { fill: '#cfdcd6', weight: strong ? 700 : 500 };
        const tint = strong ? { good: '#8ff0c9', near: '#ffd58d', bad: '#ffb3a9', none: '#cfdcd6' }[S.level(p)] : color(p); // lighter on the green rows
        const share = [v[1] == null ? '—' : pctText(p), { fill: v[1] == null ? '#a9bdb4' : tint, weight: 700 }];
        const cells = key === 'day'
          ? [[fmt(v[0]), quiet], [fmt(v[1]), { weight: row.kind === 'kid' ? 500 : 700 }], share, [fmt(v[2]), quiet]]
          : [[fmt(v[0]), quiet], [fmt(v[1]), { weight: row.kind === 'kid' ? 500 : 700 }], [v[0] == null ? '—' : signed((v[1] || 0) - v[0]), { weight: strong ? 700 : 500 }], share];
        if (extra) cells.push(...[v[3], v[4]].map((value) => [value == null ? '—' : value.toFixed(2), quiet]));
        cells.forEach(([value, look], i) => text(cols[t][i], at, value, size, { anchor: 'end', ...look }));
      });
    };
    const head = (y, cols) => tables.forEach(({ heads }, t) => heads.forEach((title, i) => text(cols[t][i], y, title, 30, { anchor: 'end', fill: '#a9bdb4' })));

    let y = 290;
    if (!rows.length) { text(44, y + 70, 'No figures for this day.', 36, { fill: '#cfdcd6' }); y += 100; } else if (!detailed) {
      const two = (last, extra) => (extra ? [last + 135, last + 270] : []);
      const cols = [[610, 785, 915, 1045, ...two(1045, moreDay)], [...[1295, 1525, 1725, 1856].map((x) => x + moreDay), ...two(1856 + moreDay, moreCtd)]];
      text(830 + moreDay / 2, y + 46, DAY.title, 34, { weight: 700, anchor: 'middle', fill: '#c4ffe9' });
      text(1478 + moreDay + moreCtd / 2, y + 46, CTD.title, 34, { weight: 700, anchor: 'middle', fill: '#c4ffe9' });
      head(y + 86, cols);
      y += 98;
      rows.forEach((row, i) => drawRow(row, y + i * HIGH, M, W - M * 2, 430, cols, i % 2));
      box(1072 + moreDay, y - 70, 2, 70 + rows.length * HIGH, '#2c5447');
      y += rows.length * HIGH;
    } else {
      // Cut where a department starts, as near to the middle as possible.
      const cuts = rows.map((row, i) => i).filter((i) => i && rows[i].kind !== 'kid');
      const cut = cuts.reduce((best, i) => (Math.abs(i - rows.length / 2) < Math.abs(best - rows.length / 2) ? i : best), rows.length);
      const w = (W - M * 2 - 36) / 2;
      const sides = [rows.slice(0, cut), rows.slice(cut)].filter((side) => side.length);
      sides.forEach((side, s) => {
        const x = M + s * (w + 36);
        const cols = [[510, 695, 870, 986, ...(tables[0].more ? [1121, 1256] : [])].map((at) => x + at)];
        text(x + 14, y + 50, tables[0].title, 32, { weight: 700, fill: '#c4ffe9' });
        head(y + 50, cols);
        side.forEach((row, i) => drawRow(row, y + 66 + i * HIGH, x, w, x + 325, cols, i % 2));
      });
      y += 66 + Math.max(...sides.map((side) => side.length)) * HIGH;
    }

    const attention = detailed && part === 'day' ? [] : S.departments().filter((dep) => dep.inTotal && now.ctd[dep.id][0] && S.level(pct(now.ctd[dep.id])) !== 'good').sort((a, b) => gap(a, now.ctd) - gap(b, now.ctd)).slice(0, 3);
    if (attention.length) {
      y += 22;
      box(M, y, W - M * 2, 118, '#2b2012', 16);
      text(56, y + 46, 'Needs attention, to date', 32, { weight: 700, fill: '#ffd58d' });
      attention.forEach((dep, i) => text(56 + i * ((W - 112) / 3), y + 94, `\u2068${dep.en || dep.ar}\u2069: ${fmt(-gap(dep, now.ctd))} t short, ${pctText(pct(now.ctd[dep.id]))}`, 34));
      y += 118;
    }
    const H = y + 26;
    return { W, H, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="'Segoe UI', Tahoma, Arial, sans-serif"><rect width="${W}" height="${H}" fill="#071c16"/>${out.join('')}</svg>` };
  }
  function png() {
    const { W, H, svg } = picture();
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = W; canvas.height = H;
        canvas.getContext('2d').drawImage(image, 0, 0);
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The browser could not make the picture.'))), 'image/png');
      };
      image.onerror = () => reject(new Error('The browser could not draw the picture.'));
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
  }
  function openPicture() {
    closePicture();
    const el = document.createElement('div');
    el.className = 'season-picture';
    const canShare = Boolean(navigator.canShare?.({ files: [new File([''], 'a.png', { type: 'image/png' })] }));
    const canCopy = Boolean(window.ClipboardItem && navigator.clipboard?.write);
    el.innerHTML = `<div class="season-picture__view">${picture().svg}</div><div class="season-picture__side season-panel"><div class="season-seg"><button type="button" data-pic="short" class="${detailed ? '' : 'is-active'}">Departments</button><button type="button" data-pic="long" class="${detailed ? 'is-active' : ''}">With areas</button></div>${detailed ? `<div class="season-seg">${[['day', '24 hours'], ['ctd', 'To date']].map(([key, title]) => `<button type="button" data-part="${key}" class="${part === key ? 'is-active' : ''}">${title}</button>`).join('')}</div>` : ''}
      ${canShare ? '<button type="button" class="is-primary" data-pic="share"><i class="fa-solid fa-share-nodes"></i>Share</button>' : ''}${canCopy ? `<button type="button" class="${canShare ? '' : 'is-primary'}" data-pic="copy"><i class="fa-regular fa-copy"></i>Copy picture</button>` : ''}<button type="button" data-pic="save"><i class="fa-solid fa-download"></i>Download</button><button type="button" data-pic="close">Close</button></div>`;
    root.appendChild(el);
    el.addEventListener('click', async (event) => {
      if (event.target === el) { closePicture(); return; }
      const chosen = event.target.closest('[data-part]')?.dataset.part;
      if (chosen) { part = chosen; openPicture(); return; }
      const action = event.target.closest('[data-pic]')?.dataset.pic;
      if (!action) return;
      const file = `daily-report-${date}${!detailed ? '' : part === 'day' ? '-24-hours' : '-to-date'}.png`;
      try {
        if (action === 'close') closePicture();
        if (action === 'short' || action === 'long') { detailed = action === 'long'; part = period; openPicture(); }
        if (action === 'copy') { await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]); MKNexus.Toast.success('Picture copied. Paste it in WhatsApp.'); }
        if (action === 'share') await navigator.share({ files: [new File([await png()], file, { type: 'image/png' })] });
        if (action === 'save') {
          const link = document.createElement('a');
          link.href = URL.createObjectURL(await png());
          link.download = file;
          link.click();
          window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        }
      } catch (error) { if (error.name !== 'AbortError') MKNexus.Toast.error(`That didn’t work: ${error.message} Try Download.`); }
    });
  }
  function closePicture() { root.querySelector('.season-picture')?.remove(); }

  /* The module left the screen, or came back. */
  function suspend() { if (isOpen()) { endMeeting(); map?.stop(); } }
  function resume() { if (isOpen()) { requestAnimationFrame(() => map?.resize()); refresh(); } }

  return { modeSwitch, open, close, isOpen, suspend, resume, endMeeting, png, picture, get map() { return map; } };
})();
