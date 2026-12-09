"""Double-entry Journal Entry generator and Close Pack exporter (Markdown, CSV, JSON)."""

from __future__ import annotations

import csv
import io
import json
from typing import Any

from .cash_forecaster import CashPositionSummary
from .models import (
    BankStatementRow,
    ExceptionItem,
    JournalEntry,
    MatchRecord,
    RateCard,
    RazorpayReconRow,
    format_inr,
)
from .reconciler import ReconResult
from .tax_auditor import TaxAuditResult
from .verifier import VerificationReport


def build_journal_entries(
    rate_card: RateCard,
    recon_rows: list[RazorpayReconRow],
    bank_rows: list[BankStatementRow],
    recon_result: ReconResult,
    tax_audit: TaxAuditResult,
) -> list[JournalEntry]:
    """Generate balanced double-entry accounting journal entries for ERP posting."""
    entries: list[JournalEntry] = []
    posting_date = rate_card.as_of_date

    # JE-001: Settled Gateway Batches -> Bank, MDR, GST ITC, Chargebacks, Nodal Claims
    setls = list(recon_result.settlements.values())
    if setls:
        bank_credits = sum(s.bank_credit_paise for s in setls)
        nodal_claim = sum(s.computed_net_payout_paise - s.bank_credit_paise for s in setls)
        total_fee = sum(s.total_fee_paise for s in setls)
        total_tax_settled = sum(s.total_tax_paise for s in setls)
        itc_verified = min(tax_audit.total_itc_verified_paise, total_tax_settled)
        itc_deferred = total_tax_settled - itc_verified
        total_tds = sum(s.total_tds_paise for s in setls)
        chargebacks = sum(-s.net_adjustments_paise for s in setls if s.net_adjustments_paise < 0)
        adj_credits = sum(s.net_adjustments_paise for s in setls if s.net_adjustments_paise > 0)
        gross_net_sales = sum(s.gross_payments_paise - s.gross_refunds_paise for s in setls)

        lines: list[dict[str, Any]] = []
        if bank_credits > 0:
            lines.append({"account": "1010 HDFC Nodal/Current Bank A/c", "debit_paise": bank_credits, "credit_paise": 0})
        if nodal_claim > 0:
            lines.append({"account": "1240 Razorpay Nodal Claim Receivable (Missing/Short)", "debit_paise": nodal_claim, "credit_paise": 0})
        elif nodal_claim < 0:
            lines.append({"account": "2240 Excess Bank Credit Payable", "debit_paise": 0, "credit_paise": -nodal_claim})
        if total_fee > 0:
            lines.append({"account": "6110 Payment Gateway MDR Expense", "debit_paise": total_fee, "credit_paise": 0})
        if itc_verified > 0:
            lines.append({"account": "1320 GST Input Tax Credit Receivable (GSTR-2B Verified)", "debit_paise": itc_verified, "credit_paise": 0})
        if itc_deferred > 0:
            lines.append({"account": "1325 GST ITC Deferred / Missing Invoice", "debit_paise": itc_deferred, "credit_paise": 0})
        if chargebacks > 0:
            lines.append({"account": "6290 Chargeback & Dispute Reserve", "debit_paise": chargebacks, "credit_paise": 0})
        if total_tds > 0:
            lines.append({"account": "1340 TDS Receivable", "debit_paise": total_tds, "credit_paise": 0})

        if gross_net_sales >= 0:
            lines.append({"account": "1150 Razorpay Gateway Clearing (Net Sales - Refunds)", "debit_paise": 0, "credit_paise": gross_net_sales})
        else:
            lines.append({"account": "1150 Razorpay Gateway Clearing (Net Refund Position)", "debit_paise": -gross_net_sales, "credit_paise": 0})
        if adj_credits > 0:
            lines.append({"account": "4250 Gateway Adjustment Credits", "debit_paise": 0, "credit_paise": adj_credits})

        td = sum(l["debit_paise"] for l in lines)
        tc = sum(l["credit_paise"] for l in lines)
        entries.append(
            JournalEntry(
                entry_id="JE-2026-001",
                posting_date=posting_date,
                memo=f"Razorpay settled batches ({len(setls)} batches): Bank receipts, MDR, GST ITC & claims",
                lines=lines,
                total_debit_paise=td,
                total_credit_paise=tc,
                balanced=(td == tc),
            )
        )

    # JE-002: Unsettled T+2 & Overdue In-Transit Asset
    unsettled = [r for r in recon_rows if not r.settlement_id]
    if unsettled:
        in_transit_net = sum(r.credit_paise - r.debit_paise for r in unsettled)
        in_transit_fee = sum(r.fee_paise for r in unsettled)
        in_transit_tax = sum(r.tax_paise for r in unsettled)
        in_transit_gross = sum(
            r.amount_paise if r.txn_type == "payment" else -r.amount_paise for r in unsettled
        )
        lines = [
            {"account": "1160 Razorpay Settlements-in-Transit (T+2 Asset)", "debit_paise": in_transit_net, "credit_paise": 0},
            {"account": "6115 Accrued MDR on Unsettled Captures", "debit_paise": in_transit_fee, "credit_paise": 0},
            {"account": "1325 GST ITC Accrued (Unsettled)", "debit_paise": in_transit_tax, "credit_paise": 0},
            {"account": "1150 Razorpay Gateway Clearing", "debit_paise": 0, "credit_paise": in_transit_gross},
        ]
        td = sum(l["debit_paise"] for l in lines)
        tc = sum(l["credit_paise"] for l in lines)
        entries.append(
            JournalEntry(
                entry_id="JE-2026-002",
                posting_date=posting_date,
                memo=f"Period-end T+2 Settlements-in-Transit accrual ({len(unsettled)} unsettled txns)",
                lines=lines,
                total_debit_paise=td,
                total_credit_paise=tc,
                balanced=(td == tc),
            )
        )

    # JE-003: Orphan Bank Credits -> Unapplied Receipts Suspense
    unmatched_bank = [b for b in bank_rows if b.bank_txn_id in recon_result.unmatched_bank_ids]
    if unmatched_bank:
        orphan_amt = sum(b.credit_paise for b in unmatched_bank)
        if orphan_amt > 0:
            lines = [
                {"account": "1010 HDFC Nodal/Current Bank A/c", "debit_paise": orphan_amt, "credit_paise": 0},
                {"account": "2190 Unapplied Bank Receipts Suspense", "debit_paise": 0, "credit_paise": orphan_amt},
            ]
            entries.append(
                JournalEntry(
                    entry_id="JE-2026-003",
                    posting_date=posting_date,
                    memo=f"Unidentified bank credits parked in suspense ({len(unmatched_bank)} lines)",
                    lines=lines,
                    total_debit_paise=orphan_amt,
                    total_credit_paise=orphan_amt,
                    balanced=True,
                )
            )

    return entries


def exceptions_to_csv(exceptions: list[ExceptionItem]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "exception_id",
            "category",
            "severity",
            "source",
            "primary_ref",
            "order_id",
            "settlement_id",
            "utr",
            "exposure_inr",
            "variance_inr",
            "resolution_status",
            "owner",
            "title",
            "recommended_action",
        ]
    )
    for e in exceptions:
        writer.writerow(
            [
                e.exception_id,
                e.category,
                e.severity,
                e.source,
                e.primary_ref,
                e.order_id,
                e.settlement_id,
                e.utr,
                format_inr(e.exposure_paise, include_symbol=False),
                format_inr(e.variance_paise, include_symbol=False),
                e.resolution_status,
                e.owner,
                e.title,
                e.recommended_action,
            ]
        )
    return buf.getvalue()


def matches_to_csv(matches: list[MatchRecord]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "match_id",
            "status",
            "match_rule",
            "erp_ref",
            "entity_id",
            "order_id",
            "settlement_id",
            "settlement_utr",
            "bank_txn_id",
            "txn_type",
            "gateway_amount_inr",
            "fee_inr",
            "tax_inr",
            "net_settled_inr",
            "expected_settlement_date",
            "confidence",
        ]
    )
    for m in matches:
        writer.writerow(
            [
                m.match_id,
                m.status,
                m.match_rule,
                m.erp_ref or "",
                m.entity_id or "",
                m.order_id,
                m.settlement_id,
                m.settlement_utr,
                m.bank_txn_id or "",
                m.txn_type,
                format_inr(m.gateway_amount_paise, include_symbol=False),
                format_inr(m.fee_paise, include_symbol=False),
                format_inr(m.tax_paise, include_symbol=False),
                format_inr(m.net_settled_paise, include_symbol=False),
                m.expected_settlement_date,
                m.confidence,
            ]
        )
    return buf.getvalue()


def generate_close_markdown(
    rate_card: RateCard,
    verification: VerificationReport,
    tax_audit: TaxAuditResult,
    cash_summary: CashPositionSummary,
    exceptions: list[ExceptionItem],
    journal_entries: list[JournalEntry],
) -> str:
    """Render an executive, auditable Markdown Finance-Ops Close Report."""
    lines = [
        f"# Razorpay AI Finance Controller — Close & Cash Report ({rate_card.as_of_date})",
        "",
        f"**Merchant:** {rate_card.merchant_name} (`{rate_card.merchant_id}`) | **GSTIN:** `{rate_card.gstin}`",
        "",
        "## 1. Executive Scorecard & Verification Proof",
        "",
        "| Metric | Value |",
        "| :--- | :--- |",
        f"| Gateway Batch Size | {verification.total_recon_records} Razorpay Recon records |",
        f"| Cleanly Closed + T+2 In-Transit | {verification.cleanly_matched_count + verification.in_transit_count} / {verification.total_recon_records} (**{verification.match_rate_pct}%**) |",
        f"| Cleanly Matched (Settled to Bank) | {verification.cleanly_matched_count} |",
        f"| Verified T+2 In-Transit Asset | {verification.in_transit_count} ({format_inr(cash_summary.confirmed_in_transit_t2_paise)}) |",
        f"| Honest Exceptions Escalated | {verification.total_exceptions_raised} items ({verification.open_exceptions_count} open) |",
        f"| Unresolved Rupee Exposure | **{format_inr(verification.unresolved_exposure_paise)}** |",
        f"| Rupee Coverage (Verified) | {verification.rupee_coverage_pct}% ({format_inr(verification.rupee_verified_paise)} / {format_inr(verification.rupee_total_paise)}) |",
        f"| Throughput & Latency | **{verification.throughput_records_per_sec} records/sec** ({verification.elapsed_ms} ms) |",
        "",
        "### Conservation Invariants",
    ]
    for chk in verification.conservation_checks:
        icon = "PASS" if chk["passed"] else "FAIL"
        lines.append(f"- **[{icon}]** {chk['name']} — {chk['detail']}")

    if verification.ground_truth_benchmark:
        gt = verification.ground_truth_benchmark
        lines.extend(
            [
                "",
                "### Independent Ground-Truth Accuracy",
                f"- **Auto-Match Precision:** {gt['auto_match_precision_pct']}% (`{gt['false_positive_unsafe_matches']}` unsafe auto-matches out of `{gt['evaluated_records']}` oracle items)",
                f"- **Clean Match Recall:** {gt['clean_match_recall_pct']}%",
                f"- **Exception Detection Recall:** {gt['exception_detection_recall_pct']}% (`{gt['true_positive_exceptions']}` caught, `{gt['false_negative_missed_exceptions']}` missed)",
                f"- **Exception Category Accuracy:** {gt['exception_category_accuracy_pct']}%",
            ]
        )

    lines.extend(
        [
            "",
            "## 2. Cash Position & 14-Day Forward Forecast",
            "",
            f"- **Cleared Bank Balance ({cash_summary.as_of_date}):** {format_inr(cash_summary.actual_cleared_cash_paise)}",
            f"- **Confirmed T+2 In-Transit Pipeline:** {format_inr(cash_summary.confirmed_in_transit_t2_paise)}",
            f"- **Cash at Risk (Missing Bank / Short Credit / Overdue):** {format_inr(cash_summary.at_risk_missing_or_overdue_paise)}",
            f"- **Projected Minimum Cash (14d Base):** {format_inr(cash_summary.min_projected_cash_paise)} on {cash_summary.min_projected_cash_date}",
            f"- **Projected Day-14 Closing Cash (Base):** {format_inr(cash_summary.day_14_base_cash_paise)}",
            "",
            "## 3. Tax-Line, MDR Rate-Card & GST ITC Audit",
            "",
            f"- **Contracted MDR Expected:** {format_inr(tax_audit.total_expected_fee_paise)}",
            f"- **MDR Actually Billed:** {format_inr(tax_audit.total_charged_fee_paise)} (Overcharge: **{format_inr(tax_audit.total_mdr_overcharge_paise)}**)",
            f"- **18% GST Deducted on MDR:** {format_inr(tax_audit.total_gst_deducted_paise)}",
            f"- **GSTR-2B Verified Input Tax Credit (ITC):** {format_inr(tax_audit.total_itc_verified_paise)}",
            f"- **ITC At Risk (Missing Invoice / Mismatch):** **{format_inr(tax_audit.total_itc_at_risk_paise)}**",
            "",
            "## 4. Honest Exception Register (Items Agent Refused to Guess or Flagged)",
            "",
            "| ID | Category | Severity | Ref | Exposure | Status | Summary |",
            "| :--- | :--- | :--- | :--- | ---: | :--- | :--- |",
        ]
    )
    for e in exceptions:
        lines.append(
            f"| {e.exception_id} | `{e.category}` | {e.severity} | `{e.primary_ref}` | {format_inr(e.exposure_paise)} | {e.resolution_status} | {e.title} |"
        )

    lines.extend(["", "## 5. Double-Entry Journal Entries", ""])
    for je in journal_entries:
        lines.append(
            f"- **{je.entry_id}** ({je.posting_date}): {je.memo} — Dr {format_inr(je.total_debit_paise)} / Cr {format_inr(je.total_credit_paise)} (`balanced={je.balanced}`)"
        )

    return "\n".join(lines) + "\n"
