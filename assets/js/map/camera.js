window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Camera: all cinematic movement (fly/fit/reset/idle/story)
   funnels through here so easing/duration stay consistent everywhere
   they're triggered from. Built on one reusable primitive — a camera
   timeline that chains easeTo/flyTo/fitBounds steps as promises — instead
   of ad hoc nested `.once('moveend')` callbacks. Multi-stage cinematic
   flights, Story Mode, and idle drift are all just different timelines
   built from the same primitive. */
MKNexus.Camera = (function () {
  const IDLE_TASK = 'camera-idle-drift';
  const ORBIT_TASK = 'camera-orbit';

  const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // A step normally resolves on the map's 'moveend' — but MapLibre doesn't
  // reliably fire 'moveend' for a step whose destination is (near-)
  // identical to the current camera position (e.g. re-clicking an already-
  // centered boundary). Without a fallback, that leaves the whole chained
  // promise — and with it, GeoState's pending KPI-panel update — hanging
  // forever. STEP_TIMEOUT_MS is comfortably above the longest configured
  // flight (governorate: ~450ms wind-up + 1500ms fly), so it only ever
  // fires as a safety net, never cutting a real animation short.
  const STEP_TIMEOUT_MS = 3000;

  // ---- Camera timeline primitive ------------------------------------
  // .easeTo/.flyTo/.fitBounds queue a step; each step only starts once the
  // previous one's 'moveend' has fired. .promise() resolves once every
  // queued step has settled — that's the signal callers (GeoState) wait on
  // before opening the KPI panel.
  function createTimeline(map) {
    let chain = Promise.resolve();
    function step(run) {
      chain = chain.then(() => new Promise((resolve) => {
        let settled = false;
        const finish = () => { if (settled) return; settled = true; resolve(); };
        map.once('moveend', finish);
        run();
        window.setTimeout(finish, STEP_TIMEOUT_MS);
      }));
      return api;
    }
    const api = {
      easeTo: (opts) => step(() => map.easeTo(opts)),
      flyTo: (opts) => step(() => map.flyTo(opts)),
      fitBounds: (bounds, opts) => step(() => map.fitBounds(bounds, opts)),
      promise: () => chain,
    };
    return api;
  }

  // Per-level flight time — a Governorate reads wide and deliberate, a
  // District tight and quick.
  const FLY_MS = { 'governorate-group': 1200, administration: 1000, district: 850 };

  function ringsOf(geometry) {
    if (!geometry) return [];
    return geometry.type === 'MultiPolygon' ? geometry.coordinates.map((polygon) => polygon[0]) : [geometry.coordinates[0]];
  }

  function boundsOf(...boundaries) {
    const box = { west: 180, south: 90, east: -180, north: -90 };
    boundaries.forEach((boundary) => ringsOf(boundary.geometry).forEach((ring) => ring.forEach(([lng, lat]) => {
      box.west = Math.min(box.west, lng); box.east = Math.max(box.east, lng);
      box.south = Math.min(box.south, lat); box.north = Math.max(box.north, lat);
    })));
    return box;
  }

  // Room the floating panels take, so a region lands in the part of the map
  // people can actually see instead of behind the KPI deck.
  function viewPadding(map) {
    const box = map.getContainer().getBoundingClientRect();
    // Phone: the map has the top of the screen to itself; see geo-experience.css.
    if (MKNexus.ScreenFit.layoutWidth() <= 900) return { top: 78, bottom: 64, left: 16, right: 16 };
    const edge = (selector, side) => {
      const rect = map.getContainer().parentElement?.querySelector(selector)?.getBoundingClientRect();
      if (!rect?.width) return 0;
      return side === 'left' ? rect.right - box.left : box.right - rect.left;
    };
    const left = Math.max(edge('.geo-command-deck', 'left'), 0) + 40;
    const right = Math.max(edge('.geo-side', 'right'), edge('.gis-editor__panel', 'right') < box.width / 2 ? edge('.gis-editor__panel', 'right') : 0) + 40;
    const spare = box.width - left - right;
    return spare < 260 ? { top: 60, bottom: 90, left: 40, right: 40 } : { top: 80, bottom: 110, left, right };
  }

  function fitTo(boundaries, options) {
    const map = MKNexus.MapEngine.getMap();
    if (!map || !boundaries.length) return Promise.resolve();
    stopIdleDrift();
    const { west, south, east, north } = boundsOf(...boundaries);
    const fit = { padding: viewPadding(map), bearing: 0, maxZoom: 15, ...options };
    if (prefersReducedMotion()) fit.duration = 0;
    return createTimeline(map).fitBounds([[west, south], [east, north]], fit).promise();
  }

  function pitchNow() { return MKNexus.Layers.is3D() ? 56 : 0; }

  // The whole company: every governorate on screen.
  function overview({ duration = 900 } = {}) {
    stopOrbit();
    const top = MKNexus.Boundaries.getByType('governorate-group').filter((boundary) => boundary.geometry);
    if (top.length) return fitTo(top, { duration, pitch: pitchNow(), easing: (t) => 1 - Math.pow(1 - t, 3) });
    const { center, zoomLevels } = MKNexus.Config.MAP_DEFAULTS;
    return flyTo({ center: [center.lng, center.lat], zoom: zoomLevels.company, duration });
  }

  function flyTo({ center, zoom, pitch = 0, bearing = 0, duration = 900 }) {
    const map = MKNexus.MapEngine.getMap();
    if (!map) return Promise.resolve();
    stopIdleDrift();
    return createTimeline(map)
      .flyTo({ center, zoom, pitch, bearing, duration, curve: 1.5, easing: (t) => 1 - Math.pow(1 - t, 3) })
      .promise();
  }

  function fitToBoundary(boundary, { pitch, bearing = 0, duration } = {}) {
    if (!boundary?.geometry) return Promise.resolve();
    return fitTo([boundary], { pitch: pitch ?? (MKNexus.Layers.is3D() ? 56 : 28), bearing, duration: duration ?? FLY_MS[boundary.type] ?? 1000, curve: 1.4 });
  }

  function reset({ duration = 700 } = {}) { return overview({ duration }); }

  function setPitch(pitch) {
    const map = MKNexus.MapEngine.getMap();
    map?.easeTo({ pitch, bearing: pitch ? -14 : 0, duration: prefersReducedMotion() ? 0 : 900 });
  }

  function stopOrbit() { MKNexus.AnimationTicker.unregister(ORBIT_TASK); }

  function orbit({ duration = 18000, turns = 1 } = {}) {
    const map = MKNexus.MapEngine.getMap();
    if (!map) return Promise.resolve();
    stopIdleDrift();
    stopOrbit();
    const startedAt = performance.now();
    const startBearing = map.getBearing();
    return new Promise((resolve) => {
      MKNexus.AnimationTicker.register(ORBIT_TASK, (now) => {
        const progress = Math.min((now - startedAt) / duration, 1);
        map.setBearing(startBearing + progress * 360 * turns);
        if (progress >= 1) { stopOrbit(); resolve(); }
      });
    });
  }

  // Idle ambience — presentation mode only (see geo-module.js): turning the
  // map repaints every satellite tile 60 times a second, forever.
  // While nothing is selected and the user hasn't touched
  // the map, sway the bearing a few degrees on a very slow cycle (see
  // MAP_DEFAULTS.globe in config.js) — enough to read as "alive" without
  // ever feeling like the map moved on its own. Cancelled the instant the
  // user interacts, or a real camera move (fitToBoundary/flyTo/orbit)
  // starts. Same sway works whether the camera is currently rendering the
  // globe or has already blended into flat Mercator — bearing rotation
  // isn't projection-specific.
  let idleListenersBound = false;

  function stopIdleDrift() { MKNexus.AnimationTicker.unregister(IDLE_TASK); }

  function bindIdleInterruptors(map) {
    if (idleListenersBound) return;
    idleListenersBound = true;
    ['dragstart', 'wheel', 'touchstart', 'zoomstart'].forEach((evt) => {
      map.on(evt, () => stopIdleDrift());
    });
  }

  function startIdleDrift() {
    const map = MKNexus.MapEngine.getMap();
    if (!map || prefersReducedMotion()) return;
    const globeCfg = MKNexus.Config.MAP_DEFAULTS.globe || {};
    const period = globeCfg.idleDriftPeriodMs ?? 120000;
    const sway = globeCfg.idleDriftDegrees ?? 5;
    bindIdleInterruptors(map);
    const startedAt = performance.now();
    const baseBearing = map.getBearing();
    MKNexus.AnimationTicker.register(IDLE_TASK, (now) => {
      const t = ((now - startedAt) % period) / period;
      map.setBearing(baseBearing + Math.sin(t * Math.PI * 2) * sway);
    });
  }

  // Story Mode: visit each stop, make it the selection (same behaviour as a
  // click, through GeoState), hold while the camera slowly turns, move on.
  // `onStop` lets the caller put words on screen. stopStory() ends it at any
  // point — it used to be impossible to interrupt.
  let storyToken = 0;
  let endHold = null;

  function isStoryPlaying() { return Boolean(endHold); }

  function stopStory() {
    storyToken += 1;
    stopOrbit();
    endHold?.();
  }

  async function playStory(stops, { onStop, onEnd, holdMs = 6500 } = {}) {
    const map = MKNexus.MapEngine.getMap();
    if (!map || !stops?.length) return;
    stopStory();
    const token = ++storyToken;
    const live = () => token === storyToken;
    let release;
    const cancelled = new Promise((resolve) => { release = resolve; });
    endHold = release;
    for (let index = 0; index < stops.length && live(); index += 1) {
      const { boundary } = stops[index];
      onStop?.(stops[index], index);
      if (boundary) {
        MKNexus.GeoState.select(boundary.id, { moveCamera: false });
        await Promise.race([fitToBoundary(boundary, { pitch: 52, bearing: -12, duration: 1800 }), cancelled]);
      } else {
        MKNexus.GeoState.goToOverview({ moveCamera: false });
        await Promise.race([overview({ duration: 1800 }), cancelled]);
      }
      if (!live()) break;
      if (!prefersReducedMotion()) orbit({ duration: holdMs, turns: 0.07 });
      await Promise.race([new Promise((resolve) => window.setTimeout(resolve, holdMs)), cancelled]);
    }
    if (token === storyToken || endHold === release) { endHold = null; stopOrbit(); onEnd?.(); }
  }

  return { flyTo, fitToBoundary, overview, boundsOf, ringsOf, reset, setPitch, orbit, stopOrbit, startIdleDrift, stopIdleDrift, playStory, stopStory, isStoryPlaying };
})();
