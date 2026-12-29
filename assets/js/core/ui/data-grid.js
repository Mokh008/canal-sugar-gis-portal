window.MKNexus = window.MKNexus || {};

/* MK NEXUS — Data grid: a thin wrapper over AG Grid Community so every
   module's table behaves the same (right-to-left, Arabic labels, sorting,
   column filters, resizing, paging) and none repeats the setup. Colours
   come from .mk-ui (assets/css/ui-theme.css), so light/dark needs no code.

   create() returns null when the AG Grid script didn't load; callers then
   show their cards layout on every screen size (.mk-no-grid) instead of
   an empty page. */
MKNexus.DataGrid = (function () {
  const LOCALE = {
    page: 'صفحة', of: 'من', to: 'إلى', more: 'المزيد',
    firstPage: 'الصفحة الأولى', previousPage: 'الصفحة السابقة', nextPage: 'الصفحة التالية', lastPage: 'الصفحة الأخيرة',
    pageSizeSelectorLabel: 'عدد الصفوف:', ariaPageSizeSelectorLabel: 'عدد الصفوف',
    noRowsToShow: 'لا توجد بيانات مطابقة', loadingOoo: 'جاري التحميل...',
    filterOoo: 'اكتب للتصفية...', searchOoo: 'بحث...', blank: 'فارغ', notBlank: 'غير فارغ', empty: 'اختر',
    equals: 'يساوي', notEqual: 'لا يساوي', contains: 'يحتوي على', notContains: 'لا يحتوي على',
    startsWith: 'يبدأ بـ', endsWith: 'ينتهي بـ',
    lessThan: 'أقل من', lessThanOrEqual: 'أقل من أو يساوي',
    greaterThan: 'أكبر من', greaterThanOrEqual: 'أكبر من أو يساوي',
    inRange: 'بين', inRangeStart: 'من', inRangeEnd: 'إلى',
    andCondition: 'و', orCondition: 'أو',
    applyFilter: 'تطبيق', resetFilter: 'إعادة ضبط', clearFilter: 'مسح', cancelFilter: 'إلغاء',
    ariaFilterColumn: 'تصفية العمود', ariaMenuColumn: 'قائمة العمود',
  };

  const dash = (value) => (value == null || value === '' ? '—' : String(value));

  // Compares "12", 12 and "" the same way; anything not a number goes last.
  function compareNumbers(a, b) {
    const parse = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? Infinity : Number(v));
    const na = parse(a);
    const nb = parse(b);
    return na === nb ? 0 : na - nb;
  }

  // "#" follows what's on screen: it is the row's position after sorting
  // and filtering, the same number the Excel export writes.
  const INDEX_COLUMN = {
    colId: 'index', headerName: '#', width: 64, minWidth: 64, maxWidth: 64, flex: 0,
    sortable: false, filter: false, resizable: false, cellClass: 'mk-cell-muted',
    valueGetter: (p) => p.node.rowIndex + 1,
  };

  function create(el, { columns, pageSize = 20, rowHeight = 46, popupParent, onRender, rowClass } = {}) {
    if (typeof agGrid === 'undefined' || !el) return null;
    el.classList.add('ag-theme-quartz', 'mk-grid');

    const renumber = (e) => {
      if (e.api.getColumn('index')) e.api.refreshCells({ columns: ['index'], force: true });
    };
    const api = agGrid.createGrid(el, {
      columnDefs: columns,
      rowData: [],
      defaultColDef: {
        sortable: true,
        filter: 'agTextColumnFilter',
        resizable: true,
        flex: 1,
        minWidth: 110,
        cellDataType: false, // backend values mix numbers and strings
        valueFormatter: (p) => dash(p.value),
      },
      enableRtl: true,
      localeText: LOCALE,
      domLayout: 'autoHeight',
      rowHeight,
      headerHeight: 44,
      popupParent,
      pagination: pageSize > 0,
      paginationPageSize: pageSize || undefined,
      paginationPageSizeSelector: pageSize > 0 ? [20, 50, 100, 500] : undefined,
      enableCellTextSelection: true, // values stay copyable, as in the old plain tables
      suppressColumnVirtualisation: true,
      suppressDragLeaveHidesColumns: true, // no UI to bring a dragged-out column back
      suppressCellFocus: true,
      onSortChanged: renumber,
      onFilterChanged: renumber,
      onModelUpdated: onRender,
      getRowClass: rowClass ? (p) => rowClass(p.data) : undefined,
    });

    return {
      setRows(rows) { api.setGridOption('rowData', rows); },
      setColumns(cols) {
        // A filter left on a column the next tab doesn't show would hide
        // rows with nothing on screen to explain why.
        api.setFilterModel(null);
        api.setGridOption('columnDefs', cols);
      },
      // Every row that passes the column filters, in the order shown (all pages).
      visibleRows() {
        const rows = [];
        api.forEachNodeAfterFilterAndSort((node) => rows.push(node.data));
        return rows;
      },
      destroy() { api.destroy(); },
    };
  }

  return { create, compareNumbers, INDEX_COLUMN };
})();
