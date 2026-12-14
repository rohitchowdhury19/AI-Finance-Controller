"""Tool-Grounded Settlement & Finance-Ops Q&A Agent (Zero Hallucinated Numbers)."""

from __future__ import annotations

import re
from typing import Any

from .agent import FinanceControllerRun
from .models import format_inr

ID_PATTERNS = re.compile(
    r"\b(pay_[A-Za-z0-9]+|rfnd_[A-Za-z0-9]+|adj_[A-Za-z0-9]+|setl_[A-Za-z0-9]+|"
    r"order_Rzp\d+|ERP-INV-\d+|RZP-GST-[A-Za-z0-9-]+|HDFC-\d+|RZPX\d+|MISC\d+|EXC-\d+|TAX-\d+|M-\d+)\b",
    re.IGNORECASE,
)
DATE_ISO_RE = re.compile(r"\b(20\d{2}-\d{2}-\d{2})\b")
MONTH_DAY_RE = re.compile(
    r"\b(dec|december|nov|november|jan|january)\s+(\d{1,2})\b", re.IGNORECASE
)


class SettlementQAAgent:
    """Investigative Q&A agent backed strictly by verified ledger/tool calls."""

    def __init__(self, run: FinanceControllerRun) -> None:
        self.run = run

    def answer(self, question: str) -> dict[str, Any]:
        q = question.strip()
        q_low = q.lower()
        tool_calls: list[dict[str, Any]] = []
        citations: list[str] = []

        # 1. Check for specific entity/settlement/exception IDs in the question
        found_ids = ID_PATTERNS.findall(q)
        if found_ids:
            sections: list[str] = []
            for raw_id in found_ids[:4]:
                res = self._tool_lookup_entity(raw_id)
                tool_calls.append({"tool": "lookup_entity", "args": {"id": raw_id}, "result": res})
                citations.append(raw_id)
                sections.append(self._format_lookup(raw_id, res))
            return {
                "question": q,
                "answer": "\n\n".join(sections),
                "tool_calls": tool_calls,
                "citations": citations,
            }

        # 2. Executive Close Summary / Match Rate / Precision / Throughput
        cat_filter = self._infer_exception_category(q_low)
        if cat_filter is None and any(
            k in q_low
            for k in ("summarize", "summary", "match rate", "precision", "recall", "throughput", "scorecard")
        ):
            res = self._tool_batch_metrics()
            tool_calls.append({"tool": "batch_metrics", "args": {}, "result": res})
            return {
                "question": q,
                "answer": self._format_executive_answer(res),
                "tool_calls": tool_calls,
                "citations": [self.run.run_id],
            }

        # 3. Cash position / forward cash forecast / specific forecast date
        if any(
            k in q_low
            for k in (
                "cash",
                "forecast",
                "liquidity",
                "balance",
                "holiday",
                "in-transit",
                "t+2",
                "outflow",
                "minimum",
                "runway",
            )
        ):
            target_date = self._extract_date(q)
            res = self._tool_cash_forecast(target_date)
            tool_calls.append({"tool": "cash_position_and_forecast", "args": {"target_date": target_date}, "result": res})
            return {
                "question": q,
                "answer": self._format_cash_answer(res, target_date),
                "tool_calls": tool_calls,
                "citations": [f"Cash as of {res['as_of_date']}"] + ([target_date] if target_date else []),
            }

        # 4. Tax / MDR / GST / ITC questions
        if any(
            k in q_low
            for k in ("mdr", "fee", "gst", "itc", "gstr", "tax", "rate card", "overcharge", "billing")
        ):
            res = self._tool_tax_and_mdr()
            tool_calls.append({"tool": "tax_and_mdr_summary", "args": {}, "result": res})
            for e in res["tax_exceptions"][:5]:
                citations.append(e["exception_id"])
            return {
                "question": q,
                "answer": self._format_tax_answer(res),
                "tool_calls": tool_calls,
                "citations": citations,
            }

        # 5. Exceptions / Unresolved / Ambiguous / Missing bank / Short credit / Chargeback
        if cat_filter is not None or any(
            k in q_low
            for k in (
                "exception",
                "unresolved",
                "could not resolve",
                "ambiguous",
                "flagged",
                "refused",
                "missing",
                "short",
                "orphan",
                "chargeback",
                "dispute",
                "overdue",
                "duplicate",
                "mismatch",
                "risk",
                "exposure",
            )
        ):
            res = self._tool_query_exceptions(cat_filter)
            tool_calls.append({"tool": "query_exceptions", "args": {"category": cat_filter}, "result": res})
            for e in res["items"][:6]:
                citations.append(e["exception_id"])
            return {
                "question": q,
                "answer": self._format_exceptions_answer(res, cat_filter),
                "tool_calls": tool_calls,
                "citations": citations,
            }

        # 5. Settlement formula / bank UTR summary
        if any(k in q_low for k in ("settlement", "utr", "batch", "payout", "bank")):
            res = self._tool_settlement_batches()
            tool_calls.append({"tool": "list_settlement_batches", "args": {}, "result": res})
            for s in res["batches"][:5]:
                citations.append(s["settlement_id"])
            return {
                "question": q,
                "answer": self._format_settlements_answer(res),
                "tool_calls": tool_calls,
                "citations": citations,
            }

        # 6. Default: Full Batch Executive Close Summary + Metrics + Accuracy
        res = self._tool_batch_metrics()
        tool_calls.append({"tool": "batch_metrics", "args": {}, "result": res})
        return {
            "question": q,
            "answer": self._format_executive_answer(res),
            "tool_calls": tool_calls,
            "citations": [self.run.run_id],
        }

    # --- Deterministic Tool Implementations ---

    def _tool_lookup_entity(self, raw_id: str) -> dict[str, Any]:
        target = raw_id.strip()
        target_low = target.lower()

        # Check Settlement ID or UTR
        for setl in self.run.recon_result.settlements.values():
            if setl.settlement_id.lower() == target_low or setl.settlement_utr.lower() == target_low:
                related_excs = [
                    e.to_dict()
                    for e in self.run.all_exceptions
                    if e.settlement_id.lower() == setl.settlement_id.lower()
                    or e.utr.lower() == setl.settlement_utr.lower()
                ]
                return {
                    "kind": "SETTLEMENT_BATCH",
                    "settlement": setl.to_dict(),
                    "exceptions": related_excs,
                }

        # Check Exception ID
        for exc in self.run.all_exceptions:
            if exc.exception_id.lower() == target_low:
                return {"kind": "EXCEPTION", "exception": exc.to_dict()}

        # Check Recon / Order / ERP / Bank matches
        recon = [
            r.to_dict()
            for r in self.run.batch.razorpay_recon
            if target_low in (r.entity_id.lower(), r.order_id.lower(), r.settlement_utr.lower())
        ]
        erp = [
            o.to_dict()
            for o in self.run.batch.erp_orders
            if target_low in (o.erp_ref.lower(), o.order_id.lower())
        ]
        bank = [
            b.to_dict()
            for b in self.run.batch.bank_statement
            if target_low in (b.bank_txn_id.lower(), b.utr.lower())
        ]
        gst_invs = [
            g.to_dict()
            for g in self.run.batch.gst_invoices
            if target_low in (g.tax_invoice_id.lower(), g.settlement_id.lower())
        ]
        matches = [
            m.to_dict()
            for m in self.run.recon_result.matches
            if target_low
            in (
                m.match_id.lower(),
                (m.entity_id or "").lower(),
                (m.erp_ref or "").lower(),
                m.order_id.lower(),
            )
        ]
        related_excs = [
            e.to_dict()
            for e in self.run.all_exceptions
            if target_low
            in (
                e.primary_ref.lower(),
                e.order_id.lower(),
                e.settlement_id.lower(),
                e.utr.lower(),
            )
            or target in e.candidate_ids
        ]
        return {
            "kind": "ENTITY_TRACE",
            "recon_rows": recon,
            "erp_orders": erp,
            "bank_rows": bank,
            "gst_invoices": gst_invs,
            "matches": matches,
            "exceptions": related_excs,
        }

    def _tool_query_exceptions(self, category: str | None = None) -> dict[str, Any]:
        items = self.run.all_exceptions
        if category:
            items = [e for e in items if e.category == category]
        by_cat: dict[str, dict[str, int]] = {}
        for e in items:
            c = by_cat.setdefault(e.category, {"count": 0, "exposure_paise": 0})
            c["count"] += 1
            c["exposure_paise"] += e.exposure_paise
        return {
            "filter_category": category,
            "total_count": len(items),
            "open_count": sum(1 for e in items if e.resolution_status == "OPEN"),
            "total_exposure_paise": sum(e.exposure_paise for e in items),
            "by_category": by_cat,
            "items": [e.to_dict() for e in items],
        }

    def _tool_tax_and_mdr(self) -> dict[str, Any]:
        ta = self.run.tax_audit
        tax_excs = [e.to_dict() for e in ta.exceptions]
        return {
            "total_charged_fee_paise": ta.total_charged_fee_paise,
            "total_expected_fee_paise": ta.total_expected_fee_paise,
            "total_mdr_overcharge_paise": ta.total_mdr_overcharge_paise,
            "total_gst_deducted_paise": ta.total_gst_deducted_paise,
            "total_itc_verified_paise": ta.total_itc_verified_paise,
            "total_itc_at_risk_paise": ta.total_itc_at_risk_paise,
            "method_breakdown": ta.method_breakdown,
            "tax_exceptions": tax_excs,
        }

    def _tool_cash_forecast(self, target_date: str | None) -> dict[str, Any]:
        cs = self.run.cash_summary
        day_detail = None
        if target_date:
            day_detail = next((d.to_dict() for d in cs.forecast_14d if d.date == target_date), None)
        return {
            "as_of_date": cs.as_of_date,
            "actual_cleared_cash_paise": cs.actual_cleared_cash_paise,
            "confirmed_in_transit_t2_paise": cs.confirmed_in_transit_t2_paise,
            "at_risk_missing_or_overdue_paise": cs.at_risk_missing_or_overdue_paise,
            "min_projected_cash_paise": cs.min_projected_cash_paise,
            "min_projected_cash_date": cs.min_projected_cash_date,
            "day_14_base_cash_paise": cs.day_14_base_cash_paise,
            "target_day": day_detail,
            "holidays_in_window": [
                {"date": d.date, "reason": d.holiday_reason}
                for d in cs.forecast_14d
                if not d.is_working_day
            ],
        }

    def _tool_settlement_batches(self) -> dict[str, Any]:
        batches = [s.to_dict() for s in self.run.recon_result.settlements.values()]
        return {
            "total_batches": len(batches),
            "bank_matched": sum(1 for b in batches if b["bank_status"] == "BANK_MATCHED"),
            "anomalous_batches": [b for b in batches if b["bank_status"] != "BANK_MATCHED"],
            "batches": batches,
        }

    def _tool_batch_metrics(self) -> dict[str, Any]:
        v = self.run.verification
        cs = self.run.cash_summary
        return {
            "total_recon_records": v.total_recon_records,
            "match_rate_pct": v.match_rate_pct,
            "cleanly_matched_count": v.cleanly_matched_count,
            "in_transit_count": v.in_transit_count,
            "open_exceptions_count": v.open_exceptions_count,
            "unresolved_exposure_paise": v.unresolved_exposure_paise,
            "all_conservation_passed": v.all_conservation_passed,
            "throughput_records_per_sec": v.throughput_records_per_sec,
            "actual_cleared_cash_paise": cs.actual_cleared_cash_paise,
            "confirmed_in_transit_t2_paise": cs.confirmed_in_transit_t2_paise,
            "ground_truth_benchmark": v.ground_truth_benchmark,
        }

    # --- Helpers & Formatters ---

    def _extract_date(self, q: str) -> str | None:
        m_iso = DATE_ISO_RE.search(q)
        if m_iso:
            return m_iso.group(1)
        m_md = MONTH_DAY_RE.search(q)
        if m_md:
            mon_map = {"nov": "11", "november": "11", "dec": "12", "december": "12", "jan": "01", "january": "01"}
            mon = mon_map[m_md.group(1).lower()]
            day = int(m_md.group(2))
            year = "2027" if mon == "01" else "2026"
            return f"{year}-{mon}-{day:02d}"
        return None

    def _infer_exception_category(self, q_low: str) -> str | None:
        if "ambiguous" in q_low or "same amount" in q_low:
            return "AMBIGUOUS_CANDIDATE"
        if "missing bank" in q_low or "never hit" in q_low or "bank credit missing" in q_low:
            return "BANK_CREDIT_MISSING"
        if "short" in q_low:
            return "BANK_SHORT_CREDIT"
        if "orphan bank" in q_low or "unidentified bank" in q_low:
            return "ORPHAN_BANK_CREDIT"
        if "orphan" in q_low or "payment link" in q_low:
            return "ORPHAN_GATEWAY_TXN"
        if "chargeback" in q_low or "dispute" in q_low:
            return "CHARGEBACK_DISPUTE_HOLD"
        if "overdue" in q_low or "stuck" in q_low:
            return "SETTLEMENT_OVERDUE"
        if "duplicate" in q_low:
            return "DUPLICATE_ERP_ENTRY"
        if "amount mismatch" in q_low or "partial capture" in q_low:
            return "AMOUNT_MISMATCH"
        return None

    def _format_lookup(self, raw_id: str, res: dict[str, Any]) -> str:
        kind = res["kind"]
        if kind == "SETTLEMENT_BATCH":
            s = res["settlement"]
            lines = [
                f"### Settlement Batch `{s['settlement_id']}` (UTR `{s['settlement_utr']}`)",
                f"- **Status:** `{s['bank_status']}` | **Settled Date:** {s['settled_at']} | **Entities:** {s['entity_count']}",
                f"- **Settlement Formula:** Gross Payments `{format_inr(s['gross_payments_paise'])}` - Refunds `{format_inr(s['gross_refunds_paise'])}` + Adj `{format_inr(s['net_adjustments_paise'])}` - MDR Fee `{format_inr(s['total_fee_paise'])}` - GST `{format_inr(s['total_tax_paise'])}` = **Net Payout `{format_inr(s['computed_net_payout_paise'])}`** (formula balanced: `{s['formula_balanced']}`)",
                f"- **Bank Credit:** `{format_inr(s['bank_credit_paise'])}` (Bank Ref `{s['bank_txn_id'] or 'NONE'}` | Variance `{format_inr(s['bank_variance_paise'])}`)",
            ]
            if res["exceptions"]:
                lines.append("- **Linked Exceptions:**")
                for e in res["exceptions"]:
                    lines.append(f"  - `{e['exception_id']}` (`{e['category']}`): {e['description']}")
            return "\n".join(lines)

        if kind == "EXCEPTION":
            e = res["exception"]
            return (
                f"### Exception `{e['exception_id']}` — {e['title']}\n"
                f"- **Category:** `{e['category']}` | **Severity:** {e['severity']} | **Status:** {e['resolution_status']}\n"
                f"- **Exposure:** {e['exposure_inr']} | **Order:** `{e['order_id'] or 'N/A'}` | **Settlement:** `{e['settlement_id'] or 'N/A'}`\n"
                f"- **Finding:** {e['description']}\n"
                f"- **Recommended Action ({e['owner']}):** {e['recommended_action']}"
            )

        lines = [f"### Forensic Trace for `{raw_id}`"]
        if res["matches"]:
            for m in res["matches"]:
                lines.append(
                    f"- **Match `{m['match_id']}` (`{m['status']}` via `{m['match_rule']}`):** ERP `{m['erp_ref']}` ↔ Gateway `{m['entity_id']}` (`{format_inr(m['gateway_amount_paise'])}`) → Settlement `{m['settlement_id'] or 'IN_TRANSIT'}` → Bank `{m['bank_txn_id'] or 'PENDING'}`"
                )
        if res["recon_rows"]:
            for r in res["recon_rows"]:
                lines.append(
                    f"- **Razorpay Recon `{r['entity_id']}`:** {r['txn_type']} {format_inr(r['amount_paise'])} via `{r['method']}`, Fee `{format_inr(r['fee_paise'])}`, GST `{format_inr(r['tax_paise'])}`, Net `{format_inr(r['credit_paise'] - r['debit_paise'])}`, Settlement `{r['settlement_id'] or 'UNSETTLED'}`"
                )
        if res["erp_orders"]:
            for o in res["erp_orders"]:
                lines.append(
                    f"- **ERP `{o['erp_ref']}`:** {o['txn_type']} `{format_inr(o['expected_amount_paise'])}` ({o['method']}) on {o['captured_date']}, order `{o['order_id'] or 'MISSING'}`"
                )
        if res["bank_rows"]:
            for b in res["bank_rows"]:
                lines.append(
                    f"- **Bank `{b['bank_txn_id']}`:** {b['value_date']} Credit `{format_inr(b['credit_paise'])}` UTR `{b['utr']}` (`{b['narration']}`)"
                )
        if res.get("gst_invoices"):
            for g in res["gst_invoices"]:
                lines.append(
                    f"- **GST Invoice `{g['tax_invoice_id']}`:** Settlement `{g['settlement_id']}`, Taxable MDR `{format_inr(g['taxable_fee_paise'])}`, GST `{format_inr(g['total_gst_paise'])}` (`{g['gstr2b_status']}`)"
                )
        if res["exceptions"]:
            lines.append("- **Exceptions:**")
            for e in res["exceptions"]:
                lines.append(f"  - `{e['exception_id']}` [`{e['category']}`]: {e['description']}")
        if len(lines) == 1:
            lines.append("No matching records found in current batch.")
        return "\n".join(lines)

    def _format_cash_answer(self, res: dict[str, Any], target_date: str | None) -> str:
        lines = [
            f"### Cash Position & 14-Day Forecast (as of {res['as_of_date']})",
            f"- **Actual Cleared Bank Cash:** **{format_inr(res['actual_cleared_cash_paise'])}**",
            f"- **Confirmed T+2 Settlements in Transit:** **{format_inr(res['confirmed_in_transit_t2_paise'])}**",
            f"- **Cash at Risk (Missing/Short/Overdue):** {format_inr(res['at_risk_missing_or_overdue_paise'])} *(excluded from Base forecast)*",
            f"- **14-Day Minimum Projected Cash (Base):** {format_inr(res['min_projected_cash_paise'])} on `{res['min_projected_cash_date']}`",
            f"- **Day-14 Base Closing Cash:** {format_inr(res['day_14_base_cash_paise'])}",
        ]
        if target_date:
            td = res["target_day"]
            if td:
                lines.extend(
                    [
                        "",
                        f"#### Forecast Detail for `{td['date']}` ({td['holiday_reason']})",
                        f"- Opening: {format_inr(td['opening_cash_paise'])} | Confirmed T+2 Inflow: {format_inr(td['confirmed_t2_settlements_paise'])} | Projected Inflow: {format_inr(td['projected_new_settlements_paise'])}",
                        f"- Projected Refund Drag: -{format_inr(td['projected_refund_drag_paise'])} | Scheduled Outflows: -{format_inr(td['scheduled_outflows_paise'])}",
                        f"- **Closing Cash Bands:** Conservative `{format_inr(td['closing_conservative_paise'])}` | **Base `{format_inr(td['closing_base_paise'])}`** | Optimistic `{format_inr(td['closing_optimistic_paise'])}`",
                    ]
                )
            else:
                lines.append(f"- Note: `{target_date}` is outside the 14-day forecast horizon.")
        if res["holidays_in_window"]:
            hols = ", ".join(f"{h['date']} ({h['reason']})" for h in res["holidays_in_window"])
            lines.append(f"- **Non-Settlement Bank Days in Horizon:** {hols}")
        return "\n".join(lines)

    def _format_tax_answer(self, res: dict[str, Any]) -> str:
        lines = [
            "### Tax-Line, MDR Rate Card & GST ITC Audit",
            f"- **Contracted MDR Expected:** {format_inr(res['total_expected_fee_paise'])}",
            f"- **Actual MDR Billed:** {format_inr(res['total_charged_fee_paise'])} (**MDR Overcharge: {format_inr(res['total_mdr_overcharge_paise'])}**)",
            f"- **Total 18% GST Deducted on MDR:** {format_inr(res['total_gst_deducted_paise'])}",
            f"- **GSTR-2B Verified ITC:** {format_inr(res['total_itc_verified_paise'])} | **ITC At Risk:** **{format_inr(res['total_itc_at_risk_paise'])}**",
        ]
        if res["tax_exceptions"]:
            lines.append("- **Flagged Tax & MDR Exceptions:**")
            for e in res["tax_exceptions"]:
                lines.append(f"  - `{e['exception_id']}` (`{e['category']}`): {e['title']} — {e['exposure_inr']}")
        return "\n".join(lines)

    def _format_exceptions_answer(self, res: dict[str, Any], cat_filter: str | None) -> str:
        header = f"### Honest Exception Register{f' ({cat_filter})' if cat_filter else ''}"
        lines = [
            header,
            f"- **Total Exceptions:** {res['total_count']} ({res['open_count']} open) | **Total Exposure:** **{format_inr(res['total_exposure_paise'])}**",
        ]
        for cat, stats in sorted(res["by_category"].items(), key=lambda kv: -kv[1]["exposure_paise"]):
            lines.append(f"  - `{cat}`: {stats['count']} item(s), exposure **{format_inr(stats['exposure_paise'])}**")
        if res["items"]:
            lines.append("- **Top Items:**")
            for e in res["items"][:8]:
                lines.append(
                    f"  - `{e['exception_id']}` [`{e['category']}`] `{e['primary_ref']}` ({e['exposure_inr']}): {e['title']}"
                )
        return "\n".join(lines)

    def _format_settlements_answer(self, res: dict[str, Any]) -> str:
        lines = [
            f"### Razorpay Settlement Batches ({res['total_batches']} batches, {res['bank_matched']} matched to Bank)",
        ]
        if res["anomalous_batches"]:
            lines.append("- **Anomalous Batches Requiring Action:**")
            for b in res["anomalous_batches"]:
                lines.append(
                    f"  - `{b['settlement_id']}` (UTR `{b['settlement_utr']}`): `{b['bank_status']}`, expected `{format_inr(b['computed_net_payout_paise'])}`, bank received `{format_inr(b['bank_credit_paise'])}` (variance `{format_inr(b['bank_variance_paise'])}`)"
                )
        return "\n".join(lines)

    def _format_executive_answer(self, res: dict[str, Any]) -> str:
        gt = res.get("ground_truth_benchmark", {})
        lines = [
            "### Finance Controller Close Summary",
            f"- **Match Rate:** **{res['match_rate_pct']}%** ({res['cleanly_matched_count']} settled clean + {res['in_transit_count']} T+2 in-transit out of {res['total_recon_records']} Razorpay records)",
            f"- **Open Exceptions:** {res['open_exceptions_count']} items totaling **{format_inr(res['unresolved_exposure_paise'])}** exposure",
            f"- **Accounting Conservation:** `{'ALL PASS' if res['all_conservation_passed'] else 'FAIL'}` | **Throughput:** `{res['throughput_records_per_sec']} records/sec`",
            f"- **Cash:** Cleared `{format_inr(res['actual_cleared_cash_paise'])}` + T+2 Pipeline `{format_inr(res['confirmed_in_transit_t2_paise'])}`",
        ]
        if gt:
            lines.append(
                f"- **Benchmark vs Ground Truth:** Precision **{gt['auto_match_precision_pct']}%** (`{gt['false_positive_unsafe_matches']}` unsafe guesses), Exception Recall **{gt['exception_detection_recall_pct']}%**"
            )
        return "\n".join(lines)
