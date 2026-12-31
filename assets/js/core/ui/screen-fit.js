window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Screen Fit: the whole portal on one screen, whatever it is.
   Meeting-room touch displays run with heavy Windows/Android scaling, so the
   browser reports a "small" screen (1280, 960, even 640 px wide) and every
   panel comes out huge. A phone held sideways has the same problem. Here the
   page is laid out for a full-size screen and then scaled to fit.

   Automatic: touch displays, tablets and phones held sideways.
   A phone held upright keeps its own one-column layout.
   Laptops/desktops are left alone unless someone picks a size from the
   header's "Screen size" button; the choice is kept on that device only.

   Loaded in <head> after the stylesheets, so nothing is drawn at the wrong
   size first. */
MKNexus.ScreenFit = (function () {
  const KEY = 'mknexus_screen_scale'; // absent = automatic
  const FULL = { width: 1700, height: 860 };  // room the full layout wants
  const PHONE = { width: 1280, height: 540 }; // compact, still the same layout
  const MIN = 0.35;
  const MAX = 1.5;

  const root = document.documentElement;
  const meta = document.querySelector('meta[name="viewport"]');
  const deviceViewport = meta.content;
  const touch = window.matchMedia('(pointer: coarse)').matches;
  // Phones and tablets can be told how wide to lay the page out; everything
  // else (Windows displays included) ignores that and gets CSS zoom.
  const handheld = touch && (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

  let scale = 1;
  let viaViewport = handheld;
  let lastWidth = 0;

  function chosen() {
    try { return Number(localStorage.getItem(KEY)) || null; } catch { return null; }
  }
  const clamp = (value) => Math.max(MIN, Math.min(MAX, value));

  // The physical screen, not the laid-out page (which we are changing).
  function screenSize() {
    if (!viaViewport && !handheld) return { width: window.innerWidth, height: window.innerHeight, landscape: window.innerWidth > window.innerHeight };
    const long = Math.max(screen.width, screen.height);
    const short = Math.min(screen.width, screen.height);
    const type = screen.orientation?.type;
    const landscape = type ? type.startsWith('landscape') : Math.abs(window.orientation || 0) === 90;
    // The browser's own bars take roughly a seventh of the height.
    return landscape ? { width: long, height: short * 0.86, landscape, phone: short < 600 } : { width: short, height: long * 0.86, landscape, phone: short < 600 };
  }

  function wantedScale(size) {
    // Upright phones have a layout of their own, whatever was chosen.
    if (size.phone && !size.landscape) return 1;
    const own = chosen();
    if (own) return clamp(own);
    if (!touch || !size.landscape) return 1;
    const target = size.phone ? PHONE : FULL;
    return clamp(Math.min(1, size.width / target.width, size.height / target.height));
  }

  /* CSS zoom shrinks the page but media queries keep looking at the real
     window, so a 1280 px display would get the "small screen" rules AND be
     shrunk. The breakpoints are moved by the same scale. */
  const originals = new WeakMap();
  function moveBreakpoints(by) {
    const visit = (rules) => Array.from(rules).forEach((rule) => {
      if (!rule.media || !rule.cssRules) return;
      if (!originals.has(rule)) originals.set(rule, rule.media.mediaText);
      const text = originals.get(rule).replace(/([\d.]+)px/g, (_, px) => `${Math.round(px * by * 100) / 100}px`);
      if (rule.media.mediaText !== text) rule.media.mediaText = text;
      visit(rule.cssRules);
    });
    Array.from(document.styleSheets).forEach((sheet) => {
      try { visit(sheet.cssRules); } catch { /* a stylesheet from another site: not readable, not ours */ }
    });
  }

  function apply() {
    const size = screenSize();
    scale = wantedScale(size);
    const zoom = viaViewport ? 1 : scale;
    if (handheld) {
      const content = viaViewport && scale !== 1 ? `width=${Math.round(size.width / scale)}` : deviceViewport;
      if (meta.content !== content) {
        meta.content = content;
        // Some display browsers call themselves Android but ignore this.
        if (viaViewport && scale !== 1) window.setTimeout(() => {
          if (meta.content !== content) return; // turned meanwhile
          if (Math.abs(root.clientWidth - size.width / scale) < size.width / scale * 0.1) return;
          viaViewport = false;
          apply();
        }, 400);
      }
    }
    if (root.style.zoom !== (zoom === 1 ? '' : String(zoom))) {
      root.style.zoom = zoom === 1 ? '' : String(zoom);
      root.style.setProperty('--screen-fit', zoom); // vh is scaled too; see 100vh users
      moveBreakpoints(zoom);
    }
    document.dispatchEvent(new CustomEvent('mk:screenfit'));
  }

  /* Width the layout is working with; use instead of matchMedia/innerWidth. */
  function layoutWidth() { return viaViewport ? root.clientWidth : window.innerWidth / scale; }

  function choose(value) {
    try { if (value) localStorage.setItem(KEY, String(clamp(value))); else localStorage.removeItem(KEY); } catch { /* not kept, still applied below */ }
    apply();
  }

  let timer = null;
  window.addEventListener('resize', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      // The on-screen keyboard also "resizes" the window; ignore it.
      const typing = document.activeElement?.matches?.('input, textarea, select');
      if (typing && window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      apply();
    }, 120);
  });
  screen.orientation?.addEventListener?.('change', apply);
  window.addEventListener('orientationchange', apply);
  document.addEventListener('DOMContentLoaded', () => { if (!viaViewport && scale !== 1) moveBreakpoints(scale); });

  lastWidth = window.innerWidth;
  apply();

  /* ---- "Screen size" button in the header ------------------------------- */
  function initControl() {
    const btn = document.getElementById('shellSizeBtn');
    const panel = document.getElementById('shellSizePanel');
    if (!btn || !panel) return;
    const show = () => {
      panel.querySelector('output').textContent = `${Math.round(scale * 100)}%`;
      panel.querySelector('[data-size="auto"]').classList.toggle('is-active', !chosen());
    };
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      MKNexus.Header.closePanels(panel);
      MKNexus.Header.togglePanel(panel, btn);
      show();
    });
    panel.addEventListener('click', (event) => {
      event.stopPropagation(); // stays open: people press it a few times
      const action = event.target.closest('[data-size]')?.dataset.size;
      if (!action) return;
      const size = screenSize();
      if (action === 'auto') choose(null);
      if (action === 'fit') choose(Math.min(size.width / FULL.width, size.height / FULL.height));
      if (action === 'smaller') choose(Math.round((scale - 0.05) * 100) / 100);
      if (action === 'larger') choose(Math.round((scale + 0.05) * 100) / 100);
      show();
    });
    document.addEventListener('mk:screenfit', show);
  }

  return { initControl, layoutWidth, getScale: () => scale };
})();
