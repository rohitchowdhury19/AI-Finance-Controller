/** Deterministic Razorpay synthetic batch generator (with hidden oracle) and CSV parser. */

import {
  DEFAULT_RATE_CARD,
  addDaysISO,
  addRbiWorkingDaysISO,
  calcBpsFee,
  calcGstOnFee,
  expectedFeePaise,
} from "./models.js";

function createRng(seed) {
  const N = 624;
  const M = 397;
  const MATRIX_A = 0x9908b0df;
  const UPPER_MASK = 0x80000000;
  const LOWER_MASK = 0x7fffffff;
  const mt = new Uint32Array(N);
  let mti = N + 1;

  function initGenrand(s) {
    mt[0] = s >>> 0;
    for (mti = 1; mti < N; mti += 1) {
      const prev = mt[mti - 1];
      mt[mti] = (Math.imul(1812433253, prev ^ (prev >>> 30)) + mti) >>> 0;
    }
  }

  function initByArray(key) {
    initGenrand(19650218);
    let i = 1;
    let j = 0;
    let k = Math.max(N, key.length);
    for (; k > 0; k -= 1) {
      const prev = mt[i - 1];
      mt[i] = ((mt[i] ^ Math.imul(prev ^ (prev >>> 30), 1664525)) + key[j] + j) >>> 0;
      i += 1;
      j += 1;
      if (i >= N) {
        mt[0] = mt[N - 1];
        i = 1;
      }
      if (j >= key.length) j = 0;
    }
    for (k = N - 1; k > 0; k -= 1) {
      const prev = mt[i - 1];
      mt[i] = ((mt[i] ^ Math.imul(prev ^ (prev >>> 30), 1566083941)) - i) >>> 0;
      i += 1;
      if (i >= N) {
        mt[0] = mt[N - 1];
        i = 1;
      }
    }
    mt[0] = 0x80000000;
  }

  const parsed = Number(seed);
  const s = Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 42;
  const key = [];
  let rem = s;
  while (rem > 0) {
    key.push(rem % 4294967296);
    rem = Math.floor(rem / 4294967296);
  }
  initByArray(key.length ? key : [42]);

  function genUint32() {
    let y;
    if (mti >= N) {
      const mag01 = [0, MATRIX_A];
      let kk = 0;
      for (; kk < N - M; kk += 1) {
        y = (mt[kk] & UPPER_MASK) | (mt[kk + 1] & LOWER_MASK);
        mt[kk] = mt[kk + M] ^ (y >>> 1) ^ mag01[y & 1];
      }
      for (; kk < N - 1; kk += 1) {
        y = (mt[kk] & UPPER_MASK) | (mt[kk + 1] & LOWER_MASK);
        mt[kk] = mt[kk + (M - N)] ^ (y >>> 1) ^ mag01[y & 1];
      }
      y = (mt[N - 1] & UPPER_MASK) | (mt[0] & LOWER_MASK);
      mt[N - 1] = mt[M - 1] ^ (y >>> 1) ^ mag01[y & 1];
      mti = 0;
    }
    y = mt[mti];
    mti += 1;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  function next() {
    const a = genUint32() >>> 5;
    const b = genUint32() >>> 6;
    return (a * 67108864.0 + b) / 9007199254740992.0;
  }

  function randbelow(n) {
    if (n <= 1) return 0;
    const k = 32 - Math.clz32(n);
    let r = genUint32() >>> (32 - k);
    while (r >= n) r = genUint32() >>> (32 - k);
    return r;
  }

  return {
    next,
    int(min, max) {
      return min + randbelow(max - min + 1);
    },
    choice(arr) {
      return arr[randbelow(arr.length)];
    },
    weightedChoice(items, weights) {
      let total = 0;
      const cum = new Array(weights.length);
      for (let i = 0; i < weights.length; i += 1) {
        total += weights[i];
        cum[i] = total;
      }
      const x = next() * total;
      for (let i = 0; i < cum.length; i += 1) {
        if (x < cum[i]) return items[i];
      }
      return items[items.length - 1];
    },
    shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i -= 1) {
        const j = randbelow(i + 1);
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
    },
  };
}

function randId(rng, prefix, len = 12) {
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  let out = `${prefix}_`;
  for (let i = 0; i < len; i += 1) out += chars[rng.int(0, chars.length - 1)];
  return out;
}

export function generateRazorpayBatch(seed = 42, targetReconRecords = 120, asOfStr = "2026-12-09") {
  if (targetReconRecords < 50) throw new Error("targetReconRecords must be at least 50.");

  const rng = createRng(seed);
  const rateCard = {
    ...DEFAULT_RATE_CARD,
    as_of_date: asOfStr,
    mdr_bps: { ...DEFAULT_RATE_CARD.mdr_bps },
    rbi_holidays: [...DEFAULT_RATE_CARD.rbi_holidays],
    scheduled_outflows: DEFAULT_RATE_CARD.scheduled_outflows.map((o) => ({ ...o })),
  };
  const holidays = new Set(rateCard.rbi_holidays);
  const startDate = addDaysISO(asOfStr, -10);

  const erpOrders = [];
  const reconRows = [];
  const bankRows = [];
  const gstRows = [];
  const truthRecords = {};

  let orderSeq = 1001;
  let erpSeq = 5001;
  let custSeq = 200;

  const instruments = [
    ["upi", "", false, 35],
    ["card", "VISA", false, 25],
    ["card", "Mastercard", false, 15],
    ["card", "RuPay", false, 10],
    ["netbanking", "", false, 8],
    ["card", "Amex", false, 4],
    ["card", "VISA", true, 3],
  ];
  const instWeights = instruments.map((x) => x[3]);

  const nextOrderId = () => `order_Rzp${String(++orderSeq).padStart(6, "0")}`;
  const nextErpRef = () => `ERP-INV-${String(++erpSeq).padStart(5, "0")}`;
  const nextCust = () => `CUST-${String(++custSeq).padStart(4, "0")}`;

  const settledBuckets = new Map();
  const settlementMeta = new Map();

  function assignSettlementBucket(sDate, row, tag = "NORMAL") {
    const key = `${sDate}::${tag}`;
    if (!settlementMeta.has(key)) {
      const yymmdd = sDate.replace(/-/g, "").slice(2);
      const utrSuffix = rng.int(100000, 999999);
      settlementMeta.set(key, {
        settlement_id: randId(rng, "setl", 10),
        utr: `RZPX${yymmdd}${utrSuffix}`,
        settled_at: sDate,
        bucket_tag: tag,
      });
    }
    const meta = settlementMeta.get(key);
    row.settlement_id = meta.settlement_id;
    row.settlement_utr = meta.utr;
    row.settled_at = meta.settled_at;
    if (!settledBuckets.has(key)) settledBuckets.set(key, []);
    settledBuckets.get(key).push(row);
  }

  const scale = Math.max(1, Math.floor(targetReconRecords / 120));
  const nAmbigPairs = 2 * scale;
  const nAmountMismatch = 2 * scale;
  const nMdrOvercharge = 3 * scale;
  const nBankMissingTxns = 3;
  const nBankShortTxns = 3;
  const nOrphanGateway = 3 * scale;
  const nOverdue = 2 * scale;
  const nChargebacks = 1 * scale;
  const nDuplicateErp = 1 * scale;
  const nFallbackClean = 4 * scale;
  const nRefundsClean = Math.max(8, Math.floor(targetReconRecords * 0.08));
  const nInTransit = Math.max(10, Math.floor(targetReconRecords * 0.1));

  const specialCount =
    nAmbigPairs * 2 +
    nAmountMismatch +
    nMdrOvercharge +
    nBankMissingTxns +
    nBankShortTxns +
    nOrphanGateway +
    nOverdue +
    nChargebacks +
    nFallbackClean +
    nRefundsClean +
    nInTransit;
  const nCleanSettled = Math.max(20, targetReconRecords - specialCount);

  const pickAmountPaise = () => {
    const base = rng.choice([799, 1299, 1999, 2450, 3499, 4850, 6999, 9500, 12500, 18900, 27500, 42000]);
    const jitter = rng.int(0, 49) * 10;
    return (base + jitter) * 100;
  };

  const settledCaptureDates = [];
  const inTransitCaptureDates = [];
  for (let delta = 0; delta <= 10; delta += 1) {
    const d = addDaysISO(startDate, delta);
    const sD = addRbiWorkingDaysISO(d, rateCard.settlement_cycle_days, holidays);
    if (sD <= asOfStr) settledCaptureDates.push(d);
    else inTransitCaptureDates.push(d);
  }
  if (!settledCaptureDates.length) settledCaptureDates.push(addDaysISO(asOfStr, -4));
  if (!inTransitCaptureDates.length) inTransitCaptureDates.push(asOfStr);

  const cleanSettledOrders = [];

  // 1. Clean Settled Payments
  for (let i = 0; i < nCleanSettled; i += 1) {
    const capD = settledCaptureDates[i % settledCaptureDates.length];
    const sD = addRbiWorkingDaysISO(capD, rateCard.settlement_cycle_days, holidays);
    const hh = String(rng.int(9, 21)).padStart(2, "0");
    const mm = String(rng.int(0, 59)).padStart(2, "0");
    const capTs = `${capD}T${hh}:${mm}:12+05:30`;
    const [method, net, isIntl] = rng.weightedChoice(instruments, instWeights);
    const amt = pickAmountPaise();
    const oid = nextOrderId();
    const eref = nextErpRef();

    const erp = {
      erp_ref: eref,
      order_id: oid,
      customer_id: nextCust(),
      txn_type: "sale",
      expected_amount_paise: amt,
      method,
      captured_date: capD,
      captured_at: capTs,
      erp_status: "captured",
      notes: "",
    };
    const payRow = {
      entity_id: randId(rng, "pay"),
      txn_type: "payment",
      order_id: oid,
      method,
      card_network: net,
      is_international: isIntl,
      amount_paise: amt,
      fee_paise: 0,
      tax_paise: 0,
      tds_paise: 0,
      credit_paise: 0,
      debit_paise: 0,
      settlement_id: "",
      settlement_utr: "",
      captured_at: capTs,
      captured_date: capD,
      settled_at: "",
      instant_refund: false,
      notes: "",
    };
    payRow.fee_paise = expectedFeePaise(payRow, rateCard);
    payRow.tax_paise = calcGstOnFee(payRow.fee_paise, rateCard.gst_bps);
    payRow.credit_paise = amt - payRow.fee_paise - payRow.tax_paise;
    assignSettlementBucket(sD, payRow, "NORMAL");

    erpOrders.push(erp);
    reconRows.push(payRow);
    cleanSettledOrders.push([erp, payRow]);
    truthRecords[payRow.entity_id] = { expected_status: "MATCHED", expected_erp_ref: eref, has_exception: false };
  }

  // 2. Clean Settled Refunds
  for (let i = 0; i < nRefundsClean; i += 1) {
    const capD = settledCaptureDates[(i + 2) % settledCaptureDates.length];
    const sD = addRbiWorkingDaysISO(capD, rateCard.settlement_cycle_days, holidays);
    const capTs = `${capD}T14:${String(10 + (i % 40)).padStart(2, "0")}:00+05:30`;
    const oid = nextOrderId();
    const eref = nextErpRef();
    const amt = rng.choice([129900, 249900, 399900, 549900, 899900]);
    const isInstant = i % 3 === 0;
    const method = rng.choice(["upi", "card", "netbanking"]);

    erpOrders.push({
      erp_ref: eref,
      order_id: oid,
      customer_id: nextCust(),
      txn_type: "refund",
      expected_amount_paise: amt,
      method,
      captured_date: capD,
      captured_at: capTs,
      erp_status: "refund_initiated",
      notes: "",
    });
    const rfnd = {
      entity_id: randId(rng, "rfnd"),
      txn_type: "refund",
      order_id: oid,
      method,
      card_network: method === "card" ? "VISA" : "",
      is_international: false,
      amount_paise: amt,
      fee_paise: 0,
      tax_paise: 0,
      tds_paise: 0,
      credit_paise: 0,
      debit_paise: 0,
      settlement_id: "",
      settlement_utr: "",
      captured_at: capTs,
      captured_date: capD,
      settled_at: "",
      instant_refund: isInstant,
      notes: isInstant ? "Instant refund" : "Standard refund",
    };
    rfnd.fee_paise = expectedFeePaise(rfnd, rateCard);
    rfnd.tax_paise = calcGstOnFee(rfnd.fee_paise, rateCard.gst_bps);
    rfnd.debit_paise = amt + rfnd.fee_paise + rfnd.tax_paise;
    assignSettlementBucket(sD, rfnd, "NORMAL");

    reconRows.push(rfnd);
    truthRecords[rfnd.entity_id] = { expected_status: "MATCHED", expected_erp_ref: eref, has_exception: false };
  }

  // 3. Clean Unsettled T+2 In-Transit Payments
  for (let i = 0; i < nInTransit; i += 1) {
    const capD = inTransitCaptureDates[i % inTransitCaptureDates.length];
    const capTs = `${capD}T${String(10 + (i % 10)).padStart(2, "0")}:22:45+05:30`;
    const [method, net, isIntl] = rng.weightedChoice(instruments, instWeights);
    const amt = pickAmountPaise();
    const oid = nextOrderId();
    const eref = nextErpRef();

    erpOrders.push({
      erp_ref: eref,
      order_id: oid,
      customer_id: nextCust(),
      txn_type: "sale",
      expected_amount_paise: amt,
      method,
      captured_date: capD,
      captured_at: capTs,
      erp_status: "captured",
      notes: "",
    });
    const pay = {
      entity_id: randId(rng, "pay"),
      txn_type: "payment",
      order_id: oid,
      method,
      card_network: net,
      is_international: isIntl,
      amount_paise: amt,
      fee_paise: 0,
      tax_paise: 0,
      tds_paise: 0,
      credit_paise: 0,
      debit_paise: 0,
      settlement_id: "",
      settlement_utr: "",
      captured_at: capTs,
      captured_date: capD,
      settled_at: "",
      instant_refund: false,
      notes: "Awaiting T+2 RBI settlement",
    };
    pay.fee_paise = expectedFeePaise(pay, rateCard);
    pay.tax_paise = calcGstOnFee(pay.fee_paise, rateCard.gst_bps);
    pay.credit_paise = amt - pay.fee_paise - pay.tax_paise;

    reconRows.push(pay);
    truthRecords[pay.entity_id] = { expected_status: "IN_TRANSIT_T2", expected_erp_ref: eref, has_exception: false };
  }

  // 4. Unambiguous Deterministic Fallback Matches
  const uniqueFallbackAmounts = [3178900, 4432100, 5611700, 7284300, 8134900, 9123700, 6341900, 4782300];
  for (let i = 0; i < nFallbackClean; i += 1) {
    const capD = settledCaptureDates[i % settledCaptureDates.length];
    const sD = addRbiWorkingDaysISO(capD, rateCard.settlement_cycle_days, holidays);
    const capTs = `${capD}T16:${String(10 + i).padStart(2, "0")}:00+05:30`;
    const amt = uniqueFallbackAmounts[i % uniqueFallbackAmounts.length] + i * 100;
    const oid = nextOrderId();
    const eref = nextErpRef();

    erpOrders.push({
      erp_ref: eref,
      order_id: "",
      customer_id: nextCust(),
      txn_type: "sale",
      expected_amount_paise: amt,
      method: "netbanking",
      captured_date: capD,
      captured_at: capTs,
      erp_status: "captured",
      notes: "Webhook dropped order_id; unique amount fallback eligible",
    });
    const pay = {
      entity_id: randId(rng, "pay"),
      txn_type: "payment",
      order_id: oid,
      method: "netbanking",
      card_network: "",
      is_international: false,
      amount_paise: amt,
      fee_paise: 0,
      tax_paise: 0,
      tds_paise: 0,
      credit_paise: 0,
      debit_paise: 0,
      settlement_id: "",
      settlement_utr: "",
      captured_at: capTs,
      captured_date: capD,
      settled_at: "",
      instant_refund: false,
      notes: "",
    };
    pay.fee_paise = expectedFeePaise(pay, rateCard);
    pay.tax_paise = calcGstOnFee(pay.fee_paise, rateCard.gst_bps);
    pay.credit_paise = amt - pay.fee_paise - pay.tax_paise;
    assignSettlementBucket(sD, pay, "NORMAL");

    reconRows.push(pay);
    truthRecords[pay.entity_id] = { expected_status: "MATCHED_FALLBACK", expected_erp_ref: eref, has_exception: false };
  }

  // 5. AMBIGUOUS_CANDIDATE
  const ambigAmounts = [249900, 499900, 749900, 999900];
  for (let p = 0; p < nAmbigPairs; p += 1) {
    const capD = settledCaptureDates[(p + 1) % settledCaptureDates.length];
    const sD = addRbiWorkingDaysISO(capD, rateCard.settlement_cycle_days, holidays);
    const amt = ambigAmounts[p % ambigAmounts.length];
    for (let k = 0; k < 2; k += 1) {
      const capTs = `${capD}T11:${String(20 + k * 3).padStart(2, "0")}:00+05:30`;
      const eref = nextErpRef();
      const oid = nextOrderId();
      erpOrders.push({
        erp_ref: eref,
        order_id: "",
        customer_id: nextCust(),
        txn_type: "sale",
        expected_amount_paise: amt,
        method: "upi",
        captured_date: capD,
        captured_at: capTs,
        erp_status: "captured",
        notes: "Webhook dropped order_id",
      });
      const pay = {
        entity_id: randId(rng, "pay"),
        txn_type: "payment",
        order_id: oid,
        method: "upi",
        card_network: "",
        is_international: false,
        amount_paise: amt,
        fee_paise: 0,
        tax_paise: 0,
        tds_paise: 0,
        credit_paise: amt,
        debit_paise: 0,
        settlement_id: "",
        settlement_utr: "",
        captured_at: capTs,
        captured_date: capD,
        settled_at: "",
        instant_refund: false,
        notes: "",
      };
      assignSettlementBucket(sD, pay, "NORMAL");
      reconRows.push(pay);
      truthRecords[pay.entity_id] = { expected_status: "EXCEPTION", expected_category: "AMBIGUOUS_CANDIDATE", has_exception: true };
    }
  }

  // 6. AMOUNT_MISMATCH
  for (let i = 0; i < nAmountMismatch; i += 1) {
    const capD = settledCaptureDates[i % settledCaptureDates.length];
    const sD = addRbiWorkingDaysISO(capD, rateCard.settlement_cycle_days, holidays);
    const capTs = `${capD}T15:10:00+05:30`;
    const oid = nextOrderId();
    const eref = nextErpRef();
    const erpAmt = i % 2 === 0 ? 1850000 : 1240000;
    const rzpAmt = i % 2 === 0 ? 1825000 : 1285000;

    erpOrders.push({
      erp_ref: eref,
      order_id: oid,
      customer_id: nextCust(),
      txn_type: "sale",
      expected_amount_paise: erpAmt,
      method: "card",
      captured_date: capD,
      captured_at: capTs,
      erp_status: "captured",
      notes: "",
    });
    const pay = {
      entity_id: randId(rng, "pay"),
      txn_type: "payment",
      order_id: oid,
      method: "card",
      card_network: "VISA",
      is_international: false,
      amount_paise: rzpAmt,
      fee_paise: 0,
      tax_paise: 0,
      tds_paise: 0,
      credit_paise: 0,
      debit_paise: 0,
      settlement_id: "",
      settlement_utr: "",
      captured_at: capTs,
      captured_date: capD,
      settled_at: "",
      instant_refund: false,
      notes: "",
    };
    pay.fee_paise = expectedFeePaise(pay, rateCard);
    pay.tax_paise = calcGstOnFee(pay.fee_paise, rateCard.gst_bps);
    pay.credit_paise = rzpAmt - pay.fee_paise - pay.tax_paise;
    assignSettlementBucket(sD, pay, "NORMAL");
    reconRows.push(pay);
    truthRecords[pay.entity_id] = { expected_status: "EXCEPTION", expected_category: "AMOUNT_MISMATCH", has_exception: true };
  }

  // 7. MDR_OVERCHARGE
  for (let i = 0; i < nMdrOvercharge; i += 1) {
    const capD = settledCaptureDates[(i + 1) % settledCaptureDates.length];
    const sD = addRbiWorkingDaysISO(capD, rateCard.settlement_cycle_days, holidays);
    const capTs = `${capD}T13:45:00+05:30`;
    const oid = nextOrderId();
    const eref = nextErpRef();
    const isCard = i % 2 === 0;
    const method = isCard ? "card" : "upi";
    const net = isCard ? "VISA" : "";
    const amt = isCard ? 2500000 : 1500000;
    const wrongBps = isCard ? 295 : 150;

    erpOrders.push({
      erp_ref: eref,
      order_id: oid,
      customer_id: nextCust(),
      txn_type: "sale",
      expected_amount_paise: amt,
      method,
      captured_date: capD,
      captured_at: capTs,
      erp_status: "captured",
      notes: "",
    });
    const wrongFee = calcBpsFee(amt, wrongBps);
    const wrongTax = calcGstOnFee(wrongFee, rateCard.gst_bps);
    const pay = {
      entity_id: randId(rng, "pay"),
      txn_type: "payment",
      order_id: oid,
      method,
      card_network: net,
      is_international: false,
      amount_paise: amt,
      fee_paise: wrongFee,
      tax_paise: wrongTax,
      tds_paise: 0,
      credit_paise: amt - wrongFee - wrongTax,
      debit_paise: 0,
      settlement_id: "",
      settlement_utr: "",
      captured_at: capTs,
      captured_date: capD,
      settled_at: "",
      instant_refund: false,
      notes: "",
    };
    assignSettlementBucket(sD, pay, "NORMAL");
    reconRows.push(pay);
    truthRecords[pay.entity_id] = { expected_status: "EXCEPTION", expected_category: "MDR_OVERCHARGE", has_exception: true };
  }

  // 8. BANK_CREDIT_MISSING
  const missingCapD = settledCaptureDates[Math.min(2, settledCaptureDates.length - 1)];
  const missingSD = addRbiWorkingDaysISO(missingCapD, rateCard.settlement_cycle_days, holidays);
  for (let i = 0; i < nBankMissingTxns; i += 1) {
    const capTs = `${missingCapD}T17:0${i}:00+05:30`;
    const oid = nextOrderId();
    const eref = nextErpRef();
    const amt = 1650000 + i * 250000;
    erpOrders.push({
      erp_ref: eref,
      order_id: oid,
      customer_id: nextCust(),
      txn_type: "sale",
      expected_amount_paise: amt,
      method: "card",
      captured_date: missingCapD,
      captured_at: capTs,
      erp_status: "captured",
      notes: "",
    });
    const pay = {
      entity_id: randId(rng, "pay"),
      txn_type: "payment",
      order_id: oid,
      method: "card",
      card_network: "Mastercard",
      is_international: false,
      amount_paise: amt,
      fee_paise: 0,
      tax_paise: 0,
      tds_paise: 0,
      credit_paise: 0,
      debit_paise: 0,
      settlement_id: "",
      settlement_utr: "",
      captured_at: capTs,
      captured_date: missingCapD,
      settled_at: "",
      instant_refund: false,
      notes: "",
    };
    pay.fee_paise = expectedFeePaise(pay, rateCard);
    pay.tax_paise = calcGstOnFee(pay.fee_paise, rateCard.gst_bps);
    pay.credit_paise = amt - pay.fee_paise - pay.tax_paise;
    assignSettlementBucket(missingSD, pay, "BANK_MISSING");
    reconRows.push(pay);
    truthRecords[pay.entity_id] = { expected_status: "EXCEPTION", expected_category: "BANK_CREDIT_MISSING", has_exception: true };
  }

  // 9. BANK_SHORT_CREDIT
  const shortCapD = settledCaptureDates[Math.min(3, settledCaptureDates.length - 1)];
  const shortSD = addRbiWorkingDaysISO(shortCapD, rateCard.settlement_cycle_days, holidays);
  for (let i = 0; i < nBankShortTxns; i += 1) {
    const capTs = `${shortCapD}T18:1${i}:00+05:30`;
    const oid = nextOrderId();
    const eref = nextErpRef();
    const amt = 2100000 + i * 100000;
    erpOrders.push({
      erp_ref: eref,
      order_id: oid,
      customer_id: nextCust(),
      txn_type: "sale",
      expected_amount_paise: amt,
      method: "netbanking",
      captured_date: shortCapD,
      captured_at: capTs,
      erp_status: "captured",
      notes: "",
    });
    const pay = {
      entity_id: randId(rng, "pay"),
      txn_type: "payment",
      order_id: oid,
      method: "netbanking",
      card_network: "",
      is_international: false,
      amount_paise: amt,
      fee_paise: 0,
      tax_paise: 0,
      tds_paise: 0,
      credit_paise: 0,
      debit_paise: 0,
      settlement_id: "",
      settlement_utr: "",
      captured_at: capTs,
      captured_date: shortCapD,
      settled_at: "",
      instant_refund: false,
      notes: "",
    };
    pay.fee_paise = expectedFeePaise(pay, rateCard);
    pay.tax_paise = calcGstOnFee(pay.fee_paise, rateCard.gst_bps);
    pay.credit_paise = amt - pay.fee_paise - pay.tax_paise;
    assignSettlementBucket(shortSD, pay, "BANK_SHORT");
    reconRows.push(pay);
    truthRecords[pay.entity_id] = { expected_status: "EXCEPTION", expected_category: "BANK_SHORT_CREDIT", has_exception: true };
  }

  // 10. ORPHAN_GATEWAY_TXN
  for (let i = 0; i < nOrphanGateway; i += 1) {
    const capD = settledCaptureDates[i % settledCaptureDates.length];
    const sD = addRbiWorkingDaysISO(capD, rateCard.settlement_cycle_days, holidays);
    const capTs = `${capD}T19:0${i % 9}:00+05:30`;
    const isRfnd = i % 3 === 2;
    const amt = isRfnd ? 450000 : 980000;
    const row = {
      entity_id: randId(rng, isRfnd ? "rfnd" : "pay"),
      txn_type: isRfnd ? "refund" : "payment",
      order_id: nextOrderId(),
      method: isRfnd ? "card" : "upi",
      card_network: isRfnd ? "VISA" : "",
      is_international: false,
      amount_paise: amt,
      fee_paise: 0,
      tax_paise: 0,
      tds_paise: 0,
      credit_paise: isRfnd ? 0 : amt,
      debit_paise: isRfnd ? amt : 0,
      settlement_id: "",
      settlement_utr: "",
      captured_at: capTs,
      captured_date: capD,
      settled_at: "",
      instant_refund: false,
      notes: "Payment Link / direct gateway refund missing in ERP",
    };
    assignSettlementBucket(sD, row, "NORMAL");
    reconRows.push(row);
    truthRecords[row.entity_id] = { expected_status: "EXCEPTION", expected_category: "ORPHAN_GATEWAY_TXN", has_exception: true };
  }

  // 11. CHARGEBACK_DISPUTE_HOLD
  for (let i = 0; i < nChargebacks; i += 1) {
    const capD = settledCaptureDates[Math.min(1, settledCaptureDates.length - 1)];
    const sD = addRbiWorkingDaysISO(capD, rateCard.settlement_cycle_days, holidays);
    const adj = {
      entity_id: randId(rng, "adj"),
      txn_type: "adjustment",
      order_id: "",
      method: "adjustment",
      card_network: "",
      is_international: false,
      amount_paise: 1500000,
      fee_paise: 0,
      tax_paise: 0,
      tds_paise: 0,
      credit_paise: 0,
      debit_paise: 1500000,
      settlement_id: "",
      settlement_utr: "",
      captured_at: `${capD}T20:00:00+05:30`,
      captured_date: capD,
      settled_at: "",
      instant_refund: false,
      notes: "Chargeback dispute reserve hold (Case CB-2026-881)",
    };
    assignSettlementBucket(sD, adj, "NORMAL");
    reconRows.push(adj);
    truthRecords[adj.entity_id] = { expected_status: "EXCEPTION", expected_category: "CHARGEBACK_DISPUTE_HOLD", has_exception: true };
  }

  // 12. SETTLEMENT_OVERDUE
  const overdueCapD = settledCaptureDates[0];
  for (let i = 0; i < nOverdue; i += 1) {
    const capTs = `${overdueCapD}T10:1${i}:00+05:30`;
    const oid = nextOrderId();
    const eref = nextErpRef();
    const amt = 3450000 + i * 500000;
    erpOrders.push({
      erp_ref: eref,
      order_id: oid,
      customer_id: nextCust(),
      txn_type: "sale",
      expected_amount_paise: amt,
      method: "card",
      captured_date: overdueCapD,
      captured_at: capTs,
      erp_status: "captured",
      notes: "",
    });
    const pay = {
      entity_id: randId(rng, "pay"),
      txn_type: "payment",
      order_id: oid,
      method: "card",
      card_network: "VISA",
      is_international: false,
      amount_paise: amt,
      fee_paise: 0,
      tax_paise: 0,
      tds_paise: 0,
      credit_paise: 0,
      debit_paise: 0,
      settlement_id: "",
      settlement_utr: "",
      captured_at: capTs,
      captured_date: overdueCapD,
      settled_at: "",
      instant_refund: false,
      notes: "Risk hold / delayed settlement past T+2",
    };
    pay.fee_paise = expectedFeePaise(pay, rateCard);
    pay.tax_paise = calcGstOnFee(pay.fee_paise, rateCard.gst_bps);
    pay.credit_paise = amt - pay.fee_paise - pay.tax_paise;
    reconRows.push(pay);
    truthRecords[pay.entity_id] = { expected_status: "EXCEPTION", expected_category: "SETTLEMENT_OVERDUE", has_exception: true };
  }

  // 13. DUPLICATE_ERP_ENTRY
  for (let i = 0; i < nDuplicateErp; i += 1) {
    if (cleanSettledOrders.length > i) {
      const [origErp] = cleanSettledOrders[i];
      const dupRef = nextErpRef();
      erpOrders.push({
        ...origErp,
        erp_ref: dupRef,
        notes: "Duplicate webhook retry booked in ERP",
      });
      truthRecords[dupRef] = { expected_status: "EXCEPTION", expected_category: "DUPLICATE_ERP_ENTRY", has_exception: true };
    }
  }

  // Bank statement & GSTR-2B rows
  let runningBalance = rateCard.opening_bank_balance_paise;
  const sortedKeys = [...settledBuckets.keys()].sort((a, b) =>
    settlementMeta.get(a).settled_at.localeCompare(settlementMeta.get(b).settled_at)
  );

  let itcMissingKey = null;
  for (const key of sortedKeys) {
    if (settlementMeta.get(key).bucket_tag === "NORMAL") {
      const totalTax = settledBuckets.get(key).reduce((s, r) => s + r.tax_paise, 0);
      if (totalTax > 0) {
        itcMissingKey = key;
        break;
      }
    }
  }

  let bankSeq = 1;
  let invSeq = 1;
  for (const key of sortedKeys) {
    const rowsInBucket = settledBuckets.get(key);
    const meta = settlementMeta.get(key);
    const netPayout = rowsInBucket.reduce((s, r) => s + (r.credit_paise - r.debit_paise), 0);
    const totalFee = rowsInBucket.reduce((s, r) => s + r.fee_paise, 0);
    const totalTax = rowsInBucket.reduce((s, r) => s + r.tax_paise, 0);

    if (totalTax > 0 && key !== itcMissingKey) {
      const cgst = Math.floor(totalTax / 2);
      const sgst = totalTax - cgst;
      gstRows.push({
        tax_invoice_id: `RZP-GST-2612-${String(invSeq++).padStart(3, "0")}`,
        settlement_id: meta.settlement_id,
        invoice_date: meta.settled_at,
        sac_code: "998599",
        taxable_fee_paise: totalFee,
        cgst_paise: cgst,
        sgst_paise: sgst,
        igst_paise: 0,
        total_gst_paise: totalTax,
        gstr2b_status: "AVAILABLE",
      });
    } else if (key === itcMissingKey && totalTax > 0) {
      truthRecords[meta.settlement_id] = {
        expected_status: "EXCEPTION",
        expected_category: "ITC_MISSING_INVOICE",
        has_exception: true,
      };
    }

    if (meta.bucket_tag === "BANK_MISSING") continue;

    let creditAmt = netPayout;
    if (meta.bucket_tag === "BANK_SHORT") creditAmt = Math.max(0, netPayout - 200000);

    if (creditAmt > 0) {
      runningBalance += creditAmt;
      bankRows.push({
        bank_txn_id: `HDFC-${String(bankSeq++).padStart(4, "0")}`,
        value_date: meta.settled_at,
        narration: `NEFT/CR/RAZORPAY/${meta.utr}/${meta.settlement_id}`,
        utr: meta.utr,
        credit_paise: creditAmt,
        debit_paise: 0,
        closing_balance_paise: runningBalance,
      });
    }
  }

  // 14. ORPHAN_BANK_CREDIT
  const orphanCredit = 7450000;
  runningBalance += orphanCredit;
  const orphanBankId = `HDFC-${String(bankSeq++).padStart(4, "0")}`;
  bankRows.push({
    bank_txn_id: orphanBankId,
    value_date: addDaysISO(asOfStr, -2),
    narration: "NEFT/CR/MISC-9912/UNLINKED-NODAL",
    utr: "MISC261207991200",
    credit_paise: orphanCredit,
    debit_paise: 0,
    closing_balance_paise: runningBalance,
  });
  truthRecords[orphanBankId] = { expected_status: "EXCEPTION", expected_category: "ORPHAN_BANK_CREDIT", has_exception: true };

  rng.shuffle(reconRows);
  rng.shuffle(erpOrders);

  // Set forecast baseline from actual generated batch run-rate instead of static default
  const payRowsAll = reconRows.filter((r) => r.txn_type === "payment");
  const distinctCapDays = Math.max(1, new Set(payRowsAll.map((r) => r.captured_date)).size);
  const totalPayGross = payRowsAll.reduce((s, r) => s + r.amount_paise, 0);
  if (totalPayGross > 0) {
    rateCard.expected_daily_gross_paise = Math.round(totalPayGross / distinctCapDays);
  }

  return {
    rate_card: rateCard,
    erp_orders: erpOrders,
    razorpay_recon: reconRows,
    bank_statement: bankRows,
    gst_invoices: gstRows,
    ground_truth: {
      seed,
      target_recon_records: targetReconRecords,
      actual_recon_records: reconRows.length,
      records: truthRecords,
    },
  };
}

export function parseCsvString(text) {
  if (!text || !text.trim()) return [];
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const parseLine = (line) => {
    const res = [];
    let cur = "";
    let inQ = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else inQ = !inQ;
      } else if (ch === "," && !inQ) {
        res.push(cur);
        cur = "";
      } else cur += ch;
    }
    res.push(cur);
    return res;
  };
  const headers = parseLine(lines[0]).map((h) => h.trim());
  return lines.slice(1).filter((l) => l.trim()).map((line) => {
    const vals = parseLine(line);
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = (vals[idx] ?? "").trim();
    });
    return obj;
  });
}

export function buildCustomBatchFromCsv({ erpCsv, reconCsv, bankCsv, gstCsv }) {
  const erpParsed = parseCsvString(erpCsv).filter((r) => (r.erp_ref || "").trim());
  const reconParsed = parseCsvString(reconCsv).filter((r) => (r.entity_id || "").trim());
  const bankParsed = parseCsvString(bankCsv).filter((r) => (r.bank_txn_id || "").trim());
  const gstParsed = parseCsvString(gstCsv).filter((r) => (r.tax_invoice_id || "").trim());

  const allDates = [
    ...erpParsed.map((r) => (r.captured_date || (r.captured_at || "").slice(0, 10)).slice(0, 10)),
    ...reconParsed.map((r) => (r.settled_at || (r.captured_at || "").slice(0, 10)).slice(0, 10)),
    ...bankParsed.map((r) => (r.value_date || "").slice(0, 10)),
    ...gstParsed.map((r) => (r.invoice_date || "").slice(0, 10)),
  ].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  const inferredAsOf = allDates.length ? allDates.sort()[allDates.length - 1] : DEFAULT_RATE_CARD.as_of_date;

  const erpOrders = erpParsed.map((r) => {
    const capDate = (r.captured_date || (r.captured_at || "").slice(0, 10) || inferredAsOf).slice(0, 10);
    return {
      erp_ref: r.erp_ref,
      order_id: r.order_id || "",
      customer_id: r.customer_id || "",
      txn_type: r.txn_type || "sale",
      expected_amount_paise: Number(r.expected_amount_paise || 0),
      method: r.method || "upi",
      captured_date: capDate,
      captured_at: r.captured_at || `${capDate}T12:00:00+05:30`,
      erp_status: r.erp_status || "captured",
      notes: r.notes || "",
    };
  });
  const reconRows = reconParsed.map((r) => {
    const capAt = r.captured_at || `${inferredAsOf}T12:00:00+05:30`;
    return {
      entity_id: r.entity_id,
      txn_type: r.txn_type || "payment",
      order_id: r.order_id || "",
      method: r.method || "upi",
      card_network: r.card_network || "",
      is_international: (r.is_international || "false").toLowerCase() === "true",
      amount_paise: Number(r.amount_paise || 0),
      fee_paise: Number(r.fee_paise || 0),
      tax_paise: Number(r.tax_paise || 0),
      tds_paise: Number(r.tds_paise || 0),
      credit_paise: Number(r.credit_paise || 0),
      debit_paise: Number(r.debit_paise || 0),
      settlement_id: r.settlement_id || "",
      settlement_utr: r.settlement_utr || "",
      captured_at: capAt,
      captured_date: capAt.slice(0, 10),
      settled_at: r.settled_at || "",
      instant_refund: (r.instant_refund || "false").toLowerCase() === "true",
      notes: r.notes || "",
    };
  });
  const bankRows = bankParsed.map((r) => ({
    bank_txn_id: r.bank_txn_id,
    value_date: r.value_date || inferredAsOf,
    narration: r.narration || "",
    utr: r.utr || "",
    credit_paise: Number(r.credit_paise || 0),
    debit_paise: Number(r.debit_paise || 0),
    closing_balance_paise: Number(r.closing_balance_paise || 0),
  }));
  const gstRows = gstParsed.map((r) => ({
    tax_invoice_id: r.tax_invoice_id,
    settlement_id: r.settlement_id || "",
    invoice_date: r.invoice_date || inferredAsOf,
    sac_code: r.sac_code || "998599",
    taxable_fee_paise: Number(r.taxable_fee_paise || 0),
    cgst_paise: Number(r.cgst_paise || 0),
    sgst_paise: Number(r.sgst_paise || 0),
    igst_paise: Number(r.igst_paise || 0),
    total_gst_paise: Number(r.total_gst_paise || 0),
    gstr2b_status: r.gstr2b_status || "AVAILABLE",
  }));

  let inferredOpeningBalance = 0;
  if (bankRows.length && bankRows[0].closing_balance_paise > 0) {
    inferredOpeningBalance =
      bankRows[0].closing_balance_paise - bankRows[0].credit_paise + bankRows[0].debit_paise;
  }

  const payRows = reconRows.filter((r) => r.txn_type === "payment");
  const rfndRows = reconRows.filter((r) => r.txn_type === "refund");
  const totalPayGross = payRows.reduce((s, r) => s + r.amount_paise, 0);
  const totalRfndGross = rfndRows.reduce((s, r) => s + r.amount_paise, 0);
  const distinctDays = Math.max(1, new Set(payRows.map((r) => r.captured_date)).size);
  const inferredDailyGross = totalPayGross > 0 ? Math.round(totalPayGross / distinctDays) : 0;
  const inferredRefundBps =
    totalPayGross > 0 ? Math.min(5000, Math.round((totalRfndGross / totalPayGross) * 10000)) : 0;

  const rateCard = {
    ...DEFAULT_RATE_CARD,
    merchant_id: "CUSTOM-BATCH",
    merchant_name: "Custom Uploaded Batch",
    as_of_date: inferredAsOf,
    opening_bank_balance_paise: inferredOpeningBalance,
    expected_daily_gross_paise: inferredDailyGross,
    expected_refund_rate_bps: inferredRefundBps,
    scheduled_outflows: [],
    mdr_bps: { ...DEFAULT_RATE_CARD.mdr_bps },
    rbi_holidays: [...DEFAULT_RATE_CARD.rbi_holidays],
  };

  return {
    rate_card: rateCard,
    erp_orders: erpOrders,
    razorpay_recon: reconRows,
    bank_statement: bankRows,
    gst_invoices: gstRows,
    ground_truth: null,
  };
}
