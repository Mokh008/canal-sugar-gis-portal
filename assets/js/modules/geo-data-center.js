window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Geo Data Center: type or paste the season figures (area, plan,
   tons, trucks, sugar, tare) straight into the platform instead of the
   Google Sheet. Saved through saveKPIs (backend/mk-nexus-core/geo-data.gs).

   - One row per region, indented like the hierarchy. Fill in the lowest
     level; an empty cell on a parent shows the automatic total in grey, and
     typing in it overrides that total.
   - Achievement, average load and yield are never typed, only calculated.
   - Works like a sheet: arrows/Enter move, and a block copied from Excel
     pastes from the current cell down and across.
   - Unsaved cells survive a reload (kept on this device as a draft). */
MKNexus.GeoDataCenter = (function () {
  const esc = MKNexus.Utils.escapeHtml;
  const KPI = MKNexus.KPI;
  const DRAFT_KEY = 'mknexus_geo_kpi_draft_v1';
  const FIELDS = KPI.FIELD_DEFS;

  let el = null;
  let onSaved = null;
  let saving = false;
  let draft = loadDraft(); // { id: { field: number|null } } — null = clear it

  function loadDraft() { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}'); } catch { return {}; } }
  function storeDraft() {
    try {
      if (Object.keys(draft).length) localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      else localStorage.removeItem(DRAFT_KEY);
    } catch { /* storage unavailable — the draft just won't survive a reload */ }
  }

  function rowsInOrder() {
    const all = MKNexus.Boundaries.getAll().filter((item) => item.type !== 'agricultural-zone');
    const known = new Set(all.map((item) => item.id));
    const out = [];
    const seen = new Set();
    const walk = (list, depth) => list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).forEach((item) => {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      out.push({ boundary: item, depth });
      walk(all.filter((child) => child.parentId === item.id), depth + 1);
    });
    walk(all.filter((item) => !item.parentId || !known.has(item.parentId)), 0);
    return out;
  }

  const savedValue = (id, key) => KPI.getRaw()[id]?.[key] ?? null;
  const currentValue = (id, key) => (draft[id] && key in draft[id] ? draft[id][key] : savedValue(id, key));

  // Saved figures with the unsaved ones on top.
  function preview() {
    const merged = { ...KPI.getRaw() };
    Object.entries(draft).forEach(([id, values]) => { merged[id] = { ...(merged[id] || {}), ...values }; });
    return KPI.compute(merged);
  }

  function setCell(id, key, value) {
    if (value === savedValue(id, key)) {
      if (draft[id]) { delete draft[id][key]; if (!Object.keys(draft[id]).length) delete draft[id]; }
    } else (draft[id] = draft[id] || {})[key] = value;
  }

  function problem(field, value) {
    if (Number.isNaN(value)) return 'Not a number';
    if (value == null) return '';
    if (value < 0) return 'Can’t be negative';
    if (field.max && value > field.max) return `Can’t be more than ${field.max}`;
    return '';
  }

  const changeCount = () => Object.values(draft).reduce((sum, values) => sum + Object.keys(values).length, 0);
  const text = (value) => (value == null ? '' : String(value));

  /* ---- View ------------------------------------------------------------- */
  function render(focusId) {
    const rows = rowsInOrder();
    el.innerHTML = `<div class="geo-data__card" role="dialog" aria-modal="true" aria-labelledby="geoDataTitle">
      <header class="geo-data__head">
        <div><h2 id="geoDataTitle">Enter season data</h2>
          <p>Fill in the districts; the levels above add themselves up. You can paste a block straight from Excel.</p></div>
        <div class="geo-data__tools">
          <button type="button" data-do="export"><i class="fa-solid fa-file-arrow-down"></i>Download Excel</button>
          <button type="button" data-do="import"><i class="fa-solid fa-file-arrow-up"></i>Upload Excel</button>
          <input type="file" accept=".xlsx,.xls,.csv" hidden>
          <button type="button" data-do="close" aria-label="Close" title="Close"><i class="fa-solid fa-xmark"></i></button>
        </div>
      </header>
      <div class="geo-data__scroll">
        <table><thead><tr><th>Region</th>${FIELDS.map((field) => `<th>${field.label}${field.unit === '%' ? '' : `<small>${field.unit}</small>`}</th>`).join('')}
          <th class="is-auto">Achievement<small>automatic</small></th><th class="is-auto">Avg load<small>t / truck</small></th><th class="is-auto">Yield<small>t / feddan</small></th></tr></thead>
        <tbody>${rows.map(({ boundary, depth }) => `<tr data-row="${esc(boundary.id)}" class="is-depth-${Math.min(depth, 2)}">
          <th scope="row" style="padding-inline-start:${12 + depth * 18}px"><span dir="auto">${esc(boundary.name)}</span></th>
          ${FIELDS.map((field) => `<td><input type="text" inputmode="decimal" autocomplete="off" data-key="${field.key}" value="${esc(text(currentValue(boundary.id, field.key)))}" aria-label="${esc(`${boundary.name} — ${field.label}`)}"></td>`).join('')}
          <td class="is-auto" data-out="achievement"></td><td class="is-auto" data-out="shippingAverage"></td><td class="is-auto" data-out="yieldPerFeddan"></td></tr>`).join('')
          || `<tr><td colspan="${FIELDS.length + 4}">No regions loaded yet.</td></tr>`}</tbody></table>
      </div>
      <footer class="geo-data__foot">
        <span id="geoDataState" role="status"></span>
        <button type="button" class="btn btn--ghost" data-do="discard">Discard changes</button>
        <button type="button" class="btn btn--primary" data-do="save"><span>Save</span></button>
      </footer></div>`;
    refresh();
    const focusRow = focusId && el.querySelector(`[data-row="${CSS.escape(focusId)}"]`);
    (focusRow || el.querySelector('tr.is-depth-2') || el).querySelector('input[data-key]')?.focus();
    focusRow?.scrollIntoView({ block: 'center' });
  }

  function refresh(message = '', tone = '') {
    const all = preview();
    let errors = 0;
    el.querySelectorAll('[data-row]').forEach((row) => {
      const id = row.dataset.row;
      const kpi = all[id] || {};
      row.querySelectorAll('[data-key]').forEach((input) => {
        const field = FIELDS.find((item) => item.key === input.dataset.key);
        const issue = problem(field, KPI.parseNumber(input.value));
        if (issue) errors += 1;
        input.classList.toggle('is-wrong', Boolean(issue));
        input.classList.toggle('is-changed', Boolean(draft[id] && field.key in draft[id]));
        input.title = issue;
        input.placeholder = kpi.source?.[field.key] === 'total' ? KPI.format(kpi[field.key], field.decimals) : '';
      });
      row.querySelector('[data-out="achievement"]').textContent = kpi.achievement == null ? '—' : `${KPI.format(kpi.achievement, 1)}%`;
      row.querySelector('[data-out="shippingAverage"]').textContent = KPI.format(kpi.shippingAverage, 2);
      row.querySelector('[data-out="yieldPerFeddan"]').textContent = KPI.format(kpi.yieldPerFeddan, 1);
    });
    const count = changeCount();
    const state = el.querySelector('#geoDataState');
    state.className = errors ? 'is-error' : tone ? `is-${tone}` : '';
    state.textContent = errors ? `${errors} cell${errors > 1 ? 's need' : ' needs'} fixing before you can save` : message || (count ? `${count} unsaved change${count > 1 ? 's' : ''}` : 'Everything is saved');
    el.querySelector('[data-do="save"]').disabled = saving || !count || errors > 0;
    el.querySelector('[data-do="discard"]').disabled = saving || !count;
  }

  function takeInput(input) {
    const value = KPI.parseNumber(input.value);
    if (!Number.isNaN(value)) setCell(input.closest('[data-row]').dataset.row, input.dataset.key, value);
  }

  /* ---- Sheet behaviour -------------------------------------------------- */
  function cellAt(input, down, across) {
    const rows = [...el.querySelectorAll('[data-row]')];
    const row = rows[rows.indexOf(input.closest('[data-row]')) + down];
    const column = FIELDS.findIndex((field) => field.key === input.dataset.key) + across;
    return row && column >= 0 ? row.querySelectorAll('[data-key]')[column] : null;
  }

  function onKeydown(event) {
    event.stopPropagation(); // the map's own shortcuts must not hear this
    if (event.key === 'Escape') { close(); return; }
    if (event.key === 'Tab') { keepFocusInside(event); return; }
    const input = event.target.closest('[data-key]');
    if (!input) return;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const atEnd = input.selectionStart === input.value.length;
    const allSelected = input.selectionStart === 0 && input.selectionEnd === input.value.length;
    const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], Enter: [event.shiftKey ? -1 : 1, 0], ArrowLeft: atStart || allSelected ? [0, -1] : null, ArrowRight: atEnd || allSelected ? [0, 1] : null }[event.key];
    if (!move) return;
    const next = cellAt(input, ...move);
    if (next) { event.preventDefault(); next.focus(); next.select(); }
  }

  function keepFocusInside(event) {
    const items = [...el.querySelectorAll('button:not(:disabled), input:not([hidden])')];
    const edge = event.shiftKey ? items[0] : items[items.length - 1];
    if (document.activeElement !== edge) return;
    event.preventDefault();
    (event.shiftKey ? items[items.length - 1] : items[0]).focus();
  }

  function onPaste(event) {
    const start = event.target.closest('[data-key]');
    const block = event.clipboardData?.getData('text/plain') || '';
    if (!start || !/[\t\n]/.test(block.replace(/\r?\n$/, ''))) return; // one value: normal paste
    event.preventDefault();
    let count = 0;
    block.replace(/\r/g, '').replace(/\n$/, '').split('\n').forEach((line, down) => line.split('\t').forEach((value, across) => {
      const input = cellAt(start, down, across);
      if (!input) return;
      input.value = value.trim();
      takeInput(input);
      count += 1;
    }));
    storeDraft();
    refresh(`${count} cells pasted — check them, then save`);
  }

  /* ---- Excel ------------------------------------------------------------ */
  function exportExcel() {
    if (typeof XLSX === 'undefined') { MKNexus.Toast.warning('The Excel tool is still loading. Try again in a moment.'); return; }
    const all = preview();
    const rows = rowsInOrder().map(({ boundary }) => {
      const parent = MKNexus.Boundaries.getById(boundary.parentId);
      const row = { ID: boundary.id, Level: MKNexus.Boundaries.BACKEND_ENTITY_TYPE[boundary.type], Region: boundary.name, Parent: parent?.name || '' };
      FIELDS.forEach((field) => { row[field.label] = currentValue(boundary.id, field.key) ?? ''; });
      row['Achievement % (automatic)'] = all[boundary.id]?.achievement == null ? '' : Math.round(all[boundary.id].achievement * 10) / 10;
      return row;
    });
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.json_to_sheet(rows);
    sheet['!cols'] = [{ wch: 10 }, { wch: 15 }, { wch: 24 }, { wch: 24 }, ...FIELDS.map(() => ({ wch: 14 })), { wch: 24 }];
    XLSX.utils.book_append_sheet(book, sheet, 'Geo data');
    XLSX.writeFile(book, `geo-data-${new Date().toLocaleDateString('en-CA')}.xlsx`);
  }

  async function importExcel(file) {
    try {
      const book = XLSX.read(await file.arrayBuffer());
      const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
      const boundaries = MKNexus.Boundaries.getAll();
      let matched = 0;
      const missed = [];
      rows.forEach((row) => {
        const name = String(row.Region ?? '').trim();
        const byName = boundaries.filter((item) => item.name.trim() === name);
        const target = boundaries.find((item) => item.id === String(row.ID ?? '').trim()) || (byName.length === 1 ? byName[0] : null);
        if (!target) { if (name || row.ID) missed.push(name || row.ID); return; }
        matched += 1;
        FIELDS.forEach((field) => {
          const input = field.label in row && el.querySelector(`[data-row="${CSS.escape(target.id)}"] [data-key="${field.key}"]`);
          // An empty Excel cell leaves the figure alone; clearing is done here.
          if (!input || row[field.label] === '') return;
          input.value = String(row[field.label]).trim();
          takeInput(input);
        });
      });
      storeDraft();
      refresh(matched ? `${matched} regions read from the file${missed.length ? `; not recognised: ${missed.slice(0, 3).join(', ')}${missed.length > 3 ? '…' : ''}` : ''}. Check, then save.` : 'No matching regions in that file. Use “Download Excel” to get the right layout.', matched ? '' : 'error');
    } catch (error) {
      refresh(`Couldn't read that file. ${error.message || ''}`, 'error');
    }
  }

  /* ---- Save ------------------------------------------------------------- */
  async function save() {
    if (saving || !changeCount()) return;
    const all = preview();
    const entries = Object.entries(draft).map(([id, values]) => {
      const boundary = MKNexus.Boundaries.getById(id);
      if (!boundary) return null;
      const entry = { BoundaryID: id, BoundaryType: MKNexus.Boundaries.BACKEND_ENTITY_TYPE[boundary.type] };
      Object.entries(values).forEach(([key, value]) => { entry[FIELDS.find((field) => field.key === key).wire] = value; });
      // Kept alongside so the sheet stays readable on its own.
      const tons = currentValue(id, 'beetTons'); const plan = currentValue(id, 'originalPlan'); const trucks = currentValue(id, 'truckCount');
      // Cleared together with the figures it came from, so no old ratio lingers.
      if ('beetTons' in values || 'originalPlan' in values) entry.Achievement = tons != null && plan ? Math.round(all[id].achievement * 100) / 100 : null;
      if ('beetTons' in values || 'truckCount' in values) entry.ShippingAverage = tons != null && trucks ? Math.round(all[id].shippingAverage * 100) / 100 : null;
      return entry;
    }).filter(Boolean);
    const sent = JSON.parse(JSON.stringify(draft));
    saving = true;
    el.querySelectorAll('input').forEach((input) => { input.readOnly = true; });
    refresh('Saving…');
    try {
      const result = await MKNexus.ApiClient.saveKPIs({ entries });
      KPI.merge(result.kpis || []);
      Object.keys(sent).forEach((id) => delete draft[id]);
      storeDraft();
      saving = false;
      if (el) render();
      onSaved?.();
      if (el) refresh(`Saved ${result.saved} region${result.saved === 1 ? '' : 's'}`, 'ok');
    } catch (error) {
      saving = false;
      const needsUpdate = /unknown action/i.test(error.message || '');
      const message = needsUpdate
        ? 'Not saved: the server doesn’t have the data-entry update yet (geo-data.gs). Your figures are kept on this device.'
        : `Not saved: ${error.message} Your figures are kept on this device.`;
      if (el) refresh(message, 'error'); else MKNexus.Toast?.error(message);
    } finally {
      el?.querySelectorAll('input').forEach((input) => { input.readOnly = false; });
    }
  }

  /* ---- Open / close ----------------------------------------------------- */
  let returnFocus = null;
  function open(container, { focusId, onSaved: callback } = {}) {
    if (el) return;
    onSaved = callback;
    returnFocus = document.activeElement;
    el = document.createElement('div');
    el.className = 'geo-data';
    container.appendChild(el);
    render(focusId);
    el.addEventListener('input', (event) => {
      if (!event.target.matches('[data-key]')) return;
      takeInput(event.target);
      storeDraft();
      refresh();
    });
    el.addEventListener('focusin', (event) => { if (event.target.matches('[data-key]')) event.target.select(); });
    el.addEventListener('keydown', onKeydown);
    el.addEventListener('paste', onPaste);
    el.addEventListener('change', (event) => {
      if (event.target.type !== 'file' || !event.target.files[0]) return;
      importExcel(event.target.files[0]);
      event.target.value = '';
    });
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      if (event.target === el) { close(); return; }
      const action = event.target.closest('[data-do]')?.dataset.do;
      if (action === 'close') close();
      if (action === 'export') exportExcel();
      if (action === 'import') el.querySelector('input[type="file"]').click();
      if (action === 'save') save();
      if (action === 'discard' && window.confirm('Discard every unsaved change?')) { draft = {}; storeDraft(); render(); }
    });
  }

  // Fresh figures arrived from the server while the table is open: show them
  // in every cell that isn't being changed here.
  function reload() {
    if (!el || saving) return;
    el.querySelectorAll('[data-row] [data-key]').forEach((input) => {
      const id = input.closest('[data-row]').dataset.row;
      const { key } = input.dataset;
      if (input === document.activeElement || (draft[id] && key in draft[id]) || input.classList.contains('is-wrong')) return;
      input.value = text(savedValue(id, key));
    });
    refresh();
  }

  function close() {
    if (!el) return;
    el.remove();
    el = null;
    returnFocus?.focus?.();
  }

  return { open, close, reload, isOpen: () => Boolean(el) };
})();
