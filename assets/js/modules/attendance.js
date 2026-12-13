window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Attendance module. Ported from the standalone site at
   mokh008.github.io/Attendance-Dashboard into the MK Nexus shell/design
   system. Backend contract untouched — see api/attendance-config.js.

   Differences from the source site, by design (same choices as the
   Rent/Expenses ports):
     - MK Nexus tokens instead of the source's own mk-theme.css. The
       source's two charts are gone: each administration card carries its
       own present/total bar, and one roster line per engineer replaces
       the four present/absent/left/no-scan-out boxes.
     - No separate login/auth-guard redirect — you're already
       authenticated to be inside the shell at all.
     - Flat cards and a GSAP entrance fade — same visual language as the
       Rent/Expenses modules (see css/data-modules.css).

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
  let refreshTimer = null;
  let statusEl, rateEl;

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
    return d.toLocaleTimeString('en-US', { timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit', hour12: true });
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

  /* -------------------------------------------------------------------
     Template
  ------------------------------------------------------------------- */
  function template() {
    return `
      <div class="attendance-module" dir="rtl">
        <div class="attendance-module__header">
          <div class="attendance-module__heading">
            <h1 class="attendance-module__title">متابعة الحضور</h1>
            <p class="attendance-module__subtitle" id="attUserBadge"></p>
          </div>
          <div class="attendance-datebar">
            <span class="attendance-live" title="بيتحدّث تلقائياً كل 30 ثانية"><span class="attendance-live__dot"></span>تحديث تلقائي</span>
            <input type="date" class="attendance-date-input" id="attDatePicker" aria-label="التاريخ">
          </div>
        </div>

        <div class="attendance-status" id="attStatus" hidden></div>

        <div class="attendance-kpi-strip">
          <div class="attendance-kpi"><span class="attendance-kpi__label">إجمالي المهندسين</span><span class="attendance-kpi__value" id="attTotalCount">0</span></div>
          <div class="attendance-kpi"><span class="attendance-kpi__label"><span class="attendance-dot attendance-dot--in"></span>حضر</span><span class="attendance-kpi__value" id="attInCount">0</span></div>
          <div class="attendance-kpi"><span class="attendance-kpi__label"><span class="attendance-dot attendance-dot--absent"></span>غاب</span><span class="attendance-kpi__value" id="attOutCount">0</span></div>
          <div class="attendance-kpi"><span class="attendance-kpi__label">نسبة الحضور</span><span class="attendance-kpi__value attendance-kpi__value--accent" id="attRate">—</span></div>
        </div>

        <div class="attendance-dept-grid" id="attDepartmentsBox"></div>
        <div class="attendance-unmatched" id="attUnmatchedBox" hidden></div>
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

  function locationHtml(row) {
    if (!row || !row.location) return '<span class="dm-muted">—</span>';
    const url = mapUrlOf(row);
    const text = escapeHtml(row.location);
    return url
      ? `<a class="attendance-loc attendance-loc--link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="فتح الموقع على الخريطة"><i class="fa-solid fa-location-dot"></i>${text}</a>`
      : `<span class="attendance-loc"><i class="fa-solid fa-location-dot"></i>${text}</span>`;
  }

  function timeHtml(row) {
    // dir="ltr" keeps "7:10 AM" from being reordered inside the RTL row.
    return row ? `<span class="dm-num" dir="ltr">${escapeHtml(formatSheetTime(row.time))}</span>` : '<span class="dm-muted">—</span>';
  }

  // One line per engineer: status, check-in, check-out, where they
  // scanned. (This used to be four separate boxes per administration —
  // present / absent / left / didn't scan out — so following one person
  // meant reading across all four.)
  function memberRowHtml(member, inRow, outRow) {
    let status;
    if (inRow && outRow) status = { cls: 'attendance-status-pill--out', label: 'انصرف' };
    else if (inRow) status = { cls: 'attendance-status-pill--in', label: 'موجود' };
    else if (outRow) status = { cls: 'attendance-status-pill--warn', label: 'انصراف فقط' };
    else status = { cls: 'attendance-status-pill--absent', label: hasData ? 'غاب' : '…' };
    return `
      <div class="attendance-member${inRow || outRow ? '' : ' is-absent'}" role="row">
        <span class="attendance-member__name" role="cell">${escapeHtml(shortName(member.name))}</span>
        <span class="attendance-status-pill ${status.cls}" role="cell">${status.label}</span>
        <span class="attendance-member__time" role="cell" data-label="حضور">${timeHtml(inRow)}</span>
        <span class="attendance-member__time" role="cell" data-label="انصراف">${timeHtml(outRow)}</span>
        <span class="attendance-member__loc" role="cell">${locationHtml(inRow || outRow)}</span>
      </div>`;
  }

  function renderGroups(stats) {
    if (!groups.length) {
      const hint = MKNexus.Access.isAdmin()
        ? 'لسه محدش متوزّع على مناطق — وزّع المهندسين من موديول Org Chart.'
        : 'مفيش مهندسين تابعين ليك في الهيكل التنظيمي. الأدمن بيوزّعهم من موديول Org Chart.';
      departmentsBoxEl.innerHTML = `<div class="attendance-card attendance-empty-state">${escapeHtml(hint)}</div>`;
      return;
    }

    departmentsBoxEl.innerHTML = groups.map((group) => {
      const stat = stats.get(group.key);
      const total = group.members.length;
      const presentCount = group.members.filter((m) => stat.inById.has(m.userId)).length;
      const pct = total ? Math.round((presentCount / total) * 100) : 0;
      // Present first, then absent; alphabetical within each.
      const ordered = [...group.members].sort((a, b) => {
        const ia = stat.inById.has(a.userId) ? 0 : 1;
        const ib = stat.inById.has(b.userId) ? 0 : 1;
        return ia - ib || (a.name || '').localeCompare(b.name || '', 'ar');
      });

      return `
        <section class="attendance-card attendance-dept-card">
          <header class="attendance-dept-card__head">
            <div>
              <h2 class="attendance-dept-card__title">${escapeHtml(group.title)}</h2>
              ${group.subtitle ? `<div class="attendance-dept-card__sub">${escapeHtml(group.subtitle)}</div>` : ''}
            </div>
            <div class="attendance-dept-card__count">${hasData ? `<strong>${presentCount}</strong> من ${total} حضر` : `${total} مهندس`}</div>
          </header>
          <div class="attendance-progress" aria-hidden="true"><span style="width:${hasData ? pct : 0}%"></span></div>
          <div class="attendance-roster" role="table">
            <div class="attendance-member attendance-member--head" role="row">
              <span role="columnheader">المهندس</span><span role="columnheader">الحالة</span>
              <span role="columnheader">الحضور</span><span role="columnheader">الانصراف</span><span role="columnheader">الموقع</span>
            </div>
            ${ordered.map((m) => memberRowHtml(m, stat.inById.get(m.userId), stat.outById.get(m.userId))).join('')}
          </div>
        </section>`;
    }).join('');
  }

  // Fingerprint names that match nobody on the viewer's team. Only worth
  // showing to an Admin (for everyone else it is simply the rest of the
  // company) — it is how a misspelled name gets noticed and fixed via the
  // user's AttendanceName.
  function renderUnmatched(names) {
    if (!MKNexus.Access.isAdmin() || !names.length) { unmatchedBoxEl.hidden = true; unmatchedBoxEl.innerHTML = ''; return; }
    unmatchedBoxEl.hidden = false;
    unmatchedBoxEl.innerHTML = `
      <details class="attendance-card">
        <summary>بصمات لأسماء غير مسجّلة في الهيكل (${names.length})</summary>
        <p class="attendance-unmatched__hint">لو الاسم ده لمهندس، طابقه مع اسم المستخدم أو حط الاسم كما يظهر في جهاز البصمة في خانة «اسم البصمة» من الإعدادات.</p>
        <div>${names.map((n) => `<span class="attendance-name-chip">${escapeHtml(n)}</span>`).join('')}</div>
      </details>`;
  }

  function emptyStats() {
    return new Map(groups.map((g) => [g.key, { inById: new Map(), outById: new Map() }]));
  }

  function setStatus(text, isError) {
    statusEl.hidden = !text;
    statusEl.textContent = text || '';
    statusEl.classList.toggle('attendance-status--error', Boolean(isError));
  }

  // Draws the team (regions + people, everyone still "absent") without any
  // fingerprint data — what the screen shows while the slow attendance
  // backend is still answering, instead of a blank page of zeros.
  function showStructure() {
    hasData = false;
    totalCountEl.textContent = String(allMembers.length);
    inCountEl.textContent = '…';
    outCountEl.textContent = '…';
    rateEl.textContent = '…';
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
    const kpiStrip = containerEl?.querySelector('.attendance-kpi-strip');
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
        rateEl.textContent = total ? `${Math.round((presentCount / total) * 100)}%` : '—';

        renderGroups(stats);
        renderUnmatched([...unmatched].sort());
      })
      .catch((error) => {
        if (!stillCurrent()) return;
        // Auto-retries after refreshMs, so keep whatever is on screen and
        // just say what happened — a full error page would flicker on every
        // transient failure.
        setStatus(`تعذر تحميل البصمات (${error?.message || 'خطأ غير معروف'}) — هتتعاد المحاولة تلقائياً.`, true);
        MKNexus.Toast?.error(error?.message || 'Couldn\u2019t refresh attendance data — showing the last known values.');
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
    rateEl = document.getElementById('attRate');
  }

  function mount(container) {
    containerEl = container;
    container.innerHTML = template();
    cacheDom();
    const thisMount = ++mountId;

    const profile = MKNexus.SessionData?.profile;
    userBadgeEl.textContent = profile?.name ? `${profile.name} • ${profile.role || ''}` : '';

    dateInput.value = new Date().toLocaleDateString('en-CA');
    // Another date = another set of fingerprints: back to the bare team
    // until they arrive, so yesterday's scans are never shown as today's.
    dateInput.addEventListener('change', () => { showStructure(); loadDashboard(); });

    if (typeof gsap !== 'undefined' && !prefersReducedMotion()) {
      gsap.fromTo([containerEl.querySelector('.attendance-module__header'), containerEl.querySelector('.attendance-kpi-strip')],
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
    containerEl = null;
    window.clearTimeout(refreshTimer);
    refreshTimer = null;
    container.innerHTML = '';
  }

  return { mount, unmount };
})();
