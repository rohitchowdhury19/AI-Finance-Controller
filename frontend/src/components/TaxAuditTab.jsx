import React from "react";
import { formatINR } from "../engine/models.js";

export default function TaxAuditTab({ runState }) {
  const { rate_card: rateCard, tax_audit: ta } = runState;

  return (
    <section className="tab-panel">
      <div className="card">
        <div className="card-header">
          <h2>Contracted Merchant Rate Card vs Billed MDR Audit</h2>
          <div className="pill-row">
            {Object.entries(rateCard.mdr_bps).map(([k, bps]) => (
              <span className="mono-tag" key={k}>
                {k}: {(bps / 100).toFixed(2)}%
              </span>
            ))}
            <span className="mono-tag">GST: {(rateCard.gst_bps / 100).toFixed(0)}%</span>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Payment Instrument</th>
                <th className="num">Count</th>
                <th className="num">Gross Volume</th>
                <th className="num">Expected MDR</th>
                <th className="num">Charged MDR</th>
                <th className="num">MDR Variance</th>
                <th className="num">18% GST Charged</th>
              </tr>
            </thead>
            <tbody>
              {ta.method_breakdown.map((m) => (
                <tr key={m.instrument}>
                  <td>
                    <strong>{m.instrument}</strong>
                  </td>
                  <td className="num">{m.count}</td>
                  <td className="num">{formatINR(m.gross_paise)}</td>
                  <td className="num">{formatINR(m.expected_fee_paise)}</td>
                  <td className="num">{formatINR(m.charged_fee_paise)}</td>
                  <td
                    className="num"
                    style={{
                      color: m.variance_paise ? "var(--crimson)" : "var(--emerald)",
                      fontWeight: 700,
                    }}
                  >
                    {formatINR(m.variance_paise)}
                  </td>
                  <td className="num">{formatINR(m.gst_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card mt-16">
        <div className="card-header">
          <h2>GSTR-2B Input Tax Credit (ITC) Settlement Reconciliation (SAC 998599)</h2>
          <span className="mono-tag">
            Verified: {formatINR(ta.total_itc_verified_paise)} | At Risk:{" "}
            {formatINR(ta.total_itc_at_risk_paise)}
          </span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Settlement ID</th>
                <th>Date</th>
                <th>Tax Invoice ID</th>
                <th className="num">Taxable MDR Fee</th>
                <th className="num">Recon GST</th>
                <th className="num">GSTR-2B GST</th>
                <th className="num">Variance</th>
                <th>ITC Status</th>
              </tr>
            </thead>
            <tbody>
              {ta.gstr2b_reconciliation.map((g) => (
                <tr key={g.settlement_id}>
                  <td className="mono">{g.settlement_id}</td>
                  <td>{g.settled_at}</td>
                  <td className="mono">{g.invoice_id || "MISSING"}</td>
                  <td className="num">{formatINR(g.recon_fee_paise)}</td>
                  <td className="num">{formatINR(g.recon_gst_paise)}</td>
                  <td className="num">{formatINR(g.invoice_gst_paise)}</td>
                  <td className="num">{formatINR(g.variance_paise)}</td>
                  <td>
                    <span
                      className={`check-badge ${g.gstr2b_status === "ITC_VERIFIED" ? "pass" : "fail"}`}
                    >
                      {g.gstr2b_status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
