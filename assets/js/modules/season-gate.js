window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Season gate: the "Season results | Daily report" switch.

   It is all that Geo Intelligence loads of the Daily report. The report's
   own files download when the switch is first pointed at or used, so the
   site starts as fast as it did without them; season-report.js then takes
   over this object. Changed one of these files? Raise its ?v= here. */
MKNexus.SeasonReport = (function () {
  const STYLE = 'assets/css/season-report.css?v=5';
  const SCRIPTS = ['assets/js/core/data/season-shapes.js?v=3', 'assets/js/core/data/season-store.js?v=1', 'assets/js/modules/season-forms.js?v=3', 'assets/js/modules/season-report.js?v=5'];
  let host = null; // the geo module's root
  let loading = null;

  function add(tag, settings, before = null) {
    return new Promise((resolve, reject) => {
      const el = Object.assign(document.createElement(tag), settings);
      el.onload = resolve;
      el.onerror = () => { el.remove(); reject(new Error('The Daily report could not be downloaded. Check the connection and try again.')); };
      document.head.insertBefore(el, before);
    });
  }
  // One after the other, each needs the one before; the browser still fetches them together.
  function load() {
    loading = loading || Promise.all([
      add('link', { rel: 'stylesheet', href: STYLE }, document.querySelector('link[href*="assets/css/style.css"]')),
      ...SCRIPTS.map((src) => add('script', { src, async: false })),
    ]).catch((error) => { loading = null; throw error; });
    return loading;
  }

  function modeSwitch(active) {
    const el = document.createElement('div');
    el.className = 'season-seg geo-modes';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'View');
    el.innerHTML = `<button type="button" data-mode="results" class="${active === 'results' ? 'is-active' : ''}">Season results</button><button type="button" data-mode="daily" class="${active === 'daily' ? 'is-active' : ''}">Daily report</button>`;
    const daily = el.querySelector('[data-mode="daily"]');
    if (active === 'results') daily.addEventListener('pointerenter', () => load().catch(() => {}), { once: true });
    el.addEventListener('click', (event) => {
      const mode = event.target.closest('[data-mode]')?.dataset.mode;
      if (!mode || mode === active) return;
      if (mode === 'results') { MKNexus.SeasonReport.close(); return; }
      daily.setAttribute('aria-busy', 'true');
      load()
        .then(() => { if (host.isConnected) MKNexus.SeasonReport.open(host); })
        .catch((error) => MKNexus.Toast.error(error.message))
        .finally(() => daily.removeAttribute('aria-busy'));
    });
    return el;
  }

  const nothing = () => {};
  return { modeSwitch, attach(container) { host = container; }, isOpen: () => false, suspend: nothing, resume: nothing, endMeeting: nothing };
})();
