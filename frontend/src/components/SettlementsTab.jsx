import React, { useMemo, useState } from "react";
import { matchesToCsv } from "../engine/controller.js";
import { formatINR } from "../engine/models.js";
import { downloadTextFile } from "./OverviewTab.jsx";

export default function SettlementsTab({ runState, externalQuery, onQueryChange }) {
  const [localQuery, setLocalQuery] = useState("");
  const query = externalQuery !== undefined ? externalQuery : localQuery;
  const setQuery = onQueryChange || setLocalQuery;
  const { settlements, matches } = runState;

  const filteredMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return matches.slice(0, 200);
    return matches
      .filter((m) =>
        [m.match_id, m.status, m.erp_ref, m.entity_id, m.order_id, m.settlement_id, m.settlement_utr]
          .join(" ")
          .toLowerCase()
          .includes(q)
      )
      .slice(0, 200);
  }, [matches, query]);

  return (
    <section className="tab-panel">
      <div className="card">
        <div className="card-header">
          <h2>Razorpay Settlement Batches (Formula & Bank UTR Proof)</h2>
          <span className="mono-tag">Payments - Refunds +/- Adj - MDR - GST = Bank Credit</span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Settlement ID</th>
                <th>Bank UTR</th>
                <th>Settled Date</th>
                <th>Txns</th>
                <th className="num">Gross Pay</th>
                <th className="num">Refunds</th>
                <th className="num">Adj</th>
                <th className="num">MDR + GST</th>
                <th className="num">Expected Net</th>
                <th className="num">Bank Credit</th>
                <th>Bank Status</th>
              </tr>
            </thead>
            <tbody>
              {settlements.map((s) => (
                <tr key={s.settlement_id}>
                  <td className="mono">{s.settlement_id}</td>
                  <td className="mono">{s.settlement_utr}</td>
                  <td>{s.settled_at}</td>
                  <td className="num">{s.entity_count}</td>
                  <td className="num">{formatINR(s.gross_payments_paise)}</td>
                  <td className="num">{formatINR(s.gross_refunds_paise)}</td>
                  <td className="num">{formatINR(s.net_adjustments_paise)}</td>
                  <td className="num">{formatINR(s.total_fee_paise + s.total_tax_paise)}</td>
                  <td className="num">
                    <strong>{formatINR(s.computed_net_payout_paise)}</strong>
                  </td>
                  <td className="num">{formatINR(s.bank_credit_paise)}</td>
                  <td>
                    <span className={`check-badge ${s.bank_status === "BANK_MATCHED" ? "pass" : "fail"}`}>
                      {s.bank_status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card mt-16">
        <div className="card-header">
          <h2>3-Way Matched Transaction Ledger</h2>
          <div className="inline-controls">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search order_id, pay_id, UTR, ERP ref..."
            />
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => downloadTextFile("matched_ledger.csv", matchesToCsv(matches), "text/csv")}
            >
              Export CSV
            </button>
          </div>
        </div>
        <div className="table-wrap max-h-420">
          <table className="data-table">
            <thead>
              <tr>
                <th>Match ID</th>
                <th>Status</th>
                <th>Rule</th>
                <th>ERP Ref</th>
                <th>Razorpay ID</th>
                <th>Order ID</th>
                <th>Settlement / UTR</th>
                <th className="num">Gross</th>
                <th className="num">MDR</th>
                <th className="num">GST</th>
                <th className="num">Net</th>
              </tr>
            </thead>
            <tbody>
              {filteredMatches.map((m) => (
                <tr key={m.match_id}>
                  <td className="mono">{m.match_id}</td>
                  <td>
                    <span className={`check-badge ${m.status.includes("BANK_") ? "fail" : "pass"}`}>
                      {m.status}
                    </span>
                  </td>
                  <td className="mono">{m.match_rule}</td>
                  <td className="mono">{m.erp_ref || ""}</td>
                  <td className="mono">{m.entity_id || ""}</td>
                  <td className="mono">{m.order_id}</td>
                  <td className="mono">{m.settlement_id || "IN_TRANSIT"}</td>
                  <td className="num">{formatINR(m.gateway_amount_paise)}</td>
                  <td className="num">{formatINR(m.fee_paise)}</td>
                  <td className="num">{formatINR(m.tax_paise)}</td>
                  <td className="num">{formatINR(m.net_settled_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
