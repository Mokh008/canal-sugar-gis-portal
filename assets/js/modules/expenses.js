window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Expenses module. Ported from the standalone site at
   mokh008.github.io/Expenses-System (index.html = submission form,
   expenses-report.html = admin report) into the MK Nexus shell/design
   system. Backend contract untouched — see api/expenses-config.js.

   Differences from the source site, by design (same choices as the Rent
   module port):
     - MK Nexus tokens instead of the source's own mk-theme.css.
     - Report view gated on MKNexus.Access.canViewReports() (Admin, or
       anyone the Org Chart makes an administration manager / sector head)
       instead of a redirect to the separate Company-Portal site +
       adminKey check. Non-admin viewers of that view are additionally
       scoped to their own team: an administration manager sees the
       engineers of that administration's regions, a sector head sees
       their whole sector — see core/data/team-directory.js.
     - Backend-sourced strings are HTML-escaped before interpolation. */
MKNexus.ExpensesModule = (function () {
  let containerEl = null;
  let empIdInput, empIdHintEl, monthSelect, daysBoxEl, summaryEl, daysCountEl, totalEl,
    transportBoxEl, dividerTransportEl, transportSectionEl, dividerElecEl,
    elecSectionEl, elecAmountInput, elecYearInput, elecDayInput,
    submitBtn, successBoxEl, formViewEl, reportViewEl, tabsEl,
    reportTableEl, daysSectionEl, daysActionsEl, monthFilterEl, typeFilterEl, exportBtn,
    loaderEl, loaderTextEl;

  let reportAllData = [];
  let reportLoadedOnce = false;

  const MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  /* -------------------------------------------------------------------
     Utilities — shared with Attendance/Rent via core/utils.js instead of
     each module carrying its own identical copy.
  ------------------------------------------------------------------- */
  const escapeHtml = MKNexus.Utils.escapeHtml;
  // Latin digits throughout: IDs, dates and day counts already are, and
  // mixing them with Arabic-Indic amounts in one table reads as broken.
  const fmtNumber = (n) => MKNexus.Utils.fmtNumber(n, 'en-US');
  const prefersReducedMotion = MKNexus.Utils.prefersReducedMotion;
  const animateIn = MKNexus.Utils.animateIn;
  function showLoader(text) { MKNexus.Utils.showLoader(loaderEl, loaderTextEl, text); }
  function hideLoader() { MKNexus.Utils.hideLoader(loaderEl); }

  // BUG FIX: engineers used to retype their numeric ID by hand on every
  // visit, with nothing to verify it was really them — a typo silently
  // loaded (or submitted under) someone else's attendance. Accounts tied
  // to a specific engineer via Users.EngineerID (see
  // backend/mk-nexus-core/auth.gs) now carry that ID on the session
  // itself; this module locks the field to it instead of asking. Empty
  // for accounts not tied to an engineer (admins, etc.) — falls back to
  // the manual field exactly as before.
  function sessionEngineerId() {
    return (MKNexus.SessionData?.profile?.engineerId || '').trim();
  }

  /* -------------------------------------------------------------------
     Template
  ------------------------------------------------------------------- */
  function template() {
    const monthOptions = MONTH_NAMES.map((name, i) => `<option value="${i + 1}">${name}</option>`).join('');
    return `
      <div class="expenses-module" dir="rtl">
        <div class="expenses-module__header">
          <div class="expenses-module__heading">
            <h1 class="expenses-module__title">مصروفات الإعاشة</h1>
            <p class="expenses-module__subtitle">تسجيل مصروفات الإعاشة والانتقال والكهرباء للمهندسين</p>
          </div>
          <div class="expenses-tabs" id="expensesTabs" hidden>
            <button class="expenses-tab is-active" type="button" data-tab="form">تسجيل مصروفات</button>
            <button class="expenses-tab" type="button" data-tab="report">التقرير الإداري</button>
          </div>
        </div>

        <section class="expenses-view" id="expensesFormView">
          <div class="expenses-form-wrap">
            <div class="expenses-card expenses-form-card">
              <div class="expenses-form-row">
              <div class="expenses-field">
                <label class="expenses-label" for="expEmpId">رقم المهندس</label>
                <div class="expenses-input-wrap">
                  <i class="fa-solid fa-id-card expenses-input-icon"></i>
                  <input class="expenses-input expenses-input--icon" id="expEmpId" type="text" inputmode="numeric" placeholder="مثال: 1001730">
                </div>
                <div class="expenses-hint expenses-hint--identity" id="expEmpIdHint" hidden></div>
              </div>
              <div class="expenses-field">
                <label class="expenses-label" for="expMonth">الشهر</label>
                <div class="expenses-input-wrap">
                  <i class="fa-regular fa-calendar expenses-input-icon"></i>
                  <select class="expenses-select expenses-input--icon" id="expMonth">
                    <option value="">اختر الشهر</option>
                    ${monthOptions}
                  </select>
                </div>
              </div>
              </div>
              <button class="btn btn--primary expenses-load-btn" type="button" id="expLoadDaysBtn">تحميل أيام الحضور</button>

              <div class="expenses-field" id="expDaysSection" hidden>
                <div class="expenses-days-head">
                  <span class="expenses-label">أيام الحضور</span>
                  <div class="expenses-days-actions" id="expDaysActions" hidden>
                    <button class="expenses-link-btn" type="button" data-select="all">تحديد الكل</button>
                    <button class="expenses-link-btn" type="button" data-select="none">إلغاء التحديد</button>
                  </div>
                </div>
                <div class="expenses-days-box" id="expDaysBox"></div>
              </div>

              <div class="expenses-summary" id="expSummary" hidden>
                <div class="expenses-summary-row"><span>عدد الأيام</span><span class="expenses-summary-val" id="expDaysCount">0</span></div>
                <div class="expenses-summary-row expenses-summary-row--total"><span>إجمالي الإعاشة</span><span class="expenses-summary-val"><span id="expTotal">0</span> جنيه</span></div>
              </div>

              <div class="expenses-divider" id="expDividerTransport" hidden></div>
              <div class="expenses-field" id="expTransportSection" hidden>
                <label class="expenses-label">مصروفات الانتقال <small>(اختياري)</small></label>
                <div id="expTransportBox"></div>
              </div>

              <div class="expenses-divider" id="expDividerElec" hidden></div>
              <div class="expenses-field" id="expElecSection" hidden>
                <label class="expenses-label">فاتورة كهرباء <small>(اختياري)</small></label>
                <input class="expenses-input" id="expElecAmount" type="number" min="0" placeholder="المبلغ بالجنيه">
                <!-- BUG FIX: this used to also ask for the bill's month
                     separately, even though submitExpenses() below always
                     required it to match the attendance month selected
                     above anyway — pure duplicate typing that was also the
                     most common way this section failed validation. Now
                     derived from expMonth directly (see submitExpenses()). -->
                <div class="expenses-date-row">
                  <input class="expenses-input" id="expElecYear" type="number" min="2024" max="2100" placeholder="السنة">
                  <input class="expenses-input" id="expElecDay" type="number" min="1" max="31" placeholder="اليوم">
                </div>
              </div>

              <button class="btn btn--primary expenses-submit-btn" type="button" id="expSubmitBtn" hidden>إنشاء ملف المصروفات</button>

              <div id="expSuccessBox" class="expenses-success-box"></div>
            </div>
          </div>
        </section>

        <section class="expenses-view" id="expensesReportView" hidden>
          <div class="expenses-report-toolbar">
            <div class="expenses-filter-row">
              <select class="expenses-select" id="expMonthFilter"><option value="">كل الشهور</option></select>
              <select class="expenses-select" id="expTypeFilter">
                <option value="">كل الأنواع</option>
                <option value="إعاشة">إعاشة</option>
                <option value="انتقال">انتقال</option>
                <option value="كهرباء">كهرباء</option>
              </select>
            </div>
            <button class="btn btn--ghost expenses-export-btn" type="button" id="expExportBtn">
              <i class="fa-solid fa-file-excel"></i><span>تصدير Excel</span>
            </button>
          </div>

          <div class="expenses-kpi-strip">
            <div class="expenses-kpi expenses-kpi--primary"><span class="expenses-kpi__label">إجمالي المبالغ</span><span class="expenses-kpi__value" id="expKpiTotal">—</span></div>
            <div class="expenses-kpi"><span class="expenses-kpi__label">عدد السجلات</span><span class="expenses-kpi__value" id="expKpiCount">—</span></div>
            <div class="expenses-kpi"><span class="expenses-kpi__label">عدد المهندسين</span><span class="expenses-kpi__value" id="expKpiEng">—</span></div>
            <div class="expenses-kpi"><span class="expenses-kpi__label"><span class="expenses-dot expenses-dot--living"></span>إعاشة</span><span class="expenses-kpi__value" id="expKpiLiving">—</span></div>
            <div class="expenses-kpi"><span class="expenses-kpi__label"><span class="expenses-dot expenses-dot--transport"></span>انتقال</span><span class="expenses-kpi__value" id="expKpiTransport">—</span></div>
            <div class="expenses-kpi"><span class="expenses-kpi__label"><span class="expenses-dot expenses-dot--electricity"></span>كهرباء</span><span class="expenses-kpi__value" id="expKpiElec">—</span></div>
          </div>

          <div class="expenses-table-wrap">
            <div id="expReportTable"><div class="expenses-state-msg">جاري التحميل...</div></div>
          </div>
        </section>

        <div class="expenses-loader" id="expensesLoader">
          <div class="expenses-spinner"></div>
          <div class="expenses-loader-text" id="expensesLoaderText">جاري المعالجة...</div>
        </div>
      </div>`;
  }

  /* -------------------------------------------------------------------
     Form view
  ------------------------------------------------------------------- */
  function loadAttendance() {
    const id = empIdInput.value.trim();
    const m = monthSelect.value;
    if (!id || !m) { MKNexus.Toast.warning('من فضلك أدخل رقم المهندس والشهر'); return; }

    const loadBtn = document.getElementById('expLoadDaysBtn');
    daysSectionEl.hidden = false;
    daysActionsEl.hidden = true;
    daysBoxEl.innerHTML = '<div class="expenses-hint">جاري التحميل...</div>';
    if (loadBtn) loadBtn.disabled = true; // prevents overlapping/racing getDays() calls from a double-click
    calc(); // a reload clears the old selection, so reset the sections that depend on it

    MKNexus.ExpensesApi.getDays(id, m)
      .then((data) => {
        if (!data.length) {
          daysBoxEl.innerHTML = '<div class="expenses-hint">لا توجد أيام حضور لهذا الشهر</div>';
          return;
        }
        daysBoxEl.innerHTML = data.map((d) => `
          <label class="expenses-day">
            <input type="checkbox" data-date="${escapeHtml(d.date)}" data-day="${escapeHtml(d.day)}">
            <span class="expenses-day__label">
              <span class="expenses-day__date">${escapeHtml(d.date)}</span>
              <span class="expenses-day__weekday">${escapeHtml(d.day)}</span>
            </span>
          </label>`).join('');
        daysActionsEl.hidden = false;
        animateIn(daysBoxEl);
      })
      .catch(() => {
        daysBoxEl.innerHTML = '<div class="expenses-hint expenses-hint--danger">حدث خطأ في الاتصال</div>';
      })
      .finally(() => { if (loadBtn) loadBtn.disabled = false; });
  }

  function calc() {
    const checked = Array.from(daysBoxEl.querySelectorAll('input:checked'));
    daysCountEl.textContent = String(checked.length);
    totalEl.textContent = String(checked.length * MKNexus.ExpensesConfig.livingRatePerDay);
    transportBoxEl.innerHTML = '';

    const hasChecked = checked.length > 0;
    dividerTransportEl.hidden = !hasChecked;
    transportSectionEl.hidden = !hasChecked;
    dividerElecEl.hidden = !hasChecked;
    elecSectionEl.hidden = !hasChecked;
    summaryEl.hidden = !hasChecked;
    submitBtn.hidden = !hasChecked;

    checked.forEach((c) => {
      const row = document.createElement('div');
      row.className = 'expenses-transport-row';
      row.innerHTML = `
        <span>${escapeHtml(c.dataset.date)} (${escapeHtml(c.dataset.day)})</span>
        <input class="expenses-input" type="number" min="0" placeholder="جنيه" data-day="${escapeHtml(c.dataset.day)}">`;
      transportBoxEl.appendChild(row);
    });
  }

  function groupByWeekDay() {
    const checked = Array.from(daysBoxEl.querySelectorAll('input:checked'));
    const result = {};
    checked.forEach((c) => {
      const day = c.dataset.day;
      if (!result[day]) result[day] = [];
      result[day].push(c.dataset.date);
    });
    const final = {};
    Object.keys(result).forEach((k) => { final[k] = result[k].join(' & '); });
    return final;
  }

  function collectTransportation() {
    const result = {};
    transportBoxEl.querySelectorAll('input').forEach((i) => {
      if (i.value && Number(i.value) > 0) result[i.dataset.day] = Number(i.value);
    });
    return result;
  }

  function submitExpenses() {
    if (Number(daysCountEl.textContent) === 0) { MKNexus.Toast.warning('من فضلك اختر يوم واحد على الأقل'); return; }

    const elecAmount = Number(elecAmountInput.value) || 0;
    const y = Number(elecYearInput.value);
    // BUG FIX: this was its own input the engineer had to fill in by
    // hand, even though it was always required to equal the attendance
    // month selected above — now just IS that month, so there's nothing
    // left to mistype or mismatch.
    const m = Number(monthSelect.value);
    const d = Number(elecDayInput.value);

    if (elecAmount > 0) {
      if (!y || !d) { MKNexus.Toast.warning('من فضلك أدخل تاريخ فاتورة الكهرباء'); return; }
      const testDate = new Date(y, m - 1, d);
      if (testDate.getFullYear() !== y || testDate.getMonth() + 1 !== m || testDate.getDate() !== d) {
        MKNexus.Toast.warning('تاريخ فاتورة الكهرباء غير صحيح'); return;
      }
    }

    submitBtn.disabled = true;
    showLoader('جاري إنشاء ملف المصروفات...');
    successBoxEl.innerHTML = '';

    const payload = {
      id: empIdInput.value,
      month: monthSelect.value,
      days: Number(daysCountEl.textContent),
      total: Number(totalEl.textContent),
      breakdown: groupByWeekDay(),
      transport: collectTransportation(),
      electricity: { amount: elecAmount, year: y || '', month: m || '', day: d || '' },
    };

    MKNexus.ExpensesApi.submitExpenses(payload)
      .then((res) => {
        hideLoader();
        submitBtn.disabled = false;
        if (res?.pdfUrl && MKNexus.Utils.isSafeHttpsUrl(res.pdfUrl)) {
          successBoxEl.innerHTML = `
            <div class="expenses-success"><i class="fa-solid fa-circle-check"></i><span>تم إنشاء ملف المصروفات بنجاح</span></div>
            <a href="${escapeHtml(res.pdfUrl)}" target="_blank" rel="noopener" class="expenses-pdf-link">
              <i class="fa-solid fa-file-pdf"></i><span>تحميل ملف المصروفات (PDF)</span>
            </a>`;
        } else {
          successBoxEl.innerHTML = '<div class="expenses-error">تم الحفظ ولكن لم يتم إنشاء ملف PDF</div>';
        }
        animateIn(successBoxEl);
      })
      .catch((error) => {
        hideLoader();
        submitBtn.disabled = false;
        successBoxEl.innerHTML = `<div class="expenses-error">${escapeHtml(error.message || 'حدث خطأ أثناء الإرسال')}</div>`;
      });
  }

  function bindFormView() {
    document.getElementById('expLoadDaysBtn').addEventListener('click', loadAttendance);
    submitBtn.addEventListener('click', submitExpenses);
    daysBoxEl.addEventListener('change', (e) => { if (e.target.matches('input[type="checkbox"]')) calc(); });
    daysActionsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-select]');
      if (!btn) return;
      const on = btn.dataset.select === 'all';
      daysBoxEl.querySelectorAll('input[type="checkbox"]').forEach((c) => { c.checked = on; });
      calc();
    });

    // Parity with the Rent module's ID field (rent.js binds the same
    // Enter-to-search), and one fewer click once the month is picked —
    // the "تحميل أيام الحضور" button still works exactly as before too.
    empIdInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadAttendance(); });
    monthSelect.addEventListener('change', () => { if (empIdInput.value.trim()) loadAttendance(); });
  }

  /* -------------------------------------------------------------------
     Report view (admin only)
  ------------------------------------------------------------------- */
  function typeClass(t) {
    if (!t) return 'expenses-badge--other';
    if (t.includes('إعاشة') || t.includes('معيشة')) return 'expenses-badge--living';
    if (t.includes('انتقال') || t.includes('نقل')) return 'expenses-badge--transport';
    if (t.includes('كهرباء')) return 'expenses-badge--electricity';
    return 'expenses-badge--other';
  }

  function buildMonthFilter(data) {
    const months = [...new Set(data.map((r) => r.month).filter(Boolean))].sort(MKNexus.Utils.compareMonthKeys).reverse();
    monthFilterEl.innerHTML = '<option value="">كل الشهور</option>' + months.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
  }

  function applyFilter() {
    const month = monthFilterEl.value;
    const type = typeFilterEl.value;
    const filtered = reportAllData.filter((r) => {
      if (month && r.month !== month) return false;
      if (type && !(r.expenseType || '').includes(type)) return false;
      return true;
    });
    renderKPIs(filtered);
    renderTable(filtered);
    return filtered;
  }

  function renderKPIs(data) {
    document.getElementById('expKpiTotal').textContent = fmtNumber(data.reduce((s, r) => s + (Number(r.totalAmount) || 0), 0));
    document.getElementById('expKpiCount').textContent = String(data.length);
    document.getElementById('expKpiEng').textContent = String(new Set(data.map((r) => r.engineerId)).size);
    document.getElementById('expKpiLiving').textContent = fmtNumber(data.reduce((s, r) => s + (Number(r.livingAmount) || 0), 0));
    document.getElementById('expKpiTransport').textContent = fmtNumber(data.reduce((s, r) => s + (Number(r.transportAmount) || 0), 0));
    document.getElementById('expKpiElec').textContent = fmtNumber(data.reduce((s, r) => s + (Number(r.electricityAmount) || 0), 0));
  }

  /* Report table — Tabulator (sortable headers, totals row, sticky
     header, and on narrow screens the less important columns fold into
     an expandable row instead of a separate card layout). Rows are plain
     data; every formatter escapes what it prints. */
  let reportTable = null;
  let reportTableReady = false;
  let pendingTableData = null;

  function showTableMessage(text) {
    destroyReportTable();
    reportTableEl.innerHTML = `<div class="expenses-state-msg">${escapeHtml(text)}</div>`;
  }

  function destroyReportTable() {
    if (reportTable) { reportTable.destroy(); reportTable = null; }
    reportTableReady = false;
    pendingTableData = null;
  }

  function moneyCell(cell) {
    const v = Number(cell.getValue()) || 0;
    return v ? `<span class="dm-num">${fmtNumber(v)}</span>` : '<span class="dm-muted">—</span>';
  }
  function textCell(cell) { return escapeHtml(cell.getValue()) || '—'; }
  function sumCalc(values) { return values.reduce((s, v) => s + (Number(v) || 0), 0); }

  function createReportTable(data) {
    reportTableEl.innerHTML = '';
    const money = (title, field, extra = {}) => ({
      title, field, hozAlign: 'left', headerHozAlign: 'left', sorter: 'number', formatter: moneyCell,
      bottomCalc: sumCalc, bottomCalcFormatter: moneyCell, minWidth: 90, ...extra,
    });
    reportTable = new Tabulator(reportTableEl, {
      data,
      textDirection: 'rtl',
      layout: 'fitColumns',
      responsiveLayout: 'collapse',
      responsiveLayoutCollapseStartOpen: false,
      maxHeight: '62vh',
      placeholder: 'لا توجد بيانات مطابقة',
      columnDefaults: { headerSortTristate: true, vertAlign: 'middle' },
      columns: [
        { formatter: 'responsiveCollapse', width: 36, minWidth: 36, hozAlign: 'center', headerSort: false, resizable: false },
        { title: 'المهندس', field: 'engineerName', formatter: textCell, minWidth: 160, widthGrow: 2, responsive: 0, bottomCalc: () => 'الإجمالي' },
        { title: 'رقم المهندس', field: 'engineerId', formatter: (c) => `<span class="dm-muted dm-num">${escapeHtml(c.getValue()) || '—'}</span>`, minWidth: 130, responsive: 3 },
        { title: 'الشهر', field: 'month', formatter: textCell, sorter: (a, b) => MKNexus.Utils.compareMonthKeys(a || '', b || ''), minWidth: 90, responsive: 2 },
        { title: 'النوع', field: 'expenseType', formatter: (c) => `<span class="expenses-badge ${typeClass(c.getValue())}">${escapeHtml(c.getValue()) || '—'}</span>`, minWidth: 100, responsive: 1 },
        { title: 'أيام', field: 'daysCount', hozAlign: 'center', headerHozAlign: 'center', sorter: 'number', formatter: (c) => `<span class="dm-num">${escapeHtml(c.getValue()) || '—'}</span>`, width: 84, responsive: 3 },
        money('إعاشة', 'livingAmount', { responsive: 2 }),
        money('انتقال', 'transportAmount', { responsive: 2 }),
        money('كهرباء', 'electricityAmount', { responsive: 2 }),
        money('الإجمالي', 'totalAmount', {
          responsive: 0,
          formatter: (c) => `<span class="dm-num dm-num--strong">${fmtNumber(c.getValue())}</span>`,
          bottomCalcFormatter: (c) => `<span class="dm-num dm-num--strong">${fmtNumber(c.getValue())}</span>`,
        }),
        { title: 'تاريخ التسجيل', field: 'submittedAt', formatter: (c) => `<span class="dm-muted">${escapeHtml(c.getValue()) || '—'}</span>`, minWidth: 140, responsive: 4 },
      ],
    });
    reportTable.on('tableBuilt', () => {
      reportTableReady = true;
      if (pendingTableData) { reportTable.setData(pendingTableData); pendingTableData = null; }
    });
  }

  function renderTable(data) {
    if (typeof Tabulator === 'undefined') { showTableMessage('تعذر تحميل مكتبة الجداول'); return; }
    if (!reportTable) { createReportTable(data); return; }
    if (!reportTableReady) { pendingTableData = data; return; }
    reportTable.setData(data);
  }

  function exportExcel() {
    const filtered = applyFilter();
    if (!filtered.length) { MKNexus.Toast.warning('لا توجد بيانات للتصدير'); return; }
    if (!MKNexus.ExcelExport) { MKNexus.Toast.warning('تعذر تحميل مكتبة التصدير'); return; }

    const month = monthFilterEl.value || '';
    const type = typeFilterEl.value || '';
    const rows = filtered.map((r, i) => ({
      n: i + 1,
      engineerId: r.engineerId || '',
      engineerName: r.engineerName || '',
      month: r.month || '',
      daysCount: Number(r.daysCount) || 0,
      expenseType: r.expenseType || '',
      livingAmount: Number(r.livingAmount) || 0,
      transportAmount: Number(r.transportAmount) || 0,
      electricityAmount: Number(r.electricityAmount) || 0,
      totalAmount: Number(r.totalAmount) || 0,
      submittedAt: r.submittedAt || '',
    }));
    exportBtn.disabled = true;
    MKNexus.ExcelExport.download({
      fileName: `تقرير_المصروفات_${month || 'كل_الشهور'}.xlsx`,
      sheetName: 'المصروفات',
      title: 'تقرير المصروفات',
      subtitle: [month ? `شهر ${month}` : 'كل الشهور', type].filter(Boolean).join(' · '),
      columns: [
        { header: '#', key: 'n', width: 6, type: 'int' },
        { header: 'رقم المهندس', key: 'engineerId', width: 14 },
        { header: 'اسم المهندس', key: 'engineerName', width: 24 },
        { header: 'الشهر', key: 'month', width: 12 },
        { header: 'عدد الأيام', key: 'daysCount', width: 11, type: 'int', total: true },
        { header: 'نوع المصروف', key: 'expenseType', width: 16 },
        { header: 'إعاشة (جنيه)', key: 'livingAmount', width: 14, type: 'money', total: true },
        { header: 'انتقال (جنيه)', key: 'transportAmount', width: 14, type: 'money', total: true },
        { header: 'كهرباء (جنيه)', key: 'electricityAmount', width: 14, type: 'money', total: true },
        { header: 'الإجمالي (جنيه)', key: 'totalAmount', width: 16, type: 'money', total: true },
        { header: 'تاريخ التسجيل', key: 'submittedAt', width: 18 },
      ],
      rows,
    })
      .catch(() => MKNexus.Toast.error('تعذر إنشاء ملف Excel'))
      .finally(() => { exportBtn.disabled = false; });
  }

  function loadReport() {
    showLoader('جاري تحميل بيانات المصروفات...');
    // An administration manager sees the engineers of their
    // administration's regions; a sector head sees their whole sector;
    // Admin sees everyone. The team comes from the Org Chart (see
    // core/data/team-directory.js's header comment for why this is a
    // client-side filter rather than a backend one — Expenses has no
    // login/session concept of its own).
    const directoryReady = MKNexus.Access.isAdmin() ? Promise.resolve() : MKNexus.TeamDirectory.ensureLoaded();
    Promise.all([MKNexus.ExpensesApi.getExpensesReport(), directoryReady])
      .then(([data]) => {
        hideLoader();
        if (!containerEl) return; // navigated away while loading
        if (!Array.isArray(data)) {
          showTableMessage('أضف action=getExpensesReport في الـ Apps Script أولاً');
          return;
        }
        const scoped = MKNexus.TeamDirectory.filterToMyScope(data);
        reportAllData = scoped;
        buildMonthFilter(scoped);
        renderKPIs(scoped);
        renderTable(scoped);
      })
      .catch((error) => {
        hideLoader();
        if (!containerEl) return;
        showTableMessage(error.message || 'تعذر الاتصال بالخادم');
      });
  }

  function bindReportView() {
    monthFilterEl.addEventListener('change', applyFilter);
    typeFilterEl.addEventListener('change', applyFilter);
    exportBtn.addEventListener('click', exportExcel);
  }

  function bindTopTabs() {
    tabsEl.hidden = false;
    tabsEl.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tabsEl.querySelectorAll('[data-tab]').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        const tab = btn.dataset.tab;
        formViewEl.hidden = tab !== 'form';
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
    empIdInput = document.getElementById('expEmpId');
    empIdHintEl = document.getElementById('expEmpIdHint');
    monthSelect = document.getElementById('expMonth');
    daysBoxEl = document.getElementById('expDaysBox');
    summaryEl = document.getElementById('expSummary');
    daysCountEl = document.getElementById('expDaysCount');
    totalEl = document.getElementById('expTotal');
    transportBoxEl = document.getElementById('expTransportBox');
    dividerTransportEl = document.getElementById('expDividerTransport');
    transportSectionEl = document.getElementById('expTransportSection');
    dividerElecEl = document.getElementById('expDividerElec');
    elecSectionEl = document.getElementById('expElecSection');
    elecAmountInput = document.getElementById('expElecAmount');
    elecYearInput = document.getElementById('expElecYear');
    elecDayInput = document.getElementById('expElecDay');
    submitBtn = document.getElementById('expSubmitBtn');
    successBoxEl = document.getElementById('expSuccessBox');
    formViewEl = document.getElementById('expensesFormView');
    reportViewEl = document.getElementById('expensesReportView');
    tabsEl = document.getElementById('expensesTabs');
    reportTableEl = document.getElementById('expReportTable');
    daysSectionEl = document.getElementById('expDaysSection');
    daysActionsEl = document.getElementById('expDaysActions');
    monthFilterEl = document.getElementById('expMonthFilter');
    typeFilterEl = document.getElementById('expTypeFilter');
    exportBtn = document.getElementById('expExportBtn');
    loaderEl = document.getElementById('expensesLoader');
    loaderTextEl = document.getElementById('expensesLoaderText');
  }

  function mount(container) {
    containerEl = container;
    container.innerHTML = template();
    cacheDom();

    reportLoadedOnce = false;
    reportAllData = [];

    const linkedId = sessionEngineerId();
    if (linkedId) {
      empIdInput.value = linkedId;
      empIdInput.readOnly = true;
      const name = MKNexus.SessionData?.profile?.name;
      empIdHintEl.innerHTML = `<i class="fa-solid fa-lock"></i>${escapeHtml(name ? `مرتبط بحسابك: ${name}` : 'مرتبط برقم مهندسك')}`;
      empIdHintEl.hidden = false;
    }

    bindFormView();
    if (MKNexus.Access.canViewReports()) {
      bindTopTabs();
      bindReportView();
    }

    if (typeof gsap !== 'undefined' && !prefersReducedMotion()) {
      gsap.fromTo([containerEl.querySelector('.expenses-module__header'), containerEl.querySelector('.expenses-form-card')],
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
