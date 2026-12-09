"""3-Way Multi-Source Reconciliation Engine (ERP Orders <-> Razorpay Recon <-> Bank Statement)."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from .models import (
    BankStatementRow,
    ERPOrderRecord,
    ExceptionItem,
    MatchRecord,
    RateCard,
    RazorpayReconRow,
    add_rbi_working_days,
    format_inr,
    parse_date,
)

UTR_REGEX = re.compile(r"(RZPX\d{12}|[A-Z]{4}\d{10,16})")


@dataclass
class SettlementSummary:
    settlement_id: str
    settlement_utr: str
    settled_at: str
    gross_payments_paise: int
    gross_refunds_paise: int
    net_adjustments_paise: int
    total_fee_paise: int
    total_tax_paise: int
    total_tds_paise: int
    computed_net_payout_paise: int
    formula_balanced: bool
    bank_txn_id: str | None
    bank_credit_paise: int
    bank_variance_paise: int
    bank_status: str  # "BANK_MATCHED" | "BANK_CREDIT_MISSING" | "BANK_SHORT_CREDIT"
    entity_ids: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "settlement_id": self.settlement_id,
            "settlement_utr": self.settlement_utr,
            "settled_at": self.settled_at,
            "gross_payments_paise": self.gross_payments_paise,
            "gross_refunds_paise": self.gross_refunds_paise,
            "net_adjustments_paise": self.net_adjustments_paise,
            "total_fee_paise": self.total_fee_paise,
            "total_tax_paise": self.total_tax_paise,
            "total_tds_paise": self.total_tds_paise,
            "computed_net_payout_paise": self.computed_net_payout_paise,
            "formula_balanced": self.formula_balanced,
            "bank_txn_id": self.bank_txn_id,
            "bank_credit_paise": self.bank_credit_paise,
            "bank_variance_paise": self.bank_variance_paise,
            "bank_status": self.bank_status,
            "entity_count": len(self.entity_ids),
            "entity_ids": self.entity_ids,
        }


@dataclass
class ReconResult:
    matches: list[MatchRecord]
    exceptions: list[ExceptionItem]
    settlements: dict[str, SettlementSummary]
    impacted_entity_ids: set[str]
    matched_entity_ids: set[str]
    in_transit_entity_ids: set[str]
    unmatched_bank_ids: set[str]


def _erp_to_recon_type(erp_txn_type: str) -> str:
    return "payment" if erp_txn_type == "sale" else "refund"


def run_three_way_reconciliation(
    erp_orders: list[ERPOrderRecord],
    recon_rows: list[RazorpayReconRow],
    bank_rows: list[BankStatementRow],
    rate_card: RateCard,
) -> ReconResult:
    """Execute deterministic multi-pass 3-way reconciliation without guessing on ambiguity."""
    as_of_date = parse_date(rate_card.as_of_date)
    holidays = rate_card.holiday_dates
    exceptions: list[ExceptionItem] = []
    exc_counter = 1

    def next_exc_id() -> str:
        nonlocal exc_counter
        eid = f"EXC-{exc_counter:04d}"
        exc_counter += 1
        return eid

    # ------------------------------------------------------------------
    # Pass 1: Settlement Batch Aggregation & Gateway <-> Bank UTR Match
    # ------------------------------------------------------------------
    settlements: dict[str, SettlementSummary] = {}
    rows_by_settlement: dict[str, list[RazorpayReconRow]] = {}
    for row in recon_rows:
        if row.settlement_id:
            rows_by_settlement.setdefault(row.settlement_id, []).append(row)

    bank_by_utr: dict[str, BankStatementRow] = {b.utr: b for b in bank_rows if b.utr}
    matched_bank_ids: set[str] = set()
    batch_bank_issue_entities: dict[str, str] = {}  # entity_id -> BANK_CREDIT_MISSING | BANK_SHORT_CREDIT

    for setl_id, s_rows in sorted(rows_by_settlement.items()):
        utr = next((r.settlement_utr for r in s_rows if r.settlement_utr), "")
        settled_at = next((r.settled_at for r in s_rows if r.settled_at), "")

        gross_pay = sum(r.amount_paise for r in s_rows if r.txn_type == "payment")
        gross_rfnd = sum(r.amount_paise for r in s_rows if r.txn_type == "refund")
        net_adj = sum(r.credit_paise - r.debit_paise for r in s_rows if r.txn_type == "adjustment")
        total_fee = sum(r.fee_paise for r in s_rows)
        total_tax = sum(r.tax_paise for r in s_rows)
        total_tds = sum(r.tds_paise for r in s_rows)
        computed_net = sum(r.credit_paise - r.debit_paise for r in s_rows)
        expected_formula = gross_pay - gross_rfnd + net_adj - total_fee - total_tax - total_tds
        formula_ok = expected_formula == computed_net

        # Lookup bank row by UTR, fallback to narration match
        bank_match = bank_by_utr.get(utr) if utr else None
        if bank_match is None and utr:
            for b in bank_rows:
                if b.bank_txn_id not in matched_bank_ids and (
                    utr in b.narration or setl_id in b.narration
                ):
                    bank_match = b
                    break

        if bank_match is None:
            bank_status = "BANK_CREDIT_MISSING"
            bank_credit = 0
            bank_var = -computed_net
            bank_txn_id = None
            for r in s_rows:
                batch_bank_issue_entities[r.entity_id] = "BANK_CREDIT_MISSING"
            exceptions.append(
                ExceptionItem(
                    exception_id=next_exc_id(),
                    category="BANK_CREDIT_MISSING",
                    severity="HIGH",
                    source="BANK_MATCH",
                    primary_ref=setl_id,
                    order_id="",
                    settlement_id=setl_id,
                    utr=utr,
                    exposure_paise=computed_net,
                    variance_paise=-computed_net,
                    title=f"Missing bank credit for settled batch {setl_id}",
                    description=(
                        f"Razorpay Recon shows {setl_id} (UTR {utr}) settled on {settled_at} "
                        f"for net {format_inr(computed_net)} ({len(s_rows)} txns), but no matching credit "
                        f"appeared in bank statement."
                    ),
                    evidence={
                        "settlement_id": setl_id,
                        "utr": utr,
                        "settled_at": settled_at,
                        "computed_net_payout_paise": computed_net,
                        "entity_ids": [r.entity_id for r in s_rows],
                    },
                    recommended_action="Raise high-priority UTR trace with Razorpay Nodal Ops & HDFC Bank.",
                    owner="Treasury Ops",
                )
            )
        else:
            matched_bank_ids.add(bank_match.bank_txn_id)
            bank_txn_id = bank_match.bank_txn_id
            bank_credit = bank_match.credit_paise
            bank_var = bank_credit - computed_net
            if bank_var == 0:
                bank_status = "BANK_MATCHED"
            else:
                bank_status = "BANK_SHORT_CREDIT"
                for r in s_rows:
                    batch_bank_issue_entities[r.entity_id] = "BANK_SHORT_CREDIT"
                exceptions.append(
                    ExceptionItem(
                        exception_id=next_exc_id(),
                        category="BANK_SHORT_CREDIT",
                        severity="HIGH",
                        source="BANK_MATCH",
                        primary_ref=setl_id,
                        order_id="",
                        settlement_id=setl_id,
                        utr=utr,
                        exposure_paise=abs(bank_var),
                        variance_paise=bank_var,
                        title=f"Bank short credit on settlement {setl_id}",
                        description=(
                            f"Settlement {setl_id} (UTR {utr}) expected {format_inr(computed_net)}, "
                            f"but bank {bank_txn_id} credited {format_inr(bank_credit)} "
                            f"(variance {format_inr(bank_var)})."
                        ),
                        evidence={
                            "settlement_id": setl_id,
                            "utr": utr,
                            "bank_txn_id": bank_txn_id,
                            "computed_net_payout_paise": computed_net,
                            "bank_credit_paise": bank_credit,
                            "variance_paise": bank_var,
                            "entity_ids": [r.entity_id for r in s_rows],
                        },
                        recommended_action="Verify undisclosed bank/NEFT charges or partial nodal hold.",
                        owner="Treasury Ops",
                    )
                )

        settlements[setl_id] = SettlementSummary(
            settlement_id=setl_id,
            settlement_utr=utr,
            settled_at=settled_at,
            gross_payments_paise=gross_pay,
            gross_refunds_paise=gross_rfnd,
            net_adjustments_paise=net_adj,
            total_fee_paise=total_fee,
            total_tax_paise=total_tax,
            total_tds_paise=total_tds,
            computed_net_payout_paise=computed_net,
            formula_balanced=formula_ok,
            bank_txn_id=bank_txn_id,
            bank_credit_paise=bank_credit,
            bank_variance_paise=bank_var,
            bank_status=bank_status,
            entity_ids=[r.entity_id for r in s_rows],
        )

    # Check for orphan bank lines
    unmatched_bank_ids: set[str] = set()
    for b in bank_rows:
        if b.bank_txn_id not in matched_bank_ids:
            unmatched_bank_ids.add(b.bank_txn_id)
            amt = b.credit_paise if b.credit_paise > 0 else b.debit_paise
            exceptions.append(
                ExceptionItem(
                    exception_id=next_exc_id(),
                    category="ORPHAN_BANK_CREDIT",
                    severity="HIGH",
                    source="BANK_MATCH",
                    primary_ref=b.bank_txn_id,
                    order_id="",
                    settlement_id="",
                    utr=b.utr,
                    exposure_paise=amt,
                    variance_paise=amt,
                    title=f"Unmatched bank entry {b.bank_txn_id} ({format_inr(amt)})",
                    description=(
                        f"Bank line {b.bank_txn_id} on {b.value_date} with narration '{b.narration}' "
                        f"and UTR '{b.utr}' does not match any Razorpay settlement batch."
                    ),
                    evidence=b.to_dict(),
                    recommended_action="Verify with treasury/accounts receivable; book to Unapplied Receipts if non-Razorpay.",
                    owner="Treasury Ops",
                )
            )

    # ------------------------------------------------------------------
    # Pass 2: ERP Duplicate Check & Exact 1:1 Order ID Match
    # ------------------------------------------------------------------
    erp_by_key: dict[tuple[str, str], list[ERPOrderRecord]] = {}
    unmatched_erps: list[ERPOrderRecord] = []

    for erp in sorted(erp_orders, key=lambda e: e.erp_ref):
        if erp.order_id:
            key = (erp.order_id, _erp_to_recon_type(erp.txn_type))
            erp_by_key.setdefault(key, []).append(erp)
        else:
            unmatched_erps.append(erp)

    primary_erp_by_key: dict[tuple[str, str], ERPOrderRecord] = {}
    for key, dup_list in erp_by_key.items():
        primary_erp_by_key[key] = dup_list[0]
        for extra in dup_list[1:]:
            exceptions.append(
                ExceptionItem(
                    exception_id=next_exc_id(),
                    category="DUPLICATE_ERP_ENTRY",
                    severity="MEDIUM",
                    source="3-WAY_RECON",
                    primary_ref=extra.erp_ref,
                    order_id=extra.order_id,
                    settlement_id="",
                    utr="",
                    exposure_paise=extra.expected_amount_paise,
                    variance_paise=extra.expected_amount_paise,
                    title=f"Duplicate ERP booking {extra.erp_ref} for {extra.order_id}",
                    description=(
                        f"ERP recorded {extra.erp_ref} for order {extra.order_id} ({format_inr(extra.expected_amount_paise)}), "
                        f"duplicating primary entry {dup_list[0].erp_ref}."
                    ),
                    evidence={"primary_erp_ref": dup_list[0].erp_ref, "duplicate_erp": extra.to_dict()},
                    recommended_action="Reverse duplicate ERP journal entry to avoid double revenue/refund recognition.",
                    owner="GL Accounting",
                )
            )

    recon_by_key: dict[tuple[str, str], list[RazorpayReconRow]] = {}
    for row in recon_rows:
        if row.order_id and row.txn_type in ("payment", "refund"):
            recon_by_key.setdefault((row.order_id, row.txn_type), []).append(row)

    matches: list[MatchRecord] = []
    match_counter = 1
    matched_erp_refs: set[str] = set()
    matched_entity_ids: set[str] = set()
    in_transit_entity_ids: set[str] = set()
    impacted_entity_ids: set[str] = set(batch_bank_issue_entities.keys())

    def register_match(
        erp: ERPOrderRecord,
        row: RazorpayReconRow,
        rule: str,
        confidence: float,
        note: str,
    ) -> None:
        nonlocal match_counter
        cap_d = parse_date(row.captured_date)
        exp_setl_date = add_rbi_working_days(cap_d, rate_card.settlement_cycle_days, holidays)
        setl_summary = settlements.get(row.settlement_id) if row.settlement_id else None
        bank_txn_id = setl_summary.bank_txn_id if setl_summary else None

        # Check bank issue or overdue
        if row.entity_id in batch_bank_issue_entities:
            # ERP <-> Gateway matched, but settlement-to-bank leg failed; keep in impacted set
            impacted_entity_ids.add(row.entity_id)
            matches.append(
                MatchRecord(
                    match_id=f"M-{match_counter:04d}",
                    erp_ref=erp.erp_ref,
                    entity_id=row.entity_id,
                    order_id=row.order_id,
                    settlement_id=row.settlement_id,
                    settlement_utr=row.settlement_utr,
                    bank_txn_id=bank_txn_id,
                    txn_type=row.txn_type,
                    match_rule=rule,
                    status=batch_bank_issue_entities[row.entity_id],
                    erp_amount_paise=erp.expected_amount_paise,
                    gateway_amount_paise=row.amount_paise,
                    fee_paise=row.fee_paise,
                    tax_paise=row.tax_paise,
                    net_settled_paise=row.net_settlement_contribution_paise,
                    expected_settlement_date=exp_setl_date.isoformat(),
                    confidence=confidence,
                    audit_note=f"ERP<->Gateway matched, blocked by {batch_bank_issue_entities[row.entity_id]}.",
                )
            )
            match_counter += 1
            return

        if not row.settlement_id:
            if exp_setl_date > as_of_date:
                status = "IN_TRANSIT_T2"
                in_transit_entity_ids.add(row.entity_id)
            else:
                impacted_entity_ids.add(row.entity_id)
                exceptions.append(
                    ExceptionItem(
                        exception_id=next_exc_id(),
                        category="SETTLEMENT_OVERDUE",
                        severity="HIGH",
                        source="3-WAY_RECON",
                        primary_ref=row.entity_id,
                        order_id=row.order_id,
                        settlement_id="",
                        utr="",
                        exposure_paise=row.credit_paise or row.amount_paise,
                        variance_paise=row.credit_paise or row.amount_paise,
                        title=f"Overdue settlement for {row.entity_id} (expected {exp_setl_date.isoformat()})",
                        description=(
                            f"Payment {row.entity_id} captured on {row.captured_date} was due for T+2 RBI settlement "
                            f"on {exp_setl_date.isoformat()}, but remains unsettled as of {rate_card.as_of_date}."
                        ),
                        evidence={"erp": erp.to_dict(), "recon": row.to_dict(), "expected_settlement_date": exp_setl_date.isoformat()},
                        recommended_action="Check Razorpay Risk/Settlement Hold dashboard and escalate if KYC/hold flag active.",
                        owner="Treasury Ops",
                    )
                )
                return
        else:
            status = "IN_TRANSIT_T2" if False else ("MATCHED_FALLBACK" if rule == "DETERMINISTIC_FALLBACK" else "MATCHED")
            matched_entity_ids.add(row.entity_id)

        matches.append(
            MatchRecord(
                match_id=f"M-{match_counter:04d}",
                erp_ref=erp.erp_ref,
                entity_id=row.entity_id,
                order_id=row.order_id,
                settlement_id=row.settlement_id,
                settlement_utr=row.settlement_utr,
                bank_txn_id=bank_txn_id,
                txn_type=row.txn_type,
                match_rule=rule,
                status=status,
                erp_amount_paise=erp.expected_amount_paise,
                gateway_amount_paise=row.amount_paise,
                fee_paise=row.fee_paise,
                tax_paise=row.tax_paise,
                net_settled_paise=row.net_settlement_contribution_paise,
                expected_settlement_date=exp_setl_date.isoformat(),
                confidence=confidence,
                audit_note=note,
            )
        )
        match_counter += 1

    for key, erp in primary_erp_by_key.items():
        candidates = recon_by_key.get(key, [])
        if len(candidates) == 1:
            row = candidates[0]
            matched_erp_refs.add(erp.erp_ref)
            if erp.expected_amount_paise != row.amount_paise:
                var = row.amount_paise - erp.expected_amount_paise
                impacted_entity_ids.add(row.entity_id)
                exceptions.append(
                    ExceptionItem(
                        exception_id=next_exc_id(),
                        category="AMOUNT_MISMATCH",
                        severity="HIGH",
                        source="3-WAY_RECON",
                        primary_ref=row.entity_id,
                        order_id=row.order_id,
                        settlement_id=row.settlement_id,
                        utr=row.settlement_utr,
                        exposure_paise=abs(var),
                        variance_paise=var,
                        title=f"Amount mismatch on {row.order_id}: ERP {format_inr(erp.expected_amount_paise)} vs RZP {format_inr(row.amount_paise)}",
                        description=(
                            f"Order {row.order_id} ({erp.erp_ref} <-> {row.entity_id}) differs by {format_inr(var)} "
                            f"(possible partial capture, coupon sync gap, or FX drift)."
                        ),
                        evidence={"erp": erp.to_dict(), "recon": row.to_dict(), "variance_paise": var},
                        recommended_action="Verify partial capture/discount code in OMS and book Sales Allowance or capture remainder.",
                        owner="Revenue Ops",
                    )
                )
            else:
                register_match(
                    erp,
                    row,
                    rule="EXACT_ORDER_ID",
                    confidence=1.0,
                    note="Exact order_id + txn_type + paise-level amount match.",
                )
        elif len(candidates) == 0:
            unmatched_erps.append(erp)

    # ------------------------------------------------------------------
    # Pass 3: Deterministic Fallback Matching & Strict Ambiguity Refusal
    # ------------------------------------------------------------------
    still_unmatched_recons = [
        r
        for r in recon_rows
        if r.entity_id not in matched_entity_ids
        and r.entity_id not in in_transit_entity_ids
        and not any(m.entity_id == r.entity_id for m in matches)
        and not any(e.primary_ref == r.entity_id for e in exceptions)
    ]

    # Separate adjustments immediately
    unmatched_pay_rfnd: list[RazorpayReconRow] = []
    for r in still_unmatched_recons:
        if r.txn_type == "adjustment":
            impacted_entity_ids.add(r.entity_id)
            exceptions.append(
                ExceptionItem(
                    exception_id=next_exc_id(),
                    category="CHARGEBACK_DISPUTE_HOLD",
                    severity="HIGH",
                    source="3-WAY_RECON",
                    primary_ref=r.entity_id,
                    order_id=r.order_id,
                    settlement_id=r.settlement_id,
                    utr=r.settlement_utr,
                    exposure_paise=r.debit_paise or r.amount_paise,
                    variance_paise=-(r.debit_paise or r.amount_paise),
                    title=f"Unreconciled chargeback/adjustment {r.entity_id} ({format_inr(r.debit_paise)})",
                    description=(
                        f"Adjustment {r.entity_id} deducted {format_inr(r.debit_paise)} from settlement {r.settlement_id} "
                        f"({r.notes}) with no corresponding ERP credit note or dispute entry."
                    ),
                    evidence=r.to_dict(),
                    recommended_action="Submit chargeback representment docs on Razorpay Dashboard or book Dispute Reserve JE.",
                    owner="Risk & Disputes",
                )
            )
        else:
            unmatched_pay_rfnd.append(r)

    # Attempt fallback match ONLY for unmatched ERPs (typically webhook dropped order_id)
    claimed_recon_ids: set[str] = set()
    ambiguous_recon_ids: set[str] = set()

    for erp in unmatched_erps:
        if erp.erp_ref in matched_erp_refs:
            continue
        target_type = _erp_to_recon_type(erp.txn_type)
        erp_d = parse_date(erp.captured_date)

        # Find all unmatched recon candidates with exact amount, type, method, date within +/- 1 day
        recon_candidates = [
            r
            for r in unmatched_pay_rfnd
            if r.entity_id not in claimed_recon_ids
            and r.txn_type == target_type
            and r.amount_paise == erp.expected_amount_paise
            and r.method == erp.method
            and abs((parse_date(r.captured_date) - erp_d).days) <= 1
        ]
        # Symmetry check against the full unmatched ERP snapshot:
        # how many unmatched ERPs share this same signature?
        erp_peers = [
            e
            for e in unmatched_erps
            if e.txn_type == erp.txn_type
            and e.expected_amount_paise == erp.expected_amount_paise
            and e.method == erp.method
            and abs((parse_date(e.captured_date) - erp_d).days) <= 1
        ]

        if len(recon_candidates) == 1 and len(erp_peers) == 1:
            cand = recon_candidates[0]
            claimed_recon_ids.add(cand.entity_id)
            matched_erp_refs.add(erp.erp_ref)
            register_match(
                erp,
                cand,
                rule="DETERMINISTIC_FALLBACK",
                confidence=0.95,
                note=(
                    f"ERP missing order_id; uniquely matched to {cand.entity_id} by exact "
                    f"amount ({format_inr(cand.amount_paise)}), method ({cand.method}), and date."
                ),
            )
        elif len(recon_candidates) >= 1 and (len(recon_candidates) > 1 or len(erp_peers) > 1):
            # Refuse unsafe matching! Emit honest AMBIGUOUS_CANDIDATE
            cand_ids = [c.entity_id for c in recon_candidates]
            peer_refs = [p.erp_ref for p in erp_peers]
            for c in recon_candidates:
                ambiguous_recon_ids.add(c.entity_id)
                impacted_entity_ids.add(c.entity_id)
            matched_erp_refs.add(erp.erp_ref)
            exceptions.append(
                ExceptionItem(
                    exception_id=next_exc_id(),
                    category="AMBIGUOUS_CANDIDATE",
                    severity="HIGH",
                    source="3-WAY_RECON",
                    primary_ref=erp.erp_ref,
                    order_id="",
                    settlement_id=recon_candidates[0].settlement_id,
                    utr=recon_candidates[0].settlement_utr,
                    exposure_paise=erp.expected_amount_paise,
                    variance_paise=0,
                    title=f"Ambiguous match refused for {erp.erp_ref} ({format_inr(erp.expected_amount_paise)} {erp.method.upper()})",
                    description=(
                        f"{erp.erp_ref} is missing order_id and has {len(recon_candidates)} gateway candidates "
                        f"({', '.join(cand_ids)}) across {len(erp_peers)} ERP peers ({', '.join(peer_refs)}) "
                        f"with identical amount & method. Refusing unsafe guess."
                    ),
                    evidence={
                        "erp": erp.to_dict(),
                        "candidate_recons": [c.to_dict() for c in recon_candidates],
                        "erp_peers": peer_refs,
                    },
                    candidate_ids=cand_ids,
                    recommended_action="Match manually using customer UPI VPA / email / Razorpay payment notes.",
                    owner="Finance Ops",
                )
            )
        else:
            exceptions.append(
                ExceptionItem(
                    exception_id=next_exc_id(),
                    category="MISSING_IN_GATEWAY",
                    severity="HIGH",
                    source="3-WAY_RECON",
                    primary_ref=erp.erp_ref,
                    order_id=erp.order_id,
                    settlement_id="",
                    utr="",
                    exposure_paise=erp.expected_amount_paise,
                    variance_paise=-erp.expected_amount_paise,
                    title=f"ERP order {erp.erp_ref} missing in Razorpay Recon",
                    description=(
                        f"ERP {erp.erp_ref} ({erp.order_id}, {format_inr(erp.expected_amount_paise)}) "
                        f"has no matching payment/refund in Razorpay Recon."
                    ),
                    evidence=erp.to_dict(),
                    recommended_action="Check if payment remained in 'authorized' (uncaptured) or failed state.",
                    owner="Finance Ops",
                )
            )

    # Any remaining unclaimed gateway transactions are ORPHAN_GATEWAY_TXN
    for r in unmatched_pay_rfnd:
        if r.entity_id not in claimed_recon_ids and r.entity_id not in ambiguous_recon_ids:
            impacted_entity_ids.add(r.entity_id)
            exceptions.append(
                ExceptionItem(
                    exception_id=next_exc_id(),
                    category="ORPHAN_GATEWAY_TXN",
                    severity="MEDIUM",
                    source="3-WAY_RECON",
                    primary_ref=r.entity_id,
                    order_id=r.order_id,
                    settlement_id=r.settlement_id,
                    utr=r.settlement_utr,
                    exposure_paise=r.amount_paise,
                    variance_paise=r.amount_paise if r.txn_type == "payment" else -r.amount_paise,
                    title=f"Orphan gateway {r.txn_type} {r.entity_id} ({format_inr(r.amount_paise)})",
                    description=(
                        f"Razorpay {r.txn_type} {r.entity_id} (order {r.order_id}, {format_inr(r.amount_paise)}) "
                        f"settled in {r.settlement_id or 'UNSETTLED'} has no corresponding record in ERP."
                    ),
                    evidence=r.to_dict(),
                    recommended_action="Confirm if created via Razorpay Payment Link / Dashboard refund and sync to ERP.",
                    owner="Revenue Ops",
                )
            )

    return ReconResult(
        matches=matches,
        exceptions=exceptions,
        settlements=settlements,
        impacted_entity_ids=impacted_entity_ids,
        matched_entity_ids=matched_entity_ids,
        in_transit_entity_ids=in_transit_entity_ids,
        unmatched_bank_ids=unmatched_bank_ids,
    )
