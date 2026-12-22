window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Operations module. First tool: "Family phones" — every
   engineer registers the Etisalat Family lines they took through the
   company (phone number only; the ID comes from their login).

   Backend: mk-nexus-core (api/config.js's baseUrl), see
   backend/mk-nexus-core/family-phones.gs. The server takes the owner from
   the session and re-checks every rule below — the checks here only give
   instant feedback while typing.

   Rules: Etisalat number = exactly 11 digits starting with 011; at most
   MAX numbers per engineer in total; the engineer can delete their own.
   Admin also gets "كل الأرقام": the company-wide list + Excel export. */
MKNexus.OperationsModule = (function () {
  const PREFIX = '011';
  const LENGTH = 11;
  let MAX = 10; // replaced by the backend's own limit once loaded

  let containerEl = null;
  let rootEl, tabsEl, mineViewEl, reportViewEl, listEl, countBadgeEl, addPanelEl,
    countSelect, inputsEl, submitBtn, resultEl,
    reportMessageEl, reportGridBoxEl, reportCardsEl, exportBtn, loaderEl, loaderTextEl;

  let myPhones = [];
  let reportAllData = [];
  let reportLoadedOnce = false;
  let reportGrid = null;
  let mountId = 0;
  let busy = false;

  const escapeHtml = MKNexus.Utils.escapeHtml;
  const animateIn = MKNexus.Utils.animateIn;
  const prefersReducedMotion = MKNexus.Utils.prefersReducedMotion;
  function showLoader(text) { MKNexus.Utils.showLoader(loaderEl, loaderTextEl, text); }
  function hideLoader() { MKNexus.Utils.hideLoader(loaderEl); }

  /* -------------------------------------------------------------------
     Phone rules — same as family-phones.gs's normalizePhone_/familyPhoneError_
  ------------------------------------------------------------------- */
  // Arabic keyboards type ٠١١…; spaces/dashes are dropped.
  function normalizePhone(value) {
    return String(value || '')
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
      .replace(/\D/g, '');
  }

  // True as soon as the first digits already rule out 011 ("012…", "1…").
  function hasWrongPrefix(phone) {
    return phone.length > 0 && !phone.startsWith(PREFIX.slice(0, Math.min(PREFIX.length, phone.length)));
  }

  // '' when valid; otherwise what's wrong, in Arabic.
  function phoneError(phone) {
    if (!phone) return 'اكتب الرقم';
    if (hasWrongPrefix(phone)) return 'لازم يبدأ بـ 011 (رقم اتصالات)';
    if (phone.length < LENGTH) return `ناقص ${LENGTH - phone.length} رقم (لازم ${LENGTH} رقم)`;
    if (phone.length > LENGTH) return `الرقم لازم يكون ${LENGTH} رقم بس`;
    return '';
  }

  function friendlyError(error) {
    const code = error?.code;
    const msg = error?.message || '';
    if (/Unknown action/i.test(msg)) return 'الخادم لسه محتاج تحديث (family-phones.gs) — كلّم الأدمن.';
    if (code === 'NETWORK_ERROR' || code === 'TIMEOUT' || code === 'HTTP_ERROR') return 'تعذر الاتصال بالخادم، حاول تاني.';
    if (code === 'UNAUTHORIZED') return 'انتهت الجلسة، سجّل دخول تاني.';
    return msg || 'حدث خطأ غير متوقع';
  }

  /* -------------------------------------------------------------------
     Template
  ------------------------------------------------------------------- */
  function template() {
    return `
      <div class="operations-module mk-ui mk-page" dir="rtl">
        <header class="mk-header">
          <div>
            <h1>العمليات</h1>
            <p>تسجيل أرقام الفاميلي (اتصالات) اللي المهندسين واخدينها من الشركة</p>
          </div>
          <div class="d-tabs d-tabs-box" id="opsTabs" hidden>
            <button class="d-tab d-tab-active" type="button" data-tab="mine">أرقامي</button>
            <button class="d-tab" type="button" data-tab="report">كل الأرقام</button>
          </div>
        </header>

        <section class="mk-view ops-mine" id="opsMineView">
          <div class="mk-panel ops-panel">
            <div class="ops-panel__head">
              <h2>أرقامي المسجّلة</h2>
              <span class="d-badge d-badge-soft d-badge-primary" id="opsCountBadge">—</span>
            </div>
            <div class="mk-hint mk-hint--identity" id="opsIdentity"></div>
            <ul class="ops-list" id="opsList"><li class="mk-hint">جاري التحميل...</li></ul>
          </div>

          <div class="mk-panel ops-panel" id="opsAddPanel" hidden>
            <div class="ops-panel__head">
              <h2>إضافة أرقام</h2>
            </div>
            <div class="mk-form-field ops-count">
              <label for="opsCount">عدد الأرقام</label>
              <select class="d-select" id="opsCount"></select>
            </div>
            <div class="ops-inputs" id="opsInputs"></div>
            <p class="mk-hint">رقم اتصالات بس: يبدأ بـ 011 ويكون 11 رقم بالظبط.</p>
            <button class="d-btn d-btn-primary ops-submit" type="button" id="opsSubmitBtn" disabled>
              <i class="fa-solid fa-floppy-disk"></i><span>تسجيل</span>
            </button>
          </div>

          <div class="ops-result" id="opsResult"></div>
        </section>

        <section class="mk-view" id="opsReportView" hidden>
          <div class="mk-toolbar">
            <div class="mk-filters"></div>
            <button class="d-btn" type="button" id="opsExportBtn">
              <i class="fa-solid fa-file-excel mk-ok"></i><span>تصدير Excel</span>
            </button>
          </div>

          <div class="mk-stats ops-stats" id="opsStats">
            <div class="d-stat"><div class="d-stat-figure"><i class="fa-solid fa-sim-card"></i></div><div class="d-stat-title">عدد الأرقام</div><div class="d-stat-value" id="opsKpiPhones">—</div></div>
            <div class="d-stat"><div class="d-stat-figure"><i class="fa-solid fa-users"></i></div><div class="d-stat-title">عدد المهندسين</div><div class="d-stat-value" id="opsKpiEng">—</div></div>
          </div>

          <div class="mk-panel mk-message" id="opsReportMessage">جاري التحميل...</div>
          <div class="mk-grid-box" id="opsReportGridBox"><div id="opsReportGrid"></div></div>
          <div class="mk-cards" id="opsReportCards"></div>
        </section>

        <div class="mk-loader" id="opsLoader" role="status">
          <div class="mk-panel mk-loader__box">
            <span class="d-loading d-loading-spinner"></span>
            <span id="opsLoaderText">جاري المعالجة...</span>
          </div>
        </div>
      </div>`;
  }

  /* -------------------------------------------------------------------
     "My numbers" view
  ------------------------------------------------------------------- */
  function renderIdentity() {
    const profile = MKNexus.SessionData?.profile || {};
    const id = profile.engineerId || profile.id || '';
    const parts = [profile.name, id ? `ID: ${id}` : ''].filter(Boolean);
    document.getElementById('opsIdentity').textContent = `🔒 الأرقام هتتسجّل على حسابك: ${parts.join(' — ')}`;
  }

  function renderMyList() {
    countBadgeEl.textContent = `${myPhones.length} من ${MAX}`;
    countBadgeEl.classList.toggle('d-badge-warning', myPhones.length >= MAX);
    countBadgeEl.classList.toggle('d-badge-primary', myPhones.length < MAX);
    if (!myPhones.length) {
      listEl.innerHTML = '<li class="mk-hint">لسه مسجّلتش أي رقم.</li>';
    } else {
      listEl.innerHTML = myPhones.map((p) => `
        <li class="ops-item">
          <i class="fa-solid fa-sim-card ops-item__icon"></i>
          <span class="ops-item__phone" dir="ltr">${escapeHtml(p.phone)}</span>
          <span class="ops-item__date mk-hint" dir="ltr">${escapeHtml(p.createdAt)}</span>
          <button class="d-btn d-btn-ghost d-btn-sm d-btn-square ops-item__del" type="button" data-delete="${escapeHtml(p.id)}" aria-label="مسح ${escapeHtml(p.phone)}" title="مسح">
            <i class="fa-solid fa-trash-can mk-bad"></i>
          </button>
        </li>`).join('');
    }
    renderAddPanel();
  }

  // The count select only offers what's left under the limit; typed values
  // survive changing it.
  function renderAddPanel() {
    const left = Math.max(0, MAX - myPhones.length);
    addPanelEl.hidden = false;
    if (!left) {
      countSelect.closest('.ops-count').hidden = true;
      inputsEl.innerHTML = `<div class="d-alert d-alert-soft d-alert-warning"><i class="fa-solid fa-circle-info"></i><span>وصلت للحد الأقصى (${MAX} أرقام). امسح رقم لو عايز تضيف غيره.</span></div>`;
      submitBtn.hidden = true;
      return;
    }
    countSelect.closest('.ops-count').hidden = false;
    submitBtn.hidden = false;
    const current = Math.min(Number(countSelect.value) || 1, left);
    countSelect.innerHTML = Array.from({ length: left }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
    countSelect.value = String(current);
    renderInputs();
  }

  function renderInputs() {
    const n = Number(countSelect.value) || 1;
    const typed = [...inputsEl.querySelectorAll('input')].map((el) => el.value);
    inputsEl.innerHTML = Array.from({ length: n }, (_, i) => `
      <div class="mk-form-field ops-phone">
        <label for="opsPhone${i}">رقم ${i + 1}</label>
        <input class="d-input" id="opsPhone${i}" type="tel" inputmode="numeric" autocomplete="off" dir="ltr"
               maxlength="${LENGTH}" placeholder="011XXXXXXXX" value="${escapeHtml(typed[i] || '')}">
        <span class="ops-phone__msg" aria-live="polite"></span>
      </div>`).join('');
    inputsEl.querySelectorAll('input').forEach((el) => validateInput(el, false));
    updateSubmitState();
  }

  // A wrong prefix shows at once; "ناقص"/"اكتب الرقم" only once the field
  // is `touched` (left, or a submit was tried) — not while still typing.
  function validateInput(el, touched) {
    const msgEl = el.parentElement.querySelector('.ops-phone__msg');
    const phone = el.value;
    let error = phoneError(phone);
    if (!error) {
      const dupInForm = [...inputsEl.querySelectorAll('input')].some((o) => o !== el && o.value === phone);
      if (dupInForm) error = 'الرقم ده مكتوب مرتين';
      else if (myPhones.some((p) => p.phone === phone)) error = 'الرقم ده متسجّل عندك قبل كده';
    }
    const show = Boolean(error) && (touched || hasWrongPrefix(phone) || phone.length === LENGTH);
    el.classList.toggle('d-input-error', Boolean(show));
    el.classList.toggle('d-input-success', !error);
    msgEl.className = 'ops-phone__msg ' + (show ? 'mk-bad' : (!error ? 'mk-ok' : ''));
    msgEl.textContent = show ? error : (!error ? '✓ رقم اتصالات صحيح' : '');
    return !error;
  }

  function collectPhones() {
    return [...inputsEl.querySelectorAll('input')].map((el) => el.value);
  }

  function updateSubmitState() {
    const inputs = [...inputsEl.querySelectorAll('input')];
    const phones = inputs.map((el) => el.value);
    const allValid = inputs.length > 0 && phones.every((p) => !phoneError(p))
      && new Set(phones).size === phones.length
      && !phones.some((p) => myPhones.some((m) => m.phone === p));
    submitBtn.disabled = busy || !allValid;
  }

  function setResult(type, text) {
    const icon = type === 'success' ? 'fa-circle-check' : 'fa-circle-xmark';
    resultEl.innerHTML = text ? `<div class="d-alert d-alert-soft d-alert-${type}"><i class="fa-solid ${icon}"></i><span>${escapeHtml(text)}</span></div>` : '';
    if (text) animateIn(resultEl);
  }

  function applyMine(data) {
    myPhones = Array.isArray(data?.phones) ? data.phones : [];
    if (Number(data?.max) > 0) MAX = Number(data.max);
  }

  function loadMine() {
    const myMount = mountId;
    MKNexus.ApiClient.request('getMyFamilyPhones')
      .then((data) => {
        if (myMount !== mountId) return;
        applyMine(data);
        renderMyList();
        animateIn(listEl);
      })
      .catch((error) => {
        if (myMount !== mountId) return;
        listEl.innerHTML = `<li class="mk-hint mk-bad">${escapeHtml(friendlyError(error))}</li>`;
      });
  }

  function submit() {
    const inputs = [...inputsEl.querySelectorAll('input')];
    const valid = inputs.map((el) => validateInput(el, true)).every(Boolean);
    if (!valid) { MKNexus.Toast.warning('راجع الأرقام اللي باللون الأحمر'); return; }

    const phones = collectPhones();
    const myMount = mountId;
    busy = true;
    updateSubmitState();
    setResult('', '');
    showLoader('جاري تسجيل الأرقام...');

    MKNexus.ApiClient.request('addFamilyPhones', { phones })
      .then((data) => {
        if (myMount !== mountId) return;
        applyMine(data);
        inputsEl.innerHTML = '';
        countSelect.value = '1';
        renderMyList();
        reportLoadedOnce = false; // the admin list is stale now
        setResult('success', phones.length === 1 ? 'تم تسجيل الرقم بنجاح' : `تم تسجيل ${phones.length} أرقام بنجاح`);
      })
      .catch((error) => {
        if (myMount !== mountId) return;
        setResult('error', friendlyError(error));
      })
      .finally(() => {
        if (myMount !== mountId) return;
        busy = false;
        hideLoader();
        updateSubmitState();
      });
  }

  function deletePhone(id) {
    const phone = myPhones.find((p) => p.id === id);
    if (!phone || busy) return;
    if (!window.confirm(`متأكد إنك عايز تمسح الرقم ${phone.phone}؟`)) return;

    const myMount = mountId;
    busy = true;
    setResult('', '');
    showLoader('جاري المسح...');
    MKNexus.ApiClient.request('deleteFamilyPhone', { id })
      .then((data) => {
        if (myMount !== mountId) return;
        applyMine(data);
        renderMyList();
        reportLoadedOnce = false;
        setResult('success', `تم مسح الرقم ${phone.phone}`);
      })
      .catch((error) => {
        if (myMount !== mountId) return;
        setResult('error', friendlyError(error));
      })
      .finally(() => {
        if (myMount !== mountId) return;
        busy = false;
        hideLoader();
        updateSubmitState();
      });
  }

  function bindMineView() {
    countSelect.addEventListener('change', renderInputs);
    inputsEl.addEventListener('input', (e) => {
      if (!e.target.matches('input')) return;
      const clean = normalizePhone(e.target.value).slice(0, LENGTH);
      if (clean !== e.target.value) e.target.value = clean;
      // Re-check every field: a duplicate can appear/disappear in another one.
      inputsEl.querySelectorAll('input').forEach((el) => validateInput(el, el !== e.target && el.value.length > 0));
      updateSubmitState();
    });
    inputsEl.addEventListener('focusout', (e) => { if (e.target.matches('input') && e.target.value) validateInput(e.target, true); });
    inputsEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !e.target.matches('input')) return;
      const inputs = [...inputsEl.querySelectorAll('input')];
      const next = inputs[inputs.indexOf(e.target) + 1];
      if (next) next.focus(); else if (!submitBtn.disabled) submit();
    });
    submitBtn.addEventListener('click', submit);
    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-delete]');
      if (btn) deletePhone(btn.dataset.delete);
    });
  }

  /* -------------------------------------------------------------------
     "All numbers" view (Admin only — the backend enforces it too)
  ------------------------------------------------------------------- */
  const ownerId = (r) => r.engineerId || r.userId || '';

  function reportColumns() {
    const { INDEX_COLUMN } = MKNexus.DataGrid;
    return [
      INDEX_COLUMN,
      { colId: 'owner', headerName: 'رقم المهندس (ID)', minWidth: 140, cellClass: 'mk-cell-muted', valueGetter: (p) => ownerId(p.data) },
      { field: 'name', headerName: 'اسم المهندس', minWidth: 180, cellClass: 'mk-cell-strong' },
      { field: 'phone', headerName: 'رقم التليفون', minWidth: 150, cellClass: ['ops-cell-phone', 'ops-cell-ltr'] },
      { field: 'createdAt', headerName: 'تاريخ التسجيل', minWidth: 160, cellClass: ['mk-cell-muted', 'ops-cell-ltr'] },
    ];
  }

  function showReportMessage(text) {
    reportMessageEl.textContent = text || '';
    reportMessageEl.hidden = !text;
    reportGridBoxEl.hidden = !!text;
    reportCardsEl.hidden = !!text;
  }

  function renderReport(data) {
    document.getElementById('opsKpiPhones').textContent = String(data.length);
    document.getElementById('opsKpiEng').textContent = String(new Set(data.map(ownerId)).size);
    if (reportGrid) reportGrid.setRows(data);
    reportCardsEl.innerHTML = data.map((r) => `
      <article class="mk-panel mk-card">
        <div class="mk-card__top">
          <div class="mk-card__name">${escapeHtml(r.name) || '—'}</div>
          <span class="d-badge d-badge-soft d-badge-success" dir="ltr">${escapeHtml(r.phone)}</span>
        </div>
        <dl class="mk-card__grid">
          <div><dt>رقم المهندس</dt><dd>${escapeHtml(ownerId(r)) || '—'}</dd></div>
          <div><dt>تاريخ التسجيل</dt><dd dir="ltr">${escapeHtml(r.createdAt) || '—'}</dd></div>
        </dl>
      </article>`).join('');
    showReportMessage(data.length ? '' : 'لسه محدش سجّل أرقام');
  }

  function loadReport() {
    const myMount = mountId;
    showReportMessage('جاري التحميل...');
    MKNexus.ApiClient.request('getFamilyPhonesReport')
      .then((data) => {
        if (myMount !== mountId) return;
        reportAllData = Array.isArray(data) ? data : [];
        renderReport(reportAllData);
        animateIn(document.getElementById('opsStats'));
      })
      .catch((error) => {
        if (myMount !== mountId) return;
        reportLoadedOnce = false;
        showReportMessage(friendlyError(error));
      });
  }

  // Exports what the table shows (column filters + sorting included).
  // Phone is written as text so Excel keeps the leading 0.
  function exportExcel() {
    const rows = reportGrid ? reportGrid.visibleRows() : reportAllData;
    if (!rows.length) { MKNexus.Toast.warning('لا توجد بيانات للتصدير'); return; }
    if (typeof XLSX === 'undefined') { MKNexus.Toast.warning('تعذر تحميل مكتبة التصدير'); return; }

    const sheetRows = rows.map((r, i) => ({
      '#': i + 1,
      'رقم المهندس (ID)': String(ownerId(r)),
      'اسم المهندس': r.name || '',
      'رقم التليفون': String(r.phone || ''),
      'تاريخ التسجيل': r.createdAt || '',
    }));
    const ws = XLSX.utils.json_to_sheet(sheetRows);
    ws['!cols'] = [{ wch: 5 }, { wch: 16 }, { wch: 26 }, { wch: 15 }, { wch: 18 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'أرقام الفاميلي');
    const today = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `أرقام_الفاميلي_${today}.xlsx`);
  }

  function bindReportView() {
    reportGrid = MKNexus.DataGrid.create(document.getElementById('opsReportGrid'), { columns: reportColumns(), popupParent: rootEl });
    rootEl.classList.toggle('mk-no-grid', !reportGrid);
    exportBtn.addEventListener('click', exportExcel);
  }

  function bindTabs() {
    tabsEl.hidden = false;
    tabsEl.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tabsEl.querySelectorAll('[data-tab]').forEach((b) => b.classList.remove('d-tab-active'));
        btn.classList.add('d-tab-active');
        const tab = btn.dataset.tab;
        mineViewEl.hidden = tab !== 'mine';
        reportViewEl.hidden = tab !== 'report';
        if (tab === 'report' && !reportLoadedOnce) { reportLoadedOnce = true; loadReport(); }
      });
    });
  }

  /* -------------------------------------------------------------------
     Mount / unmount
  ------------------------------------------------------------------- */
  function cacheDom() {
    rootEl = containerEl.querySelector('.operations-module');
    tabsEl = document.getElementById('opsTabs');
    mineViewEl = document.getElementById('opsMineView');
    reportViewEl = document.getElementById('opsReportView');
    listEl = document.getElementById('opsList');
    countBadgeEl = document.getElementById('opsCountBadge');
    addPanelEl = document.getElementById('opsAddPanel');
    countSelect = document.getElementById('opsCount');
    inputsEl = document.getElementById('opsInputs');
    submitBtn = document.getElementById('opsSubmitBtn');
    resultEl = document.getElementById('opsResult');
    reportMessageEl = document.getElementById('opsReportMessage');
    reportGridBoxEl = document.getElementById('opsReportGridBox');
    reportCardsEl = document.getElementById('opsReportCards');
    exportBtn = document.getElementById('opsExportBtn');
    loaderEl = document.getElementById('opsLoader');
    loaderTextEl = document.getElementById('opsLoaderText');
  }

  function mount(container) {
    containerEl = container;
    mountId += 1;
    container.innerHTML = template();
    cacheDom();

    myPhones = [];
    reportAllData = [];
    reportLoadedOnce = false;
    busy = false;

    renderIdentity();
    bindMineView();
    if (MKNexus.Access.isAdmin()) {
      bindTabs();
      bindReportView();
    }
    loadMine();

    if (typeof gsap !== 'undefined' && !prefersReducedMotion()) {
      gsap.fromTo(containerEl.querySelectorAll('.mk-header, .ops-panel'),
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
