window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Map Engine: boots MapLibre GL JS v5 with a self-contained
   style (no external tile requests beyond the satellite/terrain sources
   this project has always used). Globe projection renders a real 3D Earth
   at low zoom and MapLibre blends it into flat Mercator automatically as
   the camera zooms in — every boundary layer/expression in layers.js works
   completely unchanged regardless of which one is currently rendering.
   Boundary layers are added by layers.js as soon as the style is ready.

   Cost control: the map draws only when something actually changes. Terrain
   is off until the Relief button asks for it, and the canvas is capped at
   1.5x pixel density (a 4K/retina screen otherwise paints 4x the pixels). */
MKNexus.MapEngine = (function () {
  let map = null;

  const STYLE = {
    version: 8,
    projection: { type: 'globe' },
    sources: {
      'mk-satellite': {
        type: 'raster',
        tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
        attribution: 'Esri World Imagery',
      },
      'mk-terrain': {
        type: 'raster-dem',
        tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
        tileSize: 256,
        encoding: 'terrarium',
        maxzoom: 15,
      },
    },
    layers: [
      { id: 'mk-bg', type: 'background', paint: { 'background-color': '#06170f' } },
      { id: 'mk-satellite-layer', type: 'raster', source: 'mk-satellite', paint: { 'raster-saturation': -0.22, 'raster-contrast': 0.12, 'raster-brightness-max': 0.78, 'raster-fade-duration': 150 } },
    ],
  };

  const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function init(containerId, { onLoad } = {}) {
    if (map) return map;

    const defaults = MKNexus.Config.MAP_DEFAULTS;
    const globeCfg = defaults.globe || {};
    const reduced = prefersReducedMotion();
    // Globe is only worth opening on if there's room to actually see it
    // reveal itself — reduced-motion users start directly at the final
    // company-zoom view instead (still styled `projection: 'globe'`, but
    // MapLibre's globe-to-Mercator blend is already complete by zoom 8, so
    // it renders indistinguishably from flat Mercator there).
    const showEstablishingShot = globeCfg.enabled !== false && !reduced;

    map = new maplibregl.Map({
      container: containerId,
      style: STYLE,
      center: [defaults.center.lng, defaults.center.lat],
      zoom: showEstablishingShot ? (globeCfg.establishingZoom ?? 1.6) : defaults.zoomLevels.company,
      pitch: 0,
      bearing: 0,
      attributionControl: false,
      dragRotate: true,
      touchZoomRotate: true,
      maxPitch: 75,
      maxZoom: 19,
      renderWorldCopies: false,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5),
      canvasContextAttributes: { preserveDrawingBuffer: false, antialias: true },
    });

    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-left');
    map.addControl(new maplibregl.NavigationControl({ showZoom: false, visualizePitch: true }), 'top-right');

    // 'style.load', not 'load': 'load' waits for every satellite tile of the
    // opening view, and the boundaries don't need any of them.
    map.once('style.load', () => {
      // The atmosphere around the globe. (This used to call map.setFog — a
      // Mapbox-only method MapLibre doesn't have, so it never drew anything.)
      map.setSky?.({
        'sky-color': '#0b2b3a',
        'horizon-color': '#7fd6bd',
        'fog-color': '#0a2b24',
        'sky-horizon-blend': 0.6,
        'horizon-fog-blend': 0.5,
        'fog-ground-blend': 0.85,
        'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 0.9, 8, 0],
      });
      onLoad?.(map);
      if (showEstablishingShot) MKNexus.Camera.overview({ duration: 2400 });
      else MKNexus.Camera.overview({ duration: 0 });
    });
    return map;
  }

  // Relief: real ground elevation. Off by default — the Nile valley is flat
  // and it is by far the most expensive thing the map can draw.
  function setRelief(active) {
    if (!map) return;
    try { map.setTerrain(active ? { source: 'mk-terrain', exaggeration: 1.6 } : null); } catch (error) { console.warn('[MK Nexus] Terrain unavailable', error); }
  }

  function getMap() { return map; }

  return { init, getMap, setRelief };
})();
