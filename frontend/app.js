/* Razorpay AI Finance Controller Workbench Client */

let APP_STATE = null;
let ACTIVE_EXC_FILTER = "ALL";
let SELECTED_EXC_ID = null;

function formatINR(paise) {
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
  return `${sign}₹${s}.${String(rem).padStart(2, "0")}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.hidden = false;
  setTimeout(() => {
    t.hidden = true;
  }, 3200);
}

async function fetchState() {
  const res = await fetch("/api/state");
  APP_STATE = await res.json();
  renderAll();
}

async function runSyntheticBatch() {
  const target = Number(document.getElementById("batchSizeSelect").value);
  const seed = Number(document.getElementById("seedInput").value) || 42;
  const btn = document.getElementById("runBatchBtn");
  btn.disabled = true;
  btn.textContent = "Running...";
  try {
    const res = await fetch("/api/run-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seed, target_records: target }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Batch failed");
    APP_STATE = data;
    SELECTED_EXC_ID = null;
    ACTIVE_EXC_FILTER = "ALL";
    renderAll();
    showToast(`Closed ${data.verification.total_recon_records} Razorpay records at ${data.verification.throughput_records_per_sec} rec/sec`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Run Close Loop";
  }
}

function renderAll() {
  if (!APP_STATE) return;
  renderHeaderAndKPIs();
  renderOverview();
  renderExceptions();
  renderSettlementsAndLedger();
  renderTaxAudit();
  renderCashForecast();
  renderQAAndExports();
}

function renderHeaderAndKPIs() {
  const { rate_card, verification: v, cash_summary: cs, tax_audit: ta, batch_stats } = APP_STATE;
  document.getElementById("merchantBanner").textContent =
    `${rate_card.merchant_name} (${rate_card.merchant_id}) • As of ${rate_card.as_of_date} • ${batch_stats.total_records} source records`;

  const consPill = document.getElementById("conservationPill");
  consPill.textContent = v.all_conservation_passed ? "CONSERVATION: 0 DRIFT PASS" : "CONSERVATION: CHECK FAIL";
  consPill.className = `status-pill ${v.all_conservation_passed ? "pass" : "fail"}`;

  const gt = v.ground_truth_benchmark || {};
  const precPill = document.getElementById("precisionPill");
  if (gt.auto_match_precision_pct !== undefined) {
    precPill.textContent = `PRECISION: ${gt.auto_match_precision_pct}% (${gt.false_positive_unsafe_matches} UNSAFE)`;
  } else {
    precPill.textContent = "CUSTOM BATCH (NO ORACLE)";
  }

  document.getElementById("kpiMatchRate").textContent = `${v.match_rate_pct}%`;
  document.getElementById("kpiMatchSub").textContent =
    `${v.cleanly_matched_count} settled + ${v.in_transit_count} T+2 / ${v.total_recon_records} txns`;

  document.getElementById("kpiPrecision").textContent =
    gt.auto_match_precision_pct !== undefined ? `${gt.auto_match_precision_pct}%` : "N/A";
  document.getElementById("kpiPrecisionSub").textContent =
    gt.exception_detection_recall_pct !== undefined
      ? `Exc Recall: ${gt.exception_detection_recall_pct}% • ${gt.false_positive_unsafe_matches} unsafe`
      : "Custom CSV run";

  document.getElementById("kpiExceptions").textContent = `${v.open_exceptions_count} / ${v.total_exceptions_raised}`;
  document.getElementById("kpiExposure").textContent = `Open Exposure: ${formatINR(v.unresolved_exposure_paise)}`;
  document.getElementById("excTabBadge").textContent = String(v.open_exceptions_count);

  document.getElementById("kpiCash").textContent = formatINR(cs.actual_cleared_cash_paise);
  document.getElementById("kpiCashSub").textContent = `+ ${formatINR(cs.confirmed_in_transit_t2_paise)} T+2 in transit`;

  const totalTaxLeak = ta.total_mdr_overcharge_paise + ta.total_itc_at_risk_paise;
  document.getElementById("kpiTax").textContent = formatINR(totalTaxLeak);
  document.getElementById("kpiTaxSub").textContent =
    `MDR +${formatINR(ta.total_mdr_overcharge_paise)} • ITC risk ${formatINR(ta.total_itc_at_risk_paise)}`;

  document.getElementById("kpiThroughput").textContent = `${Math.round(v.throughput_records_per_sec).toLocaleString()} rec/s`;
  document.getElementById("kpiLatency").textContent = `${v.elapsed_ms} ms (${batch_stats.total_records} total rows)`;
}

function renderOverview() {
  const { steps, verification: v, journal_entries, run_id } = APP_STATE;
  document.getElementById("runIdTag").textContent = run_id;

  document.getElementById("agentStepsList").innerHTML = steps
    .map(
      (s) => `
      <div class="step-item">
        <div class="step-num">${s.step_num}</div>
        <div class="step-body">
          <div class="step-top">
            <span>${escapeHtml(s.name)}</span>
            <span class="step-ms">${s.duration_ms} ms</span>
          </div>
          <div class="step-summary">${escapeHtml(s.summary)}</div>
        </div>
      </div>`
    )
    .join("");

  const total = Math.max(v.total_recon_records, 1);
  const wClean = ((v.cleanly_matched_count / total) * 100).toFixed(1);
  const wTransit = ((v.in_transit_count / total) * 100).toFixed(1);
  const wExc = Math.max(0, 100 - Number(wClean) - Number(wTransit)).toFixed(1);

  document.getElementById("reconFunnel").innerHTML = `
    <div class="funnel-bar">
      <div class="funnel-seg" style="width:${wClean}%;background:#0d9464;">${v.cleanly_matched_count}</div>
      <div class="funnel-seg" style="width:${wTransit}%;background:#2b84ea;">${v.in_transit_count}</div>
      <div class="funnel-seg" style="width:${wExc}%;background:#cf2e3a;">${v.exception_record_count}</div>
    </div>
    <div class="funnel-legend">
      <span><span class="dot" style="background:#0d9464"></span>Settled & 3-Way Verified (${wClean}%)</span>
      <span><span class="dot" style="background:#2b84ea"></span>Verified T+2 In-Transit (${wTransit}%)</span>
      <span><span class="dot" style="background:#cf2e3a"></span>Exception / Refused (${wExc}%)</span>
    </div>`;

  document.getElementById("conservationChecks").innerHTML = v.conservation_checks
    .map(
      (c) => `
      <div class="check-row">
        <div>
          <strong>${escapeHtml(c.name)}</strong>
          <div class="muted">${escapeHtml(c.detail)}</div>
        </div>
        <span class="check-badge ${c.passed ? "pass" : "fail"}">${c.passed ? "PASS" : "FAIL"}</span>
      </div>`
    )
    .join("");

  const gt = v.ground_truth_benchmark || {};
  const oracleEl = document.getElementById("oracleMetrics");
  if (gt.evaluated_records) {
    oracleEl.innerHTML = `
      <div class="oracle-box"><div class="o-lbl">Precision</div><div class="o-val">${gt.auto_match_precision_pct}%</div></div>
      <div class="oracle-box"><div class="o-lbl">Clean Recall</div><div class="o-val">${gt.clean_match_recall_pct}%</div></div>
      <div class="oracle-box"><div class="o-lbl">Exc Recall</div><div class="o-val">${gt.exception_detection_recall_pct}%</div></div>
      <div class="oracle-box"><div class="o-lbl">Category Acc</div><div class="o-val">${gt.exception_category_accuracy_pct}%</div></div>
    `;
  } else {
    oracleEl.innerHTML = `<div class="muted">Ground-truth benchmark is available on synthetic batches.</div>`;
  }

  document.getElementById("journalEntriesBox").innerHTML = journal_entries
    .map(
      (je) => `
      <div class="je-card">
        <div class="je-head">
          <strong>${escapeHtml(je.entry_id)} <span class="muted">(${je.posting_date})</span></strong>
          <span class="check-badge ${je.balanced ? "pass" : "fail"}">${je.balanced ? "BALANCED" : "UNBALANCED"}</span>
        </div>
        <div class="muted" style="margin-bottom:6px">${escapeHtml(je.memo)}</div>
        <table class="je-lines">
          <thead><tr><th>Account</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
          <tbody>
            ${je.lines
              .map(
                (l) => `<tr>
                  <td>${escapeHtml(l.account)}</td>
                  <td class="num">${l.debit_paise ? formatINR(l.debit_paise) : ""}</td>
                  <td class="num">${l.credit_paise ? formatINR(l.credit_paise) : ""}</td>
                </tr>`
              )
              .join("")}
            <tr style="font-weight:700;background:#f4f7fc">
              <td>Total</td>
              <td class="num">${formatINR(je.total_debit_paise)}</td>
              <td class="num">${formatINR(je.total_credit_paise)}</td>
            </tr>
          </tbody>
        </table>
      </div>`
    )
    .join("");
}

function renderExceptions() {
  const excs = APP_STATE.exceptions;
  const counts = { ALL: excs.length };
  excs.forEach((e) => {
    counts[e.category] = (counts[e.category] || 0) + 1;
  });

  const filterBar = document.getElementById("excCategoryFilters");
  filterBar.innerHTML = Object.entries(counts)
    .map(
      ([cat, cnt]) => `
      <button class="chip ${ACTIVE_EXC_FILTER === cat ? "active" : ""}" data-cat="${escapeHtml(cat)}">
        ${escapeHtml(cat)} (${cnt})
      </button>`
    )
    .join("");

  filterBar.querySelectorAll(".chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      ACTIVE_EXC_FILTER = btn.dataset.cat;
      renderExceptions();
    });
  });

  const filtered =
    ACTIVE_EXC_FILTER === "ALL" ? excs : excs.filter((e) => e.category === ACTIVE_EXC_FILTER);

  if (!SELECTED_EXC_ID && filtered.length) {
    SELECTED_EXC_ID = filtered[0].exception_id;
  } else if (filtered.length && !filtered.some((e) => e.exception_id === SELECTED_EXC_ID)) {
    SELECTED_EXC_ID = filtered[0].exception_id;
  }

  const listEl = document.getElementById("excList");
  listEl.innerHTML = filtered.length
    ? filtered
        .map(
          (e) => `
        <div class="exc-row ${e.exception_id === SELECTED_EXC_ID ? "selected" : ""}" data-id="${escapeHtml(e.exception_id)}">
          <div class="exc-row-top">
            <span class="mono"><strong>${escapeHtml(e.exception_id)}</strong> • ${escapeHtml(e.category)}</span>
            <span>
              <span class="sev-tag sev-${e.severity}">${e.severity}</span>
              <span class="sev-tag res-${e.resolution_status}">${e.resolution_status}</span>
            </span>
          </div>
          <div style="font-weight:600;font-size:12.5px">${escapeHtml(e.title)}</div>
          <div class="muted" style="display:flex;justify-content:space-between;margin-top:2px">
            <span>Ref: ${escapeHtml(e.primary_ref)}</span>
            <strong style="font-family:var(--mono)">${escapeHtml(e.exposure_inr)}</strong>
          </div>
        </div>`
        )
        .join("")
    : `<div class="empty-state">No exceptions in this filter.</div>`;

  listEl.querySelectorAll(".exc-row").forEach((row) => {
    row.addEventListener("click", () => {
      SELECTED_EXC_ID = row.dataset.id;
      renderExceptions();
    });
  });

  const sel = excs.find((e) => e.exception_id === SELECTED_EXC_ID);
  const detailEl = document.getElementById("excDetail");
  if (!sel) {
    detailEl.innerHTML = `<div class="empty-state">Select an exception to inspect evidence.</div>`;
    return;
  }

  let candidateButtons = "";
  if (sel.category === "AMBIGUOUS_CANDIDATE" && sel.candidate_ids.length && sel.resolution_status === "OPEN") {
    candidateButtons = `
      <div style="margin-top:8px">
        <div class="muted" style="margin-bottom:5px"><strong>Disambiguate Candidate:</strong> Pick verified Razorpay payment after checking customer VPA:</div>
        <div class="action-buttons">
          ${sel.candidate_ids
            .map(
              (cid) =>
                `<button class="btn btn-sm btn-emerald" onclick="resolveException('${escapeHtml(sel.exception_id)}','RESOLVE_MATCH','${escapeHtml(cid)}')">Match → ${escapeHtml(cid)}</button>`
            )
            .join("")}
        </div>
      </div>`;
  }

  detailEl.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">
      <div>
        <span class="mono-tag">${escapeHtml(sel.exception_id)} • ${escapeHtml(sel.source)}</span>
        <h3 style="margin:6px 0 4px">${escapeHtml(sel.title)}</h3>
      </div>
      <span class="sev-tag res-${sel.resolution_status}">${sel.resolution_status}</span>
    </div>
    <p style="margin:6px 0 10px">${escapeHtml(sel.description)}</p>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px">
      <div class="oracle-box"><div class="o-lbl">Exposure</div><div class="o-val" style="font-size:14px">${escapeHtml(sel.exposure_inr)}</div></div>
      <div class="oracle-box"><div class="o-lbl">Settlement / UTR</div><div class="o-val" style="font-size:12px">${escapeHtml(sel.settlement_id || sel.utr || "N/A")}</div></div>
      <div class="oracle-box"><div class="o-lbl">Owner</div><div class="o-val" style="font-size:13px">${escapeHtml(sel.owner)}</div></div>
    </div>
    <div class="muted" style="margin-bottom:5px"><strong>Recommended Action:</strong> ${escapeHtml(sel.recommended_action)}</div>
    <div class="muted" style="margin-bottom:4px"><strong>Forensic Evidence Payload:</strong></div>
    <pre class="evidence-box">${escapeHtml(JSON.stringify(sel.evidence, null, 2))}</pre>
    <div class="action-box">
      <strong>Human-in-the-Loop Controller Action</strong>
      ${sel.resolution_note ? `<div class="muted" style="margin-top:4px;color:var(--emerald)"><strong>Resolution Note:</strong> ${escapeHtml(sel.resolution_note)}</div>` : ""}
      ${candidateButtons}
      ${
        sel.resolution_status === "OPEN"
          ? `<div class="action-buttons">
              ${sel.category !== "AMBIGUOUS_CANDIDATE" ? `<button class="btn btn-sm btn-emerald" onclick="resolveException('${escapeHtml(sel.exception_id)}','RESOLVE_MATCH')">Verify & Mark Matched</button>` : ""}
              <button class="btn btn-sm btn-secondary" onclick="resolveException('${escapeHtml(sel.exception_id)}','BOOK_ADJUSTMENT')">Book Adjustment JE</button>
              <button class="btn btn-sm btn-danger" onclick="resolveException('${escapeHtml(sel.exception_id)}','ESCALATE_RAZORPAY')">Draft Razorpay Support Ticket</button>
            </div>`
          : ""
      }
      <div id="ticketOutput"></div>
    </div>`;
}

window.resolveException = async function (exceptionId, action, candidateId = null) {
  try {
    const res = await fetch("/api/exceptions/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ exception_id: exceptionId, action, candidate_id: candidateId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Resolution failed");
    APP_STATE = data.state;
    renderAll();
    if (data.event.ticket_payload) {
      const box = document.getElementById("ticketOutput");
      if (box) {
        box.innerHTML = `<div class="muted" style="margin-top:8px"><strong>Generated Razorpay Support Ticket:</strong></div><pre class="evidence-box">${escapeHtml(JSON.stringify(data.event.ticket_payload, null, 2))}</pre>`;
      }
    }
    showToast(`${exceptionId} updated to ${data.event.resolution_status}`);
  } catch (err) {
    showToast(err.message);
  }
};

function renderSettlementsAndLedger() {
  const tbody = document.querySelector("#settlementsTable tbody");
  tbody.innerHTML = APP_STATE.settlements
    .map((s) => {
      const statusCls = s.bank_status === "BANK_MATCHED" ? "pass" : "fail";
      return `
        <tr>
          <td class="mono">${escapeHtml(s.settlement_id)}</td>
          <td class="mono">${escapeHtml(s.settlement_utr)}</td>
          <td>${escapeHtml(s.settled_at)}</td>
          <td class="num">${s.entity_count}</td>
          <td class="num">${formatINR(s.gross_payments_paise)}</td>
          <td class="num">${formatINR(s.gross_refunds_paise)}</td>
          <td class="num">${formatINR(s.net_adjustments_paise)}</td>
          <td class="num">${formatINR(s.total_fee_paise + s.total_tax_paise)}</td>
          <td class="num"><strong>${formatINR(s.computed_net_payout_paise)}</strong></td>
          <td class="num">${formatINR(s.bank_credit_paise)}</td>
          <td><span class="check-badge ${statusCls}">${escapeHtml(s.bank_status)}</span></td>
        </tr>`;
    })
    .join("");

  renderLedgerRows();
}

function renderLedgerRows() {
  const q = (document.getElementById("ledgerSearchInput").value || "").trim().toLowerCase();
  const rows = APP_STATE.matches.filter(
    (m) =>
      !q ||
      [m.match_id, m.status, m.erp_ref, m.entity_id, m.order_id, m.settlement_id, m.settlement_utr]
        .join(" ")
        .toLowerCase()
        .includes(q)
  );
  const tbody = document.querySelector("#matchedLedgerTable tbody");
  tbody.innerHTML = rows
    .slice(0, 200)
    .map(
      (m) => `
      <tr>
        <td class="mono">${escapeHtml(m.match_id)}</td>
        <td><span class="check-badge ${m.status.includes("BANK_") ? "fail" : "pass"}">${escapeHtml(m.status)}</span></td>
        <td class="mono">${escapeHtml(m.match_rule)}</td>
        <td class="mono">${escapeHtml(m.erp_ref || "")}</td>
        <td class="mono">${escapeHtml(m.entity_id || "")}</td>
        <td class="mono">${escapeHtml(m.order_id)}</td>
        <td class="mono">${escapeHtml(m.settlement_id || "IN_TRANSIT")}</td>
        <td class="num">${formatINR(m.gateway_amount_paise)}</td>
        <td class="num">${formatINR(m.fee_paise)}</td>
        <td class="num">${formatINR(m.tax_paise)}</td>
        <td class="num">${formatINR(m.net_settled_paise)}</td>
      </tr>`
    )
    .join("");
}

function renderTaxAudit() {
  const { rate_card, tax_audit: ta } = APP_STATE;
  document.getElementById("rateCardPills").innerHTML = Object.entries(rate_card.mdr_bps)
    .map(([k, bps]) => `<span class="mono-tag">${escapeHtml(k)}: ${(bps / 100).toFixed(2)}%</span>`)
    .concat(`<span class="mono-tag">GST: ${(rate_card.gst_bps / 100).toFixed(0)}%</span>`)
    .join("");

  document.querySelector("#mdrBreakdownTable tbody").innerHTML = ta.method_breakdown
    .map(
      (m) => `
      <tr>
        <td><strong>${escapeHtml(m.instrument)}</strong></td>
        <td class="num">${m.count}</td>
        <td class="num">${formatINR(m.gross_paise)}</td>
        <td class="num">${formatINR(m.expected_fee_paise)}</td>
        <td class="num">${formatINR(m.charged_fee_paise)}</td>
        <td class="num" style="color:${m.variance_paise ? "var(--crimson)" : "var(--emerald)"};font-weight:700">${formatINR(m.variance_paise)}</td>
        <td class="num">${formatINR(m.gst_paise)}</td>
      </tr>`
    )
    .join("");

  document.getElementById("itcBadge").textContent =
    `Verified: ${formatINR(ta.total_itc_verified_paise)} | At Risk: ${formatINR(ta.total_itc_at_risk_paise)}`;

  document.querySelector("#gstr2bTable tbody").innerHTML = ta.gstr2b_reconciliation
    .map(
      (g) => `
      <tr>
        <td class="mono">${escapeHtml(g.settlement_id)}</td>
        <td>${escapeHtml(g.settled_at)}</td>
        <td class="mono">${escapeHtml(g.invoice_id || "MISSING")}</td>
        <td class="num">${formatINR(g.recon_fee_paise)}</td>
        <td class="num">${formatINR(g.recon_gst_paise)}</td>
        <td class="num">${formatINR(g.invoice_gst_paise)}</td>
        <td class="num">${formatINR(g.variance_paise)}</td>
        <td><span class="check-badge ${g.gstr2b_status === "ITC_VERIFIED" ? "pass" : "fail"}">${escapeHtml(g.gstr2b_status)}</span></td>
      </tr>`
    )
    .join("");
}

function renderCashForecast() {
  const cs = APP_STATE.cash_summary;
  document.getElementById("cashBridgeGrid").innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Opening Balance</div><div class="kpi-value">${formatINR(cs.opening_balance_paise)}</div></div>
    <div class="kpi-card"><div class="kpi-label">Verified Bank Credits</div><div class="kpi-value emerald">+${formatINR(cs.verified_bank_credits_paise)}</div><div class="kpi-sub">Unreconciled: ${formatINR(cs.unreconciled_bank_credits_paise)}</div></div>
    <div class="kpi-card"><div class="kpi-label">Cleared Bank Cash</div><div class="kpi-value navy">${formatINR(cs.actual_cleared_cash_paise)}</div></div>
    <div class="kpi-card"><div class="kpi-label">Confirmed T+2 Float</div><div class="kpi-value" style="color:var(--rzp-blue)">+${formatINR(cs.confirmed_in_transit_t2_paise)}</div></div>
    <div class="kpi-card"><div class="kpi-label">Cash at Risk (Excluded)</div><div class="kpi-value crimson">${formatINR(cs.at_risk_missing_or_overdue_paise)}</div></div>
    <div class="kpi-card"><div class="kpi-label">Day-14 Base Forecast</div><div class="kpi-value emerald">${formatINR(cs.day_14_base_cash_paise)}</div><div class="kpi-sub">Min: ${formatINR(cs.min_projected_cash_paise)} (${cs.min_projected_cash_date})</div></div>
  `;

  renderCashSVGChart(cs.forecast_14d);

  document.querySelector("#forecastTable tbody").innerHTML = cs.forecast_14d
    .map(
      (d) => `
      <tr style="${!d.is_working_day ? "background:#f8f9fc;color:var(--muted)" : ""}">
        <td class="mono">${escapeHtml(d.date)}</td>
        <td>${escapeHtml(d.holiday_reason)}</td>
        <td class="num">${formatINR(d.opening_cash_paise)}</td>
        <td class="num" style="color:var(--rzp-blue)">${formatINR(d.confirmed_t2_settlements_paise)}</td>
        <td class="num">${formatINR(d.projected_new_settlements_paise)}</td>
        <td class="num">-${formatINR(d.projected_refund_drag_paise)}</td>
        <td class="num" style="color:${d.scheduled_outflows_paise ? "var(--crimson)" : "inherit"}">-${formatINR(d.scheduled_outflows_paise)}</td>
        <td class="num">${formatINR(d.closing_conservative_paise)}</td>
        <td class="num"><strong>${formatINR(d.closing_base_paise)}</strong></td>
        <td class="num">${formatINR(d.closing_optimistic_paise)}</td>
      </tr>`
    )
    .join("");
}

function renderCashSVGChart(days) {
  const container = document.getElementById("cashChartContainer");
  if (!days || !days.length) {
    container.innerHTML = "";
    return;
  }
  const W = 980;
  const H = 260;
  const padL = 86;
  const padR = 24;
  const padT = 20;
  const padB = 42;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = days.flatMap((d) => [
    d.closing_conservative_paise,
    d.closing_base_paise,
    d.closing_optimistic_paise,
  ]);
  const minV = Math.min(...vals) * 0.94;
  const maxV = Math.max(...vals) * 1.04;
  const rangeV = Math.max(maxV - minV, 1);

  const xAt = (i) => padL + (i / Math.max(days.length - 1, 1)) * plotW;
  const yAt = (v) => padT + plotH - ((v - minV) / rangeV) * plotH;

  const linePath = (key) =>
    days.map((d, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(d[key]).toFixed(1)}`).join(" ");

  const areaBand =
    days.map((d, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(d.closing_optimistic_paise).toFixed(1)}`).join(" ") +
    " " +
    days
      .slice()
      .reverse()
      .map((d, i) => `L${xAt(days.length - 1 - i).toFixed(1)},${yAt(d.closing_conservative_paise).toFixed(1)}`)
      .join(" ") +
    " Z";

  const holidayBars = days
    .map((d, i) =>
      !d.is_working_day
        ? `<rect x="${(xAt(i) - 18).toFixed(1)}" y="${padT}" width="36" height="${plotH}" fill="#fef3c7" opacity="0.65"></rect>`
        : ""
    )
    .join("");

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((t) => {
      const val = minV + t * rangeV;
      const y = yAt(val).toFixed(1);
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="3,3"/>
              <text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" font-size="10.5" fill="#5b6b82" font-family="monospace">${formatINR(val).replace(/\.00$/, "")}</text>`;
    })
    .join("");

  const xLabels = days
    .map(
      (d, i) =>
        `<text x="${xAt(i).toFixed(1)}" y="${H - 16}" text-anchor="middle" font-size="10" fill="${d.is_working_day ? "#475569" : "#b45309"}">${d.date.slice(5)}</text>`
    )
    .join("");

  const dots = days
    .map(
      (d, i) =>
        `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(d.closing_base_paise).toFixed(1)}" r="4" fill="#2b84ea" stroke="#fff" stroke-width="1.5">
          <title>${d.date} (${d.holiday_reason})\nBase: ${formatINR(d.closing_base_paise)}\nConservative: ${formatINR(d.closing_conservative_paise)}\nOptimistic: ${formatINR(d.closing_optimistic_paise)}</title>
        </circle>`
    )
    .join("");

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" width="100%" style="max-height:280px">
      ${holidayBars}
      ${gridLines}
      <path d="${areaBand}" fill="#3395ff" opacity="0.14"/>
      <path d="${linePath("closing_conservative_paise")}" fill="none" stroke="#94a3b8" stroke-width="1.6" stroke-dasharray="4,4"/>
      <path d="${linePath("closing_optimistic_paise")}" fill="none" stroke="#0d9464" stroke-width="1.6" stroke-dasharray="4,4"/>
      <path d="${linePath("closing_base_paise")}" fill="none" stroke="#2b84ea" stroke-width="3"/>
      ${dots}
      ${xLabels}
    </svg>
    <div class="funnel-legend" style="margin-top:6px">
      <span><span class="dot" style="background:#2b84ea"></span>Base Forecast</span>
      <span><span class="dot" style="background:#0d9464"></span>Optimistic (incl. Recovery)</span>
      <span><span class="dot" style="background:#94a3b8"></span>Conservative Stress</span>
      <span><span class="dot" style="background:#f59e0b"></span>Shaded: Bank Holiday / 2nd Sat / Sun (No Settlement)</span>
    </div>`;
}

function renderQAAndExports() {
  document.getElementById("closeMdPreview").textContent = APP_STATE.close_markdown || "";
  const missingBatch = APP_STATE.settlements.find((s) => s.bank_status === "BANK_CREDIT_MISSING");
  const prompts = [
    "Summarize match rate, precision, and open exceptions",
    missingBatch ? `Explain settlement ${missingBatch.settlement_id}` : "Show settlement batches with bank discrepancies",
    "Which UPI payments are flagged ambiguous and why?",
    "Break down MDR overcharges and GST ITC at risk",
    "What is our projected cash position on 2026-12-15 and RBI holidays?",
  ];

  const box = document.getElementById("qaQuickPrompts");
  box.innerHTML = prompts
    .map((p) => `<button type="button" class="chip" data-q="${escapeHtml(p)}">${escapeHtml(p)}</button>`)
    .join("");
  box.querySelectorAll(".chip").forEach((b) => {
    b.addEventListener("click", () => askQuestion(b.dataset.q));
  });
}

async function askQuestion(questionText) {
  const hist = document.getElementById("qaHistory");
  const userDiv = document.createElement("div");
  userDiv.className = "qa-msg user";
  userDiv.textContent = questionText;
  hist.appendChild(userDiv);
  hist.scrollTop = hist.scrollHeight;

  try {
    const res = await fetch("/api/qa", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: questionText }),
    });
    const data = await res.json();
    const agentDiv = document.createElement("div");
    agentDiv.className = "qa-msg agent";
    const toolsStr = (data.tool_calls || [])
      .map((tc) => `${tc.tool}(${JSON.stringify(tc.args)})`)
      .join(" • ");
    agentDiv.innerHTML = `
      <pre class="qa-answer-body">${escapeHtml(data.answer || data.error)}</pre>
      <div class="qa-tools">
        <details>
          <summary>Verified Tool Trace: ${escapeHtml(toolsStr)}</summary>
          <pre class="evidence-box" style="margin-top:6px">${escapeHtml(JSON.stringify(data.tool_calls, null, 2))}</pre>
        </details>
      </div>`;
    hist.appendChild(agentDiv);
    hist.scrollTop = hist.scrollHeight;
  } catch (err) {
    showToast(err.message);
  }
}

function setupEventHandlers() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  document.getElementById("runBatchBtn").addEventListener("click", runSyntheticBatch);
  document.getElementById("ledgerSearchInput").addEventListener("input", renderLedgerRows);

  document.getElementById("qaForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = document.getElementById("qaInput");
    const q = inp.value.trim();
    if (!q) return;
    inp.value = "";
    askQuestion(q);
  });

  // Upload CSV Modal
  const modal = document.getElementById("uploadModal");
  document.getElementById("openUploadBtn").addEventListener("click", () => (modal.hidden = false));
  document.getElementById("closeUploadBtn").addEventListener("click", () => (modal.hidden = true));

  modal.querySelectorAll('input[type="file"]').forEach((inp) => {
    inp.addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      document.getElementById(inp.dataset.target).value = await file.text();
    });
  });

  document.getElementById("submitCustomBatchBtn").addEventListener("click", async () => {
    try {
      const res = await fetch("/api/upload-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          erp_orders_csv: document.getElementById("csvErp").value,
          razorpay_recon_csv: document.getElementById("csvRecon").value,
          bank_statement_csv: document.getElementById("csvBank").value,
          gst_invoices_csv: document.getElementById("csvGst").value,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed");
      APP_STATE = data;
      modal.hidden = true;
      renderAll();
      showToast("Custom CSV batch reconciled!");
    } catch (err) {
      showToast(err.message);
    }
  });
}

setupEventHandlers();
fetchState();
