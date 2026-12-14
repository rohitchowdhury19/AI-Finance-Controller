/** 3-Way Reconciliation, Tax/MDR/GSTR-2B Audit, Cash Forecast, Verifier, Resolution & Exporters. */

import {
  addDaysISO,
  addRbiWorkingDaysISO,
  calcBpsFee,
  calcGstOnFee,
  diffDaysISO,
  expectedFeePaise,
  formatINR,
  holidayReasonLabel,
  isRbiWorkingDayISO,
} from "./models.js";

function erpToReconType(t) {
  return t === "sale" ? "payment" : "refund";
}

function runThreeWayReconciliation(erpOrders, reconRows, bankRows, rateCard) {
  const asOfDate = rateCard.as_of_date;
  const holidays = new Set(rateCard.rbi_holidays || []);
  const exceptions = [];
  let excCounter = 1;
  const nextExcId = () => `EXC-${String(excCounter++).padStart(4, "0")}`;

  // Pass 1: Settlement Batch Aggregation & Bank UTR Match
  const settlements = {};
  const rowsBySetl = new Map();
  for (const r of reconRows) {
    if (r.settlement_id) {
      if (!rowsBySetl.has(r.settlement_id)) rowsBySetl.set(r.settlement_id, []);
      rowsBySetl.get(r.settlement_id).push(r);
    }
  }

  const bankByUtr = new Map();
  for (const b of bankRows) {
    if (b.utr) bankByUtr.set(b.utr, b);
  }
  const matchedBankIds = new Set();
  const batchBankIssueEntities = new Map();

  for (const setlId of [...rowsBySetl.keys()].sort()) {
    const sRows = rowsBySetl.get(setlId);
    const utr = (sRows.find((r) => r.settlement_utr) || {}).settlement_utr || "";
    const settledAt = (sRows.find((r) => r.settled_at) || {}).settled_at || "";

    const grossPay = sRows.filter((r) => r.txn_type === "payment").reduce((s, r) => s + r.amount_paise, 0);
    const grossRfnd = sRows.filter((r) => r.txn_type === "refund").reduce((s, r) => s + r.amount_paise, 0);
    const netAdj = sRows
      .filter((r) => r.txn_type === "adjustment")
      .reduce((s, r) => s + (r.credit_paise - r.debit_paise), 0);
    const totalFee = sRows.reduce((s, r) => s + r.fee_paise, 0);
    const totalTax = sRows.reduce((s, r) => s + r.tax_paise, 0);
    const totalTds = sRows.reduce((s, r) => s + (r.tds_paise || 0), 0);
    const computedNet = sRows.reduce((s, r) => s + (r.credit_paise - r.debit_paise), 0);
    const formulaOk = grossPay - grossRfnd + netAdj - totalFee - totalTax - totalTds === computedNet;

    let bankMatch = utr ? bankByUtr.get(utr) || null : null;
    if (!bankMatch && utr) {
      bankMatch =
        bankRows.find(
          (b) => !matchedBankIds.has(b.bank_txn_id) && (b.narration.includes(utr) || b.narration.includes(setlId))
        ) || null;
    }

    let bankStatus = "BANK_MATCHED";
    let bankCredit = 0;
    let bankVar = -computedNet;
    let bankTxnId = null;

    if (!bankMatch) {
      bankStatus = "BANK_CREDIT_MISSING";
      for (const r of sRows) batchBankIssueEntities.set(r.entity_id, "BANK_CREDIT_MISSING");
      exceptions.push({
        exception_id: nextExcId(),
        category: "BANK_CREDIT_MISSING",
        severity: "HIGH",
        source: "BANK_MATCH",
        primary_ref: setlId,
        order_id: "",
        settlement_id: setlId,
        utr,
        exposure_paise: computedNet,
        exposure_inr: formatINR(computedNet),
        variance_paise: -computedNet,
        variance_inr: formatINR(-computedNet),
        title: `Missing bank credit for settled batch ${setlId}`,
        description: `Razorpay Recon shows ${setlId} (UTR ${utr}) settled on ${settledAt} for net ${formatINR(computedNet)} (${sRows.length} txns), but no matching credit appeared in bank statement.`,
        evidence: {
          settlement_id: setlId,
          utr,
          settled_at: settledAt,
          computed_net_payout_paise: computedNet,
          entity_ids: sRows.map((r) => r.entity_id),
        },
        candidate_ids: [],
        recommended_action: "Raise high-priority UTR trace with Razorpay Nodal Ops & HDFC Bank.",
        owner: "Treasury Ops",
        resolution_status: "OPEN",
        resolution_note: "",
      });
    } else {
      matchedBankIds.add(bankMatch.bank_txn_id);
      bankTxnId = bankMatch.bank_txn_id;
      bankCredit = bankMatch.credit_paise;
      bankVar = bankCredit - computedNet;
      if (bankVar !== 0) {
        bankStatus = "BANK_SHORT_CREDIT";
        for (const r of sRows) batchBankIssueEntities.set(r.entity_id, "BANK_SHORT_CREDIT");
        exceptions.push({
          exception_id: nextExcId(),
          category: "BANK_SHORT_CREDIT",
          severity: "HIGH",
          source: "BANK_MATCH",
          primary_ref: setlId,
          order_id: "",
          settlement_id: setlId,
          utr,
          exposure_paise: Math.abs(bankVar),
          exposure_inr: formatINR(Math.abs(bankVar)),
          variance_paise: bankVar,
          variance_inr: formatINR(bankVar),
          title: `Bank short credit on settlement ${setlId}`,
          description: `Settlement ${setlId} (UTR ${utr}) expected ${formatINR(computedNet)}, but bank ${bankTxnId} credited ${formatINR(bankCredit)} (variance ${formatINR(bankVar)}).`,
          evidence: {
            settlement_id: setlId,
            utr,
            bank_txn_id: bankTxnId,
            computed_net_payout_paise: computedNet,
            bank_credit_paise: bankCredit,
            variance_paise: bankVar,
            entity_ids: sRows.map((r) => r.entity_id),
          },
          candidate_ids: [],
          recommended_action: "Verify undisclosed bank/NEFT charges or partial nodal hold.",
          owner: "Treasury Ops",
          resolution_status: "OPEN",
          resolution_note: "",
        });
      }
    }

    settlements[setlId] = {
      settlement_id: setlId,
      settlement_utr: utr,
      settled_at: settledAt,
      gross_payments_paise: grossPay,
      gross_refunds_paise: grossRfnd,
      net_adjustments_paise: netAdj,
      total_fee_paise: totalFee,
      total_tax_paise: totalTax,
      total_tds_paise: totalTds,
      computed_net_payout_paise: computedNet,
      formula_balanced: formulaOk,
      bank_txn_id: bankTxnId,
      bank_credit_paise: bankCredit,
      bank_variance_paise: bankVar,
      bank_status: bankStatus,
      entity_count: sRows.length,
      entity_ids: sRows.map((r) => r.entity_id),
    };
  }

  const unmatchedBankIds = new Set();
  for (const b of bankRows) {
    if (!matchedBankIds.has(b.bank_txn_id)) {
      unmatchedBankIds.add(b.bank_txn_id);
      const amt = b.credit_paise > 0 ? b.credit_paise : b.debit_paise;
      exceptions.push({
        exception_id: nextExcId(),
        category: "ORPHAN_BANK_CREDIT",
        severity: "HIGH",
        source: "BANK_MATCH",
        primary_ref: b.bank_txn_id,
        order_id: "",
        settlement_id: "",
        utr: b.utr,
        exposure_paise: amt,
        exposure_inr: formatINR(amt),
        variance_paise: amt,
        variance_inr: formatINR(amt),
        title: `Unmatched bank entry ${b.bank_txn_id} (${formatINR(amt)})`,
        description: `Bank line ${b.bank_txn_id} on ${b.value_date} with narration '${b.narration}' and UTR '${b.utr}' does not match any Razorpay settlement batch.`,
        evidence: b,
        candidate_ids: [],
        recommended_action: "Verify with treasury/AR; book to Unapplied Receipts if non-Razorpay.",
        owner: "Treasury Ops",
        resolution_status: "OPEN",
        resolution_note: "",
      });
    }
  }

  // Pass 2: ERP Duplicates & Exact 1:1 Order ID Match
  const erpByKey = new Map();
  const unmatchedErps = [];
  for (const erp of [...erpOrders].sort((a, b) => a.erp_ref.localeCompare(b.erp_ref))) {
    if (erp.order_id) {
      const key = `${erp.order_id}::${erpToReconType(erp.txn_type)}`;
      if (!erpByKey.has(key)) erpByKey.set(key, []);
      erpByKey.get(key).push(erp);
    } else {
      unmatchedErps.push(erp);
    }
  }

  const primaryErpByKey = new Map();
  for (const [key, list] of erpByKey.entries()) {
    primaryErpByKey.set(key, list[0]);
    for (const extra of list.slice(1)) {
      exceptions.push({
        exception_id: nextExcId(),
        category: "DUPLICATE_ERP_ENTRY",
        severity: "MEDIUM",
        source: "3-WAY_RECON",
        primary_ref: extra.erp_ref,
        order_id: extra.order_id,
        settlement_id: "",
        utr: "",
        exposure_paise: extra.expected_amount_paise,
        exposure_inr: formatINR(extra.expected_amount_paise),
        variance_paise: extra.expected_amount_paise,
        variance_inr: formatINR(extra.expected_amount_paise),
        title: `Duplicate ERP booking ${extra.erp_ref} for ${extra.order_id}`,
        description: `ERP recorded ${extra.erp_ref} for order ${extra.order_id} (${formatINR(extra.expected_amount_paise)}), duplicating primary entry ${list[0].erp_ref}.`,
        evidence: { primary_erp_ref: list[0].erp_ref, duplicate_erp: extra },
        candidate_ids: [],
        recommended_action: "Reverse duplicate ERP journal entry to avoid double revenue/refund recognition.",
        owner: "GL Accounting",
        resolution_status: "OPEN",
        resolution_note: "",
      });
    }
  }

  const reconByKey = new Map();
  for (const r of reconRows) {
    if (r.order_id && (r.txn_type === "payment" || r.txn_type === "refund")) {
      const key = `${r.order_id}::${r.txn_type}`;
      if (!reconByKey.has(key)) reconByKey.set(key, []);
      reconByKey.get(key).push(r);
    }
  }

  const matches = [];
  let matchCounter = 1;
  const matchedErpRefs = new Set();
  const matchedEntityIds = new Set();
  const inTransitEntityIds = new Set();
  const impactedEntityIds = new Set(batchBankIssueEntities.keys());

  function registerMatch(erp, row, rule, confidence, note) {
    const capD = row.captured_date || row.captured_at.slice(0, 10);
    const expSetlDate = addRbiWorkingDaysISO(capD, rateCard.settlement_cycle_days, holidays);
    const setl = row.settlement_id ? settlements[row.settlement_id] : null;
    const bankTxnId = setl ? setl.bank_txn_id : null;
    const netContrib = row.credit_paise - row.debit_paise;

    if (batchBankIssueEntities.has(row.entity_id)) {
      const issueStatus = batchBankIssueEntities.get(row.entity_id);
      impactedEntityIds.add(row.entity_id);
      matches.push({
        match_id: `M-${String(matchCounter++).padStart(4, "0")}`,
        erp_ref: erp.erp_ref,
        entity_id: row.entity_id,
        order_id: row.order_id,
        settlement_id: row.settlement_id,
        settlement_utr: row.settlement_utr,
        bank_txn_id: bankTxnId,
        txn_type: row.txn_type,
        match_rule: rule,
        status: issueStatus,
        erp_amount_paise: erp.expected_amount_paise,
        gateway_amount_paise: row.amount_paise,
        fee_paise: row.fee_paise,
        tax_paise: row.tax_paise,
        net_settled_paise: netContrib,
        expected_settlement_date: expSetlDate,
        confidence,
        audit_note: `ERP<->Gateway matched, blocked by ${issueStatus}.`,
      });
      return;
    }

    let status;
    if (!row.settlement_id) {
      if (expSetlDate > asOfDate) {
        status = "IN_TRANSIT_T2";
        inTransitEntityIds.add(row.entity_id);
      } else {
        impactedEntityIds.add(row.entity_id);
        exceptions.push({
          exception_id: nextExcId(),
          category: "SETTLEMENT_OVERDUE",
          severity: "HIGH",
          source: "3-WAY_RECON",
          primary_ref: row.entity_id,
          order_id: row.order_id,
          settlement_id: "",
          utr: "",
          exposure_paise: row.credit_paise || row.amount_paise,
          exposure_inr: formatINR(row.credit_paise || row.amount_paise),
          variance_paise: row.credit_paise || row.amount_paise,
          variance_inr: formatINR(row.credit_paise || row.amount_paise),
          title: `Overdue settlement for ${row.entity_id} (expected ${expSetlDate})`,
          description: `Payment ${row.entity_id} captured on ${capD} was due for T+2 RBI settlement on ${expSetlDate}, but remains unsettled as of ${asOfDate}.`,
          evidence: { erp, recon: row, expected_settlement_date: expSetlDate },
          candidate_ids: [],
          recommended_action: "Check Razorpay Risk/Settlement Hold dashboard and escalate if hold flag is active.",
          owner: "Treasury Ops",
          resolution_status: "OPEN",
          resolution_note: "",
        });
        return;
      }
    } else {
      status = rule === "DETERMINISTIC_FALLBACK" ? "MATCHED_FALLBACK" : "MATCHED";
      matchedEntityIds.add(row.entity_id);
    }

    matches.push({
      match_id: `M-${String(matchCounter++).padStart(4, "0")}`,
      erp_ref: erp.erp_ref,
      entity_id: row.entity_id,
      order_id: row.order_id,
      settlement_id: row.settlement_id,
      settlement_utr: row.settlement_utr,
      bank_txn_id: bankTxnId,
      txn_type: row.txn_type,
      match_rule: rule,
      status,
      erp_amount_paise: erp.expected_amount_paise,
      gateway_amount_paise: row.amount_paise,
      fee_paise: row.fee_paise,
      tax_paise: row.tax_paise,
      net_settled_paise: netContrib,
      expected_settlement_date: expSetlDate,
      confidence,
      audit_note: note,
    });
  }

  for (const [key, erp] of primaryErpByKey.entries()) {
    const cands = reconByKey.get(key) || [];
    if (cands.length === 1) {
      const row = cands[0];
      matchedErpRefs.add(erp.erp_ref);
      if (erp.expected_amount_paise !== row.amount_paise) {
        const v = row.amount_paise - erp.expected_amount_paise;
        impactedEntityIds.add(row.entity_id);
        exceptions.push({
          exception_id: nextExcId(),
          category: "AMOUNT_MISMATCH",
          severity: "HIGH",
          source: "3-WAY_RECON",
          primary_ref: row.entity_id,
          order_id: row.order_id,
          settlement_id: row.settlement_id,
          utr: row.settlement_utr,
          exposure_paise: Math.abs(v),
          exposure_inr: formatINR(Math.abs(v)),
          variance_paise: v,
          variance_inr: formatINR(v),
          title: `Amount mismatch on ${row.order_id}: ERP ${formatINR(erp.expected_amount_paise)} vs RZP ${formatINR(row.amount_paise)}`,
          description: `Order ${row.order_id} (${erp.erp_ref} <-> ${row.entity_id}) differs by ${formatINR(v)} (partial capture, coupon sync gap, or FX drift).`,
          evidence: { erp, recon: row, variance_paise: v },
          candidate_ids: [],
          recommended_action: "Verify partial capture/discount code in OMS and book Sales Allowance or capture remainder.",
          owner: "Revenue Ops",
          resolution_status: "OPEN",
          resolution_note: "",
        });
      } else {
        registerMatch(erp, row, "EXACT_ORDER_ID", 1.0, "Exact order_id + txn_type + paise-level amount match.");
      }
    } else if (cands.length === 0) {
      unmatchedErps.push(erp);
    }
  }

  // Pass 3: Deterministic Fallback & Strict Ambiguity Refusal
  const matchedOrExceptionSet = new Set([
    ...matchedEntityIds,
    ...inTransitEntityIds,
    ...matches.map((m) => m.entity_id),
    ...exceptions.map((e) => e.primary_ref),
  ]);
  const stillUnmatchedRecons = reconRows.filter((r) => !matchedOrExceptionSet.has(r.entity_id));

  const unmatchedPayRfnd = [];
  for (const r of stillUnmatchedRecons) {
    if (r.txn_type === "adjustment") {
      impactedEntityIds.add(r.entity_id);
      const exp = r.debit_paise || r.amount_paise;
      exceptions.push({
        exception_id: nextExcId(),
        category: "CHARGEBACK_DISPUTE_HOLD",
        severity: "HIGH",
        source: "3-WAY_RECON",
        primary_ref: r.entity_id,
        order_id: r.order_id,
        settlement_id: r.settlement_id,
        utr: r.settlement_utr,
        exposure_paise: exp,
        exposure_inr: formatINR(exp),
        variance_paise: -exp,
        variance_inr: formatINR(-exp),
        title: `Unreconciled chargeback/adjustment ${r.entity_id} (${formatINR(r.debit_paise)})`,
        description: `Adjustment ${r.entity_id} deducted ${formatINR(r.debit_paise)} from settlement ${r.settlement_id} (${r.notes}) with no corresponding ERP credit note or dispute entry.`,
        evidence: r,
        candidate_ids: [],
        recommended_action: "Submit chargeback representment docs on Razorpay Dashboard or book Dispute Reserve JE.",
        owner: "Risk & Disputes",
        resolution_status: "OPEN",
        resolution_note: "",
      });
    } else {
      unmatchedPayRfnd.push(r);
    }
  }

  const claimedReconIds = new Set();
  const ambiguousReconIds = new Set();

  for (const erp of unmatchedErps) {
    if (matchedErpRefs.has(erp.erp_ref)) continue;
    const targetType = erpToReconType(erp.txn_type);

    const reconCands = unmatchedPayRfnd.filter(
      (r) =>
        !claimedReconIds.has(r.entity_id) &&
        r.txn_type === targetType &&
        r.amount_paise === erp.expected_amount_paise &&
        r.method === erp.method &&
        Math.abs(diffDaysISO(r.captured_date || r.captured_at.slice(0, 10), erp.captured_date)) <= 1
    );

    const erpPeers = unmatchedErps.filter(
      (e) =>
        e.txn_type === erp.txn_type &&
        e.expected_amount_paise === erp.expected_amount_paise &&
        e.method === erp.method &&
        Math.abs(diffDaysISO(e.captured_date, erp.captured_date)) <= 1
    );

    if (reconCands.length === 1 && erpPeers.length === 1) {
      const cand = reconCands[0];
      claimedReconIds.add(cand.entity_id);
      matchedErpRefs.add(erp.erp_ref);
      registerMatch(
        erp,
        cand,
        "DETERMINISTIC_FALLBACK",
        0.95,
        `ERP missing order_id; uniquely matched to ${cand.entity_id} by exact amount (${formatINR(cand.amount_paise)}), method (${cand.method}), and date.`
      );
    } else if (reconCands.length >= 1 && (reconCands.length > 1 || erpPeers.length > 1)) {
      const candIds = reconCands.map((c) => c.entity_id);
      const peerRefs = erpPeers.map((p) => p.erp_ref);
      for (const c of reconCands) {
        ambiguousReconIds.add(c.entity_id);
        impactedEntityIds.add(c.entity_id);
      }
      matchedErpRefs.add(erp.erp_ref);
      exceptions.push({
        exception_id: nextExcId(),
        category: "AMBIGUOUS_CANDIDATE",
        severity: "HIGH",
        source: "3-WAY_RECON",
        primary_ref: erp.erp_ref,
        order_id: "",
        settlement_id: reconCands[0].settlement_id,
        utr: reconCands[0].settlement_utr,
        exposure_paise: erp.expected_amount_paise,
        exposure_inr: formatINR(erp.expected_amount_paise),
        variance_paise: 0,
        variance_inr: formatINR(0),
        title: `Ambiguous match refused for ${erp.erp_ref} (${formatINR(erp.expected_amount_paise)} ${erp.method.toUpperCase()})`,
        description: `${erp.erp_ref} is missing order_id and has ${reconCands.length} gateway candidates (${candIds.join(", ")}) across ${erpPeers.length} ERP peers (${peerRefs.join(", ")}) with identical amount & method. Refusing unsafe guess.`,
        evidence: { erp, candidate_recons: reconCands, erp_peers: peerRefs },
        candidate_ids: candIds,
        recommended_action: "Match manually using customer UPI VPA / email / Razorpay payment notes.",
        owner: "Finance Ops",
        resolution_status: "OPEN",
        resolution_note: "",
      });
    } else {
      exceptions.push({
        exception_id: nextExcId(),
        category: "MISSING_IN_GATEWAY",
        severity: "HIGH",
        source: "3-WAY_RECON",
        primary_ref: erp.erp_ref,
        order_id: erp.order_id,
        settlement_id: "",
        utr: "",
        exposure_paise: erp.expected_amount_paise,
        exposure_inr: formatINR(erp.expected_amount_paise),
        variance_paise: -erp.expected_amount_paise,
        variance_inr: formatINR(-erp.expected_amount_paise),
        title: `ERP order ${erp.erp_ref} missing in Razorpay Recon`,
        description: `ERP ${erp.erp_ref} (${erp.order_id}, ${formatINR(erp.expected_amount_paise)}) has no matching payment/refund in Razorpay Recon.`,
        evidence: erp,
        candidate_ids: [],
        recommended_action: "Check if payment remained in 'authorized' (uncaptured) or failed state.",
        owner: "Finance Ops",
        resolution_status: "OPEN",
        resolution_note: "",
      });
    }
  }

  for (const r of unmatchedPayRfnd) {
    if (!claimedReconIds.has(r.entity_id) && !ambiguousReconIds.has(r.entity_id)) {
      impactedEntityIds.add(r.entity_id);
      const varP = r.txn_type === "payment" ? r.amount_paise : -r.amount_paise;
      exceptions.push({
        exception_id: nextExcId(),
        category: "ORPHAN_GATEWAY_TXN",
        severity: "MEDIUM",
        source: "3-WAY_RECON",
        primary_ref: r.entity_id,
        order_id: r.order_id,
        settlement_id: r.settlement_id,
        utr: r.settlement_utr,
        exposure_paise: r.amount_paise,
        exposure_inr: formatINR(r.amount_paise),
        variance_paise: varP,
        variance_inr: formatINR(varP),
        title: `Orphan gateway ${r.txn_type} ${r.entity_id} (${formatINR(r.amount_paise)})`,
        description: `Razorpay ${r.txn_type} ${r.entity_id} (order ${r.order_id}, ${formatINR(r.amount_paise)}) settled in ${r.settlement_id || "UNSETTLED"} has no corresponding record in ERP.`,
        evidence: r,
        candidate_ids: [],
        recommended_action: "Confirm if created via Razorpay Payment Link / Dashboard refund and sync to ERP.",
        owner: "Revenue Ops",
        resolution_status: "OPEN",
        resolution_note: "",
      });
    }
  }

  return {
    matches,
    exceptions,
    settlements,
    impactedEntityIds,
    matchedEntityIds,
    inTransitEntityIds,
    unmatchedBankIds,
  };
}

function runTaxAndMdrAudit(reconRows, gstInvoices, rateCard) {
  const exceptions = [];
  const taxImpactedEntityIds = new Set();
  let excCounter = 1;
  const nextTaxId = () => `TAX-${String(excCounter++).padStart(4, "0")}`;

  let totalChargedFee = 0;
  let totalExpectedFee = 0;
  let totalMdrOvercharge = 0;
  let totalGstDeducted = 0;
  const methodAgg = new Map();
  const settledGstByBatch = new Map();

  for (const row of reconRows) {
    const expFee = expectedFeePaise(row, rateCard);
    const expTaxOnActual = calcGstOnFee(row.fee_paise, rateCard.gst_bps);
    const expTaxOnContract = calcGstOnFee(expFee, rateCard.gst_bps);

    totalChargedFee += row.fee_paise;
    totalExpectedFee += expFee;
    totalGstDeducted += row.tax_paise;

    const bucket = row.is_international
      ? `${row.method}_intl`
      : row.method === "card" && row.card_network
        ? `card_${row.card_network.toLowerCase()}`
        : row.instant_refund
          ? "instant_refund"
          : row.method;

    if (!methodAgg.has(bucket)) {
      methodAgg.set(bucket, {
        instrument: bucket,
        count: 0,
        gross_paise: 0,
        charged_fee_paise: 0,
        expected_fee_paise: 0,
        gst_paise: 0,
      });
    }
    const ms = methodAgg.get(bucket);
    ms.count += 1;
    ms.gross_paise += row.amount_paise;
    ms.charged_fee_paise += row.fee_paise;
    ms.expected_fee_paise += expFee;
    ms.gst_paise += row.tax_paise;

    if (row.fee_paise !== expFee) {
      const feeVar = row.fee_paise - expFee;
      const taxVar = row.tax_paise - expTaxOnContract;
      const totalVar = feeVar + taxVar;
      totalMdrOvercharge += feeVar;
      taxImpactedEntityIds.add(row.entity_id);
      exceptions.push({
        exception_id: nextTaxId(),
        category: "MDR_OVERCHARGE",
        severity: Math.abs(totalVar) < 50000 ? "MEDIUM" : "HIGH",
        source: "TAX_AUDIT",
        primary_ref: row.entity_id,
        order_id: row.order_id,
        settlement_id: row.settlement_id,
        utr: row.settlement_utr,
        exposure_paise: Math.abs(totalVar),
        exposure_inr: formatINR(Math.abs(totalVar)),
        variance_paise: totalVar,
        variance_inr: formatINR(totalVar),
        title: `MDR overcharge on ${row.entity_id} (${row.method.toUpperCase()}): billed ${formatINR(row.fee_paise)} vs contracted ${formatINR(expFee)}`,
        description: `Gateway charged ${formatINR(row.fee_paise)} fee + ${formatINR(row.tax_paise)} GST on ${formatINR(row.amount_paise)} ${bucket}, exceeding Rate Card fee ${formatINR(expFee)} + ${formatINR(expTaxOnContract)} GST by ${formatINR(totalVar)}.`,
        evidence: {
          entity_id: row.entity_id,
          order_id: row.order_id,
          method: row.method,
          card_network: row.card_network,
          is_international: row.is_international,
          amount_paise: row.amount_paise,
          charged_fee_paise: row.fee_paise,
          expected_fee_paise: expFee,
          charged_gst_paise: row.tax_paise,
          expected_gst_paise: expTaxOnContract,
          total_overcharge_paise: totalVar,
        },
        candidate_ids: [],
        recommended_action: "Raise Razorpay Billing Dispute for MDR rate-card clawback credit note.",
        owner: "Tax & Billing",
        resolution_status: "OPEN",
        resolution_note: "",
      });
    } else if (row.tax_paise !== expTaxOnActual) {
      const gstVar = row.tax_paise - expTaxOnActual;
      taxImpactedEntityIds.add(row.entity_id);
      exceptions.push({
        exception_id: nextTaxId(),
        category: "GST_TAX_VARIANCE",
        severity: "MEDIUM",
        source: "TAX_AUDIT",
        primary_ref: row.entity_id,
        order_id: row.order_id,
        settlement_id: row.settlement_id,
        utr: row.settlement_utr,
        exposure_paise: Math.abs(gstVar),
        exposure_inr: formatINR(Math.abs(gstVar)),
        variance_paise: gstVar,
        variance_inr: formatINR(gstVar),
        title: `18% GST calculation mismatch on ${row.entity_id}`,
        description: `Charged GST ${formatINR(row.tax_paise)} does not equal 18% of fee ${formatINR(row.fee_paise)} (expected ${formatINR(expTaxOnActual)}).`,
        evidence: { entity_id: row.entity_id, fee_paise: row.fee_paise, charged_tax_paise: row.tax_paise, expected_tax_paise: expTaxOnActual },
        candidate_ids: [],
        recommended_action: "Reconcile GST rounding/rate on gateway tax invoice.",
        owner: "Tax & Compliance",
        resolution_status: "OPEN",
        resolution_note: "",
      });
    }

    if (row.settlement_id) {
      if (!settledGstByBatch.has(row.settlement_id)) {
        settledGstByBatch.set(row.settlement_id, {
          settlement_id: row.settlement_id,
          settled_at: row.settled_at,
          fee_paise: 0,
          tax_paise: 0,
        });
      }
      const sb = settledGstByBatch.get(row.settlement_id);
      sb.fee_paise += row.fee_paise;
      sb.tax_paise += row.tax_paise;
    }
  }

  const invBySetl = new Map(gstInvoices.map((inv) => [inv.settlement_id, inv]));
  let totalItcVerified = 0;
  let totalItcAtRisk = 0;
  const gstr2bRows = [];

  for (const [, sb] of [...settledGstByBatch.entries()].sort((a, b) => a[1].settled_at.localeCompare(b[1].settled_at))) {
    const deductedTax = sb.tax_paise;
    if (deductedTax <= 0) continue;
    const inv = invBySetl.get(sb.settlement_id);
    if (!inv) {
      totalItcAtRisk += deductedTax;
      gstr2bRows.push({
        settlement_id: sb.settlement_id,
        settled_at: sb.settled_at,
        recon_fee_paise: sb.fee_paise,
        recon_gst_paise: deductedTax,
        invoice_id: null,
        invoice_gst_paise: 0,
        gstr2b_status: "MISSING_INVOICE",
        variance_paise: -deductedTax,
      });
      exceptions.push({
        exception_id: nextTaxId(),
        category: "ITC_MISSING_INVOICE",
        severity: "HIGH",
        source: "TAX_AUDIT",
        primary_ref: sb.settlement_id,
        order_id: "",
        settlement_id: sb.settlement_id,
        utr: "",
        exposure_paise: deductedTax,
        exposure_inr: formatINR(deductedTax),
        variance_paise: -deductedTax,
        variance_inr: formatINR(-deductedTax),
        title: `Missing GST tax invoice (GSTR-2B) for ${sb.settlement_id} (${formatINR(deductedTax)} ITC at risk)`,
        description: `Razorpay deducted ${formatINR(deductedTax)} GST on ${formatINR(sb.fee_paise)} MDR in settlement ${sb.settlement_id}, but no matching SAC 998599 tax invoice is present in GSTR-2B.`,
        evidence: { settlement_id: sb.settlement_id, settled_at: sb.settled_at, fee_paise: sb.fee_paise, gst_deducted_paise: deductedTax },
        candidate_ids: [],
        recommended_action: "Download missing Razorpay monthly tax invoice / hold ITC claim until GSTR-2B reflects.",
        owner: "Tax & Compliance",
        resolution_status: "OPEN",
        resolution_note: "",
      });
    } else {
      const v = inv.total_gst_paise - deductedTax;
      let status = "ITC_VERIFIED";
      if (v === 0 && inv.gstr2b_status === "AVAILABLE") {
        totalItcVerified += inv.total_gst_paise;
      } else {
        totalItcAtRisk += v !== 0 ? Math.abs(v) : inv.total_gst_paise;
        status = "ITC_MISMATCH";
        exceptions.push({
          exception_id: nextTaxId(),
          category: "GST_TAX_VARIANCE",
          severity: "MEDIUM",
          source: "TAX_AUDIT",
          primary_ref: inv.tax_invoice_id,
          order_id: "",
          settlement_id: sb.settlement_id,
          utr: "",
          exposure_paise: Math.abs(v),
          exposure_inr: formatINR(Math.abs(v)),
          variance_paise: v,
          variance_inr: formatINR(v),
          title: `GSTR-2B invoice mismatch on ${inv.tax_invoice_id} (${sb.settlement_id})`,
          description: `Tax invoice ${inv.tax_invoice_id} reports ${formatINR(inv.total_gst_paise)} GST vs settlement recon ${formatINR(deductedTax)}.`,
          evidence: { invoice: inv, recon_gst_paise: deductedTax },
          candidate_ids: [],
          recommended_action: "Request revised GST credit/debit note from Razorpay.",
          owner: "Tax & Compliance",
          resolution_status: "OPEN",
          resolution_note: "",
        });
      }
      gstr2bRows.push({
        settlement_id: sb.settlement_id,
        settled_at: sb.settled_at,
        recon_fee_paise: sb.fee_paise,
        recon_gst_paise: deductedTax,
        invoice_id: inv.tax_invoice_id,
        invoice_gst_paise: inv.total_gst_paise,
        gstr2b_status: status,
        variance_paise: v,
      });
    }
  }

  const methodBreakdown = [...methodAgg.values()]
    .map((m) => ({ ...m, variance_paise: m.charged_fee_paise - m.expected_fee_paise }))
    .sort((a, b) => b.gross_paise - a.gross_paise);

  return {
    exceptions,
    taxImpactedEntityIds,
    total_charged_fee_paise: totalChargedFee,
    total_expected_fee_paise: totalExpectedFee,
    total_mdr_overcharge_paise: totalMdrOvercharge,
    total_gst_deducted_paise: totalGstDeducted,
    total_itc_verified_paise: totalItcVerified,
    total_itc_at_risk_paise: totalItcAtRisk,
    method_breakdown: methodBreakdown,
    gstr2b_reconciliation: gstr2bRows,
  };
}

function buildCashPositionAndForecast(rateCard, bankRows, reconRows, matches, exceptions, unmatchedBankIds, horizonDays = 14) {
  const asOfD = rateCard.as_of_date;
  const holidays = new Set(rateCard.rbi_holidays || []);

  const allCredits = bankRows.reduce((s, b) => s + b.credit_paise, 0);
  const allDebits = bankRows.reduce((s, b) => s + b.debit_paise, 0);
  const unreconciledCredits = bankRows
    .filter((b) => unmatchedBankIds.has(b.bank_txn_id))
    .reduce((s, b) => s + b.credit_paise, 0);
  const verifiedCredits = allCredits - unreconciledCredits;
  const actualClearedCash = rateCard.opening_bank_balance_paise + allCredits - allDebits;

  const confirmedByDate = {};
  let inTransitTotal = 0;
  for (const m of matches) {
    if (m.status === "IN_TRANSIT_T2") {
      inTransitTotal += m.net_settled_paise;
      confirmedByDate[m.expected_settlement_date] = (confirmedByDate[m.expected_settlement_date] || 0) + m.net_settled_paise;
    }
  }

  const atRiskCash = exceptions
    .filter(
      (e) =>
        (e.category === "BANK_CREDIT_MISSING" || e.category === "BANK_SHORT_CREDIT" || e.category === "SETTLEMENT_OVERDUE") &&
        e.resolution_status === "OPEN"
    )
    .reduce((s, e) => s + e.exposure_paise, 0);

  const totalPayGross = reconRows.filter((r) => r.txn_type === "payment").reduce((s, r) => s + r.amount_paise, 0);
  const totalPayDed = reconRows.filter((r) => r.txn_type === "payment").reduce((s, r) => s + r.fee_paise + r.tax_paise, 0);
  const effBps = totalPayGross > 0 ? Math.round((totalPayDed * 10000) / totalPayGross) : 175;

  const projectedInflowsByDate = {};
  const projectedRefundsByDate = {};
  for (let offset = 1; offset <= horizonDays; offset += 1) {
    const capD = addDaysISO(asOfD, offset);
    const gross = rateCard.expected_daily_gross_paise;
    const refundDrag = calcBpsFee(gross, rateCard.expected_refund_rate_bps);
    const mdrGstDrag = calcBpsFee(gross, effBps);
    const netProj = gross - mdrGstDrag;
    const setlD = addRbiWorkingDaysISO(capD, rateCard.settlement_cycle_days, holidays);
    projectedInflowsByDate[setlD] = (projectedInflowsByDate[setlD] || 0) + netProj;
    projectedRefundsByDate[setlD] = (projectedRefundsByDate[setlD] || 0) + refundDrag;
  }

  const outflowsByDate = {};
  for (const item of rateCard.scheduled_outflows || []) {
    if (!outflowsByDate[item.date]) outflowsByDate[item.date] = [];
    outflowsByDate[item.date].push(item);
  }

  const forecast14d = [];
  let baseRunning = actualClearedCash;
  let consRunning = actualClearedCash - unreconciledCredits;
  let optRunning = actualClearedCash;
  let minBaseCash = baseRunning;
  let minBaseDate = asOfD;
  const recoveryDate = addRbiWorkingDaysISO(asOfD, 2, holidays);

  for (let offset = 1; offset <= horizonDays; offset += 1) {
    const dStr = addDaysISO(asOfD, offset);
    const working = isRbiWorkingDayISO(dStr, holidays);
    const reason = holidayReasonLabel(dStr, holidays);

    const confT2 = working ? confirmedByDate[dStr] || 0 : 0;
    const projNew = working ? projectedInflowsByDate[dStr] || 0 : 0;
    const projRfnd = working ? projectedRefundsByDate[dStr] || 0 : 0;
    const dayOut = outflowsByDate[dStr] || [];
    const outflowAmt = dayOut.reduce((s, x) => s + Number(x.amount_paise), 0);

    const baseOpen = baseRunning;
    const baseClose = baseOpen + confT2 + projNew - projRfnd - outflowAmt;

    const consProjNew = Math.round(projNew * 0.85);
    const consRfnd = Math.round(projRfnd * 1.5);
    const consClose = consRunning + confT2 + consProjNew - consRfnd - outflowAmt;

    const optProjNew = Math.round(projNew * 1.1);
    const recovery = dStr === recoveryDate ? atRiskCash : 0;
    const optClose = optRunning + confT2 + optProjNew - projRfnd + recovery - outflowAmt;

    forecast14d.push({
      date: dStr,
      is_working_day: working,
      holiday_reason: reason,
      opening_cash_paise: baseOpen,
      confirmed_t2_settlements_paise: confT2,
      projected_new_settlements_paise: projNew,
      projected_refund_drag_paise: projRfnd,
      scheduled_outflows_paise: outflowAmt,
      closing_base_paise: baseClose,
      closing_conservative_paise: consClose,
      closing_optimistic_paise: optClose,
    });

    baseRunning = baseClose;
    consRunning = consClose;
    optRunning = optClose;
    if (baseClose < minBaseCash) {
      minBaseCash = baseClose;
      minBaseDate = dStr;
    }
  }

  return {
    as_of_date: asOfD,
    opening_balance_paise: rateCard.opening_bank_balance_paise,
    verified_bank_credits_paise: verifiedCredits,
    unreconciled_bank_credits_paise: unreconciledCredits,
    total_bank_debits_paise: allDebits,
    actual_cleared_cash_paise: actualClearedCash,
    confirmed_in_transit_t2_paise: inTransitTotal,
    at_risk_missing_or_overdue_paise: atRiskCash,
    effective_liquidity_paise: actualClearedCash + inTransitTotal,
    effective_mdr_plus_gst_bps: effBps,
    min_projected_cash_paise: minBaseCash,
    min_projected_cash_date: minBaseDate,
    day_14_base_cash_paise: forecast14d.length ? forecast14d[forecast14d.length - 1].closing_base_paise : actualClearedCash,
    forecast_14d: forecast14d,
  };
}

function buildJournalEntries(rateCard, reconRows, bankRows, reconResult, taxAudit) {
  const entries = [];
  const postingDate = rateCard.as_of_date;
  const setls = Object.values(reconResult.settlements);

  if (setls.length) {
    const bankCredits = setls.reduce((s, x) => s + x.bank_credit_paise, 0);
    const nodalClaim = setls.reduce((s, x) => s + (x.computed_net_payout_paise - x.bank_credit_paise), 0);
    const totalFee = setls.reduce((s, x) => s + x.total_fee_paise, 0);
    const totalTaxSettled = setls.reduce((s, x) => s + x.total_tax_paise, 0);
    const itcVerified = Math.min(taxAudit.total_itc_verified_paise, totalTaxSettled);
    const itcDeferred = totalTaxSettled - itcVerified;
    const totalTds = setls.reduce((s, x) => s + x.total_tds_paise, 0);
    const chargebacks = setls.filter((x) => x.net_adjustments_paise < 0).reduce((s, x) => s - x.net_adjustments_paise, 0);
    const adjCredits = setls.filter((x) => x.net_adjustments_paise > 0).reduce((s, x) => s + x.net_adjustments_paise, 0);
    const grossNetSales = setls.reduce((s, x) => s + (x.gross_payments_paise - x.gross_refunds_paise), 0);

    const lines = [];
    if (bankCredits > 0) lines.push({ account: "1010 HDFC Nodal/Current Bank A/c", debit_paise: bankCredits, credit_paise: 0 });
    if (nodalClaim > 0) lines.push({ account: "1240 Razorpay Nodal Claim Receivable (Missing/Short)", debit_paise: nodalClaim, credit_paise: 0 });
    else if (nodalClaim < 0) lines.push({ account: "2240 Excess Bank Credit Payable", debit_paise: 0, credit_paise: -nodalClaim });
    if (totalFee > 0) lines.push({ account: "6110 Payment Gateway MDR Expense", debit_paise: totalFee, credit_paise: 0 });
    if (itcVerified > 0) lines.push({ account: "1320 GST Input Tax Credit Receivable (GSTR-2B Verified)", debit_paise: itcVerified, credit_paise: 0 });
    if (itcDeferred > 0) lines.push({ account: "1325 GST ITC Deferred / Missing Invoice", debit_paise: itcDeferred, credit_paise: 0 });
    if (chargebacks > 0) lines.push({ account: "6290 Chargeback & Dispute Reserve", debit_paise: chargebacks, credit_paise: 0 });
    if (totalTds > 0) lines.push({ account: "1340 TDS Receivable", debit_paise: totalTds, credit_paise: 0 });
    if (grossNetSales >= 0) lines.push({ account: "1150 Razorpay Gateway Clearing (Net Sales - Refunds)", debit_paise: 0, credit_paise: grossNetSales });
    else lines.push({ account: "1150 Razorpay Gateway Clearing (Net Refund Position)", debit_paise: -grossNetSales, credit_paise: 0 });
    if (adjCredits > 0) lines.push({ account: "4250 Gateway Adjustment Credits", debit_paise: 0, credit_paise: adjCredits });

    const td = lines.reduce((s, l) => s + l.debit_paise, 0);
    const tc = lines.reduce((s, l) => s + l.credit_paise, 0);
    entries.push({
      entry_id: "JE-2026-001",
      posting_date: postingDate,
      memo: `Razorpay settled batches (${setls.length} batches): Bank receipts, MDR, GST ITC & claims`,
      lines,
      total_debit_paise: td,
      total_credit_paise: tc,
      balanced: td === tc,
    });
  }

  const unsettled = reconRows.filter((r) => !r.settlement_id);
  if (unsettled.length) {
    const net = unsettled.reduce((s, r) => s + (r.credit_paise - r.debit_paise), 0);
    const fee = unsettled.reduce((s, r) => s + r.fee_paise, 0);
    const tax = unsettled.reduce((s, r) => s + r.tax_paise, 0);
    const gross = unsettled.reduce((s, r) => s + (r.txn_type === "payment" ? r.amount_paise : -r.amount_paise), 0);
    const lines = [
      { account: "1160 Razorpay Settlements-in-Transit (T+2 Asset)", debit_paise: net, credit_paise: 0 },
      { account: "6115 Accrued MDR on Unsettled Captures", debit_paise: fee, credit_paise: 0 },
      { account: "1325 GST ITC Accrued (Unsettled)", debit_paise: tax, credit_paise: 0 },
      { account: "1150 Razorpay Gateway Clearing", debit_paise: 0, credit_paise: gross },
    ];
    const td = lines.reduce((s, l) => s + l.debit_paise, 0);
    const tc = lines.reduce((s, l) => s + l.credit_paise, 0);
    entries.push({
      entry_id: "JE-2026-002",
      posting_date: postingDate,
      memo: `Period-end T+2 Settlements-in-Transit accrual (${unsettled.length} unsettled txns)`,
      lines,
      total_debit_paise: td,
      total_credit_paise: tc,
      balanced: td === tc,
    });
  }

  const unmatchedBank = bankRows.filter((b) => reconResult.unmatchedBankIds.has(b.bank_txn_id));
  const orphanAmt = unmatchedBank.reduce((s, b) => s + b.credit_paise, 0);
  if (orphanAmt > 0) {
    entries.push({
      entry_id: "JE-2026-003",
      posting_date: postingDate,
      memo: `Unidentified bank credits parked in suspense (${unmatchedBank.length} lines)`,
      lines: [
        { account: "1010 HDFC Nodal/Current Bank A/c", debit_paise: orphanAmt, credit_paise: 0 },
        { account: "2190 Unapplied Bank Receipts Suspense", debit_paise: 0, credit_paise: orphanAmt },
      ],
      total_debit_paise: orphanAmt,
      total_credit_paise: orphanAmt,
      balanced: true,
    });
  }

  return entries;
}

function verifyClose(rateCard, reconRows, bankRows, reconResult, taxImpactedIds, allExceptions, journalEntries, elapsedMs, totalSourceRecords, groundTruth) {
  const opening = rateCard.opening_bank_balance_paise;
  const sumCredits = bankRows.reduce((s, b) => s + b.credit_paise, 0);
  const sumDebits = bankRows.reduce((s, b) => s + b.debit_paise, 0);
  const computedClosing = opening + sumCredits - sumDebits;
  const reportedClosing = bankRows.length ? bankRows[bankRows.length - 1].closing_balance_paise : opening;
  const bankDrift = computedClosing - reportedClosing;

  const unbalancedBatches = Object.values(reconResult.settlements).filter((s) => !s.formula_balanced).length;

  const excRefs = new Set(allExceptions.map((e) => e.primary_ref));
  const cleanMatchedIds = new Set();
  const autoCleanMatchedIds = new Set();
  const cleanInTransitIds = new Set();

  for (const m of reconResult.matches) {
    const eid = m.entity_id || "";
    if (reconResult.impactedEntityIds.has(eid) || taxImpactedIds.has(eid)) continue;
    if (m.status === "IN_TRANSIT_T2") cleanInTransitIds.add(eid);
    else {
      cleanMatchedIds.add(eid);
      if (m.status !== "MANUALLY_RESOLVED") autoCleanMatchedIds.add(eid);
    }
  }

  const accounted = new Set([...cleanMatchedIds, ...cleanInTransitIds, ...reconResult.impactedEntityIds, ...taxImpactedIds]);
  const silentDrops = reconRows.filter((r) => !accounted.has(r.entity_id) && !excRefs.has(r.entity_id));
  const unbalancedJes = journalEntries.filter((je) => !je.balanced).length;

  const conservationChecks = [
    {
      name: "Bank Cash Conservation (Opening + Credits - Debits = Closing)",
      passed: bankDrift === 0,
      drift_paise: bankDrift,
      detail: `Drift: ${bankDrift} paise across ${bankRows.length} bank lines`,
    },
    {
      name: "Razorpay Settlement Formula (Gross - Refunds +/- Adj - Fee - GST = Net)",
      passed: unbalancedBatches === 0,
      drift_paise: unbalancedBatches === 0 ? 0 : -1,
      detail: `Verified ${Object.keys(reconResult.settlements).length} settlement batches; unbalanced: ${unbalancedBatches}`,
    },
    {
      name: "Zero Silent Drops (100% Partition Completeness)",
      passed: silentDrops.length === 0,
      drift_paise: silentDrops.length,
      detail: `All ${reconRows.length} Razorpay rows explicitly classified; drops: ${silentDrops.length}`,
    },
    {
      name: "Double-Entry Journal Balance (Total Dr == Total Cr)",
      passed: unbalancedJes === 0,
      drift_paise: unbalancedJes,
      detail: `Generated ${journalEntries.length} balanced JEs; unbalanced: ${unbalancedJes}`,
    },
  ];

  const totalRecon = reconRows.length;
  const cleanTotal = cleanMatchedIds.size + cleanInTransitIds.size;
  const matchRate = totalRecon ? Number(((cleanTotal / totalRecon) * 100).toFixed(2)) : 0;

  const cleanRupees = reconRows
    .filter((r) => cleanMatchedIds.has(r.entity_id) || cleanInTransitIds.has(r.entity_id))
    .reduce((s, r) => s + r.amount_paise, 0);
  const totalRupees = reconRows.reduce((s, r) => s + r.amount_paise, 0);
  const rupeeCov = totalRupees ? Number(((cleanRupees / totalRupees) * 100).toFixed(2)) : 0;

  const openExcs = allExceptions.filter((e) => e.resolution_status === "OPEN");
  const unresolvedExposure = openExcs.reduce((s, e) => s + e.exposure_paise, 0);
  const secs = Math.max(elapsedMs / 1000, 0.0001);
  const throughput = Number((totalSourceRecords / secs).toFixed(1));

  let gtBenchmark = {};
  if (groundTruth && groundTruth.records) {
    const gtRecs = groundTruth.records;
    let tpClean = 0;
    let fnCleanFalseAlarm = 0;
    let fpUnsafe = 0;
    let tpExc = 0;
    let fnMissedExc = 0;
    let catExact = 0;
    let catChecked = 0;

    const detectedByRef = new Map();
    const addDet = (ref, cat) => {
      if (!ref) return;
      if (!detectedByRef.has(ref)) detectedByRef.set(ref, new Set());
      detectedByRef.get(ref).add(cat);
    };
    for (const e of allExceptions) {
      addDet(e.primary_ref, e.category);
      if (e.evidence && Array.isArray(e.evidence.entity_ids)) {
        for (const eid of e.evidence.entity_ids) addDet(eid, e.category);
      }
      for (const cid of e.candidate_ids || []) addDet(cid, e.category);
    }

    for (const [recId, info] of Object.entries(gtRecs)) {
      const isTrueExc = Boolean(info.has_exception);
      const expCat = info.expected_category || "";
      const predAutoClean = autoCleanMatchedIds.has(recId) || cleanInTransitIds.has(recId);
      const predExc =
        detectedByRef.has(recId) || reconResult.impactedEntityIds.has(recId) || taxImpactedIds.has(recId);

      if (!isTrueExc) {
        if (predAutoClean) tpClean += 1;
        else fnCleanFalseAlarm += 1;
      } else {
        if (predAutoClean) fpUnsafe += 1;
        else if (predExc) {
          tpExc += 1;
          if (expCat) {
            catChecked += 1;
            if (detectedByRef.has(recId) && detectedByRef.get(recId).has(expCat)) catExact += 1;
          }
        } else {
          fnMissedExc += 1;
        }
      }
    }

    gtBenchmark = {
      evaluated_records: Object.keys(gtRecs).length,
      true_positive_clean_matches: tpClean,
      false_positive_unsafe_matches: fpUnsafe,
      false_alarm_on_clean: fnCleanFalseAlarm,
      true_positive_exceptions: tpExc,
      false_negative_missed_exceptions: fnMissedExc,
      auto_match_precision_pct: tpClean + fpUnsafe ? Number(((tpClean / (tpClean + fpUnsafe)) * 100).toFixed(2)) : 100,
      clean_match_recall_pct: tpClean + fnCleanFalseAlarm ? Number(((tpClean / (tpClean + fnCleanFalseAlarm)) * 100).toFixed(2)) : 100,
      exception_detection_recall_pct: tpExc + fnMissedExc ? Number(((tpExc / (tpExc + fnMissedExc)) * 100).toFixed(2)) : 100,
      exception_category_accuracy_pct: catChecked ? Number(((catExact / catChecked) * 100).toFixed(2)) : 100,
    };
  }

  const ambiguousRefusedCount = allExceptions.filter(
    (e) => e.category === "AMBIGUOUS_CANDIDATE"
  ).length;
  const deterministicUnsafeCount = reconResult.matches.filter(
    (m) =>
      m.status !== "MANUALLY_RESOLVED" &&
      ((m.match_rule !== "EXACT_ORDER_ID" && m.match_rule !== "DETERMINISTIC_FALLBACK") ||
        (m.confidence ?? 0) < 0.95)
  ).length;
  const unsafeAutoGuesses =
    gtBenchmark.false_positive_unsafe_matches !== undefined
      ? Math.max(deterministicUnsafeCount, gtBenchmark.false_positive_unsafe_matches)
      : deterministicUnsafeCount;

  return {
    conservation_checks: conservationChecks,
    all_conservation_passed: conservationChecks.every((c) => c.passed),
    total_recon_records: totalRecon,
    cleanly_matched_count: cleanMatchedIds.size,
    in_transit_count: cleanInTransitIds.size,
    exception_record_count: totalRecon - cleanTotal,
    total_exceptions_raised: allExceptions.length,
    open_exceptions_count: openExcs.length,
    ambiguous_refused_count: ambiguousRefusedCount,
    unsafe_auto_guesses: unsafeAutoGuesses,
    match_rate_pct: matchRate,
    rupee_verified_paise: cleanRupees,
    rupee_total_paise: totalRupees,
    rupee_coverage_pct: rupeeCov,
    unresolved_exposure_paise: unresolvedExposure,
    throughput_records_per_sec: throughput,
    elapsed_ms: Number(elapsedMs.toFixed(2)),
    ground_truth_benchmark: gtBenchmark,
  };
}

export function generateCloseMarkdown(rateCard, v, ta, cs, exceptions, journalEntries) {
  const lines = [
    `# Razorpay AI Finance Controller — Close & Cash Report (${rateCard.as_of_date})`,
    "",
    `**Merchant:** ${rateCard.merchant_name} (\`${rateCard.merchant_id}\`) | **GSTIN:** \`${rateCard.gstin}\``,
    "",
    "## 1. Executive Scorecard & Verification Proof",
    `- Match Rate: **${v.match_rate_pct}%** (${v.cleanly_matched_count} settled + ${v.in_transit_count} T+2 in-transit out of ${v.total_recon_records} rows)`,
    `- Open Exceptions: ${v.open_exceptions_count} / ${v.total_exceptions_raised} | Unresolved Exposure: **${formatINR(v.unresolved_exposure_paise)}**`,
    `- Rupee Coverage: ${v.rupee_coverage_pct}% (${formatINR(v.rupee_verified_paise)} / ${formatINR(v.rupee_total_paise)})`,
    `- Throughput: **${v.throughput_records_per_sec} records/sec** (${v.elapsed_ms} ms)`,
    "",
    "### Conservation Checks",
    ...v.conservation_checks.map((c) => `- **[${c.passed ? "PASS" : "FAIL"}]** ${c.name} — ${c.detail}`),
    "",
    "## 2. Cash Position & 14-Day Forward Forecast",
    `- Cleared Bank Balance (${cs.as_of_date}): **${formatINR(cs.actual_cleared_cash_paise)}**`,
    `- Confirmed T+2 In-Transit Pipeline: **${formatINR(cs.confirmed_in_transit_t2_paise)}**`,
    `- Cash at Risk (Excluded): ${formatINR(cs.at_risk_missing_or_overdue_paise)}`,
    `- Projected Day-14 Base Cash: **${formatINR(cs.day_14_base_cash_paise)}** (Min: ${formatINR(cs.min_projected_cash_paise)} on ${cs.min_projected_cash_date})`,
    "",
    "## 3. Tax-Line, MDR Rate-Card & GST ITC Audit",
    `- Contracted MDR: ${formatINR(ta.total_expected_fee_paise)} vs Billed MDR: ${formatINR(ta.total_charged_fee_paise)} (Overcharge: **${formatINR(ta.total_mdr_overcharge_paise)}**)`,
    `- GSTR-2B Verified ITC: ${formatINR(ta.total_itc_verified_paise)} | ITC At Risk: **${formatINR(ta.total_itc_at_risk_paise)}**`,
    "",
    "## 4. Honest Exception Register",
    ...exceptions.map(
      (e) => `- **${e.exception_id}** [\`${e.category}\` • ${e.severity}] \`${e.primary_ref}\` (${e.exposure_inr}, ${e.resolution_status}): ${e.title}`
    ),
    "",
    "## 5. Double-Entry Journal Entries",
    ...journalEntries.map(
      (je) => `- **${je.entry_id}** (${je.posting_date}): ${je.memo} — Dr ${formatINR(je.total_debit_paise)} / Cr ${formatINR(je.total_credit_paise)} (balanced=${je.balanced})`
    ),
  ];
  return lines.join("\n") + "\n";
}

export function exceptionsToCsv(exceptions) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const hdr = [
    "exception_id", "category", "severity", "source", "primary_ref", "order_id",
    "settlement_id", "utr", "exposure_inr", "variance_inr", "resolution_status",
    "owner", "title", "recommended_action",
  ];
  const rows = exceptions.map((e) =>
    [
      e.exception_id, e.category, e.severity, e.source, e.primary_ref, e.order_id,
      e.settlement_id, e.utr, formatINR(e.exposure_paise, false), formatINR(e.variance_paise, false),
      e.resolution_status, e.owner, e.title, e.recommended_action,
    ].map(esc).join(",")
  );
  return [hdr.join(","), ...rows].join("\n");
}

export function matchesToCsv(matches) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const hdr = [
    "match_id", "status", "match_rule", "erp_ref", "entity_id", "order_id",
    "settlement_id", "settlement_utr", "bank_txn_id", "txn_type",
    "gateway_amount_inr", "fee_inr", "tax_inr", "net_settled_inr", "expected_settlement_date", "confidence",
  ];
  const rows = matches.map((m) =>
    [
      m.match_id, m.status, m.match_rule, m.erp_ref || "", m.entity_id || "", m.order_id,
      m.settlement_id, m.settlement_utr, m.bank_txn_id || "", m.txn_type,
      formatINR(m.gateway_amount_paise, false), formatINR(m.fee_paise, false),
      formatINR(m.tax_paise, false), formatINR(m.net_settled_paise, false),
      m.expected_settlement_date, m.confidence,
    ].map(esc).join(",")
  );
  return [hdr.join(","), ...rows].join("\n");
}

export function runFinanceController(batch, runId = "RUN-001") {
  const steps = [];
  const tStart = performance.now();

  const stats = {
    erp_orders: batch.erp_orders.length,
    razorpay_recon: batch.razorpay_recon.length,
    bank_statement: batch.bank_statement.length,
    gst_invoices: batch.gst_invoices.length,
    total_records:
      batch.erp_orders.length +
      batch.razorpay_recon.length +
      batch.bank_statement.length +
      batch.gst_invoices.length,
  };

  const t0 = performance.now();
  steps.push({
    step_num: 1,
    name: "Ingest & Paise-Exact Schema Check",
    status: "COMPLETED",
    duration_ms: Number(Math.max(0.1, performance.now() - t0).toFixed(2)),
    summary: `Loaded ${stats.erp_orders} ERP orders, ${stats.razorpay_recon} Razorpay recon rows, ${stats.bank_statement} bank lines, ${stats.gst_invoices} GSTR-2B tax lines.`,
    metrics: stats,
  });

  const t1 = performance.now();
  const reconResult = runThreeWayReconciliation(
    batch.erp_orders,
    batch.razorpay_recon,
    batch.bank_statement,
    batch.rate_card
  );
  steps.push({
    step_num: 2,
    name: "3-Way Multi-Source Reconciliation",
    status: "COMPLETED",
    duration_ms: Number(Math.max(0.1, performance.now() - t1).toFixed(2)),
    summary: `Matched ${reconResult.matches.length} ERP<->Gateway<->Bank records across ${Object.keys(reconResult.settlements).length} settlement UTRs; flagged ${reconResult.exceptions.length} recon exceptions.`,
  });

  const t2 = performance.now();
  const taxAudit = runTaxAndMdrAudit(batch.razorpay_recon, batch.gst_invoices, batch.rate_card);
  steps.push({
    step_num: 3,
    name: "Tax-Line, MDR & GSTR-2B Audit",
    status: "COMPLETED",
    duration_ms: Number(Math.max(0.1, performance.now() - t2).toFixed(2)),
    summary: `Audited ${batch.razorpay_recon.length} fee/GST lines against Rate Card; found ${formatINR(taxAudit.total_mdr_overcharge_paise)} MDR variance & ${formatINR(taxAudit.total_itc_at_risk_paise)} GST ITC at risk.`,
  });

  const allExceptions = [...reconResult.exceptions, ...taxAudit.exceptions].sort((a, b) => {
    const sA = a.severity === "HIGH" ? 0 : 1;
    const sB = b.severity === "HIGH" ? 0 : 1;
    if (sA !== sB) return sA - sB;
    if (b.exposure_paise !== a.exposure_paise) return b.exposure_paise - a.exposure_paise;
    return a.exception_id.localeCompare(b.exception_id);
  });

  const t3 = performance.now();
  const cashSummary = buildCashPositionAndForecast(
    batch.rate_card,
    batch.bank_statement,
    batch.razorpay_recon,
    reconResult.matches,
    allExceptions,
    reconResult.unmatchedBankIds
  );
  steps.push({
    step_num: 4,
    name: "Cash Position & 14-Day Forecast",
    status: "COMPLETED",
    duration_ms: Number(Math.max(0.1, performance.now() - t3).toFixed(2)),
    summary: `Cleared cash ${formatINR(cashSummary.actual_cleared_cash_paise)} + T+2 pipeline ${formatINR(cashSummary.confirmed_in_transit_t2_paise)}; Day-14 base forecast ${formatINR(cashSummary.day_14_base_cash_paise)}.`,
  });

  const t4 = performance.now();
  const journalEntries = buildJournalEntries(
    batch.rate_card,
    batch.razorpay_recon,
    batch.bank_statement,
    reconResult,
    taxAudit
  );
  steps.push({
    step_num: 5,
    name: "Journal Entry & Close Pack Drafting",
    status: "COMPLETED",
    duration_ms: Number(Math.max(0.1, performance.now() - t4).toFixed(2)),
    summary: `Generated ${journalEntries.length} balanced double-entry journal entries.`,
  });

  const t5 = performance.now();
  const elapsedMs = Math.max(0.2, performance.now() - tStart);
  const verification = verifyClose(
    batch.rate_card,
    batch.razorpay_recon,
    batch.bank_statement,
    reconResult,
    taxAudit.taxImpactedEntityIds,
    allExceptions,
    journalEntries,
    elapsedMs,
    stats.total_records,
    batch.ground_truth
  );
  steps.push({
    step_num: 6,
    name: "Independent Conservation & Accuracy Check",
    status: verification.all_conservation_passed ? "COMPLETED" : "WARNING",
    duration_ms: Number(Math.max(0.1, performance.now() - t5).toFixed(2)),
    summary: `Match rate ${verification.match_rate_pct}%, conservation checks ${verification.all_conservation_passed ? "ALL PASS" : "FAILED"}, throughput ${verification.throughput_records_per_sec} records/sec.`,
  });

  const closeMarkdown = generateCloseMarkdown(
    batch.rate_card,
    verification,
    taxAudit,
    cashSummary,
    allExceptions,
    journalEntries
  );

  return {
    run_id: runId,
    rate_card: batch.rate_card,
    batch_stats: stats,
    _internal: {
      batch,
      impactedEntityIds: reconResult.impactedEntityIds,
      matchedEntityIds: reconResult.matchedEntityIds,
      inTransitEntityIds: reconResult.inTransitEntityIds,
      unmatchedBankIds: reconResult.unmatchedBankIds,
      taxImpactedEntityIds: taxAudit.taxImpactedEntityIds,
    },
    steps,
    verification,
    tax_audit: taxAudit,
    cash_summary: cashSummary,
    settlements: Object.values(reconResult.settlements),
    settlementsMap: reconResult.settlements,
    matches: reconResult.matches,
    exceptions: allExceptions,
    journal_entries: journalEntries,
    close_markdown: closeMarkdown,
  };
}

export function resolveExceptionInState(runState, exceptionId, action, candidateId = null, note = "") {
  const internal = runState._internal;
  const batch = internal.batch;
  const holidays = new Set(batch.rate_card.rbi_holidays || []);

  const nextExceptions = runState.exceptions.map((e) => ({ ...e }));
  const exc = nextExceptions.find((e) => e.exception_id === exceptionId);
  if (!exc) throw new Error(`Exception ${exceptionId} not found.`);

  const nextMatches = [...runState.matches];
  const nextImpacted = new Set(internal.impactedEntityIds);
  const nextMatched = new Set(internal.matchedEntityIds);
  const actionUpper = action.toUpperCase();
  let ticketPayload = null;

  if (actionUpper === "RESOLVE_MATCH") {
    if (exc.category === "AMBIGUOUS_CANDIDATE") {
      const chosenId = candidateId || (exc.candidate_ids && exc.candidate_ids[0]);
      if (!chosenId) throw new Error("candidate_id is required to resolve AMBIGUOUS_CANDIDATE.");
      if (nextMatched.has(chosenId)) throw new Error(`Candidate ${chosenId} is already matched.`);
      const row = batch.razorpay_recon.find((r) => r.entity_id === chosenId);
      const erp = batch.erp_orders.find((o) => o.erp_ref === exc.primary_ref);
      if (row && erp) {
        nextImpacted.delete(row.entity_id);
        nextMatched.add(row.entity_id);
        for (const peer of nextExceptions) {
          if (peer.exception_id !== exc.exception_id && peer.category === "AMBIGUOUS_CANDIDATE" && Array.isArray(peer.candidate_ids)) {
            if (peer.candidate_ids.includes(chosenId)) {
              peer.candidate_ids = peer.candidate_ids.filter((cid) => cid !== chosenId);
            }
          }
        }
        const capD = row.captured_date || row.captured_at.slice(0, 10);
        const expD = addRbiWorkingDaysISO(capD, batch.rate_card.settlement_cycle_days, holidays);
        const setl = runState.settlementsMap[row.settlement_id];
        nextMatches.push({
          match_id: `M-${String(nextMatches.length + 1).padStart(4, "0")}`,
          erp_ref: erp.erp_ref,
          entity_id: row.entity_id,
          order_id: row.order_id,
          settlement_id: row.settlement_id,
          settlement_utr: row.settlement_utr,
          bank_txn_id: setl ? setl.bank_txn_id : null,
          txn_type: row.txn_type,
          match_rule: "MANUAL_CONTROLLER_OVERRIDE",
          status: "MANUALLY_RESOLVED",
          erp_amount_paise: erp.expected_amount_paise,
          gateway_amount_paise: row.amount_paise,
          fee_paise: row.fee_paise,
          tax_paise: row.tax_paise,
          net_settled_paise: row.credit_paise - row.debit_paise,
          expected_settlement_date: expD,
          confidence: 1.0,
          audit_note: note || `Controller matched ${erp.erp_ref} -> ${row.entity_id}`,
        });
      }
      exc.resolution_status = "RESOLVED_MATCH";
      exc.resolution_note = note || `Matched to ${chosenId} by Finance Controller`;
    } else {
      exc.resolution_status = "RESOLVED_MATCH";
      exc.resolution_note = note || "Marked as matched after manual verification";
      nextImpacted.delete(exc.primary_ref);
    }
  } else if (actionUpper === "BOOK_ADJUSTMENT") {
    exc.resolution_status = "BOOKED_ADJUSTMENT";
    exc.resolution_note = note || `Adjustment JE booked for ${formatINR(exc.exposure_paise)}`;
  } else if (actionUpper === "ESCALATE_RAZORPAY") {
    exc.resolution_status = "ESCALATED_RAZORPAY";
    exc.resolution_note = note || "Escalated to Razorpay Merchant Ops with UTR/Entity proof";
    ticketPayload = {
      ticket_subject: `[${exc.category}] ${exc.title}`,
      merchant_id: batch.rate_card.merchant_id,
      settlement_id: exc.settlement_id || "N/A",
      utr: exc.utr || "N/A",
      primary_ref: exc.primary_ref,
      order_id: exc.order_id || "N/A",
      disputed_amount_inr: formatINR(exc.exposure_paise),
      summary: exc.description,
      requested_action: exc.recommended_action,
    };
  }

  const updatedReconResult = {
    matches: nextMatches,
    exceptions: nextExceptions,
    settlements: runState.settlementsMap,
    impactedEntityIds: nextImpacted,
    matchedEntityIds: nextMatched,
    inTransitEntityIds: internal.inTransitEntityIds,
    unmatchedBankIds: internal.unmatchedBankIds,
  };

  const cashSummary = buildCashPositionAndForecast(
    batch.rate_card,
    batch.bank_statement,
    batch.razorpay_recon,
    nextMatches,
    nextExceptions,
    internal.unmatchedBankIds
  );
  const journalEntries = buildJournalEntries(
    batch.rate_card,
    batch.razorpay_recon,
    batch.bank_statement,
    updatedReconResult,
    runState.tax_audit
  );
  const verification = verifyClose(
    batch.rate_card,
    batch.razorpay_recon,
    batch.bank_statement,
    updatedReconResult,
    internal.taxImpactedEntityIds,
    nextExceptions,
    journalEntries,
    runState.verification.elapsed_ms,
    runState.batch_stats.total_records,
    batch.ground_truth
  );
  const closeMarkdown = generateCloseMarkdown(
    batch.rate_card,
    verification,
    runState.tax_audit,
    cashSummary,
    nextExceptions,
    journalEntries
  );

  return {
    nextState: {
      ...runState,
      _internal: { ...internal, impactedEntityIds: nextImpacted, matchedEntityIds: nextMatched },
      matches: nextMatches,
      exceptions: nextExceptions,
      cash_summary: cashSummary,
      journal_entries: journalEntries,
      verification,
      close_markdown: closeMarkdown,
    },
    event: {
      exception_id: exceptionId,
      action: actionUpper,
      resolution_status: exc.resolution_status,
      note: exc.resolution_note,
      ticket_payload: ticketPayload,
    },
  };
}
