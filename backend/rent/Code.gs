/***************************************
 * CONFIG
 ***************************************/
const MASTER_SHEET    = "Master_Rent_Contracts";
const PAYMENTS_SHEET  = "Rent_Payments";
const FORM_SHEET      = "Form";
const FORM_DATA_SHEET = "Form_Data";

// ثوابت الصفحات
const PAGE1_END_ROW   = 40;
const PAGE2_START_ROW = 45;
const PAGE2_END_ROW   = 80;

// BUG FIX: assets/js/modules/rent.js's admin Report tab has always called
// `action=getRentReport` against a *second*, separate deployment
// (rent-config.js's `reportUrl`) that never implemented it — every call
// returned `{"error":"Invalid action"}`, which is exactly the frontend's
// non-array-response path ("التقرير الإداري فاضي + الشهور مش ظاهرة"; the
// month <select> is built from the report rows themselves, so zero rows
// also left it empty). Rather than keep juggling two Apps Script
// deployments for one workbook, getRentReport is added directly below —
// this single project (paymentUrl) can now serve both, and rent-config.js's
// reportUrl can point at the same URL as paymentUrl once this is
// redeployed. Must match assets/js/api/rent-config.js's reportAdminKey
// exactly.
const RENT_REPORT_ADMIN_KEY = "mk_admin_2025";

/***************************************
 * WEB APP ENTRY
 *
 * SECURITY (server-side action still required — see backend/rent/README.md):
 * every action below trusts `engineerId` verbatim from the request with
 * no ownership check at all — not just for reads (getAssets) but for
 * confirmPayment, which appends a real "this rent is paid" row to
 * Rent_Payments with zero verification the caller is who they claim,
 * and printReceipts, which generates a PDF containing the owner's
 * national ID and shares it "anyone with the link." All three are
 * documented as open in the README pending a decision on adding real
 * authentication (this file doesn't have a login/session concept at
 * all today, unlike the Attendance backend). The fixes below are the
 * ones that don't require that decision first.
 ***************************************/
function doGet(e) {
  const action = e.parameter.action || "";
  if (action === "getAssets") {
    const engineerId = validateEngineerId_(e.parameter.engineerId);
    if (!engineerId) return jsonOutput({ error: "Invalid engineerId" });
    return jsonOutput({
      assets: getEngineerAssets(engineerId),
      paidMonths: getPaidMonths(engineerId) // ✅ جديد
    });
  }
  if (action === "getRentReport") {
    if (String(e.parameter.adminKey || "") !== RENT_REPORT_ADMIN_KEY) {
      return jsonOutput({ error: "Unauthorized" });
    }
    return jsonOutput(getRentReport());
  }
  return jsonOutput({ error: "Invalid action" });
}

function doPost(e) {
  const data = JSON.parse(e.postData.contents || "{}");

  if (data.action === "confirmPayment") {
    if (!validateEngineerId_(data.engineerId) || !String(data.assetName || "").trim()) {
      return jsonOutput({ error: "Invalid request" });
    }
    return jsonOutput(confirmPayment(data));
  }

  if (data.action === "printReceipts") {
    if (!validateEngineerId_(data.engineerId)) {
      return jsonOutput({ error: "Invalid request" });
    }
    return jsonOutput(printReceipts(data));
  }

  return jsonOutput({ error: "Invalid action" });
}

/***************************************
 * Basic input hygiene — non-empty, trimmed, and bounded length so a
 * missing/garbage engineerId fails fast with a clear error instead of
 * silently matching nothing (or, worse, matching something unexpected
 * via loose string coercion elsewhere). Not an ownership check — see
 * the doGet/doPost header comment above.
 ***************************************/
function validateEngineerId_(value) {
  const id = String(value || "").trim();
  if (!id || id.length > 32) return null;
  return id;
}

/***************************************
 * GET ENGINEER ASSETS
 ***************************************/
function getEngineerAssets(engineerId) {

  const sheet = SpreadsheetApp.getActive().getSheetByName(MASTER_SHEET);
  const data = sheet.getDataRange().getValues();
  const headers = data[0];

  const idx = {};
  headers.forEach((h, i) => idx[h] = i);

  let results = [];

  for (let i = 1; i < data.length; i++) {
    const r = data[i];

    if (
      String(r[idx.Engineer_ID]).trim() === String(engineerId).trim() &&
      String(r[idx.Status]).trim() === "Active"
    ) {

      const startDate = parseAnyDate(r[idx.Contract_Start]);
      const endDate   = parseAnyDate(r[idx.Contract_End]);

      results.push({
        assetName: r[idx.Asset_Name],
        location: r[idx.Location],
        assetType: r[idx.Asset_Type],
        monthlyRent: r[idx.Monthly_Rent],
        contractStart: startDate
          ? Utilities.formatDate(startDate, "GMT+2", "yyyy-MM-dd")
          : "",
        contractEnd: endDate
          ? Utilities.formatDate(endDate, "GMT+2", "yyyy-MM-dd")
          : "",
        remainingDays: r[idx.Remaining_Days],
        ownerName: r[idx.Owner_Name],
        ownerNationalId: r[idx.Owner_National_ID],
        amountArabic: r[19]
      });
    }
  }

  return results;
}

/***************************************
 * ✅ NEW: GET PAID MONTHS
 ***************************************/
function getPaidMonths(engineerId){
  const sh = SpreadsheetApp.getActive().getSheetByName(PAYMENTS_SHEET);
  const data = sh.getDataRange().getValues();

  let result = {};

  for(let i=1;i<data.length;i++){
    if(String(data[i][1]).trim() === String(engineerId).trim()){
      const asset = data[i][5];
      const month = normalizeMonth(data[i][6]);

      if(!result[asset]){
        result[asset] = [];
      }
      result[asset].push(month);
    }
  }

  return result;
}

/***************************************
 * ADMIN REPORT
 *
 * Paid rows come from Rent_Payments, one per recorded payment, with the
 * amount and owner saved at payment time. Cancelling a contract, changing
 * its rent or deleting its row therefore never alters a paid month, and
 * paid months stay in the report however old they get.
 *
 * Unpaid rows come from the *active* contracts at their current rent, for
 * every month of a rolling window (6 back / 12 ahead of today, the same
 * window as modules/rent.js's MONTHS_LIST) that has no payment, starting
 * from the contract's start or the office's first paid month, whichever is
 * earlier. The start date alone won't do: renewals overwrite it in the same
 * row, which would hide genuine arrears from before the renewal.
 *
 * An office handed to another engineer keeps its history: a payment whose
 * engineer no longer holds the office is matched, by office name, to the
 * one active contract that has it now. So it isn't reported as cancelled,
 * and the new engineer isn't shown as owing months the old one paid.
 * (Two engineers holding the same name at once = two offices, no match.)
 *
 * Paid rows also carry what happened to the contract since:
 *   currentEngineerId / currentEngineerName  who holds the office now
 *   transferred    true when that isn't the engineer who paid
 *   contractState  "active" | "expired" | "cancelled"
 *   currentRent    the active contract's rent now ("" when not active)
 *   rentChanged    true when that differs from the amount paid
 *   amountMissing  true when the sheet has no readable amount; the row is
 *                  flagged rather than filled in with today's rent
 ***************************************/
function getRentReport() {
  const ss = SpreadsheetApp.getActive();
  const master = ss.getSheetByName(MASTER_SHEET);
  const payments = ss.getSheetByName(PAYMENTS_SHEET);
  if (!master || !payments) return [];

  const mData = master.getDataRange().getValues();
  const idx = {};
  mData[0].forEach((h, i) => { idx[h] = i; });

  const activeContracts = [];
  const contractByKey = {};  // active one first, otherwise the last listed
  const holdersByAsset = {}; // asset name -> { engineerId: active contract }
  const nameByEngineer = {};
  for (let i = 1; i < mData.length; i++) {
    const r = mData[i];
    const c = {
      engineerId: String(r[idx.Engineer_ID]).trim(),
      engineerName: idx.Engineer_Name != null ? rentName_(r[idx.Engineer_Name]) : "",
      assetName: r[idx.Asset_Name],
      location: r[idx.Location],
      assetType: r[idx.Asset_Type],
      monthlyRent: r[idx.Monthly_Rent],
      ownerName: r[idx.Owner_Name],
      startMonth: rentStartMonth_(r[idx.Contract_Start]),
      state: rentContractState_(r[idx.Status], r[idx.Contract_End]),
    };
    // Blank template rows can carry an ID and "Active" but no office.
    if (!c.engineerId || !String(c.assetName).trim()) continue;
    const key = rentKey_(c.engineerId, c.assetName);
    const known = contractByKey[key];
    if (!known || known.state !== "active") contractByKey[key] = c;
    if (c.engineerName) nameByEngineer[c.engineerId] = c.engineerName;
    if (c.state === "active") {
      activeContracts.push(c);
      const asset = String(c.assetName).trim();
      (holdersByAsset[asset] = holdersByAsset[asset] || {})[c.engineerId] = c;
    }
  }

  const out = [];
  const paidKeys = {};
  const firstPaidMonth = {};
  const pData = payments.getDataRange().getValues();
  const payNameCol = pData[0].indexOf("Engineer_Name");
  for (let i = 1; i < pData.length; i++) {
    const row = pData[i];
    const engineerId = String(row[1]).trim();
    const assetName = String(row[5]).trim();
    const month = normalizeMonth(row[6]);
    if (!engineerId || !assetName || !month) continue;

    const own = contractByKey[rentKey_(engineerId, assetName)];
    const holders = holdersByAsset[assetName] || {};
    const holderIds = Object.keys(holders);
    const transferred = !(own && own.state === "active") && holderIds.length === 1;
    const c = transferred ? holders[holderIds[0]] : own;

    const key = rentKey_(c ? c.engineerId : engineerId, assetName);
    paidKeys[key + "|" + month] = true;
    const paidOrder = rentMonthOrder_(month);
    if (paidOrder && !(firstPaidMonth[key] <= paidOrder)) firstPaidMonth[key] = paidOrder;

    const state = c ? c.state : "cancelled"; // row deleted from the master sheet
    const amount = rentAmount_(row[3]);
    const currentAmount = state === "active" ? rentAmount_(c.monthlyRent) : null;
    out.push({
      engineerId: engineerId,
      engineerName: (own && own.engineerName) || (payNameCol >= 0 && rentName_(row[payNameCol])) || nameByEngineer[engineerId] || "",
      assetName: assetName,
      location: c ? c.location : "",
      assetType: c ? c.assetType : "",
      monthlyRent: amount === null ? "" : amount,
      ownerName: row[2] || (c ? c.ownerName : ""),
      month: month,
      status: "paid",
      paidAt: rentPaidAt_(row[7]),
      contractState: state,
      transferred: transferred,
      currentEngineerId: c ? c.engineerId : engineerId,
      currentEngineerName: c ? c.engineerName || nameByEngineer[c.engineerId] || "" : "",
      currentRent: currentAmount === null ? "" : currentAmount,
      rentChanged: amount !== null && currentAmount !== null && amount !== currentAmount,
      amountMissing: amount === null,
    });
  }

  const months = rentReportMonthWindow_(6, 12);
  activeContracts.forEach((c) => {
    const key = rentKey_(c.engineerId, c.assetName);
    // No readable start date -> 0 -> every month counts, nothing is hidden.
    const dueFrom = Math.min(c.startMonth, firstPaidMonth[key] || Infinity);
    months.forEach((month) => {
      if (paidKeys[key + "|" + month] || rentMonthOrder_(month) < dueFrom) return;
      out.push({
        engineerId: c.engineerId,
        engineerName: c.engineerName,
        assetName: c.assetName,
        location: c.location,
        assetType: c.assetType,
        monthlyRent: c.monthlyRent,
        ownerName: c.ownerName,
        month: month,
        status: "unpaid",
        paidAt: "",
        contractState: "active",
        transferred: false,
        currentEngineerId: c.engineerId,
        currentEngineerName: c.engineerName,
        currentRent: c.monthlyRent,
        rentChanged: false,
        amountMissing: false,
      });
    });
  });
  return out;
}

// The name columns are lookups: they turn into "#N/A" once an engineer is
// taken off the list they read from.
function rentName_(val) {
  const name = String(val == null ? "" : val).trim();
  return name.charAt(0) === "#" ? "" : name;
}

function rentKey_(engineerId, assetName) {
  return String(engineerId).trim() + "|" + String(assetName).trim();
}

// "MM-YYYY" -> YYYYMM, so months compare as numbers; 0 when unreadable.
function rentMonthOrder_(month) {
  const m = /^(\d{2})-(\d{4})$/.exec(month);
  return m ? Number(m[2] + m[1]) : 0;
}

// Typed dates are read day first (12/01/2026 is 12 January).
function rentStartMonth_(val) {
  const typed = /^\s*\d{1,2}[\/-](\d{1,2})[\/-](\d{4})\s*$/.exec(String(val));
  if (typed) return Number(typed[2]) * 100 + Number(typed[1]);
  const d = parseAnyDate(val);
  return d ? d.getFullYear() * 100 + d.getMonth() + 1 : 0;
}

// Anything but "Active" is out of force. Expired vs cancelled follows the
// Status text when it says which, otherwise the contract's end date.
function rentContractState_(status, contractEnd) {
  const text = String(status || "").trim();
  if (text === "Active") return "active";
  if (/expire|منته/i.test(text)) return "expired";
  if (/cancel|terminat|لغ/i.test(text)) return "cancelled";
  const end = parseAnyDate(contractEnd);
  return end && end < new Date() ? "expired" : "cancelled";
}

// 1500, "1,500", "1500 جنيه" and "١٥٠٠" -> 1500; no number in it -> null.
function rentAmount_(val) {
  if (typeof val === "number") return isNaN(val) ? null : val;
  const text = String(val == null ? "" : val)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[,٬\s]/g, "")
    .replace(/٫/g, ".");
  const match = text.match(/\d+(\.\d+)?/);
  return match ? Number(match[0]) : null;
}

// A hand-typed or empty date must not break the whole report.
function rentPaidAt_(val) {
  if (!val) return "";
  return val instanceof Date && !isNaN(val) ? formatDate(val) : String(val).trim();
}

function rentReportMonthWindow_(monthsBack, monthsAhead) {
  const now = new Date();
  let y = now.getFullYear();
  let m = now.getMonth() + 1 - monthsBack;
  while (m < 1) { m += 12; y -= 1; }
  const months = [];
  const total = monthsBack + monthsAhead + 1;
  for (let i = 0; i < total; i++) {
    months.push(String(m).padStart(2, "0") + "-" + y);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return months;
}

/***************************************
 * CONFIRM PAYMENT
 ***************************************/
function confirmPayment(data) {

  const ss = SpreadsheetApp.getActive();
  const master = ss.getSheetByName(MASTER_SHEET);
  const paySheet = ss.getSheetByName(PAYMENTS_SHEET);

  const rows = paySheet.getDataRange().getValues();

  const reqId    = String(data.engineerId).trim();
  const reqAsset = String(data.assetName).trim();
  const reqMonth = normalizeMonth(data.month);

  for (let i = 1; i < rows.length; i++) {
    if (
      String(rows[i][1]).trim() === reqId &&
      String(rows[i][5]).trim() === reqAsset &&
      normalizeMonth(rows[i][6]) === reqMonth
    ) {
      return { error: "هذا الشهر تم دفعه بالفعل" };
    }
  }

  const mData = master.getDataRange().getValues();
  const headers = mData[0];
  const idx = {};
  headers.forEach((h, i) => idx[h] = i);

  // Active only: a renewed office can still have its old contract listed
  // above the new one, and the amount saved here is the permanent record.
  const row = mData.find(r =>
    String(r[idx.Engineer_ID]).trim() === reqId &&
    String(r[idx.Asset_Name]).trim() === reqAsset &&
    String(r[idx.Status]).trim() === "Active"
  );

  if (!row) return { error: "لا يوجد عقد ساري لهذا المكتب" };

  paySheet.appendRow([
    "R-" + Date.now(),
    reqId,
    row[idx.Owner_Name],
    row[idx.Monthly_Rent],
    row[idx.Owner_National_ID],
    row[idx.Asset_Name],
    reqMonth,
    new Date(),
    row[19]
  ]);

  return { success: true };
}

/***************************************
 * PRINT RECEIPTS (SMART A4 PAGES)
 ***************************************/
function printReceipts(data) {

  const ss        = SpreadsheetApp.getActive();
  const paySheet = ss.getSheetByName(PAYMENTS_SHEET);
  const formTpl  = ss.getSheetByName(FORM_SHEET);
  const dataSh   = ss.getSheetByName(FORM_DATA_SHEET);

  if (!formTpl || !dataSh) {
    return { error: "Form أو Form_Data غير موجود" };
  }

  const rows = paySheet.getDataRange().getValues();
  const reqId    = String(data.engineerId).trim();
  const reqMonth = normalizeMonth(data.month);

  let items = [];
  for (let i = 1; i < rows.length; i++) {
    if (
      String(rows[i][1]).trim() === reqId &&
      normalizeMonth(rows[i][6]) === reqMonth
    ) {
      items.push({
        amount: rows[i][3],
        ownerName: rows[i][2],
        ownerNationalId: rows[i][4],
        assetName: rows[i][5],
        paymentDate: rows[i][7],
        amountArabic: rows[i][8]
      });
    }
  }

  if (items.length === 0) {
    return { error: "لا توجد إيصالات لهذا الشهر" };
  }

  const folderName = "Rent_" + reqMonth;
  const f = DriveApp.getFoldersByName(folderName);
  const folder = f.hasNext() ? f.next() : DriveApp.createFolder(folderName);

  dataSh.getRange("A1:D80").clearContent();
  dataSh.showRows(PAGE2_START_ROW, PAGE2_END_ROW - PAGE2_START_ROW + 1);

  fillReceiptColumn(dataSh, "A", items[0], reqMonth);
  if (items[1]) fillReceiptColumn(dataSh, "B", items[1], reqMonth);

  if (items.length >= 3) {
    fillReceiptColumn(dataSh, "C", items[2], reqMonth);
    if (items[3]) fillReceiptColumn(dataSh, "D", items[3], reqMonth);
  } else {
    dataSh.hideRows(PAGE2_START_ROW, PAGE2_END_ROW - PAGE2_START_ROW + 1);
  }

  SpreadsheetApp.flush();
  Utilities.sleep(600);

  const temp = formTpl.copyTo(ss).setName("TEMP_PRINT_" + Date.now());
  temp.getDataRange().copyTo(temp.getDataRange(), { contentsOnly: true });

  const url =
    "https://docs.google.com/spreadsheets/d/" + ss.getId() +
    "/export?format=pdf" +
    "&gid=" + temp.getSheetId() +
    "&size=A4&portrait=true&fitw=true" +
    "&sheetnames=false&pagenumbers=false&gridlines=false";

  const response = UrlFetchApp.fetch(url, {
    headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() }
  });

  const file = folder.createFile(
    response.getBlob().setName(`Rent_${reqMonth}_${reqId}.pdf`)
  );

  // ⚠️ See backend/rent/README.md — this PDF contains Owner_National_ID
  // (PII) and is shared "anyone with the link" with no auth gate in
  // front of generating it in the first place. Flagged as the most
  // sensitive item in this whole review; not changed unilaterally here
  // since narrowing sharing could break the download flow depending on
  // your Workspace setup — see the README for the trade-off.
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  ss.deleteSheet(temp);

  dataSh.showRows(PAGE2_START_ROW, PAGE2_END_ROW - PAGE2_START_ROW + 1);

  return { pdfUrl: file.getUrl() };
}

/***************************************
 * HELPERS
 ***************************************/
function fillReceiptColumn(sh, col, item, month) {
  sh.getRange(col + "1").setValue(item.amount);
  sh.getRange(col + "2").setValue(item.ownerName);
  sh.getRange(col + "3").setValue(item.amountArabic);
  sh.getRange(col + "4").setValue(item.ownerNationalId);
  sh.getRange(col + "5").setValue(item.assetName);
  sh.getRange(col + "6").setValue(formatArabicMonth(month));
  sh.getRange(col + "7")
    .setValue(getFirstDayOfMonth(month))
    .setNumberFormat("@");
}

function parseAnyDate(val) {
  if (val instanceof Date && !isNaN(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    let d = new Date(val);
    if (!isNaN(d)) return d;
    d = new Date(val.replace(/-/g, " "));
    if (!isNaN(d)) return d;
  }
  return null;
}

function normalizeMonth(val) {
  if (!val) return "";
  if (val instanceof Date) {
    const m = String(val.getMonth() + 1).padStart(2, "0");
    return `${m}-${val.getFullYear()}`;
  }
  const parts = String(val).replace(/[^\d]/g, "-").split("-").filter(Boolean);
  if (parts.length >= 2) return `${parts[0].padStart(2, "0")}-${parts[1]}`;
  return String(val).trim();
}

function formatArabicMonth(val) {
  if (!val) return "";
  const parts = String(val).split("-");
  if (parts.length !== 2) return val;

  const monthIndex = parseInt(parts[0], 10) - 1;
  const year = parts[1];

  const m = [
    "يناير","فبراير","مارس","أبريل","مايو","يونيو",
    "يوليو","أغسطس","سبتمبر","أكتوبر","نوفمبر","ديسمبر"
  ];

  if (monthIndex < 0 || monthIndex > 11) return val;
  return m[monthIndex] + " " + year;
}

function formatDate(d) {
  return Utilities.formatDate(new Date(d), "GMT+2", "dd/MM/yyyy");
}

function jsonOutput(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/***************************************
 * TEST
 ***************************************/
function TEST_printReceipts() {
  const result = printReceipts({
    action: "printReceipts",
    engineerId: "1001584",
    month: "01-2026"
  });
  Logger.log(result);
}
function getFirstDayOfMonth(month) {
  // month format: "MM-YYYY"  e.g. "04-2026"
  const parts = String(month).split("-");
  const m = parts[0]; // "04"
  const y = parts[1]; // "2026"
  return `01/${m}/${y}`;  // "01/04/2026"
}
