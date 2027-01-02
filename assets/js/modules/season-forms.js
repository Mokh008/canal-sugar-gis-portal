window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Season Forms: the two screens that fill the Daily report.

   Enter day    plan / actual / trucks / sugar % / tare % of one day. The daily Excel table can
                be pasted whole: rows are matched by name, its total rows are
                used to check the result, never stored.
   Departments  the season's own list: add, rename, close, place on the map.

   Both reuse the .geo-data look (geo-experience.css). */
MKNexus.SeasonForms = (function () {
  const esc = MKNexus.Utils.escapeHtml;
  const S = MKNexus.SeasonStore;
  const DRAFT_KEY = 'mknexus_season_draft_v1';

  /* ---- Reading what Excel gives ------------------------------------------ */
  function number(text) {
    let value = String(text ?? '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/٫/g, '.').replace(/[\s,٬%\u200e\u200f]/g, '');
    if (!value || /^[-–—]+$/.test(value) || value.startsWith('#')) return null;
    if (/^\(.*\)$/.test(value)) value = `-${value.slice(1, -1)}`;
    return /^-?\d*\.?\d+$/.test(value) ? Number(value) : NaN;
  }
  // The same name is written in several ways across the sheets.
  function plain(text) {
    return String(text ?? '').toLowerCase().replace(/[\u064B-\u0652ـ\u200e\u200f]/g, '').replace(/[أإآ]/g, 'ا').replace(/[ىئ]/g, 'ي').replace(/ة/g, 'ه').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
      .replace(/\btotal\b/g, '').replace(/ingrowers/g, 'ingrower').replace(/[-–—]\s*الي(?![\u0600-\u06FF])|^\s*الي\s*[-–—]/g, '').replace(/[\s\-–—_.()]/g, '');
  }
  const lines = (block) => block.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((line) => line.split('\t'));
  const hasNames = (rows) => rows.some((row) => row.length > 1 && Number.isNaN(number(row[0])) && row.slice(1).some((cell) => number(cell) != null && !Number.isNaN(number(cell))));
  const WIDE = 10; // the full report: day figures, then to-date figures, then the season plan

  /* Which column holds which field. Without titles: plan, actual, trucks,
     sugar, tare. Sugar and tare titles are looked for in any sheet; a small
     table that has one of them is read wholly by its titles. */
  const TITLES = [/plan|خط[هة]/i, /actual|received|فعلي|وارد|مورد/i, /truck|عربي|سيار/i, /sugar|سكر/i, /tare|impurit|شوائب|استقطاع/i];
  function columns(rows, wide, opening) {
    const titles = rows.filter((row) => row.filter((cell) => Number.isNaN(number(cell))).length > 1 && !row.some((cell) => number(cell)));
    const find = (pattern, last) => { const at = titles.flatMap((row) => row.map((cell, i) => (i && pattern.test(cell) ? i : 0))).filter(Boolean).sort((a, b) => a - b); return (last ? at.pop() : at[0]) ?? -1; };
    const [sugar, tare] = [3, 4].map((f) => find(TITLES[f], wide && opening)); // the full report has the day first, then to date
    if (wide) return [...(opening ? [6, 7, 9] : [1, 2, 4]), sugar, tare];
    if (sugar > 0 || tare > 0) return [...[0, 1, 2].map((f) => find(TITLES[f])), sugar, tare];
    return titles.length ? [1, 2, 3, -1, -1] : [1, 2, 3, 4, 5];
  }
  const emptyRow = () => S.FIELDS.map(() => null);

  function matcher(units) {
    const map = new Map();
    units.forEach((unit) => [unit.ar, unit.en].forEach((text) => { const key = plain(text); if (key && !map.has(key)) map.set(key, unit); }));
    return (text) => map.get(plain(text)) || null;
  }

  /* pick = which columns hold the fields, -1 for none. Returns the values per unit,
     the names nobody recognised, and where the sheet's own totals disagree. */
  function readReport(rows, units, pick) {
    const find = matcher(units);
    const values = {};
    const totals = {};
    const unknown = [];
    rows.forEach((row) => {
      const label = String(row[0] || '').trim();
      if (!label) return;
      const cells = pick.map((column) => number(row[column]));
      const unit = find(label);
      const isTotal = /total/i.test(label);
      if (!unit) {
        // Headers and grand totals aren't units; anything else with figures is worth saying.
        if (!isTotal && !/^(cs|dep)$/i.test(label) && cells.some((cell) => cell != null && !Number.isNaN(cell))) unknown.push(label);
        return;
      }
      if (isTotal) totals[unit.id] = cells; else values[unit.id] = cells;
    });
    const differs = [];
    Object.entries(totals).forEach(([id, sheet]) => {
      const kids = units.filter((unit) => unit.parent === id && values[unit.id]);
      if (!kids.length) { if (!values[id]) values[id] = sheet; return; }
      sheet.forEach((expected, f) => {
        if (expected == null || Number.isNaN(expected)) return;
        if (f >= S.RATE) { // an average: nothing to add up, kept only when the areas have none
          if (!kids.some((kid) => values[kid.id][f] != null)) (values[id] = values[id] || emptyRow())[f] = expected;
          return;
        }
        const filled = kids.filter((kid) => values[kid.id][f] != null);
        // One merged cell for the whole department arrives on its first area.
        if (kids.length > 1 && filled.length <= 1 && Math.abs((filled[0] ? values[filled[0].id][f] : expected) - expected) < 0.5) {
          if (filled[0]) values[filled[0].id][f] = null;
          (values[id] = values[id] || emptyRow())[f] = expected;
          return;
        }
        const sum = filled.reduce((all, kid) => all + values[kid.id][f], 0);
        if (Math.abs(sum - expected) >= 1) differs.push(S.name(units.find((unit) => unit.id === id)));
      });
    });
    return { values, unknown, differs: [...new Set(differs)] };
  }

  /* ---- Shared shell ------------------------------------------------------- */
  let el = null;
  let returnFocus = null;
  function openShell(container, html) {
    if (el) el.remove(); else returnFocus = document.activeElement;
    el = document.createElement('div');
    el.className = 'geo-data season-form';
    el.innerHTML = html;
    container.appendChild(el);
    return el;
  }
  function closeShell() { el?.remove(); el = null; returnFocus?.focus?.(); }
  function message(text, kind = '') {
    const out = el?.querySelector('[data-message]');
    if (out) { out.textContent = text; out.className = kind ? `is-${kind}` : ''; }
  }
  function explain(error) {
    return /unknown action/i.test(error.message || '')
      ? 'Not saved: the server doesn’t have the Daily report update yet (season.gs).'
      : `Not saved: ${error.message}`;
  }
  function moveWithKeys(event) {
    const cell = event.target.closest('input[data-key]');
    const step = { ArrowUp: -1, ArrowDown: 1, Enter: event.shiftKey ? -1 : 1 }[event.key];
    if (!cell || !step) return;
    const column = [...el.querySelectorAll(`input[data-key="${cell.dataset.key}"]`)];
    const next = column[column.indexOf(cell) + step];
    if (next) { event.preventDefault(); next.focus(); }
  }

  /* ---- Enter day ---------------------------------------------------------- */
  let draft = {}; // { season|date: { unit: { field: value|null } } }
  try { draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}'); } catch { draft = {}; }
  function keepDraft() {
    Object.keys(draft).forEach((key) => { Object.keys(draft[key]).forEach((id) => { if (!Object.keys(draft[key][id]).length) delete draft[key][id]; }); if (!Object.keys(draft[key]).length) delete draft[key]; });
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* the draft just won't survive a reload */ }
  }

  function openDay(container, { date, onSaved }) {
    let day = date || S.today();
    let saving = false;
    let note = null; // stays until the next edit
    const mine = () => (draft[`${S.season}|${day}`] = draft[`${S.season}|${day}`] || {});
    const saved = (id, f) => S.raw(day, id)[f];
    const value = (id, f) => { const own = mine()[id]; const key = S.FIELDS[f]; return own && key in own ? own[key] : saved(id, f); };
    const shown = () => S.departments().filter((dep) => !dep.closed || S.FIELDS.some((_, f) => saved(dep.id, f) != null)).flatMap((dep) => [dep, ...S.children(dep.id).filter((kid) => !kid.closed || S.FIELDS.some((_, f) => saved(kid.id, f) != null))]);
    const fmt = (v) => (v == null ? '' : v.toLocaleString('en-US', { maximumFractionDigits: 2 }));
    const clean = (v) => (Number.isNaN(v) ? null : v);
    const rowOf = (id) => S.FIELDS.map((_, f) => clean(value(id, f)));
    const auto = (dep, f) => S.combine(S.children(dep.id).map((kid) => rowOf(kid.id)))[f];

    function set(id, f, next) {
      const own = (mine()[id] = mine()[id] || {});
      if (next === saved(id, f)) delete own[S.FIELDS[f]]; else own[S.FIELDS[f]] = next;
    }
    const wrong = (v, f) => Number.isNaN(v) || (v != null && (v < 0 || (f >= S.RATE && v > 100)));

    function refresh() {
      const changes = Object.values(mine()).reduce((sum, own) => sum + Object.keys(own).length, 0);
      let bad = 0;
      const sums = { trad: [], mech: [] };
      shown().forEach((unit) => {
        const row = el.querySelector(`[data-row="${unit.id}"]`);
        if (!row) return;
        const now = S.FIELDS.map((_, f) => value(unit.id, f));
        row.querySelectorAll('input').forEach((input, f) => {
          const isBad = wrong(now[f], f);
          if (isBad) bad += 1;
          input.classList.toggle('is-wrong', isBad);
          input.classList.toggle('is-changed', Boolean(mine()[unit.id] && S.FIELDS[f] in mine()[unit.id]) && !isBad);
          if (!unit.parent) { const sum = auto(unit, f); input.placeholder = fmt(sum); if (now[f] == null) now[f] = sum; }
        });
        const pct = S.percent(now[1], now[0]);
        row.querySelector('[data-pct]').innerHTML = now[1] == null || pct == null || !Number.isFinite(pct) ? '—' : `<i class="season-dot is-${S.level(pct)}"></i>${Math.round(pct)}%`;
        if (!unit.parent && unit.inTotal) sums[unit.sector].push(now.map((v, f) => (wrong(v, f) ? null : v)));
      });
      el.querySelector('[data-totals]').innerHTML = [['trad', 'Traditional'], ['mech', 'Mechanical']].map(([key, title]) => { const sum = S.combine(sums[key]); return `<span>${title}: plan <b>${fmt(sum[0]) || '—'}</b>, actual <b>${fmt(sum[1]) || '—'}</b>, trucks <b>${fmt(sum[2]) || '—'}</b>${sum[3] == null ? '' : `, sugar <b>${fmt(sum[3])}%</b>`}${sum[4] == null ? '' : `, tare <b>${fmt(sum[4])}%</b>`}</span>`; }).join('');
      el.querySelector('[data-do="save"]').disabled = saving || !changes || bad > 0;
      el.querySelector('[data-do="discard"]').disabled = saving || !changes;
      if (bad) message(`${bad} ${bad === 1 ? 'cell is' : 'cells are'} not a valid number`, 'error');
      else if (note) message(...note);
      else message(changes ? `${changes} unsaved ${changes === 1 ? 'change' : 'changes'} for ${S.label(day, true)}` : 'Nothing to save');
    }

    function draw() {
      const opening = day === S.OPENING;
      const head = openShell(container, `<div class="geo-data__card" role="dialog" aria-modal="true" aria-labelledby="seasonDayTitle">
        <header class="geo-data__head">
          <div><h2 id="seasonDayTitle">Enter day</h2><p>${opening ? 'What was received before the first day entered here. Use it only if you start in the middle of a season.' : 'Paste your daily Excel table with its names, or type. Plans can be entered for days to come.'}</p></div>
          <div class="geo-data__tools"><button type="button" data-do="close" aria-label="Close"><i class="fa-solid fa-xmark"></i></button></div>
        </header>
        <div class="season-days">
          <button type="button" data-day="-1" aria-label="Day before" ${opening ? 'disabled' : ''}><i class="fa-solid fa-chevron-left"></i></button>
          <input type="date" value="${opening ? '' : day}" aria-label="Day">
          <button type="button" data-day="1" aria-label="Day after" ${opening ? 'disabled' : ''}><i class="fa-solid fa-chevron-right"></i></button>
          ${[[-1, 'Yesterday'], [0, 'Today'], [1, 'Tomorrow'], [2, 'In 2 days']].map(([by, title]) => `<button type="button" data-jump="${S.shift(S.today(), by)}" class="${S.shift(S.today(), by) === day ? 'is-active' : ''}">${title}</button>`).join('')}
          <button type="button" data-jump="${S.OPENING}" class="${opening ? 'is-active' : ''}">Opening balance</button>
        </div>
        <div class="geo-data__scroll"><table>
          <thead><tr><th>Name</th><th>Plan<small>Ton</small></th><th>Actual<small>Ton</small></th><th>Trucks</th><th>Sugar<small>%</small></th><th>Tare<small>%</small></th><th>Of plan</th></tr></thead>
          <tbody>${shown().map((unit) => `<tr data-row="${unit.id}" class="is-depth-${unit.parent ? 2 : 0}"><th scope="row" dir="auto" style="padding-inline-start:${unit.parent ? 30 : 12}px">${esc(S.name(unit))}</th>
            ${S.FIELDS.map((field, f) => `<td><input data-key="${field}" data-f="${f}" inputmode="decimal" autocomplete="off" aria-label="${esc(S.name(unit))} ${field}" value="${value(unit.id, f) ?? ''}"></td>`).join('')}<td class="is-auto" data-pct></td></tr>`).join('')}</tbody>
        </table></div>
        <div class="season-totals" data-totals></div>
        <footer class="geo-data__foot"><span data-message role="status"></span><button type="button" class="btn btn--ghost" data-do="discard">Discard changes</button><button type="button" class="btn btn--primary" data-do="save"><span>Save</span></button></footer></div>`);
      head.addEventListener('input', (event) => {
        const input = event.target.closest('input[data-key]');
        if (!input) return;
        note = null;
        set(input.closest('[data-row]').dataset.row, Number(input.dataset.f), number(input.value));
        keepDraft();
        refresh();
      });
      head.addEventListener('change', (event) => { if (event.target.type === 'date' && event.target.value) go(event.target.value); });
      head.addEventListener('keydown', moveWithKeys);
      head.addEventListener('paste', paste);
      head.addEventListener('click', (event) => {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.dataset.day) go(S.shift(day, Number(button.dataset.day)));
        else if (button.dataset.jump) go(button.dataset.jump);
        else if (button.dataset.do === 'close') closeShell();
        else if (button.dataset.do === 'discard') { delete draft[`${S.season}|${day}`]; keepDraft(); note = null; draw(); }
        else if (button.dataset.do === 'save') save();
      });
      refresh();
    }
    function go(next) { if (saving) return; keepDraft(); day = next; note = null; draw(); }

    function paste(event) {
      const block = event.clipboardData?.getData('text/plain') || '';
      if (!/[\t\n]/.test(block.replace(/\r?\n$/, ''))) return; // one value: normal paste
      event.preventDefault();
      const rows = lines(block);
      const units = shown();
      if (hasNames(rows)) {
        const wide = Math.max(...rows.map((row) => row.length)) >= WIDE;
        // Name, plan, actual, variance, trucks, %, then the same to date.
        const { values, unknown, differs } = readReport(rows, units, columns(rows, wide, day === S.OPENING));
        let cells = 0;
        Object.entries(values).forEach(([id, list]) => list.forEach((v, f) => { if (v != null) { set(id, f, v); cells += 1; } }));
        const parts = [`${cells} figures read from ${Object.keys(values).length} rows`];
        if (unknown.length) parts.push(`not recognised: ${unknown.slice(0, 4).join(', ')}${unknown.length > 4 ? '…' : ''}`);
        if (differs.length) parts.push(`the sheet’s own total differs for: ${differs.join(', ')}`);
        if (wide && day !== S.OPENING) {
          const gap = checkToDate(rows, units);
          if (gap) parts.push(gap);
        }
        note = [`${parts.join('; ')}. Check, then save.`, unknown.length || differs.length || parts.length > 1 ? 'warn' : 'ok'];
      } else {
        const start = event.target.closest('input[data-key]');
        if (!start) return;
        const first = units.findIndex((unit) => unit.id === start.closest('[data-row]').dataset.row);
        rows.forEach((row, down) => row.forEach((cell, across) => { const unit = units[first + down]; const f = Number(start.dataset.f) + across; if (unit && f < S.FIELDS.length) set(unit.id, f, number(cell)); }));
        note = null;
      }
      keepDraft();
      const kept = note;
      draw();
      note = kept;
      refresh();
    }

    // The report also carries the tons to date: a day that was never entered shows up here.
    function checkToDate(rows, units) {
      const { values } = readReport(rows, units, [6, 7, 9]);
      const figures = S.toDate(day);
      const before = S.dayFigures(day);
      let sheet = 0; let ours = 0;
      S.departments().filter((dep) => dep.inTotal).forEach((dep) => {
        const kids = S.children(dep.id).filter((kid) => values[kid.id]);
        sheet += values[dep.id]?.[1] ?? kids.reduce((sum, kid) => sum + (values[kid.id][1] || 0), 0);
        const now = value(dep.id, 1) ?? auto(dep, 1) ?? 0;
        ours += (figures[dep.id][1] || 0) - (before[dep.id][1] || 0) + now;
      });
      return sheet && Math.abs(sheet - ours) >= 1 ? `to date the sheet has ${fmt(Math.round(sheet))} t and the system ${fmt(Math.round(ours))} t, so some day is missing or different` : '';
    }

    async function save() {
      const entries = Object.entries(mine()).filter(([, own]) => Object.keys(own).length).map(([unit, own]) => ({ date: day, unit, ...own }));
      if (saving || !entries.length) return;
      saving = true;
      refresh();
      message('Saving…');
      el.inert = true; // nothing can be typed, and lost, while it saves
      try {
        await S.saveDaily(entries);
        delete draft[`${S.season}|${day}`];
        keepDraft();
        saving = false;
        note = [`Saved ${S.label(day, true)}`, 'ok'];
        if (el) { const kept = note; draw(); note = kept; refresh(); }
        onSaved(day);
      } catch (error) {
        saving = false;
        note = [`${explain(error)} Your figures are kept on this device.`, 'error'];
        if (el) { el.inert = false; refresh(); } else MKNexus.Toast.error(note[0]);
      }
    }
    draw();
  }

  /* ---- Departments -------------------------------------------------------- */
  // Names only, from the 2026 daily report: a starting list, edited freely.
  const at = (lat, lng) => ({ lat, lng });
  const STARTER = [
    ['trad', 'جنوب المنيا', 'South Minia', 'CS', ['قبلي ملوي', 'بحري ملوي', 'ديرمواس', 'أبوقرقاص 2', 'وسط ملوي', 'أبوقرقاص 1'], { shape: 'SEASON-SOUTH-MINIA' }],
    ['trad', 'شمال المنيا', 'North Minia', 'CS', ['بني مزار', 'سمالوط', 'مغاغة', 'العدوة', 'مطاي', 'بندر المنيا', 'الريف المصري'], { shape: 'SEASON-NORTH-MINIA' }],
    ['trad', 'بني سويف', 'Beni Suef', 'CS', ['الفشن', 'ناصر', 'الواسطى', 'ببا', 'إهناسيا', 'بندر بني سويف', 'سمسطا'], { shape: 'SEASON-BENI-SUEF' }],
    ['trad', 'الفيوم', 'Fayoum', 'CS', ['بندر الفيوم', 'سنورس', 'طامية', 'إطسا'], { shape: 'SEASON-FAYOUM' }],
    ['trad', 'أسيوط', 'CAC', '', [], { shape: 'SEASON-ASSIUT' }],
    ['mech', '', 'Ingrowers', '', ['نور هارفست', 'فلاور لاين', 'الشركة الفرنسية', 'شركة ثقة'], { shape: 'SEASON-INGROWERS', ...at(27.963562, 30.127066) }],
    ['mech', 'شرق العوينات', 'Sharq El-Owainat', 'المنطقة الجنوبية', [], at(22.58, 28.72)],
    ['mech', 'الفرافرة', 'Farafra', 'المنطقة الجنوبية', [], at(27.06, 27.97)],
    ['mech', 'الداخلة', 'Dakhla', 'المنطقة الجنوبية', ['شركة مزارع'], at(25.5, 28.98)],
    ['mech', 'توشكى', 'Toshka', 'المنطقة الجنوبية', [], at(22.95, 31.2)],
    ['mech', 'مزرعة الشركة', 'CS Farm', '', [], { inTotal: false, shape: 'SEASON-CS-FARM', ...at(27.8482379, 30.2134531) }],
  ];
  const blankUnit = (extra) => ({ id: S.newId(), parent: null, sector: 'trad', ar: '', en: '', group: '', plan: null, shape: null, lat: null, lng: null, inTotal: true, closed: false, ...extra });
  function starter() {
    return STARTER.flatMap(([sector, ar, en, group, areas, place]) => {
      const dep = blankUnit({ sector, ar, en, group, ...place });
      return [dep, ...areas.map((area) => blankUnit({ parent: dep.id, sector, ar: area }))];
    });
  }
  function copyForNewSeason() {
    const ids = {};
    S.units.forEach((unit) => { ids[unit.id] = S.newId(); });
    const closed = new Set(S.units.filter((unit) => unit.closed).map((unit) => unit.id));
    return S.units.filter((unit) => !closed.has(unit.id) && !closed.has(unit.parent)).map((unit) => ({ ...unit, id: ids[unit.id], parent: unit.parent ? ids[unit.parent] : null, plan: null }));
  }

  /* pickPoint(callback) lets the report map hand back a clicked place. */
  function openUnits(container, { season, units, isNew, pickPoint, onSaved }) {
    let list = units.map((unit) => ({ ...unit }));
    let saving = false;
    let dirty = Boolean(isNew);
    const kids = (id) => list.filter((unit) => unit.parent === id);
    const ordered = () => list.filter((unit) => !unit.parent).flatMap((dep) => [dep, ...kids(dep.id)]);
    const places = MKNexus.Boundaries.getAll().filter((item) => item.geometry && item.type !== 'agricultural-zone').sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
    const kinds = { 'governorate-group': 'Governorate', administration: 'Administration', district: 'District' };

    function place(unit) {
      if (MKNexus.SeasonShapes.isMiddle(unit)) return '<span class="season-muted">Middle Minia area</span>';
      const chosen = unit.shape ? `s:${unit.shape}` : unit.lat != null ? 'point' : '';
      return `<select data-field="place" aria-label="Place on the map"><option value="">Not on the map</option>${unit.lat != null ? `<option value="point" ${chosen === 'point' ? 'selected' : ''}>Point ${unit.lat.toFixed(2)}, ${unit.lng.toFixed(2)}</option>` : ''}<option value="pick">Click a point on the map…</option>${unit.shape && !MKNexus.SeasonShapes.has(unit.shape) && !places.some((item) => item.id === unit.shape) ? `<option value="s:${esc(unit.shape)}" selected>${esc(unit.shape)}</option>` : ''}<optgroup label="Daily report areas">${MKNexus.SeasonShapes.list().map((item) => `<option value="s:${item.id}" ${chosen === `s:${item.id}` ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</optgroup>${Object.entries(kinds).map(([type, title]) => `<optgroup label="${title}">${places.filter((item) => item.type === type).map((item) => `<option value="s:${esc(item.id)}" ${chosen === `s:${item.id}` ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</optgroup>`).join('')}</select>`;
    }
    const childWord = (sector) => (sector === 'mech' ? 'farmer' : 'area');

    function draw(focusId) {
      const scroll = el?.querySelector('.geo-data__scroll')?.scrollTop || 0;
      const shell = openShell(container, `<div class="geo-data__card season-units" role="dialog" aria-modal="true" aria-labelledby="seasonUnitsTitle">
        <header class="geo-data__head">
          <div><h2 id="seasonUnitsTitle">Departments — season ${esc(season)}</h2><p>Changes here never touch the season-results map. To add many farmers, paste their names from Excel into a name cell.</p></div>
          <div class="geo-data__tools"><button type="button" data-do="dep"><i class="fa-solid fa-plus"></i>Add department</button><button type="button" data-do="close" aria-label="Close"><i class="fa-solid fa-xmark"></i></button></div>
        </header>
        <div class="geo-data__scroll"><table>
          <thead><tr><th>Name (Arabic)</th><th>Name (English)</th><th>Type</th><th>Subtotal group</th><th>Pre-season plan<small>Ton</small></th><th>Place on the map</th><th>In total</th><th></th></tr></thead>
          <tbody>${ordered().map((unit) => `<tr data-row="${unit.id}" class="is-depth-${unit.parent ? 2 : 0} ${unit.closed ? 'is-closed' : ''}">
            <th scope="row" style="padding-inline-start:${unit.parent ? 30 : 8}px"><input data-field="ar" dir="rtl" value="${esc(unit.ar)}" aria-label="Arabic name"></th>
            <td><input data-field="en" value="${esc(unit.en)}" aria-label="English name"></td>
            <td>${unit.parent ? `<span class="season-muted">${childWord(unit.sector)}</span>` : `<select data-field="sector" aria-label="Type"><option value="trad" ${unit.sector === 'trad' ? 'selected' : ''}>Traditional</option><option value="mech" ${unit.sector === 'mech' ? 'selected' : ''}>Mechanical</option></select>`}</td>
            <td>${unit.parent ? '' : `<input data-field="group" dir="auto" value="${esc(unit.group)}" aria-label="Subtotal group">`}</td>
            <td><input data-field="plan" data-key="plan" inputmode="decimal" value="${Number.isNaN(unit.plan) ? '' : unit.plan ?? ''}" aria-label="Pre-season plan"></td>
            <td>${place(unit)}</td>
            <td class="season-check">${unit.parent ? '' : `<input type="checkbox" data-field="inTotal" ${unit.inTotal ? 'checked' : ''} aria-label="Count in the grand total">`}</td>
            <td class="season-acts">${unit.parent ? '' : `<button type="button" data-act="child" title="Add ${childWord(unit.sector)}"><i class="fa-solid fa-plus"></i> ${childWord(unit.sector)}</button>`}
              <button type="button" data-act="up" title="Move up" aria-label="Move up"><i class="fa-solid fa-arrow-up"></i></button>
              ${S.hasData(unit.id) || kids(unit.id).some((kid) => S.hasData(kid.id)) ? `<button type="button" data-act="toggle" title="${unit.closed ? 'Open again' : 'Stop using it; its tons stay in the totals'}">${unit.closed ? 'Reopen' : 'Close'}</button>` : '<button type="button" data-act="remove" title="Delete" aria-label="Delete"><i class="fa-solid fa-trash"></i></button>'}</td></tr>`).join('')}</tbody>
        </table></div>
        <footer class="geo-data__foot"><span data-message role="status">${dirty ? 'Unsaved changes' : 'A department with figures can be closed, not deleted.'}</span><button type="button" class="btn btn--primary" data-do="save" ${dirty ? '' : 'disabled'}><span>Save</span></button></footer></div>`);
      shell.querySelector('.geo-data__scroll').scrollTop = scroll;
      shell.addEventListener('input', (event) => { if (event.target.matches('input[data-field]')) change(event.target); });
      shell.addEventListener('change', (event) => { if (event.target.matches('select[data-field]')) change(event.target); });
      shell.addEventListener('keydown', moveWithKeys);
      shell.addEventListener('paste', paste);
      shell.addEventListener('click', click);
      if (focusId) { const input = shell.querySelector(`[data-row="${focusId}"] [data-field="ar"]`); input?.scrollIntoView({ block: 'center' }); input?.focus(); }
    }
    function touched() { dirty = true; el.querySelector('[data-do="save"]').disabled = false; message('Unsaved changes'); }

    function change(input) {
      const unit = list.find((item) => item.id === input.closest('[data-row]').dataset.row);
      const { field } = input.dataset;
      if (field === 'plan') { unit.plan = number(input.value); input.classList.toggle('is-wrong', Number.isNaN(unit.plan) || unit.plan < 0); }
      else if (field === 'inTotal') unit.inTotal = input.checked;
      else if (field === 'sector') { unit.sector = input.value; kids(unit.id).forEach((kid) => { kid.sector = input.value; }); draw(); }
      else if (field === 'place') {
        if (input.value === 'pick') { pick(unit); return; }
        if (input.value.startsWith('s:')) Object.assign(unit, { shape: input.value.slice(2), lat: null, lng: null });
        else if (!input.value) Object.assign(unit, { shape: null, lat: null, lng: null });
        else unit.shape = null;
      } else unit[field] = input.value;
      touched();
    }
    function pick(unit) {
      el.hidden = true;
      pickPoint(S.name(unit) || 'this row', (point) => {
        if (point) { Object.assign(unit, { shape: null, lat: Math.round(point.lat * 1e5) / 1e5, lng: Math.round(point.lng * 1e5) / 1e5 }); dirty = true; }
        draw(unit.id);
      });
    }

    function click(event) {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.dataset.do === 'close') { if (!dirty || window.confirm('Close without saving the changes to the departments?')) closeShell(); return; }
      if (button.dataset.do === 'save') { save(); return; }
      if (button.dataset.do === 'dep') { const dep = blankUnit(); list.push(dep); dirty = true; draw(dep.id); return; }
      const unit = list.find((item) => item.id === button.closest('[data-row]')?.dataset.row);
      const { act } = button.dataset;
      if (!unit || !act) return;
      if (act === 'child') { const kid = blankUnit({ parent: unit.id, sector: unit.sector }); list.push(kid); dirty = true; draw(kid.id); return; }
      if (act === 'remove') {
        const inside = kids(unit.id).length;
        if (inside && !window.confirm(`Delete ${S.name(unit)} and the ${inside} rows inside it?`)) return;
        list = list.filter((item) => item.id !== unit.id && item.parent !== unit.id);
      }
      if (act === 'toggle') unit.closed = !unit.closed;
      if (act === 'up') {
        const peers = list.filter((item) => item.parent === unit.parent);
        const before = peers[peers.indexOf(unit) - 1];
        if (!before) return;
        list.splice(list.indexOf(unit), 1);
        list.splice(list.indexOf(before), 0, unit);
      }
      dirty = true;
      draw();
    }

    // Several lines: names (and maybe a plan) from Excel. Known names get the
    // plan; in a name cell, unknown ones become new rows of the same kind.
    function paste(event) {
      const block = event.clipboardData?.getData('text/plain') || '';
      if (!/\n/.test(block.replace(/\r?\n$/, ''))) return;
      const input = event.target.closest('input[data-field]');
      event.preventDefault();
      const rows = lines(block);
      if (input?.dataset.field === 'plan' && !hasNames(rows)) {
        const all = ordered();
        const first = all.findIndex((unit) => unit.id === input.closest('[data-row]').dataset.row);
        rows.forEach((row, i) => { const v = number(row[0]); if (all[first + i] && !Number.isNaN(v)) all[first + i].plan = v; });
      } else {
        const wide = Math.max(...rows.map((row) => row.length)) >= WIDE;
        const find = matcher(list);
        const target = input?.dataset.field === 'ar' || input?.dataset.field === 'en' ? list.find((unit) => unit.id === input.closest('[data-row]').dataset.row) : null;
        rows.forEach((row) => {
          const label = String(row[0] || '').trim();
          if (!label || /total/i.test(label)) return;
          const plan = wide ? number(row[11]) : number(row[1]);
          const known = find(label);
          if (known) { if (plan != null && !Number.isNaN(plan)) known.plan = plan; return; }
          if (!target || wide) return;
          const clean = Number.isNaN(plan) ? null : plan;
          if (!target.ar && !target.en) { target[input.dataset.field] = label; target.plan = clean; return; }
          list.push(blankUnit({ parent: target.parent, sector: target.sector, [input.dataset.field]: label, plan: clean }));
        });
      }
      dirty = true;
      draw();
    }

    async function save() {
      if (saving) return;
      const rows = ordered();
      const nameless = rows.find((unit) => !unit.ar.trim() && !unit.en.trim());
      if (nameless) { message('One row has no name. Name it or delete it.', 'error'); el.querySelector(`[data-row="${nameless.id}"] [data-field="ar"]`).focus(); return; }
      if (rows.some((unit) => Number.isNaN(unit.plan) || unit.plan < 0)) { message('One pre-season plan is not a valid number.', 'error'); return; }
      saving = true;
      message('Saving…');
      el.inert = true;
      try {
        await S.saveUnits(season, rows);
        dirty = false;
        closeShell();
        MKNexus.Toast.success('Departments saved');
        onSaved();
      } catch (error) { if (el) el.inert = false; message(`${explain(error)} Keep this window open and try again.`, 'error'); } finally { saving = false; }
    }
    draw();
  }

  return { openDay, openUnits, starter, copyForNewSeason, isOpen: () => Boolean(el), close: closeShell, readReport, number };
})();
