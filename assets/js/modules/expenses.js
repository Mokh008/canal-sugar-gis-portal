window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Expenses module. Ported from the standalone site at
   mokh008.github.io/Expenses-System (index.html = submission form,
   expenses-report.html = admin report) into the MK Nexus shell/design
   system. Backend contract untouched — see api/expenses-config.js.

   Differences from the source site, by design (same choices as the Rent
   module port):
     - Visual identity: daisyUI components ("d-" classes) in the portal
       colours (assets/css/ui-theme.css, .mk-ui) and AG Grid for the report
       table (core/ui/data-grid.js); cards replace the table on phones.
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
  let rootEl, empIdInput, empIdHintEl, monthSelect, daysBoxEl, summaryEl, daysCountEl, totalEl,
    transportBoxEl, dividerTransportEl, transportSectionEl, dividerElecEl,
    elecSectionEl, elecAmountInput, elecYearInput, elecDayInput,
    submitBtn, successBoxEl, formViewEl, reportViewEl, tabsEl,
    reportMessageEl, reportGridBoxEl, reportCardsEl, yearFilterEl, monthFilterEl, sectorFilterEl, typeFilterEl, exportBtn,
    loaderEl, loaderTextEl;

  let reportAllData = [];
  let reportLoadedOnce = false;
  let reportGrid = null;
  let mountId = 0;

  const MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  /* -------------------------------------------------------------------
     Utilities — shared with Attendance/Rent via core/utils.js instead of
     each module carrying its own identical copy.
  ------------------------------------------------------------------- */
  const escapeHtml = MKNexus.Utils.escapeHtml;
  const fmtNumber = MKNexus.Utils.fmtNumber;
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
      <div class="expenses-module mk-ui mk-page" dir="rtl">
        <header class="mk-header">
          <div>
            <h1>مصروفات الإعاشة</h1>
            <p>تسجيل مصروفات الإعاشة والانتقال والكهرباء للمهندسين</p>
          </div>
          <div class="d-tabs d-tabs-box" id="expensesTabs" hidden>
            <button class="d-tab d-tab-active" type="button" data-tab="form">تسجيل مصروفات</button>
            <button class="d-tab" type="button" data-tab="report">التقرير الإداري</button>
          </div>
        </header>

        <section class="mk-view" id="expensesFormView">
          <div class="mk-panel exp-form">
            <div class="exp-search">
              <div class="mk-form-field">
                <label for="expEmpId">رقم المهندس (ID)</label>
                <input class="d-input" id="expEmpId" type="text" inputmode="numeric" placeholder="مثال: 1001730">
              </div>
              <div class="mk-form-field">
                <label for="expMonth">الشهر</label>
                <select class="d-select" id="expMonth">
                  <option value="">اختر الشهر</option>
                  ${monthOptions}
                </select>
              </div>
              <button class="d-btn d-btn-primary" type="button" id="expLoadDaysBtn">تحميل أيام الحضور</button>
              <div class="mk-hint mk-hint--identity" id="expEmpIdHint" hidden></div>
            </div>

            <div class="exp-days" id="expDaysBox" hidden></div>

            <div class="exp-summary" id="expSummary" hidden>
              <div><span>عدد الأيام</span><strong id="expDaysCount">0</strong></div>
              <div><span>إجمالي الإعاشة</span><strong><span id="expTotal">0</span> جنيه</strong></div>
            </div>

            <div class="exp-divider" id="expDividerTransport" hidden></div>
            <div class="mk-form-field" id="expTransportSection" hidden>
              <span class="mk-form-field__label">مصروفات الانتقال (Transportation)</span>
              <div class="exp-transport" id="expTransportBox"></div>
            </div>

            <div class="exp-divider" id="expDividerElec" hidden></div>
            <div class="mk-form-field" id="expElecSection" hidden>
              <span class="mk-form-field__label">فاتورة كهرباء (اختياري)</span>
              <!-- BUG FIX: this used to also ask for the bill's month
                   separately, even though submitExpenses() below always
                   required it to match the attendance month selected
                   above anyway — pure duplicate typing that was also the
                   most common way this section failed validation. Now
                   derived from expMonth directly (see submitExpenses()). -->
              <div class="exp-elec">
                <input class="d-input" id="expElecAmount" type="number" min="0" placeholder="المبلغ (EGP)" aria-label="مبلغ فاتورة الكهرباء">
                <input class="d-input" id="expElecYear" type="number" min="2024" max="2100" placeholder="السنة" aria-label="سنة الفاتورة">
                <input class="d-input" id="expElecDay" type="number" min="1" max="31" placeholder="اليوم" aria-label="يوم الفاتورة">
              </div>
            </div>

            <button class="d-btn d-btn-primary exp-submit" type="button" id="expSubmitBtn" hidden>إنشاء ملف المصروفات</button>

            <div id="expSuccessBox" class="exp-result"></div>
          </div>
        </section>

        <section class="mk-view" id="expensesReportView" hidden>
          <div class="mk-toolbar">
            <div class="mk-filters">
              <select class="d-select" id="expYearFilter" aria-label="السنة"><option value="">كل السنوات</option></select>
              <select class="d-select" id="expMonthFilter" aria-label="الشهر"><option value="">كل الشهور</option></select>
              <select class="d-select" id="expSectorFilter" aria-label="القطاع"><option value="">كل القطاعات</option></select>
              <select class="d-select" id="expTypeFilter" aria-label="نوع المصروف">
                <option value="">كل الأنواع</option>
                <option value="إعاشة">إعاشة</option>
                <option value="انتقال">انتقال</option>
                <option value="كهرباء">كهرباء</option>
              </select>
            </div>
            <button class="d-btn" type="button" id="expExportBtn">
              <i class="fa-solid fa-file-excel mk-ok"></i><span>تصدير Excel</span>
            </button>
          </div>

          <div class="mk-stats exp-stats" id="expStats">
            <div class="d-stat"><div class="d-stat-figure"><i class="fa-solid fa-coins"></i></div><div class="d-stat-title">إجمالي المبالغ</div><div class="d-stat-value" id="expKpiTotal">—</div></div>
            <div class="d-stat"><div class="d-stat-figure"><i class="fa-solid fa-receipt"></i></div><div class="d-stat-title">عدد السجلات</div><div class="d-stat-value" id="expKpiCount">—</div></div>
            <div class="d-stat"><div class="d-stat-figure"><i class="fa-solid fa-users"></i></div><div class="d-stat-title">عدد المهندسين</div><div class="d-stat-value" id="expKpiEng">—</div></div>
            <div class="d-stat"><div class="d-stat-figure mk-ok"><i class="fa-solid fa-utensils"></i></div><div class="d-stat-title">إجمالي إعاشة</div><div class="d-stat-value" id="expKpiLiving">—</div></div>
            <div class="d-stat"><div class="d-stat-figure mk-info"><i class="fa-solid fa-car"></i></div><div class="d-stat-title">إجمالي انتقال</div><div class="d-stat-value" id="expKpiTransport">—</div></div>
            <div class="d-stat"><div class="d-stat-figure mk-warn"><i class="fa-solid fa-bolt"></i></div><div class="d-stat-title">إجمالي كهرباء</div><div class="d-stat-value" id="expKpiElec">—</div></div>
          </div>

          <div class="mk-panel mk-message" id="expReportMessage">جاري التحميل...</div>
          <div class="mk-grid-box" id="expReportGridBox"><div id="expReportGrid"></div></div>
          <div class="mk-cards" id="expReportCards"></div>
        </section>

        <div class="mk-loader" id="expensesLoader" role="status">
          <div class="mk-panel mk-loader__box">
            <span class="d-loading d-loading-spinner"></span>
            <span id="expensesLoaderText">جاري المعالجة...</span>
          </div>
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
    const myMount = mountId; // the answer is ignored if the user left the module meanwhile
    daysBoxEl.hidden = false;
    daysBoxEl.innerHTML = '<div class="mk-hint">جاري التحميل...</div>';
    calc(); // the previous month's selection is gone, so its totals and submit button must go too
    if (loadBtn) loadBtn.disabled = true; // prevents overlapping/racing getDays() calls from a double-click

    MKNexus.ExpensesApi.getDays(id, m)
      .then((data) => {
        if (myMount !== mountId) return;
        if (!data.length) {
          daysBoxEl.innerHTML = '<div class="mk-hint">لا توجد أيام حضور لهذا الشهر</div>';
          return;
        }
        daysBoxEl.innerHTML = data.map((d) => `
          <label class="exp-day">
            <input class="d-checkbox d-checkbox-sm d-checkbox-primary" type="checkbox" data-date="${escapeHtml(d.date)}" data-day="${escapeHtml(d.day)}">
            <span>${escapeHtml(d.date)} (${escapeHtml(d.day)})</span>
          </label>`).join('');
        animateIn(daysBoxEl);
      })
      .catch(() => {
        if (myMount === mountId) daysBoxEl.innerHTML = '<div class="mk-hint mk-bad">حدث خطأ في الاتصال</div>';
      })
      .finally(() => { if (loadBtn) loadBtn.disabled = false; });
  }

  function calc() {
    const checked = Array.from(daysBoxEl.querySelectorAll('input:checked'));
    daysCountEl.textContent = String(checked.length);
    totalEl.textContent = String(checked.length * MKNexus.ExpensesConfig.livingRatePerDay);
    // Amounts already typed survive ticking or unticking another day.
    const typed = new Map(Array.from(transportBoxEl.querySelectorAll('input'), (i) => [i.dataset.date, i.value]));
    transportBoxEl.innerHTML = '';

    const hasChecked = checked.length > 0;
    dividerTransportEl.hidden = !hasChecked;
    transportSectionEl.hidden = !hasChecked;
    dividerElecEl.hidden = !hasChecked;
    elecSectionEl.hidden = !hasChecked;
    summaryEl.hidden = !hasChecked;
    submitBtn.hidden = !hasChecked;

    checked.forEach((c) => {
      const row = document.createElement('label');
      row.className = 'exp-transport__row';
      row.innerHTML = `
        <span>${escapeHtml(c.dataset.date)} (${escapeHtml(c.dataset.day)})</span>
        <input class="d-input" type="number" min="0" placeholder="EGP" data-day="${escapeHtml(c.dataset.day)}" data-date="${escapeHtml(c.dataset.date)}">`;
      row.querySelector('input').value = typed.get(c.dataset.date) || '';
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

    const myMount = mountId;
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
        if (myMount !== mountId) return;
        hideLoader();
        submitBtn.disabled = false;
        if (res?.pdfUrl && MKNexus.Utils.isSafeHttpsUrl(res.pdfUrl)) {
          successBoxEl.innerHTML = `
            <div class="d-alert d-alert-soft d-alert-success"><i class="fa-solid fa-circle-check"></i><span>تم إنشاء ملف المصروفات بنجاح</span></div>
            <a href="${escapeHtml(res.pdfUrl)}" target="_blank" rel="noopener" class="d-btn d-btn-primary">
              <i class="fa-solid fa-file-pdf"></i><span>تحميل ملف المصروفات (PDF)</span>
            </a>`;
        } else {
          successBoxEl.innerHTML = '<div class="d-alert d-alert-soft d-alert-warning"><i class="fa-solid fa-triangle-exclamation"></i><span>تم الحفظ ولكن لم يتم إنشاء ملف PDF</span></div>';
        }
        animateIn(successBoxEl);
      })
      .catch((error) => {
        if (myMount !== mountId) { MKNexus.Toast.error(error.message || 'حدث خطأ أثناء الإرسال'); return; }
        hideLoader();
        submitBtn.disabled = false;
        successBoxEl.innerHTML = `<div class="d-alert d-alert-soft d-alert-error"><i class="fa-solid fa-circle-xmark"></i><span>${escapeHtml(error.message || 'حدث خطأ أثناء الإرسال')}</span></div>`;
      });
  }

  function bindFormView() {
    document.getElementById('expLoadDaysBtn').addEventListener('click', loadAttendance);
    submitBtn.addEventListener('click', submitExpenses);
    daysBoxEl.addEventListener('change', (e) => { if (e.target.matches('input[type="checkbox"]')) calc(); });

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
    if (!t) return 'd-badge-neutral';
    if (t.includes('إعاشة') || t.includes('معيشة')) return 'd-badge-success';
    if (t.includes('انتقال') || t.includes('نقل')) return 'd-badge-info';
    if (t.includes('كهرباء')) return 'd-badge-warning';
    return 'd-badge-neutral';
  }

  // The Expenses sheet stores the month as a bare 1–12 number (no year —
  // see backend/expenses/Code.gs getExpensesReport). The year is taken from
  // the reference number, "EXP-<year submitted>-00012", so "11" becomes
  // "11-2026". A row whose reference isn't in that shape keeps its month.
  function withYear(month, refNo) {
    const m = String(month ?? '').trim();
    if (!/^\d{1,2}$/.test(m)) return m;
    const year = /^EXP-(\d{4})-/.exec(String(refNo ?? '').trim())?.[1];
    return year ? `${m.padStart(2, '0')}-${year}` : m;
  }

  // Year first, then only the months that actually have records in that
  // year (all recorded months while "all years" is selected).
  function buildYearFilter(data) {
    const { monthKeyYear } = MKNexus.Utils;
    const years = [...new Set(data.map((r) => monthKeyYear(r.month)).filter(Boolean))].sort().reverse();
    yearFilterEl.innerHTML = '<option value="">كل السنوات</option>' + years.map((y) => `<option value="${y}">${y}</option>`).join('');
    buildMonthFilter();
  }

  function buildMonthFilter() {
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
  }

  function buildSectorFilter(data) {
    const sectors = [...new Set(data.map((r) => r.sectorName).filter(Boolean))].sort();
    sectorFilterEl.innerHTML = '<option value="">كل القطاعات</option>' + sectors.map((x) => `<option value="${escapeHtml(x)}">${escapeHtml(x)}</option>`).join('');
  }

  function applyFilter() {
    const year = yearFilterEl.value;
    const month = monthFilterEl.value;
    const sector = sectorFilterEl.value;
    const type = typeFilterEl.value;
    const filtered = reportAllData.filter((r) => {
      if (year && MKNexus.Utils.monthKeyYear(r.month) !== year) return false;
      if (month && r.month !== month) return false;
      if (sector && r.sectorName !== sector) return false;
      if (type && !(r.expenseType || '').includes(type)) return false;
      return true;
    });
    renderKPIs(filtered);
    renderRows(filtered);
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

  function typeBadge(type) {
    return `<span class="d-badge d-badge-soft ${typeClass(type)}">${escapeHtml(type) || '—'}</span>`;
  }

  function reportColumns() {
    const { INDEX_COLUMN, compareNumbers } = MKNexus.DataGrid;
    const amount = (field, headerName) => ({
      field, headerName, minWidth: 105, cellClass: 'mk-cell-num',
      filter: 'agNumberColumnFilter', comparator: compareNumbers, valueFormatter: (p) => fmtNumber(p.value),
    });
    return [
      INDEX_COLUMN,
      { field: 'engineerId', headerName: 'رقم المهندس', minWidth: 135, cellClass: 'mk-cell-muted' },
      { field: 'engineerName', headerName: 'اسم المهندس', minWidth: 170, cellClass: 'mk-cell-strong' },
      { field: 'month', headerName: 'الشهر', minWidth: 100, comparator: MKNexus.Utils.compareMonthKeys },
      { field: 'sectorName', headerName: 'القطاع', minWidth: 120, valueFormatter: (p) => p.value || '—' },
      { field: 'daysCount', headerName: 'أيام', minWidth: 85, filter: 'agNumberColumnFilter', comparator: compareNumbers },
      { field: 'expenseType', headerName: 'النوع', cellRenderer: (p) => typeBadge(p.value) },
      amount('livingAmount', 'إعاشة'),
      amount('transportAmount', 'انتقال'),
      amount('electricityAmount', 'كهرباء'),
      amount('totalAmount', 'الإجمالي'),
      { field: 'submittedAt', headerName: 'تاريخ التسجيل', minWidth: 165, cellClass: 'mk-cell-muted' },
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

  function renderRows(data) {
    if (reportGrid) reportGrid.setRows(data);
    renderCards(data);
    showReportMessage(data.length ? '' : 'لا توجد بيانات مطابقة');
  }

  function renderCards(data) {
    reportCardsEl.innerHTML = data.map((r) => `
      <article class="mk-panel mk-card">
        <div class="mk-card__top">
          <div class="mk-card__name">${escapeHtml(r.engineerName) || '—'}</div>
          ${typeBadge(r.expenseType)}
        </div>
        <dl class="mk-card__grid">
          <div><dt>رقم المهندس</dt><dd>${escapeHtml(r.engineerId) || '—'}</dd></div>
          <div><dt>الشهر</dt><dd>${escapeHtml(r.month) || '—'}</dd></div>
          <div><dt>إعاشة</dt><dd>${fmtNumber(r.livingAmount)}</dd></div>
          <div><dt>انتقال</dt><dd>${fmtNumber(r.transportAmount)}</dd></div>
          <div><dt>كهرباء</dt><dd>${fmtNumber(r.electricityAmount)}</dd></div>
          <div><dt>الإجمالي</dt><dd class="is-amount">${fmtNumber(r.totalAmount)} ج</dd></div>
        </dl>
      </article>`).join('');
  }

  // Exports what the table shows, including column filters and sorting.
  function exportExcel() {
    const filtered = reportGrid ? reportGrid.visibleRows() : applyFilter();
    if (!filtered.length) { MKNexus.Toast.warning('لا توجد بيانات للتصدير'); return; }
    if (typeof XLSX === 'undefined') { MKNexus.Toast.warning('تعذر تحميل مكتبة التصدير'); return; }

    const month = monthFilterEl.value || yearFilterEl.value || 'كل_الشهور';
    exportBtn.disabled = true;
    const rows = filtered.map((r, i) => ({
      '#': i + 1,
      'رقم المهندس': r.engineerId || '',
      'اسم المهندس': r.engineerName || '',
      'الشهر': r.month || '',
      'القطاع': r.sectorName || '',
      'عدد الأيام': r.daysCount || 0,
      'نوع المصروف': r.expenseType || '',
      'إعاشة (ج)': Number(r.livingAmount) || 0,
      'انتقال (ج)': Number(r.transportAmount) || 0,
      'كهرباء (ج)': Number(r.electricityAmount) || 0,
      'الإجمالي (ج)': Number(r.totalAmount) || 0,
      'تاريخ التسجيل': r.submittedAt || '',
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 5 }, { wch: 14 }, { wch: 22 }, { wch: 12 }, { wch: 14 }, { wch: 10 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 18 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'المصروفات');
    XLSX.writeFile(wb, `تقرير_المصروفات_${month}.xlsx`);
    exportBtn.disabled = false;
  }

  function loadReport() {
    const myMount = mountId;
    showLoader('جاري تحميل بيانات المصروفات...');
    // An administration manager sees the engineers of their
    // administration's regions; a sector head sees their whole sector;
    // Admin sees everyone. The team comes from the Org Chart (see
    // core/data/team-directory.js's header comment for why this is a
    // client-side filter rather than a backend one — Expenses has no
    // login/session concept of its own).
    // Loaded for Admin too: it also tells each row's sector (Traditional /
    // Mechanical) for the sector filter.
    const directoryReady = MKNexus.TeamDirectory.ensureLoaded();
    Promise.all([MKNexus.ExpensesApi.getExpensesReport(), directoryReady])
      .then(([data]) => {
        if (myMount !== mountId) return;
        hideLoader();
        if (!Array.isArray(data)) {
          showReportMessage('أضف action=getExpensesReport في الـ Apps Script أولاً');
          return;
        }
        const sectors = MKNexus.TeamDirectory.sectorByEngineerId();
        const scoped = MKNexus.TeamDirectory.filterToMyScope(data)
          .map((r) => ({
            ...r,
            month: withYear(r.month, r.submittedAt),
            sectorName: sectors.get(String(r.engineerId ?? '').trim()) || '',
          }));
        reportAllData = scoped;
        buildYearFilter(scoped);
        buildSectorFilter(scoped);
        renderKPIs(scoped);
        renderRows(scoped);
        animateIn(document.getElementById('expStats'));
      })
      .catch((error) => {
        if (myMount !== mountId) return;
        hideLoader();
        showReportMessage(error.message || 'تعذر الاتصال بالخادم');
      });
  }

  function bindReportView() {
    reportGrid = MKNexus.DataGrid.create(document.getElementById('expReportGrid'), { columns: reportColumns(), popupParent: rootEl });
    rootEl.classList.toggle('mk-no-grid', !reportGrid);
    showReportMessage('جاري التحميل...');
    yearFilterEl.addEventListener('change', () => { buildMonthFilter(); applyFilter(); });
    monthFilterEl.addEventListener('change', applyFilter);
    sectorFilterEl.addEventListener('change', applyFilter);
    typeFilterEl.addEventListener('change', applyFilter);
    exportBtn.addEventListener('click', exportExcel);
  }

  function bindTopTabs() {
    tabsEl.hidden = false;
    tabsEl.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tabsEl.querySelectorAll('[data-tab]').forEach((b) => b.classList.remove('d-tab-active'));
        btn.classList.add('d-tab-active');
        const tab = btn.dataset.tab;
        formViewEl.hidden = tab !== 'form';
        reportViewEl.hidden = tab !== 'report';
        if (tab === 'report' && !reportLoadedOnce) { reportLoadedOnce = true; loadReport(); }
      });
    });
  }

  /* -------------------------------------------------------------------
     Mount / unmount
  ------------------------------------------------------------------- */
  function cacheDom() {
    rootEl = containerEl.querySelector('.expenses-module');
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
    reportMessageEl = document.getElementById('expReportMessage');
    reportGridBoxEl = document.getElementById('expReportGridBox');
    reportCardsEl = document.getElementById('expReportCards');
    yearFilterEl = document.getElementById('expYearFilter');
    monthFilterEl = document.getElementById('expMonthFilter');
    sectorFilterEl = document.getElementById('expSectorFilter');
    typeFilterEl = document.getElementById('expTypeFilter');
    exportBtn = document.getElementById('expExportBtn');
    loaderEl = document.getElementById('expensesLoader');
    loaderTextEl = document.getElementById('expensesLoaderText');
  }

  function mount(container) {
    containerEl = container;
    mountId += 1;
    container.innerHTML = template();
    cacheDom();

    reportLoadedOnce = false;
    reportAllData = [];

    const linkedId = sessionEngineerId();
    if (linkedId) {
      empIdInput.value = linkedId;
      empIdInput.readOnly = true;
      const name = MKNexus.SessionData?.profile?.name;
      empIdHintEl.textContent = name ? `🔒 مرتبط بحسابك: ${name}` : '🔒 مرتبط برقم مهندسك';
      empIdHintEl.hidden = false;
    }

    bindFormView();
    if (MKNexus.Access.canViewReports()) {
      bindTopTabs();
      bindReportView();
    }

    if (typeof gsap !== 'undefined' && !prefersReducedMotion()) {
      gsap.fromTo([containerEl.querySelector('.mk-header'), containerEl.querySelector('.exp-form')],
        { opacity: 0, y: 14 },
        { opacity: 1, y: 0, duration: 0.5, stagger: 0.08, ease: 'power2.out' });
    }
  }

  function unmount(container) {
    mountId += 1;
    if (reportGrid) reportGrid.destroy();
    reportGrid = null;
    container.innerHTML = '';
  }

  return { mount, unmount };
})();
