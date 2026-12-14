"""End-to-end Razorpay AI Finance Controller Agent Pipeline & Resolution Engine."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

from .cash_forecaster import CashPositionSummary, build_cash_position_and_forecast
from .exporter import (
    build_journal_entries,
    exceptions_to_csv,
    generate_close_markdown,
    matches_to_csv,
)
from .models import (
    AgentStepTrace,
    ExceptionItem,
    JournalEntry,
    MatchRecord,
    add_rbi_working_days,
    format_inr,
    parse_date,
)
from .reconciler import ReconResult, run_three_way_reconciliation
from .synthetic_generator import SyntheticBatch
from .tax_auditor import TaxAuditResult, run_tax_and_mdr_audit
from .verifier import VerificationReport, verify_close


@dataclass
class FinanceControllerRun:
    run_id: str
    batch: SyntheticBatch
    recon_result: ReconResult
    tax_audit: TaxAuditResult
    cash_summary: CashPositionSummary
    all_exceptions: list[ExceptionItem]
    journal_entries: list[JournalEntry]
    verification: VerificationReport
    steps: list[AgentStepTrace]
    close_markdown: str
    resolution_log: list[dict[str, Any]] = field(default_factory=list)

    def resolve_exception(
        self,
        exception_id: str,
        action: str,
        candidate_id: str | None = None,
        note: str = "",
    ) -> dict[str, Any]:
        """Human-in-the-loop resolution of an open exception, updating ledger & verification metrics."""
        exc = next((e for e in self.all_exceptions if e.exception_id == exception_id), None)
        if exc is None:
            raise KeyError(f"Exception {exception_id} not found.")

        action_upper = action.upper()
        ticket_payload: dict[str, Any] | None = None

        if action_upper == "RESOLVE_MATCH":
            if exc.category == "AMBIGUOUS_CANDIDATE":
                chosen_id = candidate_id or (exc.candidate_ids[0] if exc.candidate_ids else None)
                if not chosen_id:
                    raise ValueError("candidate_id is required to resolve AMBIGUOUS_CANDIDATE.")
                if chosen_id in self.recon_result.matched_entity_ids:
                    raise ValueError(f"Candidate {chosen_id} is already matched.")
                row = next((r for r in self.batch.razorpay_recon if r.entity_id == chosen_id), None)
                erp = next((o for o in self.batch.erp_orders if o.erp_ref == exc.primary_ref), None)
                if row and erp:
                    # Remove from impacted sets so match rate updates cleanly
                    self.recon_result.impacted_entity_ids.discard(row.entity_id)
                    self.recon_result.matched_entity_ids.add(row.entity_id)
                    for peer in self.all_exceptions:
                        if peer.exception_id != exc.exception_id and peer.category == "AMBIGUOUS_CANDIDATE":
                            if chosen_id in peer.candidate_ids:
                                peer.candidate_ids = [cid for cid in peer.candidate_ids if cid != chosen_id]
                    exp_d = add_rbi_working_days(
                        parse_date(row.captured_date),
                        self.batch.rate_card.settlement_cycle_days,
                        self.batch.rate_card.holiday_dates,
                    )
                    setl = self.recon_result.settlements.get(row.settlement_id)
                    self.recon_result.matches.append(
                        MatchRecord(
                            match_id=f"M-{len(self.recon_result.matches) + 1:04d}",
                            erp_ref=erp.erp_ref,
                            entity_id=row.entity_id,
                            order_id=row.order_id,
                            settlement_id=row.settlement_id,
                            settlement_utr=row.settlement_utr,
                            bank_txn_id=setl.bank_txn_id if setl else None,
                            txn_type=row.txn_type,
                            match_rule="MANUAL_CONTROLLER_OVERRIDE",
                            status="MANUALLY_RESOLVED",
                            erp_amount_paise=erp.expected_amount_paise,
                            gateway_amount_paise=row.amount_paise,
                            fee_paise=row.fee_paise,
                            tax_paise=row.tax_paise,
                            net_settled_paise=row.net_settlement_contribution_paise,
                            expected_settlement_date=exp_d.isoformat(),
                            confidence=1.0,
                            audit_note=note or f"Controller matched {erp.erp_ref} -> {row.entity_id}",
                        )
                    )
                exc.resolution_status = "RESOLVED_MATCH"
                exc.resolution_note = note or f"Matched to {chosen_id} by Finance Controller"
            else:
                exc.resolution_status = "RESOLVED_MATCH"
                exc.resolution_note = note or "Marked as matched after manual verification"
                if exc.primary_ref in self.recon_result.impacted_entity_ids:
                    self.recon_result.impacted_entity_ids.discard(exc.primary_ref)

        elif action_upper == "BOOK_ADJUSTMENT":
            exc.resolution_status = "BOOKED_ADJUSTMENT"
            exc.resolution_note = note or f"Adjustment JE booked for {format_inr(exc.exposure_paise)}"

        elif action_upper == "ESCALATE_RAZORPAY":
            exc.resolution_status = "ESCALATED_RAZORPAY"
            exc.resolution_note = note or "Escalated to Razorpay Merchant Ops with UTR/Entity proof"
            ticket_payload = {
                "ticket_subject": f"[{exc.category}] {exc.title}",
                "merchant_id": self.batch.rate_card.merchant_id,
                "settlement_id": exc.settlement_id or "N/A",
                "utr": exc.utr or "N/A",
                "primary_ref": exc.primary_ref,
                "order_id": exc.order_id or "N/A",
                "disputed_amount_inr": format_inr(exc.exposure_paise),
                "summary": exc.description,
                "requested_action": exc.recommended_action,
            }
        else:
            raise ValueError(f"Unsupported resolution action: {action}")

        # Recompute cash summary, JEs, and verification metrics after resolution
        self.cash_summary = build_cash_position_and_forecast(
            rate_card=self.batch.rate_card,
            bank_rows=self.batch.bank_statement,
            recon_rows=self.batch.razorpay_recon,
            matches=self.recon_result.matches,
            exceptions=self.all_exceptions,
            unmatched_bank_ids=self.recon_result.unmatched_bank_ids,
        )
        self.journal_entries = build_journal_entries(
            self.batch.rate_card,
            self.batch.razorpay_recon,
            self.batch.bank_statement,
            self.recon_result,
            self.tax_audit,
        )
        self.verification = verify_close(
            rate_card=self.batch.rate_card,
            recon_rows=self.batch.razorpay_recon,
            bank_rows=self.batch.bank_statement,
            recon_result=self.recon_result,
            tax_impacted_entity_ids=self.tax_audit.tax_impacted_entity_ids,
            all_exceptions=self.all_exceptions,
            journal_entries=self.journal_entries,
            elapsed_ms=self.verification.elapsed_ms,
            total_source_records=self.batch.stats()["total_records"],
            ground_truth=self.batch.ground_truth or None,
        )
        self.close_markdown = generate_close_markdown(
            self.batch.rate_card,
            self.verification,
            self.tax_audit,
            self.cash_summary,
            self.all_exceptions,
            self.journal_entries,
        )

        event = {
            "exception_id": exception_id,
            "action": action_upper,
            "resolution_status": exc.resolution_status,
            "note": exc.resolution_note,
            "ticket_payload": ticket_payload,
        }
        self.resolution_log.append(event)
        return event

    def to_summary_dict(self) -> dict[str, Any]:
        return {
            "run_id": self.run_id,
            "rate_card": self.batch.rate_card.to_dict(),
            "batch_stats": self.batch.stats(),
            "steps": [s.to_dict() for s in self.steps],
            "verification": self.verification.to_dict(),
            "tax_audit": self.tax_audit.to_dict(),
            "cash_summary": self.cash_summary.to_dict(),
            "settlements": [s.to_dict() for s in self.recon_result.settlements.values()],
            "matches": [m.to_dict() for m in self.recon_result.matches],
            "exceptions": [e.to_dict() for e in self.all_exceptions],
            "journal_entries": [je.to_dict() for je in self.journal_entries],
            "resolution_log": self.resolution_log,
            "close_markdown": self.close_markdown,
        }

    def export_artifacts(self) -> dict[str, str]:
        return {
            "close_report.md": self.close_markdown,
            "exceptions.csv": exceptions_to_csv(self.all_exceptions),
            "matched_ledger.csv": matches_to_csv(self.recon_result.matches),
        }


def run_finance_controller(
    batch: SyntheticBatch,
    run_id: str = "RUN-DEFAULT",
    evaluate_ground_truth: bool = True,
) -> FinanceControllerRun:
    """Execute the complete 6-step Finance Controller Close Loop on a batch."""
    steps: list[AgentStepTrace] = []
    t_total_start = time.perf_counter()

    # Step 1: Ingest & Schema Validation
    t0 = time.perf_counter()
    stats = batch.stats()
    steps.append(
        AgentStepTrace(
            step_num=1,
            name="Ingest & Paise-Exact Schema Check",
            status="COMPLETED",
            duration_ms=round((time.perf_counter() - t0) * 1000, 2),
            summary=(
                f"Loaded {stats['erp_orders']} ERP orders, {stats['razorpay_recon']} Razorpay recon rows, "
                f"{stats['bank_statement']} bank lines, {stats['gst_invoices']} GSTR-2B tax lines."
            ),
            metrics=stats,
        )
    )

    # Step 2: 3-Way Multi-Source Reconciliation
    t1 = time.perf_counter()
    recon_result = run_three_way_reconciliation(
        erp_orders=batch.erp_orders,
        recon_rows=batch.razorpay_recon,
        bank_rows=batch.bank_statement,
        rate_card=batch.rate_card,
    )
    t1_ms = round((time.perf_counter() - t1) * 1000, 2)
    steps.append(
        AgentStepTrace(
            step_num=2,
            name="3-Way Multi-Source Reconciliation",
            status="COMPLETED",
            duration_ms=t1_ms,
            summary=(
                f"Matched {len(recon_result.matches)} ERP<->Gateway<->Bank records across "
                f"{len(recon_result.settlements)} settlement UTRs; flagged {len(recon_result.exceptions)} recon exceptions."
            ),
            metrics={
                "matches": len(recon_result.matches),
                "settlement_batches": len(recon_result.settlements),
                "recon_exceptions": len(recon_result.exceptions),
            },
        )
    )

    # Step 3: Tax-Line, MDR Rate-Card & GSTR-2B Audit
    t2 = time.perf_counter()
    tax_audit = run_tax_and_mdr_audit(
        recon_rows=batch.razorpay_recon,
        gst_invoices=batch.gst_invoices,
        rate_card=batch.rate_card,
        start_exc_index=1,
    )
    t2_ms = round((time.perf_counter() - t2) * 1000, 2)
    steps.append(
        AgentStepTrace(
            step_num=3,
            name="Tax-Line, MDR & GSTR-2B Audit",
            status="COMPLETED",
            duration_ms=t2_ms,
            summary=(
                f"Audited {len(batch.razorpay_recon)} fee/GST lines against Rate Card; found "
                f"{format_inr(tax_audit.total_mdr_overcharge_paise)} MDR variance & "
                f"{format_inr(tax_audit.total_itc_at_risk_paise)} GST ITC at risk."
            ),
            metrics={
                "tax_exceptions": len(tax_audit.exceptions),
                "mdr_overcharge_paise": tax_audit.total_mdr_overcharge_paise,
                "itc_at_risk_paise": tax_audit.total_itc_at_risk_paise,
            },
        )
    )

    all_exceptions = sorted(
        recon_result.exceptions + tax_audit.exceptions,
        key=lambda e: (0 if e.severity == "HIGH" else 1, -e.exposure_paise, e.exception_id),
    )

    # Step 4: Cash Position & 14-Day RBI Working-Day Forward Forecast
    t3 = time.perf_counter()
    cash_summary = build_cash_position_and_forecast(
        rate_card=batch.rate_card,
        bank_rows=batch.bank_statement,
        recon_rows=batch.razorpay_recon,
        matches=recon_result.matches,
        exceptions=all_exceptions,
        unmatched_bank_ids=recon_result.unmatched_bank_ids,
    )
    t3_ms = round((time.perf_counter() - t3) * 1000, 2)
    steps.append(
        AgentStepTrace(
            step_num=4,
            name="Cash Position & 14-Day Forecast",
            status="COMPLETED",
            duration_ms=t3_ms,
            summary=(
                f"Cleared cash {format_inr(cash_summary.actual_cleared_cash_paise)} + T+2 pipeline "
                f"{format_inr(cash_summary.confirmed_in_transit_t2_paise)}; Day-14 base forecast "
                f"{format_inr(cash_summary.day_14_base_cash_paise)}."
            ),
            metrics={
                "cleared_cash_paise": cash_summary.actual_cleared_cash_paise,
                "in_transit_paise": cash_summary.confirmed_in_transit_t2_paise,
                "day_14_base_paise": cash_summary.day_14_base_cash_paise,
            },
        )
    )

    # Step 5: Balanced Double-Entry Journal Generation
    t4 = time.perf_counter()
    journal_entries = build_journal_entries(
        batch.rate_card,
        batch.razorpay_recon,
        batch.bank_statement,
        recon_result,
        tax_audit,
    )
    t4_ms = round((time.perf_counter() - t4) * 1000, 2)
    steps.append(
        AgentStepTrace(
            step_num=5,
            name="Journal Entry & Close Pack Drafting",
            status="COMPLETED",
            duration_ms=t4_ms,
            summary=f"Generated {len(journal_entries)} balanced double-entry journal entries.",
            metrics={"journal_entries": len(journal_entries)},
        )
    )

    # Step 6: Independent Verification & Benchmark Report
    t5 = time.perf_counter()
    core_elapsed_ms = (time.perf_counter() - t_total_start) * 1000
    verification = verify_close(
        rate_card=batch.rate_card,
        recon_rows=batch.razorpay_recon,
        bank_rows=batch.bank_statement,
        recon_result=recon_result,
        tax_impacted_entity_ids=tax_audit.tax_impacted_entity_ids,
        all_exceptions=all_exceptions,
        journal_entries=journal_entries,
        elapsed_ms=core_elapsed_ms,
        total_source_records=stats["total_records"],
        ground_truth=batch.ground_truth if (evaluate_ground_truth and batch.ground_truth) else None,
    )
    t5_ms = round((time.perf_counter() - t5) * 1000, 2)
    steps.append(
        AgentStepTrace(
            step_num=6,
            name="Independent Conservation & Accuracy Check",
            status="COMPLETED" if verification.all_conservation_passed else "WARNING",
            duration_ms=t5_ms,
            summary=(
                f"Match rate {verification.match_rate_pct}%, conservation checks "
                f"{'ALL PASS' if verification.all_conservation_passed else 'FAILED'}, "
                f"throughput {verification.throughput_records_per_sec} records/sec."
            ),
            metrics={
                "match_rate_pct": verification.match_rate_pct,
                "all_conservation_passed": verification.all_conservation_passed,
                "throughput_records_per_sec": verification.throughput_records_per_sec,
            },
        )
    )

    close_md = generate_close_markdown(
        batch.rate_card,
        verification,
        tax_audit,
        cash_summary,
        all_exceptions,
        journal_entries,
    )

    return FinanceControllerRun(
        run_id=run_id,
        batch=batch,
        recon_result=recon_result,
        tax_audit=tax_audit,
        cash_summary=cash_summary,
        all_exceptions=all_exceptions,
        journal_entries=journal_entries,
        verification=verification,
        steps=steps,
        close_markdown=close_md,
    )
