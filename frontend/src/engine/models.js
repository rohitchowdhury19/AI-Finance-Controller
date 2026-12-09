/** Exact paise financial math, Indian Rupee formatting, and RBI banking calendar utilities. */

export const DEFAULT_RATE_CARD = {
  merchant_id: "merch_RzpDemoFin2026",
  merchant_name: "Kaveri Commerce Pvt Ltd",
  gstin: "29AABCK1234F1Z5",
  razorpay_gstin: "29AABCR4375C1Z8",
  as_of_date: "2026-12-09",
  opening_bank_balance_paise: 250000000, // ₹25,00,000.00
  settlement_cycle_days: 2,
  gst_bps: 1800,
  mdr_bps: {
    upi: 0,
    card_rupay_debit: 0,
    card_domestic: 200,
    card_amex: 295,
    card_international: 300,
    netbanking: 185,
    wallet: 200,
  },
  instant_refund_fee_paise: 999,
  rbi_holidays: ["2026-12-16", "2026-12-25"],
  expected_daily_gross_paise: 42000000,
  expected_refund_rate_bps: 350,
  scheduled_outflows: [
    { date: "2026-12-11", label: "AWS & Cloud Infra Autopay", amount_paise: 18500000 },
    { date: "2026-12-15", label: "Advance Tax & TDS Challan 281", amount_paise: 32000000 },
    { date: "2026-12-20", label: "GST GSTR-3B Net Liability", amount_paise: 24500000 },
  ],
};

export function calcBpsFee(amountPaise, bps) {
  if (amountPaise <= 0 || bps <= 0) return 0;
  return Math.floor((amountPaise * bps + 5000) / 10000);
}

export function calcGstOnFee(feePaise, gstBps = 1800) {
  if (feePaise <= 0) return 0;
  return Math.floor((feePaise * gstBps + 5000) / 10000);
}

export function expectedFeePaise(row, rateCard) {
  if (row.txn_type === "adjustment") return 0;
  if (row.txn_type === "refund") {
    return row.instant_refund ? rateCard.instant_refund_fee_paise : 0;
  }
  const mdr = rateCard.mdr_bps;
  if (row.method === "upi") return calcBpsFee(row.amount_paise, mdr.upi ?? 0);
  if (row.method === "netbanking") return calcBpsFee(row.amount_paise, mdr.netbanking ?? 185);
  if (row.method === "wallet") return calcBpsFee(row.amount_paise, mdr.wallet ?? 200);
  if (row.method === "card") {
    if (row.is_international) return calcBpsFee(row.amount_paise, mdr.card_international ?? 300);
    const net = (row.card_network || "").toLowerCase();
    if (net === "rupay") return calcBpsFee(row.amount_paise, mdr.card_rupay_debit ?? 0);
    if (net === "amex") return calcBpsFee(row.amount_paise, mdr.card_amex ?? 295);
    return calcBpsFee(row.amount_paise, mdr.card_domestic ?? 200);
  }
  return calcBpsFee(row.amount_paise, 200);
}

export function formatINR(paise, includeSymbol = true) {
  const num = Number(paise || 0);
  const sign = num < 0 ? "-" : "";
  const abs = Math.abs(Math.round(num));
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  let s = String(rupees);
  if (s.length > 3) {
    const last3 = s.slice(-3);
    let rest = s.slice(0, -3);
    const groups = [];
    while (rest.length > 2) {
      groups.unshift(rest.slice(-2));
      rest = rest.slice(0, -2);
    }
    if (rest) groups.unshift(rest);
    s = groups.join(",") + "," + last3;
  }
  const prefix = includeSymbol ? "₹" : "";
  return `${sign}${prefix}${s}.${String(rem).padStart(2, "0")}`;
}

export function parseISODateUTC(iso) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function toISODateUTC(dt) {
  return dt.toISOString().slice(0, 10);
}

export function addDaysISO(iso, days) {
  const dt = parseISODateUTC(iso);
  dt.setUTCDate(dt.getUTCDate() + days);
  return toISODateUTC(dt);
}

export function diffDaysISO(a, b) {
  return Math.round((parseISODateUTC(a) - parseISODateUTC(b)) / 86400000);
}

export function isRbiWorkingDayISO(iso, holidaySet) {
  if (holidaySet.has(iso)) return false;
  const dt = parseISODateUTC(iso);
  const wd = dt.getUTCDay(); // Sun=0 .. Sat=6
  if (wd === 0) return false;
  if (wd === 6) {
    const dayOfMonth = dt.getUTCDate();
    const weekOfMonth = Math.floor((dayOfMonth - 1) / 7) + 1;
    if (weekOfMonth === 2 || weekOfMonth === 4) return false;
  }
  return true;
}

export function holidayReasonLabel(iso, holidaySet) {
  if (holidaySet.has(iso)) return "RBI Bank Holiday";
  const dt = parseISODateUTC(iso);
  const wd = dt.getUTCDay();
  if (wd === 0) return "Sunday (Bank Closed)";
  if (wd === 6) {
    const weekOfMonth = Math.floor((dt.getUTCDate() - 1) / 7) + 1;
    if (weekOfMonth === 2) return "2nd Saturday (RBI Bank Holiday)";
    if (weekOfMonth === 4) return "4th Saturday (RBI Bank Holiday)";
    return "Working Saturday";
  }
  return "RBI Working Day";
}

export function addRbiWorkingDaysISO(startIso, workingDays, holidaySet) {
  let curr = startIso;
  let added = 0;
  while (added < workingDays) {
    curr = addDaysISO(curr, 1);
    if (isRbiWorkingDayISO(curr, holidaySet)) {
      added += 1;
    }
  }
  return curr;
}
