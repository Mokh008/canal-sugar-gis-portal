window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Styled Excel export (Rent / Expenses reports).

   Builds a real .xlsx with ExcelJS: right-to-left sheet, title + date
   line, coloured frozen header with filters, zebra rows, number formats,
   coloured status text, and a SUM totals row (live formulas, so the
   totals stay right if someone edits the sheet).

   ExcelJS (~1 MB) is loaded the first time someone exports, not on page
   load, since most visits never export.

   MKNexus.ExcelExport.download({
     fileName: 'report.xlsx',
     sheetName: 'الإيجارات',
     title: 'تقرير الإيجارات',
     subtitle: 'شهر 2026-11',            // optional
     columns: [
       { header: '#', key: 'n', width: 6, type: 'int' },
       { header: 'المبلغ', key: 'amount', width: 14, type: 'money', total: true },
       { header: 'الحالة', key: 'status', width: 12, color: (v, row) => 'FF1F8A64' },
     ],
     rows: [{ n: 1, amount: 500, status: 'دفع' }],
     totalLabel: 'الإجمالي',             // optional, defaults to this
   }) -> Promise
*/
MKNexus.ExcelExport = (function () {
  const EXCELJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js';

  const COLORS = {
    headerFill: 'FF237A5C',
    headerText: 'FFFFFFFF',
    title: 'FF13231E',
    muted: 'FF6B7C76',
    zebra: 'FFF6F8F7',
    border: 'FFE1E7E4',
    totalFill: 'FFE8F1ED',
  };
  const FONT = 'Arial';

  let loading = null;

  function loadExcelJS() {
    if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = EXCELJS_URL;
      s.async = true;
      s.onload = () => (window.ExcelJS ? resolve(window.ExcelJS) : reject(new Error('ExcelJS missing')));
      s.onerror = () => { loading = null; s.remove(); reject(new Error('ExcelJS failed to load')); };
      document.head.appendChild(s);
    });
    return loading;
  }

  const NUM_FMT = { money: '#,##0', int: '0' };

  function thinBorder() {
    const side = { style: 'thin', color: { argb: COLORS.border } };
    return { top: side, bottom: side, left: side, right: side };
  }

  function build(ExcelJS, opts) {
    const cols = opts.columns;
    const n = cols.length;
    const wb = new ExcelJS.Workbook();
    wb.creator = 'MK NEXUS';
    wb.created = new Date();

    const ws = wb.addWorksheet(opts.sheetName || 'Sheet1', {
      views: [{ rightToLeft: true, state: 'frozen', ySplit: 4 }],
      pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    });
    ws.columns = cols.map((c) => ({ key: c.key, width: c.width || 14 }));

    // Row 1: title, row 2: subtitle / export date, row 3: spacer.
    ws.mergeCells(1, 1, 1, n);
    const titleCell = ws.getCell(1, 1);
    titleCell.value = opts.title || '';
    titleCell.font = { name: FONT, size: 15, bold: true, color: { argb: COLORS.title } };
    titleCell.alignment = { horizontal: 'right', vertical: 'middle' };
    ws.getRow(1).height = 26;

    ws.mergeCells(2, 1, 2, n);
    const stamp = new Date().toLocaleDateString('en-GB');
    const subCell = ws.getCell(2, 1);
    subCell.value = [opts.subtitle, `تاريخ التصدير ${stamp}`, `${opts.rows.length} سجل`].filter(Boolean).join('  ·  ');
    subCell.font = { name: FONT, size: 10, color: { argb: COLORS.muted } };
    subCell.alignment = { horizontal: 'right' };
    ws.getRow(3).height = 6;

    // Row 4: header.
    const headerRow = ws.getRow(4);
    cols.forEach((c, i) => {
      const cell = headerRow.getCell(i + 1);
      cell.value = c.header;
      cell.font = { name: FONT, size: 11, bold: true, color: { argb: COLORS.headerText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.headerFill } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = thinBorder();
    });
    headerRow.height = 24;

    // Data rows.
    const first = 5;
    opts.rows.forEach((data, idx) => {
      const row = ws.addRow(data);
      row.height = 20;
      cols.forEach((c, i) => {
        const cell = row.getCell(i + 1);
        const color = c.color ? c.color(data[c.key], data) : null;
        cell.font = { name: FONT, size: 11, color: color ? { argb: color } : undefined, bold: Boolean(color) };
        cell.border = thinBorder();
        cell.alignment = {
          vertical: 'middle',
          horizontal: c.type === 'money' || c.type === 'int' ? 'center' : 'right',
        };
        if (NUM_FMT[c.type]) cell.numFmt = NUM_FMT[c.type];
        if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.zebra } };
      });
    });
    const last = first + opts.rows.length - 1;

    // Totals row.
    if (cols.some((c) => c.total) && opts.rows.length) {
      const totalRow = ws.addRow({});
      totalRow.height = 22;
      const labelIdx = Math.max(0, cols.findIndex((c) => !c.total && c.type !== 'int' && c.key !== '#'));
      cols.forEach((c, i) => {
        const cell = totalRow.getCell(i + 1);
        if (c.total) {
          const letter = ws.getColumn(i + 1).letter;
          const sum = opts.rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0);
          cell.value = { formula: `SUM(${letter}${first}:${letter}${last})`, result: sum };
          cell.numFmt = NUM_FMT[c.type] || NUM_FMT.money;
        } else if (i === labelIdx) {
          cell.value = opts.totalLabel || 'الإجمالي';
        }
        cell.font = { name: FONT, size: 11, bold: true, color: { argb: COLORS.title } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.totalFill } };
        cell.alignment = { vertical: 'middle', horizontal: c.total ? 'center' : 'right' };
        const side = { style: 'medium', color: { argb: COLORS.headerFill } };
        cell.border = { ...thinBorder(), top: side };
      });
    }

    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: Math.max(4, last), column: n } };
    return wb;
  }

  function save(buffer, fileName) {
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function download(opts) {
    const ExcelJS = await loadExcelJS();
    const wb = build(ExcelJS, opts);
    const buffer = await wb.xlsx.writeBuffer();
    save(buffer, opts.fileName || 'export.xlsx');
  }

  return { download, load: loadExcelJS };
})();
