"""Independent Accounting Conservation & Ground-Truth Benchmark Verifier."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .models import (
    BankStatementRow,
    ExceptionItem,
    JournalEntry,
    MatchRecord,
    RateCard,
    RazorpayReconRow,
)
from .reconciler import ReconResult


@dataclass
class VerificationReport:
    conservation_checks: list[dict[str, Any]]
    all_conservation_passed: bool
    total_recon_records: int
    cleanly_matched_count: int
    in_transit_count: int
    exception_record_count: int
    total_exceptions_raised: int
    open_exceptions_count: int
    match_rate_pct: float
    rupee_verified_paise: int
    rupee_total_paise: int
    rupee_coverage_pct: float
    unresolved_exposure_paise: int
    throughput_records_per_sec: float
    elapsed_ms: float
    ambiguous_refused_count: int = 0
    unsafe_auto_guesses: int = 0
    ground_truth_benchmark: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "conservation_checks": self.conservation_checks,
            "all_conservation_passed": self.all_conservation_passed,
            "total_recon_records": self.total_recon_records,
            "cleanly_matched_count": self.cleanly_matched_count,
            "in_transit_count": self.in_transit_count,
            "exception_record_count": self.exception_record_count,
            "total_exceptions_raised": self.total_exceptions_raised,
            "open_exceptions_count": self.open_exceptions_count,
            "ambiguous_refused_count": self.ambiguous_refused_count,
            "unsafe_auto_guesses": self.unsafe_auto_guesses,
            "match_rate_pct": self.match_rate_pct,
            "rupee_verified_paise": self.rupee_verified_paise,
            "rupee_total_paise": self.rupee_total_paise,
            "rupee_coverage_pct": self.rupee_coverage_pct,
            "unresolved_exposure_paise": self.unresolved_exposure_paise,
            "throughput_records_per_sec": self.throughput_records_per_sec,
            "elapsed_ms": self.elapsed_ms,
            "ground_truth_benchmark": self.ground_truth_benchmark,
        }


def verify_close(
    rate_card: RateCard,
    recon_rows: list[RazorpayReconRow],
    bank_rows: list[BankStatementRow],
    recon_result: ReconResult,
    tax_impacted_entity_ids: set[str],
    all_exceptions: list[ExceptionItem],
    journal_entries: list[JournalEntry],
    elapsed_ms: float,
    total_source_records: int,
    ground_truth: dict[str, Any] | None = None,
) -> VerificationReport:
    """
    Verify accounting conservation invariants and evaluate accuracy against ground truth.
    """
    # 1. Conservation Check A: Bank Balance Tie-Out
    opening = rate_card.opening_bank_balance_paise
    sum_credits = sum(b.credit_paise for b in bank_rows)
    sum_debits = sum(b.debit_paise for b in bank_rows)
    computed_bank_closing = opening + sum_credits - sum_debits
    reported_bank_closing = bank_rows[-1].closing_balance_paise if bank_rows else opening
    bank_drift = computed_bank_closing - reported_bank_closing

    # 2. Conservation Check B: Razorpay Settlement Formula Tie-Out
    unbalanced_batches = [
        s.settlement_id for s in recon_result.settlements.values() if not s.formula_balanced
    ]

    # 3. Conservation Check C: Zero Silent Drops (Partition Completeness)
    # Every recon row is either cleanly matched (and not tax-impacted), IN_TRANSIT_T2 (and not tax-impacted),
    # or explicitly flagged in exceptions/impacted sets.
    exception_refs = {e.primary_ref for e in all_exceptions}
    clean_matched_ids: set[str] = set()
    auto_clean_matched_ids: set[str] = set()
    clean_in_transit_ids: set[str] = set()

    for m in recon_result.matches:
        eid = m.entity_id or ""
        if eid in recon_result.impacted_entity_ids or eid in tax_impacted_entity_ids:
            continue
        if m.status == "IN_TRANSIT_T2":
            clean_in_transit_ids.add(eid)
        else:
            clean_matched_ids.add(eid)
            if m.status != "MANUALLY_RESOLVED":
                auto_clean_matched_ids.add(eid)

    accounted_recon_ids = (
        clean_matched_ids
        | clean_in_transit_ids
        | recon_result.impacted_entity_ids
        | tax_impacted_entity_ids
    )
    silent_drops = [
        r.entity_id
        for r in recon_rows
        if r.entity_id not in accounted_recon_ids and r.entity_id not in exception_refs
    ]

    # 4. Conservation Check D: Double-Entry Journal Balance
    unbalanced_jes = [je.entry_id for je in journal_entries if not je.balanced]

    conservation_checks = [
        {
            "name": "Bank Cash Conservation (Opening + Credits - Debits = Closing)",
            "passed": bank_drift == 0,
            "drift_paise": bank_drift,
            "detail": f"Drift: {bank_drift} paise across {len(bank_rows)} bank lines",
        },
        {
            "name": "Razorpay Settlement Formula (Gross - Refunds +/- Adj - Fee - GST = Net)",
            "passed": len(unbalanced_batches) == 0,
            "drift_paise": 0 if not unbalanced_batches else -1,
            "detail": f"Verified {len(recon_result.settlements)} settlement batches; unbalanced: {len(unbalanced_batches)}",
        },
        {
            "name": "Zero Silent Drops (100% Partition Completeness)",
            "passed": len(silent_drops) == 0,
            "drift_paise": len(silent_drops),
            "detail": f"All {len(recon_rows)} Razorpay rows explicitly classified; drops: {len(silent_drops)}",
        },
        {
            "name": "Double-Entry Journal Balance (Total Dr == Total Cr)",
            "passed": len(unbalanced_jes) == 0,
            "drift_paise": len(unbalanced_jes),
            "detail": f"Generated {len(journal_entries)} balanced JEs; unbalanced: {len(unbalanced_jes)}",
        },
    ]

    # Metrics
    total_recon = len(recon_rows)
    clean_total = len(clean_matched_ids) + len(clean_in_transit_ids)
    exc_record_count = total_recon - clean_total
    match_rate = round((clean_total / total_recon) * 100, 2) if total_recon else 0.0

    clean_rupees = sum(
        r.amount_paise for r in recon_rows if r.entity_id in (clean_matched_ids | clean_in_transit_ids)
    )
    total_rupees = sum(r.amount_paise for r in recon_rows)
    rupee_cov = round((clean_rupees / total_rupees) * 100, 2) if total_rupees else 0.0

    open_excs = [e for e in all_exceptions if e.resolution_status == "OPEN"]
    unresolved_exposure = sum(e.exposure_paise for e in open_excs)
    secs = max(elapsed_ms / 1000.0, 0.0001)
    throughput = round(total_source_records / secs, 1)

    # 5. Ground-Truth Benchmark Evaluation (if oracle available)
    gt_benchmark: dict[str, Any] = {}
    if ground_truth and "records" in ground_truth:
        gt_recs: dict[str, dict[str, Any]] = ground_truth["records"]
        tp_clean = 0
        fn_clean_false_alarm = 0
        fp_unsafe_match = 0
        tp_exc = 0
        fn_missed_exc = 0
        category_exact = 0
        category_checked = 0
        unsafe_ids: list[str] = []
        missed_ids: list[str] = []
        false_alarm_ids: list[str] = []

        # Map primary_ref / entity_id -> detected categories
        detected_cats_by_ref: dict[str, set[str]] = {}
        for e in all_exceptions:
            detected_cats_by_ref.setdefault(e.primary_ref, set()).add(e.category)
            for eid in e.evidence.get("entity_ids", []) if isinstance(e.evidence, dict) else []:
                detected_cats_by_ref.setdefault(eid, set()).add(e.category)
            for cid in e.candidate_ids:
                detected_cats_by_ref.setdefault(cid, set()).add(e.category)

        for rec_id, info in gt_recs.items():
            is_true_exc = bool(info.get("has_exception", False))
            exp_cat = info.get("expected_category", "")
            is_predicted_auto_clean = rec_id in (auto_clean_matched_ids | clean_in_transit_ids)
            is_predicted_exc = (
                rec_id in detected_cats_by_ref
                or rec_id in recon_result.impacted_entity_ids
                or rec_id in tax_impacted_entity_ids
            )

            if not is_true_exc:
                if is_predicted_auto_clean:
                    tp_clean += 1
                else:
                    fn_clean_false_alarm += 1
                    false_alarm_ids.append(rec_id)
            else:
                if is_predicted_auto_clean:
                    fp_unsafe_match += 1
                    unsafe_ids.append(rec_id)
                elif is_predicted_exc:
                    tp_exc += 1
                    if exp_cat:
                        category_checked += 1
                        if exp_cat in detected_cats_by_ref.get(rec_id, set()):
                            category_exact += 1
                else:
                    fn_missed_exc += 1
                    missed_ids.append(rec_id)

        precision = round((tp_clean / (tp_clean + fp_unsafe_match)) * 100, 2) if (tp_clean + fp_unsafe_match) else 100.0
        clean_recall = round((tp_clean / (tp_clean + fn_clean_false_alarm)) * 100, 2) if (tp_clean + fn_clean_false_alarm) else 100.0
        exc_recall = round((tp_exc / (tp_exc + fn_missed_exc)) * 100, 2) if (tp_exc + fn_missed_exc) else 100.0
        cat_acc = round((category_exact / category_checked) * 100, 2) if category_checked else 100.0

        gt_benchmark = {
            "evaluated_records": len(gt_recs),
            "true_positive_clean_matches": tp_clean,
            "false_positive_unsafe_matches": fp_unsafe_match,
            "false_alarm_on_clean": fn_clean_false_alarm,
            "false_alarm_ids": false_alarm_ids,
            "unsafe_match_ids": unsafe_ids,
            "true_positive_exceptions": tp_exc,
            "false_negative_missed_exceptions": fn_missed_exc,
            "missed_exception_ids": missed_ids,
            "auto_match_precision_pct": precision,
            "clean_match_recall_pct": clean_recall,
            "exception_detection_recall_pct": exc_recall,
            "exception_category_accuracy_pct": cat_acc,
        }

    ambiguous_refused_count = sum(1 for e in all_exceptions if e.category == "AMBIGUOUS_CANDIDATE")
    deterministic_unsafe_count = sum(
        1
        for m in recon_result.matches
        if m.status != "MANUALLY_RESOLVED"
        and (m.match_rule not in {"EXACT_ORDER_ID", "DETERMINISTIC_FALLBACK"} or m.confidence < 0.95)
    )
    unsafe_auto_guesses = max(
        deterministic_unsafe_count,
        int(gt_benchmark.get("false_positive_unsafe_matches", 0)),
    )

    return VerificationReport(
        conservation_checks=conservation_checks,
        all_conservation_passed=all(c["passed"] for c in conservation_checks),
        total_recon_records=total_recon,
        cleanly_matched_count=len(clean_matched_ids),
        in_transit_count=len(clean_in_transit_ids),
        exception_record_count=exc_record_count,
        total_exceptions_raised=len(all_exceptions),
        open_exceptions_count=len(open_excs),
        ambiguous_refused_count=ambiguous_refused_count,
        unsafe_auto_guesses=unsafe_auto_guesses,
        match_rate_pct=match_rate,
        rupee_verified_paise=clean_rupees,
        rupee_total_paise=total_rupees,
        rupee_coverage_pct=rupee_cov,
        unresolved_exposure_paise=unresolved_exposure,
        throughput_records_per_sec=throughput,
        elapsed_ms=round(elapsed_ms, 2),
        ground_truth_benchmark=gt_benchmark,
    )
