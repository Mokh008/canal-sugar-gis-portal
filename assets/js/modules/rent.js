window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Rent module. Ported from the standalone site at
   mokh008.github.io/Rent-Payment-UI (index.html = pay view, rent-report.html
   = admin report view) into the MK Nexus shell/design system. The backend
   contracts (URLs, actions, field names) are untouched — see
   api/rent-config.js's header comment.

   Differences from the source site, by design:
     - Visual identity: daisyUI components ("d-" classes) in the portal
       colours (assets/css/ui-theme.css, .mk-ui) and AG Grid for the tables
       (core/ui/data-grid.js); cards replace the tables on phones.
     - The admin Report view is gated on the shell's own logged-in session
       (MKNexus.Access.canViewReports() — Admin, or anyone the Org Chart
       makes an administration manager / sector head) instead of a
       redirect to the separate Company-Portal site + a client-side
       adminKey check — you're already authenticated to get into the shell
       at all. Non-admin viewers of that Report view are additionally
       scoped to their own team: an administration manager sees the
       engineers of that administration's regions, a sector head sees
       their whole sector — see core/data/team-directory.js.
     - Backend-sourced strings are HTML-escaped before being interpolated
       (the source site didn't).
   Everything else — field names, month generation, payment/print flow,
   report filters/tabs/export — is a straight port. */
MKNexus.RentModule = (function () {
  let containerEl = null;
  let rootEl, engineerInput, engineerHintEl, printMonthSelect, payResultEl, payViewEl, reportViewEl, tabsEl,
    reportMessageEl, reportGridBoxEl, reportCardsEl, yearFilterEl, monthFilterEl, sectorFilterEl, statusFilterEl,
    exportBtn, loaderEl, loaderTextEl;

  let currentEngineerId = null;
  let currentAssets = [];
  let currentPaidMonths = {}; // { [assetName]: ["MM-YYYY", ...] }, from getAssets()
  let reportAllData = [];
  let reportFiltered = [];
  let reportActiveTab = 'all';
  let reportLoadedOnce = false;
  let pickedMonths = {}; // { [position in currentAssets]: "MM-YYYY" } — chosen, not paid yet
  let payGrid = null;
  let reportGrid = null;
  let reportLayout = 'main'; // which columns the report grid currently has
  let mountId = 0;
  let settleConfirm = () => {}; // answers the open payment confirmation

  /* -------------------------------------------------------------------
     Utilities — shared with Attendance/Expenses via core/utils.js instead
     of each module carrying its own identical copy.
  ------------------------------------------------------------------- */
  const escapeHtml = MKNexus.Utils.escapeHtml;
  const fmtNumber = MKNexus.Utils.fmtNumber;
  const prefersReducedMotion = MKNexus.Utils.prefersReducedMotion;
  const animateIn = MKNexus.Utils.animateIn;
  function showLoader(text) { MKNexus.Utils.showLoader(loaderEl, loaderTextEl, text); }
  function hideLoader() { MKNexus.Utils.hideLoader(loaderEl); }

  // BUG FIX: engineers used to retype their numeric ID by hand on every
  // visit, with nothing to verify it was really them. Accounts tied to a
  // specific engineer via Users.EngineerID (see
  // backend/mk-nexus-core/auth.gs) now carry that ID on the session
  // itself; this module locks the field to it instead of asking. Empty
  // for accounts not tied to an engineer (admins, etc.) — falls back to
  // the manual field exactly as before.
  function sessionEngineerId() {
    return (MKNexus.SessionData?.profile?.engineerId || '').trim();
  }

  function generateMonths(startYear, startMonth, count) {
    const months = [];
    let y = startYear;
    let m = startMonth;
    for (let i = 0; i < count; i++) {
      months.push(`${String(m).padStart(2, '0')}-${y}`);
      m++;
      if (m > 12) { m = 1; y++; }
    }
    return months;
  }
  // Anchored to "now" instead of a hardcoded Dec-2025 start — the old
  // fixed 13-month window would have silently gone stale (no month
  // picker entry past the hardcoded end date) with no error or warning.
  // 6 months back / 12 months ahead comfortably covers late/advance rent
  // payments without needing a code change ever again.
  const MONTHS_LIST = (() => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth() - 6, 1);
    return generateMonths(start.getFullYear(), start.getMonth() + 1, 19);
  })();

  function formatDate(d) {
    return d ? new Date(d).toLocaleDateString('ar-EG') : '-';
  }

  function daysClass(n) {
    const v = parseInt(n, 10);
    if (Number.isNaN(v)) return '';
    if (v <= 30) return 'mk-bad';
    if (v <= 90) return 'mk-warn';
    return 'mk-ok';
  }
  function daysBadge(n) {
    return { 'mk-bad': 'd-badge-error', 'mk-warn': 'd-badge-warning', 'mk-ok': 'd-badge-success' }[daysClass(n)] || 'd-badge-neutral';
  }

  /* -------------------------------------------------------------------
     Template
  ------------------------------------------------------------------- */
  function template() {
    return `
      <div class="rent-module mk-ui mk-page" dir="rtl">
        <header class="mk-header">
          <div>
            <h1>نظام دفع الإيجارات</h1>
            <p>إدارة عقود ومدفوعات إيجار المكاتب والأراضي</p>
          </div>
          <div class="d-tabs d-tabs-box" id="rentTabs" hidden>
            <button class="d-tab d-tab-active" type="button" data-tab="pay">دفع الإيجار</button>
            <button class="d-tab" type="button" data-tab="report">التقرير الإداري</button>
          </div>
        </header>

        <section class="mk-view" id="rentPayView">
          <div class="mk-panel rent-search">
            <div class="mk-form-field">
              <label for="rentEngineerId">رقم المهندس (ID)</label>
              <input class="d-input" id="rentEngineerId" type="text" placeholder="مثال: 1001777" inputmode="numeric">
            </div>
            <button class="d-btn d-btn-primary" type="button" id="rentLoadBtn">
              <i class="fa-solid fa-magnifying-glass"></i><span>عرض البيانات</span>
            </button>
            <div class="mk-hint mk-hint--identity" id="rentEngineerHint" hidden></div>
          </div>
          <div class="mk-view" id="rentPayResult"></div>
        </section>

        <section class="mk-view" id="rentReportView" hidden>
          <div class="mk-toolbar">
            <div class="mk-filters">
              <select class="d-select" id="rentYearFilter" aria-label="السنة"><option value="">كل السنوات</option></select>
              <select class="d-select" id="rentMonthFilter" aria-label="الشهر"><option value="">اختر الشهر</option></select>
              <select class="d-select" id="rentSectorFilter" aria-label="القطاع"><option value="">كل القطاعات</option></select>
              <select class="d-select" id="rentStatusFilter" aria-label="حالة الدفع">
                <option value="">الكل</option>
                <option value="paid">دفعوا</option>
                <option value="unpaid">لم يدفعوا</option>
              </select>
            </div>
            <button class="d-btn" type="button" id="rentExportBtn">
              <i class="fa-solid fa-file-excel mk-ok"></i><span>تصدير Excel</span>
            </button>
          </div>

          <div class="mk-stats" id="rentStats">
            <div class="d-stat is-wide"><div class="d-stat-figure"><i class="fa-solid fa-building"></i></div><div class="d-stat-title">إجمالي المكاتب</div><div class="d-stat-value" id="rentKpiTotal">—</div></div>
            <div class="d-stat"><div class="d-stat-figure mk-ok"><i class="fa-solid fa-circle-check"></i></div><div class="d-stat-title">دفعوا</div><div class="d-stat-value mk-ok" id="rentKpiPaid">—</div></div>
            <div class="d-stat"><div class="d-stat-figure mk-bad"><i class="fa-solid fa-circle-xmark"></i></div><div class="d-stat-title">لم يدفعوا</div><div class="d-stat-value mk-bad" id="rentKpiUnpaid">—</div></div>
            <div class="d-stat"><div class="d-stat-figure"><i class="fa-solid fa-sack-dollar"></i></div><div class="d-stat-title">إجمالي المدفوع</div><div class="d-stat-value" id="rentKpiPaidAmt">—</div></div>
            <div class="d-stat"><div class="d-stat-figure mk-bad"><i class="fa-solid fa-hand-holding-dollar"></i></div><div class="d-stat-title">المتبقي للتحصيل</div><div class="d-stat-value mk-bad" id="rentKpiUnpaidAmt">—</div></div>
          </div>

          <div class="d-tabs d-tabs-box">
            <button class="d-tab d-tab-active" type="button" data-report-tab="all">الكل</button>
            <button class="d-tab" type="button" data-report-tab="paid">دفعوا</button>
            <button class="d-tab" type="button" data-report-tab="unpaid">لم يدفعوا</button>
            <button class="d-tab" type="button" data-report-tab="offices">مكاتب غير مدفوعة</button>
          </div>

          <div class="mk-panel mk-message" id="rentReportMessage">اختر شهراً لعرض البيانات</div>
          <div class="mk-grid-box" id="rentReportGridBox"><div id="rentReportGrid"></div></div>
          <div class="mk-cards" id="rentReportCards"></div>
        </section>

        <div class="mk-loader" id="rentLoader" role="status">
          <div class="mk-panel mk-loader__box">
            <span class="d-loading d-loading-spinner"></span>
            <span id="rentLoaderText">جاري التنفيذ...</span>
          </div>
        </div>

        <dialog class="d-modal mk-dialog" id="rentConfirm" aria-labelledby="rentConfirmTitle">
          <div class="d-modal-box">
            <h2 id="rentConfirmTitle">تأكيد الدفع</h2>
            <p id="rentConfirmText"></p>
            <form method="dialog" class="d-modal-action">
              <button class="d-btn d-btn-primary" value="ok">تأكيد الدفع</button>
              <button class="d-btn d-btn-ghost" value="">إلغاء</button>
            </form>
          </div>
        </dialog>
      </div>`;
  }

  /* -------------------------------------------------------------------
     Pay view
  ------------------------------------------------------------------- */
  // The table row and the phone card of the same asset both carry its
  // position in currentAssets (data-asset), and the month picked in either
  // is kept in pickedMonths — the grid may redraw a row at any time (sort,
  // filter), so the <select> itself can't be the only place it lives.
  function monthSelectHtml(index) {
    const paidSet = new Set(currentPaidMonths[currentAssets[index].assetName] || []);
    const picked = pickedMonths[index] || '';
    // Months already in getAssets()'s paidMonths[assetName] are shown
    // disabled/marked instead of only surfacing as a "already paid" alert
    // after the fact — the backend already knows this before the user picks.
    return `<select class="d-select d-select-sm rent-month" data-role="month" data-asset="${index}" aria-label="اختر الشهر">
      <option value="">اختر الشهر</option>
      ${MONTHS_LIST.map((m) => (paidSet.has(m)
    ? `<option value="${m}" disabled>${m} ✓ مدفوع</option>`
    : `<option value="${m}"${m === picked ? ' selected' : ''}>${m}</option>`)).join('')}
    </select>`;
  }

  function payButtonHtml(index, label) {
    return `<button class="d-btn d-btn-primary d-btn-sm rent-pay" type="button" data-role="pay" data-asset="${index}">${label}</button>`;
  }

  function payColumns() {
    const { compareNumbers } = MKNexus.DataGrid;
    const byDate = (a, b) => (new Date(a || 0)) - (new Date(b || 0));
    const date = (field, headerName) => ({
      field, headerName, minWidth: 120, comparator: byDate,
      valueFormatter: (p) => formatDate(p.value),
      filterValueGetter: (p) => formatDate(p.data[field]),
    });
    return [
      { field: 'assetName', headerName: 'المكتب', minWidth: 150, cellClass: 'mk-cell-strong' },
      { field: 'location', headerName: 'الموقع' },
      { field: 'assetType', headerName: 'النوع', minWidth: 90 },
      { field: 'monthlyRent', headerName: 'الإيجار', minWidth: 100, cellClass: 'mk-cell-num', filter: 'agNumberColumnFilter', comparator: compareNumbers },
      date('contractStart', 'بداية'),
      date('contractEnd', 'نهاية'),
      { field: 'remainingDays', headerName: 'المتبقي', minWidth: 100, filter: 'agNumberColumnFilter', comparator: compareNumbers, cellClass: (p) => ['mk-cell-num', daysClass(p.value)].filter(Boolean) },
      { field: 'ownerName', headerName: 'المالك', minWidth: 140 },
      // Pinned: on a narrow screen the other columns scroll under these two
      // instead of pushing the pay button out of view.
      { colId: 'month', headerName: 'الشهر', pinned: 'left', width: 160, minWidth: 160, flex: 0, sortable: false, filter: false, cellRenderer: (p) => monthSelectHtml(p.data.index) },
      { colId: 'pay', headerName: 'الدفع', pinned: 'left', width: 125, minWidth: 125, flex: 0, sortable: false, filter: false, cellRenderer: (p) => payButtonHtml(p.data.index, 'دفع') },
    ];
  }

  function assetCardHtml(item, index) {
    const remaining = parseInt(item.remainingDays, 10);
    const daysLabel = remaining > 0 ? `${escapeHtml(item.remainingDays)} يوم متبقي` : 'منتهي';
    return `
      <article class="mk-panel mk-card">
        <div class="mk-card__top">
          <div class="mk-card__name">${escapeHtml(item.assetName)}</div>
          <span class="d-badge d-badge-soft ${daysBadge(item.remainingDays)}">${daysLabel}</span>
        </div>
        <dl class="mk-card__grid">
          <div><dt>الموقع</dt><dd>${escapeHtml(item.location)}</dd></div>
          <div><dt>النوع</dt><dd>${escapeHtml(item.assetType)}</dd></div>
          <div><dt>الإيجار الشهري</dt><dd class="is-amount">${escapeHtml(item.monthlyRent)}</dd></div>
          <div><dt>المالك</dt><dd>${escapeHtml(item.ownerName)}</dd></div>
          <div><dt>بداية العقد</dt><dd>${formatDate(item.contractStart)}</dd></div>
          <div><dt>نهاية العقد</dt><dd>${formatDate(item.contractEnd)}</dd></div>
        </dl>
        <div class="rent-card-pay">
          ${monthSelectHtml(index)}
          ${payButtonHtml(index, 'دفع الإيجار')}
        </div>
      </article>`;
  }

  // BUG FIX: printReceipts only ever needs { engineerId, month } — it was
  // never actually scoped to "the payment I just made", it aggregates
  // every paid row for that id+month across all assets. The old button
  // relied on a client-only `lastPaidMonth` variable that got wiped on
  // every reload/re-search, and a month already marked paid was
  // permanently disabled in the per-asset picker — so once an engineer
  // paid without printing immediately (or came back later), there was no
  // way left in the UI to get that receipt again. This lists every month
  // that's actually been paid (across all assets) so any of them can be
  // reprinted at any time, not just the one just paid.
  function paidMonthsUnion() {
    const all = new Set();
    Object.values(currentPaidMonths).forEach((list) => (list || []).forEach((m) => all.add(m)));
    return Array.from(all).sort(MKNexus.Utils.compareMonthKeys).reverse();
  }

  function printMonthOptionsHtml() {
    const months = paidMonthsUnion();
    return '<option value="">اختر شهر الإيصال</option>' + months.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
  }

  function destroyPayGrid() {
    if (payGrid) payGrid.destroy();
    payGrid = null;
  }

  function renderResults(data, paidMonths) {
    currentAssets = Array.isArray(data) ? data : [];
    currentPaidMonths = paidMonths || {};
    pickedMonths = {};
    destroyPayGrid();
    printMonthSelect = null;
    if (!currentAssets.length) {
      payResultEl.innerHTML = '<div class="mk-panel mk-message"><i class="fa-regular fa-folder-open"></i>لا توجد بيانات</div>';
      animateIn(payResultEl);
      return;
    }
    payResultEl.innerHTML = `
      <div class="mk-toolbar">
        <strong>المكاتب والعقود (${currentAssets.length})</strong>
        <div class="mk-filters">
          <select class="d-select" id="rentPrintMonth" aria-label="شهر الإيصال">${printMonthOptionsHtml()}</select>
          <button class="d-btn" type="button" id="rentPrintBtn">
            <i class="fa-solid fa-print"></i><span>تحميل ملف الإيصالات</span>
          </button>
        </div>
      </div>
      <div class="mk-grid-box"><div id="rentPayGrid"></div></div>
      <div class="mk-cards">${currentAssets.map(assetCardHtml).join('')}</div>`;
    payGrid = MKNexus.DataGrid.create(document.getElementById('rentPayGrid'), {
      columns: payColumns(), pageSize: 0, rowHeight: 54, popupParent: rootEl,
    });
    rootEl.classList.toggle('mk-no-grid', !payGrid);
    if (payGrid) payGrid.setRows(currentAssets.map((item, index) => ({ ...item, index })));
    printMonthSelect = document.getElementById('rentPrintMonth');
    animateIn(payResultEl);
  }

  function loadData() {
    const id = engineerInput.value.trim();
    if (!id) { MKNexus.Toast.warning('أدخل رقم المهندس'); return; }
    const loadBtn = document.getElementById('rentLoadBtn');
    const myMount = mountId; // the answer is ignored if the user left the module meanwhile
    currentEngineerId = id;
    showLoader('جاري تحميل البيانات...');
    if (loadBtn) loadBtn.disabled = true; // prevents overlapping/racing getAssets() calls (Enter + click, or a double-click)
    MKNexus.RentApi.getAssets(id)
      .then(({ assets, paidMonths }) => { if (myMount !== mountId) return; hideLoader(); renderResults(assets, paidMonths); })
      .catch((error) => { if (myMount !== mountId) return; hideLoader(); MKNexus.Toast.error(error.message || 'خطأ في الاتصال'); })
      .finally(() => { if (loadBtn) loadBtn.disabled = false; });
  }

  // Resolves true only for the confirm button. The answer is taken from the
  // button press (see bindPayView), not from the dialog's "close" event:
  // that one fires late, so it could answer the *next* question. Opening
  // again settles any question left hanging (Escape) as a no, so one press
  // can never confirm two payments.
  function askToConfirm(item, month) {
    settleConfirm(false);
    document.getElementById('rentConfirmText').textContent = `تأكيد دفع إيجار "${item.assetName}" عن شهر ${month}؟ لا يمكن التراجع بعد التسجيل.`;
    return new Promise((resolve) => {
      settleConfirm = resolve;
      document.getElementById('rentConfirm').showModal();
    });
  }

  async function handlePay(btn) {
    const index = Number(btn.dataset.asset);
    const item = currentAssets[index];
    const month = pickedMonths[index];
    if (!item) return;
    if (!month) { MKNexus.Toast.warning('اختر الشهر'); return; }

    // BUG FIX: this used to fire the (permanent, no-undo) payment record
    // the instant "دفع" was clicked, with no confirmation step — a
    // wrong month picked by mistake became a real financial record with
    // no way to cancel it. One extra step for a state that can't be
    // undone is worth the friction.
    const myMount = mountId;
    const engineerId = currentEngineerId;
    if (!(await askToConfirm(item, month)) || myMount !== mountId) return;

    const originalLabel = btn.textContent;
    btn.disabled = true;
    showLoader('جاري تسجيل الدفع...');
    MKNexus.RentApi.confirmPayment({ engineerId, assetName: item.assetName, month })
      .then(() => {
        if (myMount !== mountId) return;
        hideLoader();
        if (!currentPaidMonths[item.assetName]) currentPaidMonths[item.assetName] = [];
        currentPaidMonths[item.assetName].push(month);

        // The same asset renders in BOTH the desktop table row and the
        // mobile card (only one visible at a time via CSS). Mark the month
        // paid in-place in both so the same asset can still pay a
        // *different* month next, whichever layout is showing.
        payResultEl.querySelectorAll('[data-role="month"]').forEach((sel) => {
          const at = Number(sel.dataset.asset);
          if (currentAssets[at]?.assetName !== item.assetName) return;
          const paidOption = Array.from(sel.options).find((o) => o.value === month);
          if (paidOption) { paidOption.disabled = true; paidOption.textContent = `${month} ✓ مدفوع`; }
          sel.value = '';
          delete pickedMonths[at];
        });

        // Refresh the print-month list with the just-paid month included,
        // and default straight to it so printing right away still needs
        // no extra picking — while leaving every other paid month
        // available to reprint whenever, not just this one right now.
        if (printMonthSelect) {
          printMonthSelect.innerHTML = printMonthOptionsHtml();
          printMonthSelect.value = month;
        }

        btn.textContent = 'تم الدفع ✓';
        btn.classList.add('is-paid');
        window.setTimeout(() => {
          btn.textContent = originalLabel;
          btn.classList.remove('is-paid');
          btn.disabled = false;
        }, 1600);
      })
      .catch((error) => {
        btn.disabled = false;
        if (myMount === mountId) hideLoader();
        MKNexus.Toast.error(error.message || 'خطأ أثناء الدفع');
      });
  }

  function handlePrintReceipts() {
    if (!currentEngineerId) { MKNexus.Toast.warning('أدخل رقم المهندس'); return; }
    const month = printMonthSelect?.value;
    if (!month) { MKNexus.Toast.warning('اختر الشهر'); return; }
    showLoader('جاري تجهيز ملف الإيصالات...');
    MKNexus.RentApi.printReceipts({ engineerId: currentEngineerId, month })
      .then((res) => {
        hideLoader();
        if (res?.pdfUrl && MKNexus.Utils.isSafeHttpsUrl(res.pdfUrl)) window.location.href = res.pdfUrl;
        else MKNexus.Toast.error('لم يتم إنشاء ملف الإيصالات');
      })
      .catch((error) => { hideLoader(); MKNexus.Toast.error(error.message || 'تعذر فتح ملف الإيصالات'); });
  }

  function bindPayView() {
    document.getElementById('rentLoadBtn').addEventListener('click', loadData);
    engineerInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadData(); });
    document.getElementById('rentConfirm').addEventListener('submit', (e) => settleConfirm(e.submitter?.value === 'ok'));
    payResultEl.addEventListener('change', (e) => {
      if (!e.target.matches('[data-role="month"]')) return;
      const { value, dataset: { asset } } = e.target;
      pickedMonths[Number(asset)] = value;
      // Keep the table row and the card on the same month.
      payResultEl.querySelectorAll(`[data-role="month"][data-asset="${asset}"]`).forEach((sel) => { sel.value = value; });
    });
    payResultEl.addEventListener('click', (e) => {
      if (e.target.closest('#rentPrintBtn')) { handlePrintReceipts(); return; }
      const payBtn = e.target.closest('[data-role="pay"]');
      if (payBtn && !payBtn.classList.contains('is-paid')) handlePay(payBtn);
    });
  }

  /* -------------------------------------------------------------------
     Report view (admin only)
  ------------------------------------------------------------------- */
  // Year first, then only the months that actually have records in that
  // year. Opens on the latest year and its latest month, as before.
  function buildYearFilter(data) {
    const { monthKeyYear } = MKNexus.Utils;
    const years = [...new Set(data.map((r) => monthKeyYear(r.month)).filter(Boolean))].sort().reverse();
    yearFilterEl.innerHTML = '<option value="">كل السنوات</option>' + years.map((y) => `<option value="${y}">${y}</option>`).join('');
    if (years.length) yearFilterEl.value = years[0];
    buildMonthFilter({ pickLatest: true });
  }

  function buildMonthFilter({ pickLatest = false } = {}) {
    const { monthKeyYear, monthKeyLabel, compareMonthKeys } = MKNexus.Utils;
    const year = yearFilterEl.value;
    const previous = monthFilterEl.value;
    const months = [...new Set(reportAllData.map((r) => r.month).filter(Boolean))]
      .filter((m) => !year || monthKeyYear(m) === year)
      .sort(compareMonthKeys).reverse();
    monthFilterEl.innerHTML = '<option value="">كل الشهور</option>' + months.map((m) => {
      const label = year ? monthKeyLabel(m) : m;
      return `<option value="${escapeHtml(m)}">${escapeHtml(label)}</option>`;
    }).join('');
    if (months.includes(previous)) monthFilterEl.value = previous;
    else if (pickLatest && months.length) monthFilterEl.value = months[0];
  }

  function buildSectorFilter(data) {
    const sectors = [...new Set(data.map((r) => r.sectorName).filter(Boolean))].sort();
    sectorFilterEl.innerHTML = '<option value="">كل القطاعات</option>' + sectors.map((x) => `<option value="${escapeHtml(x)}">${escapeHtml(x)}</option>`).join('');
  }

  function applyReportFilter() {
    const year = yearFilterEl.value;
    const month = monthFilterEl.value;
    const sector = sectorFilterEl.value;
    const status = statusFilterEl.value;
    reportFiltered = reportAllData.filter((r) => {
      if (year && MKNexus.Utils.monthKeyYear(r.month) !== year) return false;
      if (month && r.month !== month) return false;
      if (sector && r.sectorName !== sector) return false;
      if (status === 'paid' && r.status !== 'paid') return false;
      if (status === 'unpaid' && r.status !== 'unpaid') return false;
      return true;
    });
    renderKPIs(reportFiltered);
    renderByReportTab();
  }

  function renderKPIs(data) {
    const paid = data.filter((r) => r.status === 'paid');
    const unpaid = data.filter((r) => r.status === 'unpaid');
    document.getElementById('rentKpiTotal').textContent = String(data.length);
    document.getElementById('rentKpiPaid').textContent = String(paid.length);
    document.getElementById('rentKpiUnpaid').textContent = String(unpaid.length);
    document.getElementById('rentKpiPaidAmt').textContent = fmtNumber(paid.reduce((s, r) => s + (Number(r.monthlyRent) || 0), 0));
    document.getElementById('rentKpiUnpaidAmt').textContent = fmtNumber(unpaid.reduce((s, r) => s + (Number(r.monthlyRent) || 0), 0));
  }

  function statusBadge(status) {
    return status === 'paid'
      ? '<span class="d-badge d-badge-soft d-badge-success">دفع</span>'
      : '<span class="d-badge d-badge-soft d-badge-error">لم يدفع</span>';
  }

  // What happened to a contract after this month was paid. The row itself
  // keeps the amount that was really paid (see backend getRentReport).
  function contractNote(r) {
    if (r.status !== 'paid') return null;
    if (r.amountMissing) return { text: 'المبلغ غير مسجل في الشيت', badge: 'd-badge-error', row: 'rent-row-ended' };
    if (r.contractState === 'cancelled') return { text: 'العقد اتلغى', badge: 'd-badge-error', row: 'rent-row-ended' };
    if (r.contractState === 'expired') return { text: 'العقد انتهى', badge: 'd-badge-error', row: 'rent-row-ended' };
    const rentText = r.rentChanged ? `الإيجار اتغير، حالياً ${fmtNumber(r.currentRent)}` : '';
    if (r.transferred) {
      const moved = `المكتب اتنقل لـ ${r.currentEngineerName || r.currentEngineerId}`;
      return { text: [moved, rentText].filter(Boolean).join(' - '), badge: 'd-badge-info', row: 'rent-row-moved' };
    }
    if (rentText) return { text: rentText, badge: 'd-badge-warning', row: 'rent-row-changed' };
    return null;
  }
  const noteText = (r) => contractNote(r)?.text || '';
  function noteBadge(r) {
    const note = contractNote(r);
    return note ? `<span class="d-badge d-badge-soft ${note.badge}">${escapeHtml(note.text)}</span>` : '';
  }

  // paidAt arrives as "dd/MM/yyyy" text — reordered so it sorts by date.
  function dayKey(value) {
    return String(value || '').split('/').reverse().join('-');
  }

  function reportColumns(layout) {
    const { INDEX_COLUMN, compareNumbers } = MKNexus.DataGrid;
    const rent = {
      field: 'monthlyRent', headerName: 'الإيجار الشهري', minWidth: 130, cellClass: 'mk-cell-num',
      filter: 'agNumberColumnFilter', comparator: compareNumbers, valueFormatter: (p) => fmtNumber(p.value),
    };
    const month = { field: 'month', headerName: 'الشهر', comparator: MKNexus.Utils.compareMonthKeys };
    if (layout === 'offices') {
      return [
        INDEX_COLUMN,
        { field: 'assetName', headerName: 'اسم المكتب', minWidth: 160, cellClass: ['mk-cell-strong', 'mk-bad'] },
        { field: 'location', headerName: 'الموقع' },
        { field: 'assetType', headerName: 'النوع' },
        rent,
        { field: 'ownerName', headerName: 'المالك', minWidth: 150 },
        { field: 'engineerName', headerName: 'المهندس المسؤول', minWidth: 160 },
        month,
      ];
    }
    return [
      INDEX_COLUMN,
      { field: 'engineerId', headerName: 'رقم المهندس', minWidth: 120, cellClass: 'mk-cell-muted' },
      { field: 'engineerName', headerName: 'اسم المهندس', minWidth: 160 },
      { field: 'sectorName', headerName: 'القطاع', minWidth: 120, valueFormatter: (p) => p.value || '—' },
      { field: 'assetName', headerName: 'اسم المكتب', minWidth: 160, cellClass: 'mk-cell-strong' },
      { field: 'location', headerName: 'الموقع' },
      rent,
      month,
      { field: 'status', headerName: 'الحالة', filterValueGetter: (p) => (p.data.status === 'paid' ? 'دفع' : 'لم يدفع'), cellRenderer: (p) => statusBadge(p.value) },
      { field: 'paidAt', headerName: 'تاريخ الدفع', minWidth: 125, cellClass: 'mk-cell-muted', comparator: (a, b) => dayKey(a).localeCompare(dayKey(b)) },
      { colId: 'note', headerName: 'ملاحظات', minWidth: 300, valueGetter: (p) => noteText(p.data), cellRenderer: (p) => noteBadge(p.data) || '—' },
    ];
  }

  // One message for both layouts: loading problems used to be written into
  // the desktop table only, so on a phone the report just looked blank.
  function showReportMessage(text) {
    reportMessageEl.textContent = text || '';
    reportMessageEl.hidden = !text;
    reportGridBoxEl.hidden = !!text;
    reportCardsEl.hidden = !!text;
  }

  function rowsForTab() {
    if (reportActiveTab === 'paid') return reportFiltered.filter((r) => r.status === 'paid');
    if (reportActiveTab === 'unpaid' || reportActiveTab === 'offices') return reportFiltered.filter((r) => r.status === 'unpaid');
    return reportFiltered;
  }

  function renderByReportTab() {
    const data = rowsForTab();
    const layout = reportActiveTab === 'offices' ? 'offices' : 'main';
    if (reportGrid) {
      if (layout !== reportLayout) reportGrid.setColumns(reportColumns(layout));
      reportGrid.setRows(data);
    }
    reportLayout = layout;
    renderReportCards(data);
    if (data.length) showReportMessage('');
    else showReportMessage(layout === 'offices' ? 'جميع المكاتب دفعت الإيجار' : 'لا توجد بيانات مطابقة');
  }

  function renderReportCards(data) {
    reportCardsEl.innerHTML = data.map((r) => {
      const isPaid = r.status === 'paid';
      return `
      <article class="mk-panel mk-card ${contractNote(r)?.row || ''}">
        <div class="mk-card__top"><div class="mk-card__name">${escapeHtml(r.assetName) || '—'}</div>${statusBadge(r.status)}</div>
        <dl class="mk-card__grid">
          <div><dt>المهندس</dt><dd>${escapeHtml(r.engineerName) || '—'}</dd></div>
          <div><dt>الموقع</dt><dd>${escapeHtml(r.location) || '—'}</dd></div>
          <div><dt>الإيجار الشهري</dt><dd class="is-amount">${fmtNumber(r.monthlyRent)} ج</dd></div>
          <div><dt>الشهر</dt><dd>${escapeHtml(r.month) || '—'}</dd></div>
          ${isPaid ? `<div><dt>تاريخ الدفع</dt><dd>${escapeHtml(r.paidAt) || '—'}</dd></div>` : ''}
          <div><dt>المالك</dt><dd>${escapeHtml(r.ownerName) || '—'}</dd></div>
        </dl>
        ${contractNote(r) ? `<div class="rent-card-note">${noteBadge(r)}</div>` : ''}
      </article>`;
    }).join('');
  }

  // Exports what the table shows, including column filters and sorting.
  function exportExcel() {
    const data = reportGrid ? reportGrid.visibleRows() : rowsForTab();
    if (!data.length) { MKNexus.Toast.warning('لا توجد بيانات للتصدير'); return; }
    if (typeof XLSX === 'undefined') { MKNexus.Toast.warning('تعذر تحميل مكتبة التصدير'); return; }

    const month = monthFilterEl.value || yearFilterEl.value || 'كل_الشهور';
    exportBtn.disabled = true;
    const rows = data.map((r, i) => ({
      '#': i + 1,
      'رقم المهندس': r.engineerId || '',
      'اسم المهندس': r.engineerName || '',
      'القطاع': r.sectorName || '',
      'اسم المكتب': r.assetName || '',
      'الموقع': r.location || '',
      'نوع المكتب': r.assetType || '',
      'الإيجار الشهري': Number(r.monthlyRent) || 0,
      'الشهر': r.month || '',
      'الحالة': r.status === 'paid' ? 'دفع ✅' : 'لم يدفع ❌',
      'تاريخ الدفع': r.paidAt || '',
      'المالك': r.ownerName || '',
      'ملاحظات': noteText(r),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 5 }, { wch: 14 }, { wch: 20 }, { wch: 14 }, { wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 18 }, { wch: 30 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'الإيجارات');
    XLSX.writeFile(wb, `تقرير_الإيجارات_${month}.xlsx`);
    exportBtn.disabled = false;
  }

  function loadReport() {
    const myMount = mountId;
    showLoader('جاري تحميل بيانات الإيجارات...');
    // An administration manager sees the engineers of their
    // administration's regions; a sector head sees their whole sector;
    // Admin sees everyone. The team comes from the Org Chart (see
    // core/data/team-directory.js's header comment for why this is a
    // client-side filter rather than a backend one — Rent has no
    // login/session concept of its own).
    // Loaded for Admin too: it also tells each row's sector (Traditional /
    // Mechanical) for the sector filter.
    const directoryReady = MKNexus.TeamDirectory.ensureLoaded();
    Promise.all([MKNexus.RentApi.getRentReport(), directoryReady])
      .then(([data]) => {
        if (myMount !== mountId) return;
        hideLoader();
        // The backend action can respond successfully with something that
        // isn't a rows array (e.g. getRentReport not implemented on this
        // deployment yet) — that's a config problem, not "no data", so it
        // gets its own message instead of silently looking like an empty
        // report.
        if (!Array.isArray(data)) {
          showReportMessage('أضف action=getRentReport في الـ Apps Script أولاً');
          return;
        }
        const sectors = MKNexus.TeamDirectory.sectorByEngineerId();
        // An office belongs to the team of whoever holds it now as well as
        // of whoever paid: an engineer who left is on nobody's team, and
        // their payments would otherwise vanish from the manager's report.
        const idsOf = (r) => [r.engineerId, r.currentEngineerId].map((id) => String(id ?? '').trim()).filter(Boolean);
        const myTeam = MKNexus.Access.isAdmin() ? null : MKNexus.TeamDirectory.myEngineerIds();
        const scoped = data
          .filter((r) => !myTeam || idsOf(r).some((id) => myTeam.has(id)))
          .map((r) => ({ ...r, sectorName: idsOf(r).map((id) => sectors.get(id)).find(Boolean) || '' }));
        reportAllData = reportFiltered = scoped;
        buildYearFilter(scoped);
        buildSectorFilter(scoped);
        applyReportFilter();
        animateIn(document.getElementById('rentStats'));
      })
      .catch((error) => {
        if (myMount !== mountId) return;
        hideLoader();
        showReportMessage(error.message || 'تعذر الاتصال بالخادم');
      });
  }

  function bindReportView() {
    reportGrid = MKNexus.DataGrid.create(document.getElementById('rentReportGrid'), {
      columns: reportColumns('main'), popupParent: rootEl, rowClass: (r) => contractNote(r)?.row,
    });
    rootEl.classList.toggle('mk-no-grid', !reportGrid);
    showReportMessage('اختر شهراً لعرض البيانات');
    yearFilterEl.addEventListener('change', () => { buildMonthFilter({ pickLatest: true }); applyReportFilter(); });
    monthFilterEl.addEventListener('change', applyReportFilter);
    sectorFilterEl.addEventListener('change', applyReportFilter);
    statusFilterEl.addEventListener('change', applyReportFilter);
    exportBtn.addEventListener('click', exportExcel);
    containerEl.querySelectorAll('[data-report-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        containerEl.querySelectorAll('[data-report-tab]').forEach((b) => b.classList.remove('d-tab-active'));
        btn.classList.add('d-tab-active');
        reportActiveTab = btn.dataset.reportTab;
        renderByReportTab();
      });
    });
  }

  function bindTopTabs() {
    tabsEl.hidden = false;
    tabsEl.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tabsEl.querySelectorAll('[data-tab]').forEach((b) => b.classList.remove('d-tab-active'));
        btn.classList.add('d-tab-active');
        const tab = btn.dataset.tab;
        payViewEl.hidden = tab !== 'pay';
        reportViewEl.hidden = tab !== 'report';
        if (tab === 'report' && !reportLoadedOnce) { reportLoadedOnce = true; loadReport(); }
      });
    });
  }

  /* -------------------------------------------------------------------
     Mount / unmount
  ------------------------------------------------------------------- */
  function cacheDom() {
    rootEl = containerEl.querySelector('.rent-module');
    engineerInput = document.getElementById('rentEngineerId');
    engineerHintEl = document.getElementById('rentEngineerHint');
    payResultEl = document.getElementById('rentPayResult');
    payViewEl = document.getElementById('rentPayView');
    reportViewEl = document.getElementById('rentReportView');
    tabsEl = document.getElementById('rentTabs');
    reportMessageEl = document.getElementById('rentReportMessage');
    reportGridBoxEl = document.getElementById('rentReportGridBox');
    reportCardsEl = document.getElementById('rentReportCards');
    yearFilterEl = document.getElementById('rentYearFilter');
    monthFilterEl = document.getElementById('rentMonthFilter');
    sectorFilterEl = document.getElementById('rentSectorFilter');
    statusFilterEl = document.getElementById('rentStatusFilter');
    exportBtn = document.getElementById('rentExportBtn');
    loaderEl = document.getElementById('rentLoader');
    loaderTextEl = document.getElementById('rentLoaderText');
  }

  function mount(container) {
    containerEl = container;
    mountId += 1;
    container.innerHTML = template();
    cacheDom();

    reportLoadedOnce = false;
    reportActiveTab = 'all';
    reportLayout = 'main';
    reportAllData = [];
    reportFiltered = [];
    pickedMonths = {};
    currentAssets = [];
    currentPaidMonths = {};

    const linkedId = sessionEngineerId();
    if (linkedId) {
      currentEngineerId = linkedId;
      engineerInput.value = linkedId;
      engineerInput.readOnly = true;
      const name = MKNexus.SessionData?.profile?.name;
      engineerHintEl.textContent = name ? `🔒 مرتبط بحسابك: ${name}` : '🔒 مرتبط برقم مهندسك';
      engineerHintEl.hidden = false;
    } else if (currentEngineerId) {
      engineerInput.value = currentEngineerId;
    }

    bindPayView();
    if (MKNexus.Access.canViewReports()) {
      bindTopTabs();
      bindReportView();
    }

    // The ID is already known and locked — no reason to make the
    // engineer click "عرض البيانات" too before seeing anything.
    if (linkedId) loadData();

    if (typeof gsap !== 'undefined' && !prefersReducedMotion()) {
      gsap.fromTo([containerEl.querySelector('.mk-header'), containerEl.querySelector('.rent-search')],
        { opacity: 0, y: 14 },
        { opacity: 1, y: 0, duration: 0.5, stagger: 0.08, ease: 'power2.out' });
    }
  }

  function unmount(container) {
    mountId += 1;
    destroyPayGrid();
    if (reportGrid) reportGrid.destroy();
    reportGrid = null;
    container.innerHTML = '';
  }

  return { mount, unmount };
})();
