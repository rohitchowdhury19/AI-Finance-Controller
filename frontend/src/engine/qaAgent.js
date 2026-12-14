/** Tool-grounded Settlement & Finance-Ops Q&A Agent running cleanly inside React. */

import { formatINR } from "./models.js";

const ID_RE = /\b(pay_[A-Za-z0-9]+|rfnd_[A-Za-z0-9]+|adj_[A-Za-z0-9]+|setl_[A-Za-z0-9]+|order_Rzp\d+|ERP-INV-\d+|RZP-GST-[A-Za-z0-9-]+|HDFC-\d+|RZPX\d+|MISC\d+|EXC-\d+|TAX-\d+|M-\d+)\b/gi;
const DATE_ISO_RE = /\b(20\d{2}-\d{2}-\d{2})\b/;
const MONTH_DAY_RE = /\b(dec|december|nov|november|jan|january)\s+(\d{1,2})\b/i;

function extractDate(q) {
  const iso = q.match(DATE_ISO_RE);
  if (iso) return iso[1];
  const md = q.match(MONTH_DAY_RE);
  if (md) {
    const map = { nov: "11", november: "11", dec: "12", december: "12", jan: "01", january: "01" };
    const mon = map[md[1].toLowerCase()];
    const day = String(Number(md[2])).padStart(2, "0");
    const year = mon === "01" ? "2027" : "2026";
    return `${year}-${mon}-${day}`;
  }
  return null;
}

function inferCategory(qLow) {
  if (qLow.includes("ambiguous") || qLow.includes("same amount")) return "AMBIGUOUS_CANDIDATE";
  if (qLow.includes("missing bank") || qLow.includes("never hit") || qLow.includes("bank credit missing")) return "BANK_CREDIT_MISSING";
  if (qLow.includes("short")) return "BANK_SHORT_CREDIT";
  if (qLow.includes("orphan bank") || qLow.includes("unidentified bank")) return "ORPHAN_BANK_CREDIT";
  if (qLow.includes("orphan") || qLow.includes("payment link")) return "ORPHAN_GATEWAY_TXN";
  if (qLow.includes("chargeback") || qLow.includes("dispute")) return "CHARGEBACK_DISPUTE_HOLD";
  if (qLow.includes("overdue") || qLow.includes("stuck")) return "SETTLEMENT_OVERDUE";
  if (qLow.includes("duplicate")) return "DUPLICATE_ERP_ENTRY";
  if (qLow.includes("amount mismatch") || qLow.includes("partial capture")) return "AMOUNT_MISMATCH";
  return null;
}

export function answerFinanceQuestion(runState, question) {
  const q = (question || "").trim();
  const qLow = q.toLowerCase();
  const toolCalls = [];
  const citations = [];
  const batch = runState._internal.batch;

  // 1. Specific Entity / Settlement / Exception ID Lookup
  const ids = [...new Set(q.match(ID_RE) || [])];
  if (ids.length > 0) {
    const sections = [];
    for (const rawId of ids.slice(0, 4)) {
      const targetLow = rawId.toLowerCase();
      let res = null;
      const setl = runState.settlements.find(
        (s) => s.settlement_id.toLowerCase() === targetLow || s.settlement_utr.toLowerCase() === targetLow
      );
      if (setl) {
        const relExcs = runState.exceptions.filter(
          (e) => e.settlement_id.toLowerCase() === setl.settlement_id.toLowerCase() || e.utr.toLowerCase() === setl.settlement_utr.toLowerCase()
        );
        res = { kind: "SETTLEMENT_BATCH", settlement: setl, exceptions: relExcs };
        const lines = [
          `### Settlement Batch \`${setl.settlement_id}\` (UTR \`${setl.settlement_utr}\`)`,
          `- Status: \`${setl.bank_status}\` | Settled Date: ${setl.settled_at} | Entities: ${setl.entity_count}`,
          `- Settlement Formula: Gross Payments ${formatINR(setl.gross_payments_paise)} - Refunds ${formatINR(setl.gross_refunds_paise)} + Adj ${formatINR(setl.net_adjustments_paise)} - MDR ${formatINR(setl.total_fee_paise)} - GST ${formatINR(setl.total_tax_paise)} = Net Payout ${formatINR(setl.computed_net_payout_paise)} (balanced: ${setl.formula_balanced})`,
          `- Bank Credit: ${formatINR(setl.bank_credit_paise)} (Bank Ref ${setl.bank_txn_id || "NONE"} | Variance ${formatINR(setl.bank_variance_paise)})`,
        ];
        if (relExcs.length) {
          lines.push("- Linked Exceptions:");
          relExcs.forEach((e) => lines.push(`  - ${e.exception_id} (${e.category}): ${e.description}`));
        }
        sections.push(lines.join("\n"));
      } else {
        const exc = runState.exceptions.find((e) => e.exception_id.toLowerCase() === targetLow);
        if (exc) {
          res = { kind: "EXCEPTION", exception: exc };
          sections.push(
            `### Exception ${exc.exception_id} — ${exc.title}\n- Category: ${exc.category} | Severity: ${exc.severity} | Status: ${exc.resolution_status}\n- Exposure: ${exc.exposure_inr} | Order: ${exc.order_id || "N/A"} | Settlement: ${exc.settlement_id || "N/A"}\n- Finding: ${exc.description}\n- Recommended Action (${exc.owner}): ${exc.recommended_action}`
          );
        } else {
          const reconRows = batch.razorpay_recon.filter((r) => [r.entity_id, r.order_id, r.settlement_utr].some((x) => (x || "").toLowerCase() === targetLow));
          const erpOrders = batch.erp_orders.filter((o) => [o.erp_ref, o.order_id].some((x) => (x || "").toLowerCase() === targetLow));
          const bankRows = batch.bank_statement.filter((b) => [b.bank_txn_id, b.utr].some((x) => (x || "").toLowerCase() === targetLow));
          const gstInvoices = (batch.gst_invoices || []).filter((g) => [g.tax_invoice_id, g.settlement_id].some((x) => (x || "").toLowerCase() === targetLow));
          const matches = runState.matches.filter((m) => [m.match_id, m.entity_id, m.erp_ref, m.order_id].some((x) => (x || "").toLowerCase() === targetLow));
          const relExcs = runState.exceptions.filter(
            (e) =>
              [e.primary_ref, e.order_id, e.settlement_id, e.utr].some((x) => (x || "").toLowerCase() === targetLow) ||
              (e.candidate_ids || []).includes(rawId)
          );
          res = { kind: "ENTITY_TRACE", recon_rows: reconRows, erp_orders: erpOrders, bank_rows: bankRows, gst_invoices: gstInvoices, matches, exceptions: relExcs };
          const lines = [`### Forensic Trace for ${rawId}`];
          matches.forEach((m) =>
            lines.push(`- Match ${m.match_id} (${m.status} via ${m.match_rule}): ERP ${m.erp_ref} <-> Gateway ${m.entity_id} (${formatINR(m.gateway_amount_paise)}) -> Settlement ${m.settlement_id || "IN_TRANSIT"} -> Bank ${m.bank_txn_id || "PENDING"}`)
          );
          reconRows.forEach((r) =>
            lines.push(`- Razorpay Recon ${r.entity_id}: ${r.txn_type} ${formatINR(r.amount_paise)} via ${r.method}, Fee ${formatINR(r.fee_paise)}, GST ${formatINR(r.tax_paise)}, Settlement ${r.settlement_id || "UNSETTLED"}`)
          );
          erpOrders.forEach((o) =>
            lines.push(`- ERP ${o.erp_ref}: ${o.txn_type} ${formatINR(o.expected_amount_paise)} (${o.method}) on ${o.captured_date}, order ${o.order_id || "MISSING"}`)
          );
          bankRows.forEach((b) =>
            lines.push(`- Bank ${b.bank_txn_id}: ${b.value_date} Credit ${formatINR(b.credit_paise)} UTR ${b.utr} (${b.narration})`)
          );
          gstInvoices.forEach((g) =>
            lines.push(`- GST Invoice ${g.tax_invoice_id}: Settlement ${g.settlement_id}, Taxable MDR ${formatINR(g.taxable_fee_paise)}, GST ${formatINR(g.total_gst_paise)} (${g.gstr2b_status})`)
          );
          relExcs.forEach((e) => lines.push(`- Exception ${e.exception_id} [${e.category}]: ${e.description}`));
          if (lines.length === 1) lines.push("No matching records found in current batch.");
          sections.push(lines.join("\n"));
        }
      }
      toolCalls.push({ tool: "lookup_entity", args: { id: rawId }, result: res });
      citations.push(rawId);
    }
    return { question: q, answer: sections.join("\n\n"), tool_calls: toolCalls, citations };
  }

  // 2. Executive Close Summary / Match Rate / Precision / Throughput
  const catFilter = inferCategory(qLow);
  if (catFilter === null && /(summarize|summary|match rate|precision|recall|throughput|scorecard)/.test(qLow)) {
    const v = runState.verification;
    const cs = runState.cash_summary;
    const gt = v.ground_truth_benchmark || {};
    const res = {
      total_recon_records: v.total_recon_records,
      match_rate_pct: v.match_rate_pct,
      cleanly_matched_count: v.cleanly_matched_count,
      in_transit_count: v.in_transit_count,
      open_exceptions_count: v.open_exceptions_count,
      unresolved_exposure_paise: v.unresolved_exposure_paise,
      all_conservation_passed: v.all_conservation_passed,
      throughput_records_per_sec: v.throughput_records_per_sec,
      actual_cleared_cash_paise: cs.actual_cleared_cash_paise,
      confirmed_in_transit_t2_paise: cs.confirmed_in_transit_t2_paise,
      ground_truth_benchmark: gt,
    };
    toolCalls.push({ tool: "batch_metrics", args: {}, result: res });
    const lines = [
      "### Finance Controller Close Summary",
      `- Match Rate: ${v.match_rate_pct}% (${v.cleanly_matched_count} settled clean + ${v.in_transit_count} T+2 in-transit out of ${v.total_recon_records} Razorpay records)`,
      `- Open Exceptions: ${v.open_exceptions_count} items totaling ${formatINR(v.unresolved_exposure_paise)} exposure`,
      `- Accounting Conservation: ${v.all_conservation_passed ? "ALL PASS" : "FAIL"} | Throughput: ${v.throughput_records_per_sec} records/sec`,
      `- Cash: Cleared ${formatINR(cs.actual_cleared_cash_paise)} + T+2 Pipeline ${formatINR(cs.confirmed_in_transit_t2_paise)}`,
    ];
    if (gt.auto_match_precision_pct !== undefined) {
      lines.push(
        `- Benchmark vs Ground Truth: Precision ${gt.auto_match_precision_pct}% (${gt.false_positive_unsafe_matches} unsafe guesses), Exception Recall ${gt.exception_detection_recall_pct}%`
      );
    }
    return { question: q, answer: lines.join("\n"), tool_calls: toolCalls, citations: [runState.run_id] };
  }

  // 3. Cash Position & Forecast
  if (/(cash|forecast|liquidity|balance|holiday|in-transit|t\+2|outflow|minimum|runway)/.test(qLow)) {
    const targetDate = extractDate(q);
    const cs = runState.cash_summary;
    const td = targetDate ? cs.forecast_14d.find((d) => d.date === targetDate) || null : null;
    const holidaysInWindow = cs.forecast_14d.filter((d) => !d.is_working_day).map((d) => ({ date: d.date, reason: d.holiday_reason }));
    const res = {
      as_of_date: cs.as_of_date,
      actual_cleared_cash_paise: cs.actual_cleared_cash_paise,
      confirmed_in_transit_t2_paise: cs.confirmed_in_transit_t2_paise,
      at_risk_missing_or_overdue_paise: cs.at_risk_missing_or_overdue_paise,
      min_projected_cash_paise: cs.min_projected_cash_paise,
      min_projected_cash_date: cs.min_projected_cash_date,
      day_14_base_cash_paise: cs.day_14_base_cash_paise,
      target_day: td,
      holidays_in_window: holidaysInWindow,
    };
    toolCalls.push({ tool: "cash_position_and_forecast", args: { target_date: targetDate }, result: res });
    const lines = [
      `### Cash Position & 14-Day Forecast (as of ${cs.as_of_date})`,
      `- Actual Cleared Bank Cash: ${formatINR(cs.actual_cleared_cash_paise)}`,
      `- Confirmed T+2 Settlements in Transit: ${formatINR(cs.confirmed_in_transit_t2_paise)}`,
      `- Cash at Risk (Missing/Short/Overdue): ${formatINR(cs.at_risk_missing_or_overdue_paise)} (excluded from Base forecast)`,
      `- 14-Day Minimum Projected Cash (Base): ${formatINR(cs.min_projected_cash_paise)} on ${cs.min_projected_cash_date}`,
      `- Day-14 Base Closing Cash: ${formatINR(cs.day_14_base_cash_paise)}`,
    ];
    if (td) {
      lines.push(
        `\n#### Forecast Detail for ${td.date} (${td.holiday_reason})`,
        `- Opening: ${formatINR(td.opening_cash_paise)} | Confirmed T+2: ${formatINR(td.confirmed_t2_settlements_paise)} | Projected Net: ${formatINR(td.projected_new_settlements_paise)}`,
        `- Refund Drag: -${formatINR(td.projected_refund_drag_paise)} | Outflows: -${formatINR(td.scheduled_outflows_paise)}`,
        `- Closing Bands: Conservative ${formatINR(td.closing_conservative_paise)} | Base ${formatINR(td.closing_base_paise)} | Optimistic ${formatINR(td.closing_optimistic_paise)}`
      );
    } else if (targetDate) {
      lines.push(`- Note: ${targetDate} is outside the 14-day forecast horizon.`);
    }
    if (holidaysInWindow.length) {
      lines.push(`- Non-Settlement Bank Days in Horizon: ${holidaysInWindow.map((h) => `${h.date} (${h.reason})`).join(", ")}`);
    }
    return { question: q, answer: lines.join("\n"), tool_calls: toolCalls, citations: [cs.as_of_date] };
  }

  // 4. Tax / MDR / GST / ITC
  if (/(mdr|fee|gst|itc|gstr|tax|rate card|overcharge|billing)/.test(qLow)) {
    const ta = runState.tax_audit;
    const res = {
      total_charged_fee_paise: ta.total_charged_fee_paise,
      total_expected_fee_paise: ta.total_expected_fee_paise,
      total_mdr_overcharge_paise: ta.total_mdr_overcharge_paise,
      total_gst_deducted_paise: ta.total_gst_deducted_paise,
      total_itc_verified_paise: ta.total_itc_verified_paise,
      total_itc_at_risk_paise: ta.total_itc_at_risk_paise,
      method_breakdown: ta.method_breakdown,
      tax_exceptions: ta.exceptions,
    };
    toolCalls.push({ tool: "tax_and_mdr_summary", args: {}, result: res });
    const lines = [
      "### Tax-Line, MDR Rate Card & GST ITC Audit",
      `- Contracted MDR Expected: ${formatINR(ta.total_expected_fee_paise)}`,
      `- Actual MDR Billed: ${formatINR(ta.total_charged_fee_paise)} (MDR Overcharge: ${formatINR(ta.total_mdr_overcharge_paise)})`,
      `- Total 18% GST Deducted on MDR: ${formatINR(ta.total_gst_deducted_paise)}`,
      `- GSTR-2B Verified ITC: ${formatINR(ta.total_itc_verified_paise)} | ITC At Risk: ${formatINR(ta.total_itc_at_risk_paise)}`,
      "- Flagged Tax & MDR Exceptions:",
      ...ta.exceptions.map((e) => `  - ${e.exception_id} (${e.category}): ${e.title} — ${e.exposure_inr}`),
    ];
    return { question: q, answer: lines.join("\n"), tool_calls: toolCalls, citations: ta.exceptions.map((e) => e.exception_id) };
  }

  // 5. Exceptions
  if (catFilter !== null || /(exception|unresolved|could not resolve|ambiguous|flagged|refused|missing|short|orphan|chargeback|dispute|overdue|duplicate|mismatch|risk|exposure)/.test(qLow)) {
    const items = catFilter ? runState.exceptions.filter((e) => e.category === catFilter) : runState.exceptions;
    const byCat = {};
    items.forEach((e) => {
      if (!byCat[e.category]) byCat[e.category] = { count: 0, exposure_paise: 0 };
      byCat[e.category].count += 1;
      byCat[e.category].exposure_paise += e.exposure_paise;
    });
    const res = {
      filter_category: catFilter,
      total_count: items.length,
      open_count: items.filter((e) => e.resolution_status === "OPEN").length,
      total_exposure_paise: items.reduce((s, e) => s + e.exposure_paise, 0),
      by_category: byCat,
      items,
    };
    toolCalls.push({ tool: "query_exceptions", args: { category: catFilter }, result: res });
    const lines = [
      `### Honest Exception Register${catFilter ? ` (${catFilter})` : ""}`,
      `- Total Exceptions: ${res.total_count} (${res.open_count} open) | Total Exposure: ${formatINR(res.total_exposure_paise)}`,
      ...Object.entries(byCat)
        .sort((a, b) => b[1].exposure_paise - a[1].exposure_paise)
        .map(([c, st]) => `  - ${c}: ${st.count} item(s), exposure ${formatINR(st.exposure_paise)}`),
      "- Top Items:",
      ...items.slice(0, 8).map((e) => `  - ${e.exception_id} [${e.category}] ${e.primary_ref} (${e.exposure_inr}): ${e.title}`),
    ];
    return { question: q, answer: lines.join("\n"), tool_calls: toolCalls, citations: items.slice(0, 6).map((e) => e.exception_id) };
  }

  // 5. Settlement batches
  if (/(settlement|utr|batch|payout|bank)/.test(qLow)) {
    const batches = runState.settlements;
    const anomalous = batches.filter((b) => b.bank_status !== "BANK_MATCHED");
    const res = { total_batches: batches.length, bank_matched: batches.length - anomalous.length, anomalous_batches: anomalous };
    toolCalls.push({ tool: "list_settlement_batches", args: {}, result: res });
    const lines = [
      `### Razorpay Settlement Batches (${batches.length} batches, ${res.bank_matched} matched to Bank)`,
      "- Anomalous Batches Requiring Action:",
      ...anomalous.map(
        (b) => `  - ${b.settlement_id} (UTR ${b.settlement_utr}): ${b.bank_status}, expected ${formatINR(b.computed_net_payout_paise)}, bank received ${formatINR(b.bank_credit_paise)} (variance ${formatINR(b.bank_variance_paise)})`
      ),
    ];
    return { question: q, answer: lines.join("\n"), tool_calls: toolCalls, citations: anomalous.map((b) => b.settlement_id) };
  }

  // 6. Default Executive Summary
  const v = runState.verification;
  const cs = runState.cash_summary;
  const gt = v.ground_truth_benchmark || {};
  const res = {
    total_recon_records: v.total_recon_records,
    match_rate_pct: v.match_rate_pct,
    cleanly_matched_count: v.cleanly_matched_count,
    in_transit_count: v.in_transit_count,
    open_exceptions_count: v.open_exceptions_count,
    unresolved_exposure_paise: v.unresolved_exposure_paise,
    all_conservation_passed: v.all_conservation_passed,
    throughput_records_per_sec: v.throughput_records_per_sec,
    actual_cleared_cash_paise: cs.actual_cleared_cash_paise,
    confirmed_in_transit_t2_paise: cs.confirmed_in_transit_t2_paise,
    ground_truth_benchmark: gt,
  };
  toolCalls.push({ tool: "batch_metrics", args: {}, result: res });
  const lines = [
    "### Finance Controller Close Summary",
    `- Match Rate: ${v.match_rate_pct}% (${v.cleanly_matched_count} settled clean + ${v.in_transit_count} T+2 in-transit out of ${v.total_recon_records} Razorpay records)`,
    `- Open Exceptions: ${v.open_exceptions_count} items totaling ${formatINR(v.unresolved_exposure_paise)} exposure`,
    `- Accounting Conservation: ${v.all_conservation_passed ? "ALL PASS" : "FAIL"} | Throughput: ${v.throughput_records_per_sec} records/sec`,
    `- Cash: Cleared ${formatINR(cs.actual_cleared_cash_paise)} + T+2 Pipeline ${formatINR(cs.confirmed_in_transit_t2_paise)}`,
  ];
  if (gt.auto_match_precision_pct !== undefined) {
    lines.push(
      `- Benchmark vs Ground Truth: Precision ${gt.auto_match_precision_pct}% (${gt.false_positive_unsafe_matches} unsafe guesses), Exception Recall ${gt.exception_detection_recall_pct}%`
    );
  }
  return { question: q, answer: lines.join("\n"), tool_calls: toolCalls, citations: [runState.run_id] };
}
