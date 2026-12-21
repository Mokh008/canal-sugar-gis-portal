window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Attendance module. Ported from the standalone site at
   mokh008.github.io/Attendance-Dashboard into the MK Nexus shell/design
   system. Backend contract untouched — see api/attendance-config.js.

   Look: daisyUI components ("d-" classes, assets/vendor/daisyui-mk.css)
   in the portal colours (assets/css/ui-theme.css, .mk-ui on the module
   root), Readex Pro, and ApexCharts for the two charts. Chart colours are
   read from the same daisyUI variables at draw time and redrawn when the
   header's light/dark toggle flips body.theme-light.

   Differences from the source site, by design:
     - No separate login/auth-guard redirect — you're already
       authenticated to be inside the shell at all.

   WHO YOU SEE COMES FROM THE ORG CHART. The source site (and this port,
   until now) shipped a hardcoded engineer-name -> region table. That table
   is gone: the regions on this dashboard are the Org Chart's regions, and
   the people in each are whoever the Org Chart says are that region's
   engineers (see core/data/team-directory.js / backend directory.gs):
   an administration manager sees the engineers of their administration's
   regions, a sector head sees their whole sector, Admin sees everyone
   (plus a group of active Engineer/Supervisor accounts placed nowhere yet,
   so a gap in the Org Chart is visible instead of silently missing).

   A fingerprint row is matched to a person by its `engineerId` (the same
   number as Users.EngineerID — exact, no spelling to get wrong), and only
   when the row has none by NAME: Users.AttendanceName if that optional
   column is filled in (the name exactly as the fingerprint device prints
   it), otherwise their full name. Rows that match nobody on the viewer's
   team are ignored; for Admin they're listed under the dashboard so a
   missing EngineerID / misspelled name can be fixed.

   THE ATTENDANCE BACKEND IS SLOW (measured: 25-36 s to answer with a
   ~1 KB payload), so this screen never waits on it to draw: the team's
   regions and people are drawn immediately from the Org Chart, the
   fingerprints fill in when they arrive, and the next refresh is
   scheduled only after the previous one finished (a fixed 30 s interval
   used to start a new request while the last was still running). */
MKNexus.AttendanceModule = (function () {
  let containerEl = null;
  let dateInput, totalCountEl, inCountEl, outCountEl, userBadgeEl, departmentsBoxEl, unmatchedBoxEl;
  let totalSubEl, inSubEl, outSubEl;
  let barChart = null;
  let pieChart = null;
  let refreshTimer = null;
  let statusEl, chartsGridEl;
  let lastChartArgs = null; // kept so the charts can be redrawn when the theme flips
  let themeObserver = null;

  // Built from the Org Chart on every mount (see applyScope()).
  let groups = []; // [{ key, title, subtitle, members: [teamMember] }] — one per administration
  let allMembers = [];
  let memberById = new Map(); // engineerId (string) -> teamMember
  let memberByName = new Map(); // normalized fingerprint name -> teamMember
  let mountId = 0;
  let requestSeq = 0; // a response older than the latest request is ignored
  let hasData = false; // fingerprints for the selected date have arrived at least once

  /* -------------------------------------------------------------------
     Utilities — escapeHtml/prefersReducedMotion/animateIn now live in
     core/utils.js, shared with the Rent/Expenses modules instead of each
     re-implementing an identical copy.
  ------------------------------------------------------------------- */
  const escapeHtml = MKNexus.Utils.escapeHtml;

  function shortName(n) {
    if (!n) return '';
    const p = n.trim().split(' ');
    return p.length >= 2 ? `${p[0]} ${p[1]}` : n;
  }

  function formatSheetTime(t) {
    if (!t) return '';
    const d = new Date(t);
    if (isNaN(d)) return String(t);
    // Pin to Cairo time (incl. Egypt's summer time) instead of the viewer's
    // PC clock — a PC with an outdated/wrong time zone showed punches 1h off.
    return d.toLocaleTimeString('en-US', { timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
  }

  function getUserRole() {
    return (MKNexus.SessionData?.profile?.role || '').trim().toLowerCase();
  }

  // Fingerprint names and Users names are typed by different people —
  // compare them ignoring case and stray/double spaces.
  function normalizeName(n) {
    return String(n || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  // Turns the Org Chart scope into the administration groups this dashboard
  // draws — one card per administration (all its regions' engineers
  // together), not one per region. Someone assigned to several regions of
  // the same administration is listed once.
  function applyScope() {
    const scope = MKNexus.TeamDirectory.getScope();
    const byAdministration = new Map();
    scope.team.forEach((member) => {
      const key = member.administrationId || `region:${member.regionId}`;
      if (!byAdministration.has(key)) {
        byAdministration.set(key, { key, title: member.administrationName || member.regionName, subtitle: '', members: [], seen: new Set() });
      }
      const group = byAdministration.get(key);
      if (group.seen.has(member.userId)) return;
      group.seen.add(member.userId);
      group.members.push(member);
    });
    groups = [...byAdministration.values()]
      .map(({ seen, ...group }) => group)
      .sort((a, b) => (a.title || '').localeCompare(b.title || '', 'ar'));
    if (scope.unassigned.length) {
      groups.push({ key: '__unassigned__', title: 'غير موزّعين', subtitle: 'لم يتم وضعهم في أي منطقة بعد', members: scope.unassigned });
    }

    allMembers = groups.flatMap((g) => g.members);
    memberById = new Map();
    memberByName = new Map();
    allMembers.forEach((member) => {
      const engineerId = String(member.engineerId ?? '').trim();
      if (engineerId && !memberById.has(engineerId)) memberById.set(engineerId, member);
      [member.attendanceName, member.name].map(normalizeName).filter(Boolean).forEach((key) => {
        if (!memberByName.has(key)) memberByName.set(key, member);
      });
    });
  }

  function findMember(row) {
    return memberById.get(String(row.engineerId ?? '').trim()) || memberByName.get(normalizeName(row.name));
  }

  const prefersReducedMotion = MKNexus.Utils.prefersReducedMotion;
  const animateIn = MKNexus.Utils.animateIn;

  /* -------------------------------------------------------------------
     Template
  ------------------------------------------------------------------- */
  function template() {
    return `
      <div class="attendance-module mk-ui" dir="rtl">
        <div class="att-header">
          <div>
            <h1>لوحة متابعة الحضور</h1>
            <p>حضور وانصراف مهندسي فريقك حسب الإدارة، بتحديث تلقائي كل 30 ثانية</p>
            <span class="att-user d-badge d-badge-ghost" id="attUserBadge"></span>
          </div>
          <div class="att-tools">
            <span class="att-live"><span class="d-status d-status-success"></span>تحديث تلقائي</span>
            <input type="date" class="d-input att-date" id="attDatePicker" aria-label="تاريخ اليوم المعروض">
          </div>
        </div>

        <div class="att-status d-alert d-alert-soft" id="attStatus" role="status" hidden></div>

        <div class="att-stats d-stats d-stats-vertical md:d-stats-horizontal">
          <div class="d-stat">
            <div class="d-stat-figure"><i class="fa-solid fa-users"></i></div>
            <div class="d-stat-title">إجمالي المهندسين</div>
            <div class="d-stat-value" id="attTotalCount">0</div>
            <div class="d-stat-desc" id="attTotalSub"></div>
          </div>
          <div class="d-stat">
            <div class="d-stat-figure att-ok"><i class="fa-solid fa-user-check"></i></div>
            <div class="d-stat-title">حضر</div>
            <div class="d-stat-value att-ok" id="attInCount">0</div>
            <div class="d-stat-desc" id="attInSub"></div>
          </div>
          <div class="d-stat">
            <div class="d-stat-figure att-bad"><i class="fa-solid fa-user-xmark"></i></div>
            <div class="d-stat-title">غاب</div>
            <div class="d-stat-value att-bad" id="attOutCount">0</div>
            <div class="d-stat-desc" id="attOutSub"></div>
          </div>
        </div>

        <div class="att-charts" id="attChartsGrid" hidden>
          <div class="d-card d-card-border">
            <div class="d-card-body"><h2 class="d-card-title">الحضور حسب الإدارة</h2><div class="att-chart" id="attDeptChart"></div></div>
          </div>
          <div class="d-card d-card-border">
            <div class="d-card-body"><h2 class="d-card-title">حضر / غاب</h2><div class="att-chart" id="attPieChart"></div></div>
          </div>
        </div>

        <div class="att-depts" id="attDepartmentsBox"></div>
        <div class="att-unmatched" id="attUnmatchedBox" hidden></div>
      </div>`;
  }

  /* -------------------------------------------------------------------
     Rendering
  ------------------------------------------------------------------- */
  // The exact spot of a fingerprint, from the sheet's Location Link column
  // (G), else built from its Lat/Lng columns (C/D). Only http(s) links are
  // trusted — the value ends up in an href.
  function mapUrlOf(row) {
    const link = String(row.locationLink || '').trim();
    if (/^https?:\/\//i.test(link)) return link;
    const lat = parseFloat(row.lat);
    const lng = parseFloat(row.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return `https://www.google.com/maps?q=${lat},${lng}`;
    return '';
  }

  // One fingerprint (IN or OUT): name, time, and where it was taken.
  function buildAttRow(row) {
    const url = mapUrlOf(row);
    const locInner = `<i class="fa-solid fa-location-dot"></i><span>${escapeHtml(row.location || '')}</span>`;
    const loc = url
      ? `<a class="att-row__loc d-link d-link-hover d-link-accent" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="فتح الموقع على الخريطة">${locInner}</a>`
      : `<span class="att-row__loc">${locInner}</span>`;
    return `
      <div class="att-row">
        <div class="att-row__top">
          <span class="att-row__name">${escapeHtml(shortName(row.name))}</span>
          <span class="att-row__time d-badge d-badge-ghost d-badge-sm" dir="ltr">${escapeHtml(formatSheetTime(row.time))}</span>
        </div>
        ${loc}
      </div>`;
  }

  function renderGroups(stats) {
    const emptyRow = "<span class='att-empty'>-</span>";

    if (!groups.length) {
      const hint = MKNexus.Access.isAdmin()
        ? 'لسه محدش متوزّع على مناطق — وزّع المهندسين من موديول Org Chart.'
        : 'مفيش مهندسين تابعين ليك في الهيكل التنظيمي. الأدمن بيوزّعهم من موديول Org Chart.';
      departmentsBoxEl.innerHTML = `<div class="att-empty-state d-alert d-alert-info d-alert-soft">${escapeHtml(hint)}</div>`;
      return;
    }

    const boxHead = (statusClass, label, count) =>
      `<div class="att-box__head"><span class="d-status ${statusClass}"></span>${label}<span class="d-badge d-badge-sm">${count}</span></div>`;

    departmentsBoxEl.innerHTML = groups.map((group) => {
      const stat = stats.get(group.key);
      const present = group.members.filter((m) => stat.inById.has(m.userId));
      const absent = group.members.filter((m) => !stat.inById.has(m.userId));
      const notOut = present.filter((m) => !stat.outById.has(m.userId));
      const leftMembers = group.members.filter((m) => stat.outById.has(m.userId));

      const rowsOf = (list, byId) => list.map((m) => buildAttRow(byId.get(m.userId))).join('') || emptyRow;
      const namesOf = (list) => list.map((m) => `<div class="att-name">${escapeHtml(shortName(m.name))}</div>`).join('') || emptyRow;

      return `
        <div class="att-dept d-card d-card-border">
          <div class="att-dept__head">
            <h3 class="att-dept__title">${escapeHtml(group.title)}${group.subtitle ? `<small class="att-dept__sub">${escapeHtml(group.subtitle)}</small>` : ''}</h3>
            <div class="att-dept__summary">
              <span class="d-badge d-badge-success d-badge-soft">حضر ${present.length} من ${group.members.length}</span>
              <span class="d-badge d-badge-info d-badge-soft">انصرف ${leftMembers.length}</span>
            </div>
          </div>
          <div class="att-split">
            <div class="att-box">${boxHead('d-status-success', 'حضر', present.length)}${rowsOf(present, stat.inById)}</div>
            <div class="att-box">${boxHead('d-status-error', 'غاب', absent.length)}${namesOf(absent)}</div>
          </div>
          <div class="att-split">
            <div class="att-box">${boxHead('d-status-info', 'انصرف', leftMembers.length)}${rowsOf(leftMembers, stat.outById)}</div>
            <div class="att-box">${boxHead('d-status-warning', 'لم يبصم انصراف', notOut.length)}${namesOf(notOut)}</div>
          </div>
        </div>`;
    }).join('');

    animateIn(departmentsBoxEl);
  }

  // Fingerprint names that match nobody on the viewer's team. Only worth
  // showing to an Admin (for everyone else it is simply the rest of the
  // company) — it is how a misspelled name gets noticed and fixed via the
  // user's AttendanceName.
  function renderUnmatched(names) {
    if (!MKNexus.Access.isAdmin() || !names.length) { unmatchedBoxEl.hidden = true; unmatchedBoxEl.innerHTML = ''; return; }
    unmatchedBoxEl.hidden = false;
    unmatchedBoxEl.innerHTML = `
      <details class="d-collapse d-collapse-arrow d-card-border">
        <summary class="d-collapse-title">بصمات لأسماء غير مسجّلة في الهيكل (${names.length})</summary>
        <div class="d-collapse-content">
          <p>لو الاسم ده لمهندس، طابقه مع اسم المستخدم أو حط الاسم كما يظهر في جهاز البصمة في خانة «اسم البصمة» من الإعدادات.</p>
          <div>${names.map((n) => `<span class="d-badge d-badge-outline">${escapeHtml(n)}</span>`).join('')}</div>
        </div>
      </details>`;
  }

  // ApexCharts needs literal colours: read them from the daisyUI theme
  // variables (ui-theme.css) on the module root, so the charts follow the
  // light/dark theme like everything else.
  function chartColors() {
    const css = getComputedStyle(containerEl.querySelector('.attendance-module'));
    const v = (name) => css.getPropertyValue(name).trim();
    return {
      present: v('--color-success'),
      absent: v('--color-error'),
      text: v('--color-base-content'),
      line: v('--color-base-300'),
      surface: v('--color-base-100'),
      font: css.fontFamily,
      dark: !document.body.classList.contains('theme-light'),
    };
  }

  function destroyCharts() {
    if (barChart) { barChart.destroy(); barChart = null; }
    if (pieChart) { pieChart.destroy(); pieChart = null; }
  }

  function drawCharts(stats, inCount, roleTotal) {
    if (typeof ApexCharts === 'undefined' || !containerEl) return;
    lastChartArgs = [stats, inCount, roleTotal];
    destroyCharts();

    const c = chartColors();
    const base = { fontFamily: c.font, background: 'transparent', foreColor: c.text, toolbar: { show: false }, animations: { enabled: !prefersReducedMotion() } };
    const theme = { mode: c.dark ? 'dark' : 'light' };

    // Arabic reading order: first administration on the right.
    const ordered = [...groups].reverse();
    barChart = new ApexCharts(document.getElementById('attDeptChart'), {
      chart: { ...base, type: 'bar', height: 260 },
      theme,
      colors: [c.present],
      series: [{ name: 'حضر', data: ordered.map((g) => stats.get(g.key)?.inById.size || 0) }],
      xaxis: { categories: ordered.map((g) => g.title), axisBorder: { color: c.line }, axisTicks: { show: false } },
      yaxis: { opposite: true, forceNiceScale: true, labels: { formatter: (v) => Math.round(v) } },
      plotOptions: { bar: { borderRadius: 6, columnWidth: '45%', dataLabels: { position: 'top' } } },
      dataLabels: { enabled: true, offsetY: -20, style: { colors: [c.text], fontWeight: 600 } },
      grid: { borderColor: c.line, strokeDashArray: 4 },
      tooltip: { theme: theme.mode },
    });
    barChart.render();

    const absentCount = roleTotal - inCount;
    pieChart = new ApexCharts(document.getElementById('attPieChart'), {
      chart: { ...base, type: 'donut', height: 260 },
      theme,
      colors: [c.present, c.absent],
      series: [inCount, absentCount],
      labels: ['حضر', 'غاب'],
      legend: { position: 'bottom' },
      stroke: { colors: [c.surface], width: 3 },
      dataLabels: { enabled: false },
      plotOptions: {
        pie: {
          donut: {
            size: '68%',
            labels: {
              show: true,
              total: { show: true, label: 'نسبة الحضور', formatter: () => (roleTotal ? `${Math.round((inCount / roleTotal) * 100)}%` : '—') },
            },
          },
        },
      },
      tooltip: { theme: theme.mode },
    });
    pieChart.render();
  }

  // The header's sun/moon button toggles body.theme-light — redraw the
  // charts so their colours follow.
  function watchTheme() {
    themeObserver?.disconnect();
    themeObserver = new MutationObserver(() => { if (lastChartArgs && containerEl) drawCharts(...lastChartArgs); });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  function emptyStats() {
    return new Map(groups.map((g) => [g.key, { inById: new Map(), outById: new Map() }]));
  }

  // Line under each KPI: number of administrations, and the present/absent
  // share of the team (blank until fingerprints arrive).
  function setKpiSubs(total, present) {
    const adminCount = groups.filter((g) => g.key !== '__unassigned__').length;
    totalSubEl.textContent = adminCount ? `في ${adminCount} ${adminCount === 1 ? 'إدارة' : 'إدارات'}` : '';
    const pct = (n) => (total ? `${Math.round((n / total) * 100)}% من الفريق` : '');
    inSubEl.textContent = present == null ? '' : pct(present);
    outSubEl.textContent = present == null ? '' : pct(total - present);
  }

  function setStatus(text, isError) {
    statusEl.hidden = !text;
    statusEl.classList.toggle('d-alert-error', Boolean(isError));
    statusEl.classList.toggle('d-alert-info', !isError);
    statusEl.innerHTML = text
      ? `${isError ? '<i class="fa-solid fa-triangle-exclamation"></i>' : '<span class="d-loading d-loading-spinner d-loading-sm"></span>'}<span>${escapeHtml(text)}</span>`
      : '';
  }

  // Draws the team (regions + people, everyone still "absent") without any
  // fingerprint data — what the screen shows while the slow attendance
  // backend is still answering, instead of a blank page of zeros.
  function showStructure() {
    hasData = false;
    totalCountEl.textContent = String(allMembers.length);
    inCountEl.textContent = '…';
    outCountEl.textContent = '…';
    setKpiSubs(allMembers.length, null);
    chartsGridEl.hidden = true;
    lastChartArgs = null;
    destroyCharts();
    renderGroups(emptyStats());
    renderUnmatched([]);
  }

  function scheduleNext() {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(loadDashboard, MKNexus.AttendanceConfig.refreshMs);
  }

  function loadDashboard() {
    const date = dateInput.value;
    const seq = ++requestSeq;
    const stillCurrent = () => seq === requestSeq && Boolean(containerEl);
    window.clearTimeout(refreshTimer);
    const kpiStrip = containerEl?.querySelector('.att-stats');
    kpiStrip?.classList.add('is-loading');
    // Only the very first load of a date is worth announcing — background
    // refreshes update the screen silently.
    if (!hasData) setStatus('جاري تحميل البصمات… خادم الحضور بطيء وممكن ياخد لحد دقيقة.');
    // `region` is always 'ALL' now: which people you see is decided by the
    // Org Chart (applyScope), not by a region string handed to the backend.
    MKNexus.AttendanceApi.getAttendance({ role: getUserRole(), region: 'ALL', date })
      .then((rows) => {
        if (!stillCurrent()) return;
        if (!Array.isArray(rows)) { setStatus('رد غير متوقع من خادم الحضور.', true); return; }

        // Per administration: who scanned IN / OUT today, keyed by user. Only the
        // first IN/OUT scan of the day is kept per person — a duplicate
        // scan used to inflate the row lists without inflating the counts,
        // so the two disagreed whenever someone scanned twice.
        const stats = emptyStats();
        const groupOf = new Map();
        groups.forEach((g) => g.members.forEach((m) => groupOf.set(m.userId, g.key)));
        const unmatched = new Set();

        rows.forEach((r) => {
          const member = findMember(r);
          if (!member) { if (r.name) unmatched.add(String(r.name).trim()); return; }
          const stat = stats.get(groupOf.get(member.userId));
          const status = (r.status || r.Action || '').trim().toUpperCase();
          if (status === 'IN' && !stat.inById.has(member.userId)) stat.inById.set(member.userId, r);
          if (status === 'OUT' && !stat.outById.has(member.userId)) stat.outById.set(member.userId, r);
        });

        const total = allMembers.length;
        const presentCount = [...stats.values()].reduce((sum, st) => sum + st.inById.size, 0);

        hasData = true;
        setStatus('');
        totalCountEl.textContent = String(total);
        inCountEl.textContent = String(presentCount);
        outCountEl.textContent = String(total - presentCount);
        setKpiSubs(total, presentCount);

        chartsGridEl.hidden = false;
        renderGroups(stats);
        renderUnmatched([...unmatched].sort());
        drawCharts(stats, presentCount, total);
      })
      .catch((error) => {
        if (!stillCurrent()) return;
        // Auto-retries after refreshMs, so keep whatever is on screen and
        // just say what happened — a full error page would flicker on every
        // transient failure.
        setStatus(`تعذر تحميل البصمات (${error?.message || 'خطأ غير معروف'}) — هتتعاد المحاولة تلقائياً.`, true);
        MKNexus.Toast?.error(error?.message || 'Couldn’t refresh attendance data — showing the last known values.');
      })
      .finally(() => {
        if (!stillCurrent()) return;
        kpiStrip?.classList.remove('is-loading');
        scheduleNext(); // after this one finished, never while it is still running
      });
  }

  /* -------------------------------------------------------------------
     Mount / unmount
  ------------------------------------------------------------------- */
  function cacheDom() {
    dateInput = document.getElementById('attDatePicker');
    totalCountEl = document.getElementById('attTotalCount');
    inCountEl = document.getElementById('attInCount');
    outCountEl = document.getElementById('attOutCount');
    userBadgeEl = document.getElementById('attUserBadge');
    departmentsBoxEl = document.getElementById('attDepartmentsBox');
    unmatchedBoxEl = document.getElementById('attUnmatchedBox');
    statusEl = document.getElementById('attStatus');
    chartsGridEl = document.getElementById('attChartsGrid');
    totalSubEl = document.getElementById('attTotalSub');
    inSubEl = document.getElementById('attInSub');
    outSubEl = document.getElementById('attOutSub');
  }

  function mount(container) {
    containerEl = container;
    container.innerHTML = template();
    cacheDom();
    watchTheme();
    const thisMount = ++mountId;

    const profile = MKNexus.SessionData?.profile;
    userBadgeEl.textContent = profile?.name ? `${profile.name} • ${profile.role || ''}` : '';

    dateInput.value = new Date().toLocaleDateString('en-CA');
    // Another date = another set of fingerprints: back to the bare team
    // until they arrive, so yesterday's scans are never shown as today's.
    dateInput.addEventListener('change', () => { showStructure(); loadDashboard(); });

    if (typeof gsap !== 'undefined' && !prefersReducedMotion()) {
      gsap.fromTo([containerEl.querySelector('.att-header'), containerEl.querySelector('.att-stats')],
        { opacity: 0, y: 14 },
        { opacity: 1, y: 0, duration: 0.5, stagger: 0.08, ease: 'power2.out' });
    }

    // The team must be known before the first render — it decides who is
    // on the dashboard at all. Bail out if the user navigated away (or
    // re-opened this module) while the Org Chart scope was loading.
    MKNexus.TeamDirectory.ensureLoaded().then(() => {
      if (thisMount !== mountId || !containerEl) return;
      // Position path (e.g. "Traditional › Bni-Suif") — no longer on the
      // session profile (see backend/mk-nexus-core/directory.gs's
      // getLoginOrgInfo_: dropped from login to cut its sheet-read cost),
      // but free here since getMyScope already computed it.
      const position = MKNexus.TeamDirectory.getScope().positions?.[0]?.path;
      if (position) userBadgeEl.textContent = `${profile?.name || ''} • ${position}`;
      applyScope();
      showStructure();
      // loadDashboard() re-arms its own timer when it finishes (see
      // scheduleNext); unmount() below clears it — the router detaches this
      // module's DOM on navigate, so an orphaned timer would keep firing.
      loadDashboard();
    });
  }

  function unmount(container) {
    mountId++; // invalidates a mount() still waiting on the Org Chart scope
    requestSeq++; // ...and a fingerprint request still in flight
    window.clearTimeout(refreshTimer);
    refreshTimer = null;
    destroyCharts();
    themeObserver?.disconnect();
    themeObserver = null;
    lastChartArgs = null;
    containerEl = null;
    container.innerHTML = '';
  }

  return { mount, unmount };
})();
