window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Geo State: the single source of truth for "what's selected/
   hovered" on the map, and the choreographer of everything that reacts to
   it. Callers (editor.js's draw/edit tool, Story Mode) only ever call
   select()/hover()/clearSelection() here — camera movement and the "alive"
   boundary glow are driven directly (their timing is choreography, not
   loosely-coupled reaction), while UI consumers (the KPI deck in
   geo-module.js) subscribe via on('settle'/'clear'/'hover'). This is what
   turns "camera moves -> glow ramps in mid-flight -> camera settles ->
   panel/numbers animate in" into one readable sequence instead of the
   scattered setTimeout calls this used to be spread across editor.js. */
MKNexus.GeoState = (function () {
  const listeners = { select: new Set(), settle: new Set(), drill: new Set(), hover: new Set(), clear: new Set() };
  let selectedId = null;
  let hoveredId = null;
  let sequenceId = 0;

  // The "alive" glow (pulse ring + traveling sweep) starts a beat after the
  // camera departs, so it reads as arriving mid-flight rather than
  // appearing before or long after the move.
  const GLOW_DELAY_MS = 180;

  // Drill-down: selecting a region opens it — its own sub-regions appear in
  // its place. A region with nothing drawn under it stays on screen among its
  // neighbours, highlighted (they dim), so the next one is one click away.
  const CHILD_LEVEL = { 'governorate-group': 'administration', administration: 'district' };
  function nextDrillFor(boundary) {
    const level = CHILD_LEVEL[boundary.type];
    const canOpen = level && MKNexus.Boundaries.getChildren(boundary.id).some((child) => child.type === level && child.geometry);
    if (canOpen) return { level, parentId: boundary.id };
    return { level: boundary.type, parentId: boundary.parentId };
  }

  function applyDrill(map, next) {
    MKNexus.Layers.setDrillState(map, next);
    emit('drill', next);
  }

  function on(event, callback) {
    listeners[event]?.add(callback);
    return () => listeners[event]?.delete(callback);
  }

  function emit(event, payload) {
    listeners[event]?.forEach((callback) => {
      try {
        callback(payload);
      } catch (error) {
        console.error(`[MK Nexus] GeoState listener for "${event}" failed`, error);
      }
    });
  }

  function getSelectedId() { return selectedId; }
  function getHoveredId() { return hoveredId; }

  function hover(boundaryId) {
    if (boundaryId === hoveredId) return;
    hoveredId = boundaryId;
    const map = MKNexus.MapEngine.getMap();
    if (map) {
      if (boundaryId == null) MKNexus.Layers.clearHover(map);
      else MKNexus.Layers.setHover(map, boundaryId);
    }
    emit('hover', boundaryId);
  }

  function clearHover() { hover(null); }

  function select(boundaryId, { moveCamera = true } = {}) {
    const map = MKNexus.MapEngine.getMap();
    const boundary = MKNexus.Boundaries.getById(boundaryId);
    if (!map || !boundary) return null;

    selectedId = boundaryId;
    const mySequence = ++sequenceId;
    const isCurrent = () => mySequence === sequenceId && selectedId === boundaryId;

    // Instant: fill/border dim on every other boundary, active feature-state
    // on this one. This is the "click felt responsive" cue and must never
    // wait on the camera.
    MKNexus.Layers.setActive(map, boundaryId);
    emit('select', boundary);

    const cameraSettled = moveCamera ? MKNexus.Camera.fitToBoundary(boundary) : Promise.resolve();

    setTimeout(() => {
      if (!isCurrent()) return;
      MKNexus.MapAnimation.pulseGlow(map, boundary.id, boundary.type);
      MKNexus.MapAnimation.sweepActiveBoundary(map, boundary.type);
    }, moveCamera ? GLOW_DELAY_MS : 0);

    cameraSettled.then(() => {
      if (!isCurrent()) return;
      applyDrill(map, nextDrillFor(boundary));
      emit('settle', boundary);
    });

    return boundary;
  }

  function clearSelection() {
    const map = MKNexus.MapEngine.getMap();
    selectedId = null;
    sequenceId += 1;
    if (map) MKNexus.Layers.clearActive(map);
    emit('clear');
  }

  // The explicit "back out entirely" action (breadcrumb's root crumb, the
  // Reset View button) — clearSelection() alone leaves the drill filters
  // wherever they were (undo/redo and other paths call it without wanting
  // a surprise zoom-out), so only this resets to the top-level governorate
  // overview.
  function goToOverview({ moveCamera = true } = {}) {
    clearSelection();
    const map = MKNexus.MapEngine.getMap();
    if (!map) return;
    applyDrill(map, { level: 'governorate-group', parentId: null });
    if (moveCamera) MKNexus.Camera.overview();
  }

  // One level up: district -> its administration -> its governorate -> all.
  function goUp() {
    const current = selectedId ? MKNexus.Boundaries.getById(selectedId) : null;
    if (current?.parentId && MKNexus.Boundaries.getById(current.parentId)) return MKNexus.GISEditor.selectBoundary(current.parentId);
    return goToOverview();
  }

  return { on, select, clearSelection, goToOverview, goUp, hover, clearHover, getSelectedId, getHoveredId };
})();
