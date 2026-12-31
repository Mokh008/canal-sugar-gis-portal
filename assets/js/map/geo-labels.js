window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Geo Labels: region name + indicator value, as HTML on the map.
   HTML rather than map text because the browser shapes Arabic correctly and
   the value can sit in its own chip. Only the regions on screen get one, and
   a label that would sit on top of a more important one is hidden. */
MKNexus.GeoLabels = (function () {
  const markers = new Map(); // id -> { marker, el, priority }
  let boundMap = null;

  // Area-weighted centre of the outline (a plain average of its points leans
  // toward whichever side was drawn with more clicks).
  function centroid(boundary) {
    const ring = MKNexus.Camera.ringsOf(boundary.geometry).sort((a, b) => b.length - a.length)[0];
    let twiceArea = 0; let x = 0; let y = 0;
    ring.forEach(([lng, lat], i) => {
      const [nextLng, nextLat] = ring[(i + 1) % ring.length];
      const cross = lng * nextLat - nextLng * lat;
      twiceArea += cross; x += (lng + nextLng) * cross; y += (lat + nextLat) * cross;
    });
    return twiceArea ? [x / (3 * twiceArea), y / (3 * twiceArea)] : ring[0];
  }

  function avoidOverlap() {
    const kept = [];
    [...markers.values()].sort((a, b) => b.priority - a.priority).forEach(({ el }) => {
      const box = el.firstElementChild.getBoundingClientRect();
      const clash = kept.some((other) => box.left < other.right + 2 && box.right > other.left - 2 && box.top < other.bottom + 2 && box.bottom > other.top - 2);
      el.classList.toggle('is-hidden', clash);
      if (!clash) kept.push(box);
    });
  }

  // items: [{ boundary, text, selected, priority }]
  function render(map, items) {
    if (!map) return;
    if (boundMap !== map) { boundMap = map; map.on('moveend', avoidOverlap); }
    const wanted = new Set(items.map((item) => item.boundary.id));
    markers.forEach((entry, id) => { if (!wanted.has(id)) { entry.marker.remove(); markers.delete(id); } });
    items.forEach(({ boundary, text, selected, priority }) => {
      let entry = markers.get(boundary.id);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'geo-label';
        el.innerHTML = '<div class="geo-label__box"><b dir="auto"></b><span></span></div>';
        el.addEventListener('click', (event) => { event.stopPropagation(); MKNexus.GISEditor.selectBoundary(boundary.id); });
        el.addEventListener('mouseenter', () => MKNexus.GeoState.hover(boundary.id));
        el.addEventListener('mouseleave', () => MKNexus.GeoState.clearHover());
        entry = { el, marker: new maplibregl.Marker({ element: el }).setLngLat(centroid(boundary)).addTo(map) };
        markers.set(boundary.id, entry);
      }
      entry.priority = selected ? Infinity : priority;
      entry.marker.setLngLat(centroid(boundary));
      entry.el.querySelector('b').textContent = boundary.name;
      const value = entry.el.querySelector('span');
      value.textContent = text;
      value.hidden = !text;
      entry.el.classList.toggle('is-selected', selected);
    });
    requestAnimationFrame(avoidOverlap);
  }

  return { render };
})();
