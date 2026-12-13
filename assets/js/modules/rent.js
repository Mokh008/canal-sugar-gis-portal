window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Rent module. Ported from the standalone site at
   mokh008.github.io/Rent-Payment-UI (index.html = pay view, rent-report.html
   = admin report view) into the MK Nexus shell/design system. The backend
   contracts (URLs, actions, field names) are untouched — see
   api/rent-config.js's header comment.

   Differences from the source site, by design:
     - Visual identity now follows MK Nexus's tokens (tokens.css) instead
       of the source's own teal/indigo mk-theme.css.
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
  let engineerInput, engineerHintEl, printMonthSelect, payResultEl, payViewEl, reportViewEl, tabsEl,
    reportTableEl, monthFilterEl, statusFilterEl,
    exportBtn, loaderEl, loaderTextEl;

  let currentEngineerId = null;
  let currentAssets = [];
  let currentPaidMonths = {}; // { [assetName]: ["MM-YYYY", ...] }, from getAssets()
  let reportAllData = [];
  let reportFiltered = [];
  let reportActiveTab = 'all';
  let reportLoadedOnce = false;

  /* -------------------------------------------------------------------
     Utilities — shared with Attendance/Expenses via core/utils.js instead
     of each module carrying its own identical copy.
  ------------------------------------------------------------------- */
  const escapeHtml = MKNexus.Utils.escapeHtml;
  // Latin digits throughout (IDs and month keys already are) — see the
  // same note in modules/expenses.js.
  const fmtNumber = (n) => MKNexus.Utils.fmtNumber(n, 'en-US');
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

  function sanitizeKey(name) {
    return String(name || '').replace(/\s/g, '_');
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
    if (!d) return '—';
    const date = new Date(d);
    return Number.isNaN(date.getTime()) ? escapeHtml(d) : date.toLocaleDateString('en-GB');
  }

  // Contract status from the remaining days: label + urgency class.
  function contractStatus(n) {
    const v = parseInt(n, 10);
    if (Number.isNaN(v)) return { cls: '', label: '—' };
    if (v <= 0) return { cls: 'rent-status--crit', label: 'العقد منتهي' };
    if (v <= 30) return { cls: 'rent-status--crit', label: `متبقي ${v} يوم` };
    if (v <= 90) return { cls: 'rent-status--warn', label: `متبقي ${v} يوم` };
    return { cls: 'rent-status--ok', label: `متبقي ${v} يوم` };
  }

  /* -------------------------------------------------------------------
     Template
  ------------------------------------------------------------------- */
  function template() {
    return `
      <div class="rent-module" dir="rtl">
        <div class="rent-module__header">
          <div class="rent-module__heading">
            <h1 class="rent-module__title">دفع الإيجارات</h1>
            <p class="rent-module__subtitle">إدارة عقود ومدفوعات إيجار المكاتب والأراضي</p>
          </div>
          <div class="rent-tabs" id="rentTabs" hidden>
            <button class="rent-tab is-active" type="button" data-tab="pay">دفع الإيجار</button>
            <button class="rent-tab" type="button" data-tab="report">التقرير الإداري</button>
          </div>
        </div>

        <section class="rent-view" id="rentPayView">
          <div class="rent-search-card">
            <div class="rent-field">
              <label class="rent-label" for="rentEngineerId">رقم المهندس</label>
              <div class="rent-input-wrap">
                <i class="fa-solid fa-id-card rent-input-icon"></i>
                <input class="rent-input rent-input--icon" id="rentEngineerId" type="text" placeholder="مثال: 1001777" inputmode="numeric">
              </div>
            </div>
            <button class="btn btn--primary rent-search-btn" type="button" id="rentLoadBtn">
              <i class="fa-solid fa-magnifying-glass"></i><span>عرض الأصول</span>
            </button>
            <div class="rent-hint rent-hint--identity" id="rentEngineerHint" hidden></div>
          </div>
          <div id="rentPayResult"></div>
        </section>

        <section class="rent-view" id="rentReportView" hidden>
          <div class="rent-report-toolbar">
            <div class="rent-filter-row">
              <select class="rent-select" id="rentMonthFilter"><option value="">اختر الشهر</option></select>
              <select class="rent-select" id="rentStatusFilter">
                <option value="">كل الحالات</option>
                <option value="paid">دفعوا</option>
                <option value="unpaid">لم يدفعوا</option>
              </select>
            </div>
            <button class="btn btn--ghost rent-export-btn" type="button" id="rentExportBtn">
              <i class="fa-solid fa-file-excel"></i><span>تصدير Excel</span>
            </button>
          </div>

          <div class="rent-kpi-strip">
            <div class="rent-kpi"><span class="rent-kpi__label">إجمالي المكاتب</span><span class="rent-kpi__value" id="rentKpiTotal">—</span></div>
            <div class="rent-kpi"><span class="rent-kpi__label"><span class="rent-status rent-status--paid"></span>دفعوا</span><span class="rent-kpi__value" id="rentKpiPaid">—</span></div>
            <div class="rent-kpi"><span class="rent-kpi__label"><span class="rent-status rent-status--unpaid"></span>لم يدفعوا</span><span class="rent-kpi__value" id="rentKpiUnpaid">—</span></div>
            <div class="rent-kpi"><span class="rent-kpi__label">إجمالي المدفوع</span><span class="rent-kpi__value rent-kpi__value--success" id="rentKpiPaidAmt">—</span></div>
            <div class="rent-kpi"><span class="rent-kpi__label">المتبقي للتحصيل</span><span class="rent-kpi__value rent-kpi__value--danger" id="rentKpiUnpaidAmt">—</span></div>
          </div>

          <div class="rent-segmented" role="tablist">
            <button class="rent-segmented__btn is-active" type="button" data-report-tab="all">الكل</button>
            <button class="rent-segmented__btn" type="button" data-report-tab="paid">دفعوا</button>
            <button class="rent-segmented__btn" type="button" data-report-tab="unpaid">لم يدفعوا</button>
            <button class="rent-segmented__btn" type="button" data-report-tab="offices">مكاتب غير مدفوعة</button>
          </div>

          <div class="rent-table-wrap">
            <div id="rentReportTable"><div class="rent-state-msg">جاري التحميل...</div></div>
          </div>
        </section>

        <div class="rent-loader" id="rentLoader">
          <div class="rent-spinner"></div>
          <div class="rent-loader-text" id="rentLoaderText">جاري التنفيذ...</div>
        </div>
      </div>`;
  }

  /* -------------------------------------------------------------------
     Pay view
  ------------------------------------------------------------------- */
  // One card per asset — the same markup on desktop and mobile (this
  // used to be a 10-column table with a select + button in every row,
  // plus a second, separate card layout for phones).
  function assetCardHtml(item) {
    const key = sanitizeKey(item.assetName);
    const status = contractStatus(item.remainingDays);
    const rent = Number(item.monthlyRent);
    const rentText = Number.isFinite(rent) && String(item.monthlyRent).trim() !== '' ? fmtNumber(rent) : escapeHtml(item.monthlyRent || '—');
    const meta = [item.assetType, item.location].filter(Boolean).map(escapeHtml).join(' · ');
    return `
      <div class="rent-card rent-asset-card" data-asset-key="${escapeHtml(key)}">
        <div class="rent-asset-card__header">
          <div>
            <div class="rent-asset-card__name">${escapeHtml(item.assetName)}</div>
            ${meta ? `<div class="rent-asset-card__meta">${meta}</div>` : ''}
          </div>
          <div class="rent-asset-card__rent"><strong>${rentText}</strong><span>جنيه / شهر</span></div>
        </div>
        <div class="rent-asset-card__info">
          <div><span class="rent-asset-card__label">المالك</span><span class="rent-asset-card__value">${escapeHtml(item.ownerName) || '—'}</span></div>
          <div><span class="rent-asset-card__label">حالة العقد</span><span class="rent-status ${status.cls}">${escapeHtml(status.label)}</span></div>
          <div><span class="rent-asset-card__label">بداية العقد</span><span class="rent-asset-card__value">${formatDate(item.contractStart)}</span></div>
          <div><span class="rent-asset-card__label">نهاية العقد</span><span class="rent-asset-card__value">${formatDate(item.contractEnd)}</span></div>
        </div>
        <div class="rent-asset-card__actions">
          ${monthSelectHtml(currentPaidMonths[item.assetName])}
          <button class="btn btn--primary rent-pay-btn" type="button" data-role="pay">دفع</button>
        </div>
      </div>`;
  }

  // Months already in getAssets()'s paidMonths[assetName] are shown
  // disabled/marked instead of only surfacing as a "already paid" alert
  // after the fact — the backend already knows this before the user picks.
  function monthSelectHtml(paidList) {
    const paidSet = new Set(paidList || []);
    return `<select class="rent-select rent-month-select" data-role="month" aria-label="شهر الدفع">
      <option value="">اختر شهر الدفع</option>
      ${MONTHS_LIST.map((m) => (paidSet.has(m)
    ? `<option value="${m}" disabled>${m} (مدفوع)</option>`
    : `<option value="${m}">${m}</option>`)).join('')}
    </select>`;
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
    return '<option value="">اختر شهر الإيصال</option>' + months.map((m) => `<option value="${m}">${m}</option>`).join('');
  }

  function renderResults(data, paidMonths) {
    currentAssets = Array.isArray(data) ? data : [];
    currentPaidMonths = paidMonths || {};
    if (!currentAssets.length) {
      payResultEl.innerHTML = '<div class="rent-empty"><i class="fa-regular fa-folder-open"></i><p>لا توجد أصول مسجلة لهذا المهندس</p></div>';
      animateIn(payResultEl);
      return;
    }
    payResultEl.innerHTML = `
      <div class="rent-results-head">
        <div class="rent-results-title">الأصول المؤجرة<span>(${currentAssets.length})</span></div>
        <div class="rent-print-row" id="rentPrintRow">
          <select class="rent-select" id="rentPrintMonth" aria-label="شهر الإيصال">${printMonthOptionsHtml()}</select>
          <button class="btn btn--ghost rent-print-btn" type="button" id="rentPrintBtn">
            <i class="fa-solid fa-print"></i><span>تحميل الإيصالات</span>
          </button>
        </div>
      </div>
      <div class="rent-assets">${currentAssets.map(assetCardHtml).join('')}</div>`;
    printMonthSelect = document.getElementById('rentPrintMonth');
    animateIn(payResultEl);
  }

  function loadData() {
    const id = engineerInput.value.trim();
    if (!id) { MKNexus.Toast.warning('أدخل رقم المهندس'); return; }
    const loadBtn = document.getElementById('rentLoadBtn');
    currentEngineerId = id;
    showLoader('جاري تحميل البيانات...');
    if (loadBtn) loadBtn.disabled = true; // prevents overlapping/racing getAssets() calls (Enter + click, or a double-click)
    MKNexus.RentApi.getAssets(id)
      .then(({ assets, paidMonths }) => { hideLoader(); renderResults(assets, paidMonths); })
      .catch((error) => { hideLoader(); MKNexus.Toast.error(error.message || 'خطأ في الاتصال'); })
      .finally(() => { if (loadBtn) loadBtn.disabled = false; });
  }

  function handlePay(btn) {
    const row = btn.closest('[data-asset-key]');
    const key = row?.dataset.assetKey;
    const item = currentAssets.find((a) => sanitizeKey(a.assetName) === key);
    const select = row?.querySelector('[data-role="month"]');
    const month = select?.value;
    if (!item) return;
    if (!month) { MKNexus.Toast.warning('اختر الشهر'); return; }

    // BUG FIX: this used to fire the (permanent, no-undo) payment record
    // the instant "دفع" was clicked, with no confirmation step — a
    // wrong month picked by mistake became a real financial record with
    // no way to cancel it. One extra step for a state that can't be
    // undone is worth the friction.
    const confirmed = window.confirm(`تأكيد دفع إيجار "${item.assetName}" عن شهر ${month}؟`);
    if (!confirmed) return;

    const originalLabel = btn.textContent;
    btn.disabled = true;
    showLoader('جاري تسجيل الدفع...');
    MKNexus.RentApi.confirmPayment({ engineerId: currentEngineerId, assetName: item.assetName, month })
      .then(() => {
        hideLoader();
        if (!currentPaidMonths[item.assetName]) currentPaidMonths[item.assetName] = [];
        currentPaidMonths[item.assetName].push(month);

        // The same asset renders in BOTH the desktop table row and the
        // mobile card (same data-asset-key, only one visible at a time via
        // CSS) — updating only the clicked one used to leave the other
        // still offering to pay an already-paid month if the viewport
        // crossed the 768px breakpoint afterward. Mark it paid in-place in
        // both so the same asset can still pay a *different* month next.
        payResultEl.querySelectorAll(`[data-asset-key="${CSS.escape(key)}"] [data-role="month"]`).forEach((sel) => {
          const paidOption = Array.from(sel.options).find((o) => o.value === month);
          if (paidOption) { paidOption.disabled = true; paidOption.textContent = `${month} (مدفوع)`; }
          sel.value = '';
        });

        // Refresh the print-month list with the just-paid month included,
        // and default straight to it so printing right away still needs
        // no extra picking — while leaving every other paid month
        // available to reprint whenever, not just this one right now.
        if (printMonthSelect) {
          printMonthSelect.innerHTML = printMonthOptionsHtml();
          printMonthSelect.value = month;
        }

        btn.textContent = 'تم الدفع';
        btn.classList.add('is-paid');
        window.setTimeout(() => {
          btn.textContent = originalLabel;
          btn.classList.remove('is-paid');
          btn.disabled = false;
        }, 1600);
      })
      .catch((error) => {
        hideLoader();
        btn.disabled = false;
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
    payResultEl.addEventListener('click', (e) => {
      if (e.target.closest('#rentPrintBtn')) { handlePrintReceipts(); return; }
      const payBtn = e.target.closest('[data-role="pay"]');
      if (payBtn && !payBtn.classList.contains('is-paid')) handlePay(payBtn);
    });
  }

  /* -------------------------------------------------------------------
     Report view (admin only)
  ------------------------------------------------------------------- */
  function buildMonthFilter(data) {
    const months = [...new Set(data.map((r) => r.month).filter(Boolean))].sort(MKNexus.Utils.compareMonthKeys).reverse();
    monthFilterEl.innerHTML = '<option value="">اختر الشهر</option>' + months.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
    if (months.length) { monthFilterEl.value = months[0]; applyReportFilter(); }
  }

  function applyReportFilter() {
    const month = monthFilterEl.value;
    const status = statusFilterEl.value;
    reportFiltered = reportAllData.filter((r) => {
      if (month && r.month !== month) return false;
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

  /* Report table — Tabulator (sortable headers, totals row, sticky
     header; on narrow screens the less important columns fold into an
     expandable row). The "offices" tab uses its own column set, so the
     table is rebuilt whenever the column set changes. Every formatter
     escapes what it prints. */
  let reportTable = null;
  let reportTableMode = null;
  let reportTableReady = false;
  let pendingTableData = null;

  function destroyReportTable() {
    if (reportTable) { reportTable.destroy(); reportTable = null; }
    reportTableMode = null;
    reportTableReady = false;
    pendingTableData = null;
  }

  function showTableMessage(text) {
    destroyReportTable();
    reportTableEl.innerHTML = `<div class="rent-state-msg">${escapeHtml(text)}</div>`;
  }

  const textCell = (c) => escapeHtml(c.getValue()) || '—';
  const mutedCell = (c) => `<span class="dm-muted dm-num">${escapeHtml(c.getValue()) || '—'}</span>`;
  const strongCell = (c) => `<strong>${escapeHtml(c.getValue()) || '—'}</strong>`;
  const moneyCell = (c) => `<span class="dm-num">${fmtNumber(c.getValue())}</span>`;
  const sumCalc = (values) => values.reduce((s, v) => s + (Number(v) || 0), 0);
  const monthSorter = (a, b) => MKNexus.Utils.compareMonthKeys(a || '', b || '');
  const statusCell = (c) => (c.getValue() === 'paid'
    ? '<span class="rent-status rent-status--paid">دفع</span>'
    : '<span class="rent-status rent-status--unpaid">لم يدفع</span>');

  function rentColumn(extra = {}) {
    return {
      title: 'الإيجار الشهري', field: 'monthlyRent', hozAlign: 'left', headerHozAlign: 'left', sorter: 'number',
      formatter: moneyCell, bottomCalc: sumCalc,
      bottomCalcFormatter: (c) => `<span class="dm-num dm-num--strong">${fmtNumber(c.getValue())}</span>`,
      minWidth: 120, responsive: 0, ...extra,
    };
  }

  function reportColumns(mode) {
    const collapse = { formatter: 'responsiveCollapse', width: 36, minWidth: 36, hozAlign: 'center', headerSort: false, resizable: false };
    if (mode === 'offices') {
      return [
        collapse,
        { title: 'المكتب', field: 'assetName', formatter: strongCell, minWidth: 150, widthGrow: 2, responsive: 0, bottomCalc: () => 'الإجمالي' },
        { title: 'الموقع', field: 'location', formatter: textCell, minWidth: 110, responsive: 2 },
        { title: 'النوع', field: 'assetType', formatter: textCell, minWidth: 90, responsive: 3 },
        rentColumn(),
        { title: 'المالك', field: 'ownerName', formatter: textCell, minWidth: 130, responsive: 2 },
        { title: 'المهندس المسؤول', field: 'engineerName', formatter: textCell, minWidth: 140, responsive: 1 },
        { title: 'الشهر', field: 'month', formatter: textCell, sorter: monthSorter, minWidth: 90, responsive: 3 },
      ];
    }
    return [
      collapse,
      { title: 'المكتب', field: 'assetName', formatter: strongCell, minWidth: 150, widthGrow: 2, responsive: 0, bottomCalc: () => 'الإجمالي' },
      { title: 'المهندس', field: 'engineerName', formatter: textCell, minWidth: 140, responsive: 1 },
      { title: 'رقم المهندس', field: 'engineerId', formatter: mutedCell, minWidth: 120, responsive: 4 },
      { title: 'الموقع', field: 'location', formatter: (c) => `<span class="dm-muted">${escapeHtml(c.getValue()) || '—'}</span>`, minWidth: 110, responsive: 3 },
      rentColumn(),
      { title: 'الشهر', field: 'month', formatter: textCell, sorter: monthSorter, minWidth: 90, responsive: 3 },
      { title: 'الحالة', field: 'status', formatter: statusCell, minWidth: 100, responsive: 0 },
      { title: 'تاريخ الدفع', field: 'paidAt', formatter: mutedCell, minWidth: 130, responsive: 4 },
    ];
  }

  function renderReportTable(data, mode) {
    if (typeof Tabulator === 'undefined') { showTableMessage('تعذر تحميل مكتبة الجداول'); return; }
    if (reportTable && reportTableMode === mode) {
      if (reportTableReady) reportTable.setData(data);
      else pendingTableData = data;
      return;
    }
    destroyReportTable();
    reportTableEl.innerHTML = '';
    reportTableMode = mode;
    reportTable = new Tabulator(reportTableEl, {
      data,
      textDirection: 'rtl',
      layout: 'fitColumns',
      responsiveLayout: 'collapse',
      responsiveLayoutCollapseStartOpen: false,
      maxHeight: '62vh',
      placeholder: mode === 'offices' ? 'كل المكاتب دفعت الإيجار' : 'لا توجد بيانات مطابقة',
      columnDefaults: { headerSortTristate: true, vertAlign: 'middle' },
      columns: reportColumns(mode),
    });
    reportTable.on('tableBuilt', () => {
      reportTableReady = true;
      if (pendingTableData) { reportTable.setData(pendingTableData); pendingTableData = null; }
    });
  }

  function renderByReportTab() {
    let data = reportFiltered;
    if (reportActiveTab === 'paid') data = reportFiltered.filter((r) => r.status === 'paid');
    if (reportActiveTab === 'unpaid' || reportActiveTab === 'offices') data = reportFiltered.filter((r) => r.status === 'unpaid');
    renderReportTable(data, reportActiveTab === 'offices' ? 'offices' : 'rows');
  }

  function exportExcel() {
    let data = reportFiltered;
    if (reportActiveTab === 'paid') data = reportFiltered.filter((r) => r.status === 'paid');
    if (reportActiveTab === 'unpaid') data = reportFiltered.filter((r) => r.status === 'unpaid');
    if (reportActiveTab === 'offices') data = reportFiltered.filter((r) => r.status === 'unpaid');
    if (!data.length) { MKNexus.Toast.warning('لا توجد بيانات للتصدير'); return; }
    if (!MKNexus.ExcelExport) { MKNexus.Toast.warning('تعذر تحميل مكتبة التصدير'); return; }

    const month = monthFilterEl.value || '';
    const tabLabel = { paid: 'دفعوا', unpaid: 'لم يدفعوا', offices: 'مكاتب غير مدفوعة' }[reportActiveTab];
    const rows = data.map((r, i) => ({
      n: i + 1,
      engineerId: r.engineerId || '',
      engineerName: r.engineerName || '',
      assetName: r.assetName || '',
      location: r.location || '',
      assetType: r.assetType || '',
      monthlyRent: Number(r.monthlyRent) || 0,
      month: r.month || '',
      status: r.status === 'paid' ? 'دفع' : 'لم يدفع',
      paidAt: r.paidAt || '',
      ownerName: r.ownerName || '',
    }));
    exportBtn.disabled = true;
    MKNexus.ExcelExport.download({
      fileName: `تقرير_الإيجارات_${month || 'كل_الشهور'}.xlsx`,
      sheetName: 'الإيجارات',
      title: 'تقرير الإيجارات',
      subtitle: [month ? `شهر ${month}` : 'كل الشهور', tabLabel].filter(Boolean).join(' · '),
      columns: [
        { header: '#', key: 'n', width: 6, type: 'int' },
        { header: 'رقم المهندس', key: 'engineerId', width: 14 },
        { header: 'اسم المهندس', key: 'engineerName', width: 24 },
        { header: 'اسم المكتب', key: 'assetName', width: 20 },
        { header: 'الموقع', key: 'location', width: 16 },
        { header: 'نوع المكتب', key: 'assetType', width: 14 },
        { header: 'الإيجار الشهري', key: 'monthlyRent', width: 15, type: 'money', total: true },
        { header: 'الشهر', key: 'month', width: 12 },
        { header: 'الحالة', key: 'status', width: 12, color: (v) => (v === 'دفع' ? 'FF1F8A64' : 'FFC0503E') },
        { header: 'تاريخ الدفع', key: 'paidAt', width: 18 },
        { header: 'المالك', key: 'ownerName', width: 20 },
      ],
      rows,
    })
      .catch(() => MKNexus.Toast.error('تعذر إنشاء ملف Excel'))
      .finally(() => { exportBtn.disabled = false; });
  }

  function loadReport() {
    showLoader('جاري تحميل بيانات الإيجارات...');
    // An administration manager sees the engineers of their
    // administration's regions; a sector head sees their whole sector;
    // Admin sees everyone. The team comes from the Org Chart (see
    // core/data/team-directory.js's header comment for why this is a
    // client-side filter rather than a backend one — Rent has no
    // login/session concept of its own).
    const directoryReady = MKNexus.Access.isAdmin() ? Promise.resolve() : MKNexus.TeamDirectory.ensureLoaded();
    Promise.all([MKNexus.RentApi.getRentReport(), directoryReady])
      .then(([data]) => {
        hideLoader();
        if (!containerEl) return; // navigated away while loading
        // The backend action can respond successfully with something that
        // isn't a rows array (e.g. getRentReport not implemented on this
        // deployment yet) — that's a config problem, not "no data", so it
        // gets its own message instead of silently looking like an empty
        // report.
        if (!Array.isArray(data)) {
          showTableMessage('أضف action=getRentReport في الـ Apps Script أولاً');
          return;
        }
        const scoped = MKNexus.TeamDirectory.filterToMyScope(data);
        reportAllData = reportFiltered = scoped;
        buildMonthFilter(scoped);
        renderKPIs(reportFiltered);
        renderByReportTab();
      })
      .catch((error) => {
        hideLoader();
        if (!containerEl) return;
        showTableMessage(error.message || 'تعذر الاتصال بالخادم');
      });
  }

  function bindReportView() {
    monthFilterEl.addEventListener('change', applyReportFilter);
    statusFilterEl.addEventListener('change', applyReportFilter);
    exportBtn.addEventListener('click', exportExcel);
    containerEl.querySelectorAll('[data-report-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        containerEl.querySelectorAll('[data-report-tab]').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        reportActiveTab = btn.dataset.reportTab;
        renderByReportTab();
      });
    });
  }

  function bindTopTabs() {
    tabsEl.hidden = false;
    tabsEl.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tabsEl.querySelectorAll('[data-tab]').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        const tab = btn.dataset.tab;
        payViewEl.hidden = tab !== 'pay';
        reportViewEl.hidden = tab !== 'report';
        if (tab === 'report' && !reportLoadedOnce) { reportLoadedOnce = true; loadReport(); }
        // Tabulator measures columns on build; re-measure after being hidden.
        else if (tab === 'report' && reportTable && reportTableReady) reportTable.redraw(true);
      });
    });
  }

  /* -------------------------------------------------------------------
     Mount / unmount
  ------------------------------------------------------------------- */
  function cacheDom() {
    engineerInput = document.getElementById('rentEngineerId');
    engineerHintEl = document.getElementById('rentEngineerHint');
    payResultEl = document.getElementById('rentPayResult');
    payViewEl = document.getElementById('rentPayView');
    reportViewEl = document.getElementById('rentReportView');
    tabsEl = document.getElementById('rentTabs');
    reportTableEl = document.getElementById('rentReportTable');
    monthFilterEl = document.getElementById('rentMonthFilter');
    statusFilterEl = document.getElementById('rentStatusFilter');
    exportBtn = document.getElementById('rentExportBtn');
    loaderEl = document.getElementById('rentLoader');
    loaderTextEl = document.getElementById('rentLoaderText');
  }

  function mount(container) {
    containerEl = container;
    container.innerHTML = template();
    cacheDom();

    reportLoadedOnce = false;
    reportActiveTab = 'all';
    currentAssets = [];
    currentPaidMonths = {};

    const linkedId = sessionEngineerId();
    if (linkedId) {
      currentEngineerId = linkedId;
      engineerInput.value = linkedId;
      engineerInput.readOnly = true;
      const name = MKNexus.SessionData?.profile?.name;
      engineerHintEl.innerHTML = `<i class="fa-solid fa-lock"></i>${escapeHtml(name ? `مرتبط بحسابك: ${name}` : 'مرتبط برقم مهندسك')}`;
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
      gsap.fromTo([containerEl.querySelector('.rent-module__header'), containerEl.querySelector('.rent-search-card')],
        { opacity: 0, y: 14 },
        { opacity: 1, y: 0, duration: 0.5, stagger: 0.08, ease: 'power2.out' });
    }
  }

  function unmount(container) {
    destroyReportTable();
    containerEl = null;
    container.innerHTML = '';
  }

  return { mount, unmount };
})();
