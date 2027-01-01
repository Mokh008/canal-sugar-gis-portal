/* MK NEXUS — Shell: mounts sidebar/header/router together. Called once,
   by app.js, after the landing → platform transition completes. */
window.MKNexus = window.MKNexus || {};

MKNexus.Shell = (function () {
  let mounted = false;

  /* The Excel, table and chart libraries weigh more than the rest of the site
     together, and only some modules draw with them. They download once the
     page is up, so they never slow the login or the map; a module opened
     sooner starts them itself and waits. */
  const LIBRARIES = [
    'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js', // Excel: reports, Geo data centre
    'https://cdn.jsdelivr.net/npm/ag-grid-community@32.3.3/dist/ag-grid-community.min.js', // tables: core/ui/data-grid.js
    'https://cdn.jsdelivr.net/npm/apexcharts@3.54.1/dist/apexcharts.min.js', // charts: Attendance
  ];
  let librariesReady = false;
  let librariesLoading = null;
  function libraries() {
    // One that fails to load counts as done: the modules have their own fallback.
    librariesLoading = librariesLoading || Promise.all(LIBRARIES.map((src) => new Promise((done) => {
      document.head.append(Object.assign(document.createElement('script'), { src, onload: done, onerror: done }));
    }))).then(() => { librariesReady = true; });
    return librariesLoading;
  }
  window.addEventListener('load', () => window.setTimeout(libraries, 300));

  function needsLibraries(module) {
    let wanted = null;
    return {
      mount(container) {
        if (librariesReady) { module.mount(container); return; }
        const mine = {};
        wanted = mine;
        container.innerHTML = '<p class="type-body" style="margin:auto" role="status">Loading…</p>';
        libraries().then(() => { if (wanted === mine) { wanted = null; container.innerHTML = ''; module.mount(container); } });
      },
      unmount(container) {
        if (wanted) { wanted = null; container.innerHTML = ''; return; } // left before it was ready
        module.unmount?.(container);
      },
    };
  }

  function registerModules() {
    MKNexus.Router.register('geo', MKNexus.GeoModule);
    MKNexus.Router.register('rent', needsLibraries(MKNexus.RentModule));
    MKNexus.Router.register('expenses', needsLibraries(MKNexus.ExpensesModule));
    MKNexus.Router.register('attendance', needsLibraries(MKNexus.AttendanceModule));
    MKNexus.Router.register('settings', MKNexus.SettingsModule);
    MKNexus.Router.register('orgchart', MKNexus.OrgChartModule);
    MKNexus.Router.register('operations', needsLibraries(MKNexus.OperationsModule));
  }

  // Re-reveals the (already-initialized) shell with its entrance
  // animation — the part that must run on every mount(), not just the
  // first one. See mount() below: the shell used to only ever do this
  // once (gated behind the same `mounted` guard as the one-time setup),
  // so using the header's Home button to exit to the landing page and
  // then clicking "Launch Platform" again left the shell permanently
  // `display: none` — a dead end with no recovery short of a full reload.
  function reveal() {
    const shell = document.getElementById('app-shell');
    gsap.set(shell, { display: 'flex', opacity: 0 });
    gsap.fromTo(shell, { opacity: 0 }, { opacity: 1, duration: 0.6, ease: 'power2.out' });
    gsap.fromTo('#shellSidebar', { x: -24, opacity: 0 }, { x: 0, opacity: 1, duration: 0.5, ease: 'power3.out', delay: 0.1 });
    gsap.fromTo('#shellHeader', { y: -16, opacity: 0 }, { y: 0, opacity: 1, duration: 0.5, ease: 'power3.out', delay: 0.15 });
    gsap.fromTo('#shellContent', { opacity: 0 }, { opacity: 1, duration: 0.6, ease: 'power2.out', delay: 0.25 });
    requestAnimationFrame(() => MKNexus.MapEngine.getMap()?.resize());
  }

  function mount() {
    if (!mounted) {
      mounted = true;
      document.getElementById('shellSidebar')?.classList.add('is-collapsed');
      document.getElementById('shellBreadcrumbCompany').textContent = MKNexus.Config.COMPANY_NAME;

      registerModules();
      MKNexus.Sidebar.init();
      MKNexus.Header.init({
        profile: MKNexus.SessionData.profile,
        notifications: MKNexus.SessionData.notifications,
      });
      MKNexus.Router.init(document.getElementById('shellContent'), {
        onNavigate(moduleId, moduleDef) {
          MKNexus.Sidebar.setActive(moduleId);
          MKNexus.Header.setBreadcrumb(moduleDef.label);
        },
      });
    } else {
      // BUG FIX: re-entering the shell (Log Out → log back in as a
      // *different* account, no page reload in between) used to leave
      // the header name/role/avatar, the sidebar's module list, and
      // whatever module was already mounted in #shellContent all
      // showing the *previous* session's data — everything above only
      // ever ran once, on the very first mount(). The new login's
      // MKNexus.SessionData.profile was correct in memory the whole
      // time; nothing on screen ever re-read it. Explicitly re-syncing
      // all three here (cheap, and each is idempotent — see their own
      // comments) means a fresh login always shows a fully fresh shell,
      // not a stale one wearing the last account's name.
      MKNexus.Header.updateProfileDisplay(MKNexus.SessionData.profile);
      MKNexus.Sidebar.render();
      // Router.navigate() re-checks Access on whatever module was
      // already active — redirects to this role's default module if it
      // can't see that one, or just remounts it fresh if it can.
      MKNexus.Router.navigate(MKNexus.Router.current(), { pushState: false });
    }
    reveal();
  }

  return { mount };
})();