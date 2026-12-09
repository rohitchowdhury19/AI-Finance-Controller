"""Tax-Line, MDR Rate-Card, and GSTR-2B Input Tax Credit (ITC) Auditor."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .models import (
    ExceptionItem,
    GSTTaxLineRow,
    RateCard,
    RazorpayReconRow,
    calc_gst_on_fee,
    format_inr,
)


@dataclass
class TaxAuditResult:
    exceptions: list[ExceptionItem]
    tax_impacted_entity_ids: set[str]
    total_charged_fee_paise: int
    total_expected_fee_paise: int
    total_mdr_overcharge_paise: int
    total_gst_deducted_paise: int
    total_itc_verified_paise: int
    total_itc_at_risk_paise: int
    method_breakdown: list[dict[str, Any]] = field(default_factory=list)
    gstr2b_reconciliation: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "total_charged_fee_paise": self.total_charged_fee_paise,
            "total_expected_fee_paise": self.total_expected_fee_paise,
            "total_mdr_overcharge_paise": self.total_mdr_overcharge_paise,
            "total_gst_deducted_paise": self.total_gst_deducted_paise,
            "total_itc_verified_paise": self.total_itc_verified_paise,
            "total_itc_at_risk_paise": self.total_itc_at_risk_paise,
            "method_breakdown": self.method_breakdown,
            "gstr2b_reconciliation": self.gstr2b_reconciliation,
        }


def run_tax_and_mdr_audit(
    recon_rows: list[RazorpayReconRow],
    gst_invoices: list[GSTTaxLineRow],
    rate_card: RateCard,
    start_exc_index: int = 1,
) -> TaxAuditResult:
    """Verify every row's MDR fee against contracted RateCard and reconcile 18% GST against GSTR-2B."""
    exceptions: list[ExceptionItem] = []
    tax_impacted_entity_ids: set[str] = set()
    exc_counter = start_exc_index

    def next_exc_id() -> str:
        nonlocal exc_counter
        eid = f"TAX-{exc_counter:04d}"
        exc_counter += 1
        return eid

    total_charged_fee = 0
    total_expected_fee = 0
    total_mdr_overcharge = 0
    total_gst_deducted = 0

    method_agg: dict[str, dict[str, int]] = {}
    settled_gst_by_batch: dict[str, dict[str, Any]] = {}

    for row in recon_rows:
        exp_fee = rate_card.expected_fee_paise(row)
        exp_tax_on_actual_fee = calc_gst_on_fee(row.fee_paise, rate_card.gst_bps)
        exp_tax_on_contract_fee = calc_gst_on_fee(exp_fee, rate_card.gst_bps)

        total_charged_fee += row.fee_paise
        total_expected_fee += exp_fee
        total_gst_deducted += row.tax_paise

        bucket_name = (
            f"{row.method}_intl"
            if row.is_international
            else (
                f"card_{row.card_network.lower()}"
                if row.method == "card" and row.card_network
                else ("instant_refund" if row.instant_refund else row.method)
            )
        )
        m_stats = method_agg.setdefault(
            bucket_name,
            {
                "count": 0,
                "gross_paise": 0,
                "charged_fee_paise": 0,
                "expected_fee_paise": 0,
                "gst_paise": 0,
            },
        )
        m_stats["count"] += 1
        m_stats["gross_paise"] += row.amount_paise
        m_stats["charged_fee_paise"] += row.fee_paise
        m_stats["expected_fee_paise"] += exp_fee
        m_stats["gst_paise"] += row.tax_paise

        # 1. Check MDR Rate-Card compliance
        if row.fee_paise != exp_fee:
            fee_var = row.fee_paise - exp_fee
            tax_var = row.tax_paise - exp_tax_on_contract_fee
            total_var = fee_var + tax_var
            total_mdr_overcharge += fee_var
            tax_impacted_entity_ids.add(row.entity_id)

            exceptions.append(
                ExceptionItem(
                    exception_id=next_exc_id(),
                    category="MDR_OVERCHARGE",
                    severity="MEDIUM" if abs(total_var) < 50000 else "HIGH",
                    source="TAX_AUDIT",
                    primary_ref=row.entity_id,
                    order_id=row.order_id,
                    settlement_id=row.settlement_id,
                    utr=row.settlement_utr,
                    exposure_paise=abs(total_var),
                    variance_paise=total_var,
                    title=(
                        f"MDR overcharge on {row.entity_id} ({row.method.upper()}): "
                        f"billed {format_inr(row.fee_paise)} vs contracted {format_inr(exp_fee)}"
                    ),
                    description=(
                        f"Gateway charged {format_inr(row.fee_paise)} fee + {format_inr(row.tax_paise)} GST "
                        f"on {format_inr(row.amount_paise)} {bucket_name}, exceeding Rate Card fee "
                        f"{format_inr(exp_fee)} + {format_inr(exp_tax_on_contract_fee)} GST by {format_inr(total_var)}."
                    ),
                    evidence={
                        "entity_id": row.entity_id,
                        "order_id": row.order_id,
                        "method": row.method,
                        "card_network": row.card_network,
                        "is_international": row.is_international,
                        "amount_paise": row.amount_paise,
                        "charged_fee_paise": row.fee_paise,
                        "expected_fee_paise": exp_fee,
                        "charged_gst_paise": row.tax_paise,
                        "expected_gst_paise": exp_tax_on_contract_fee,
                        "total_overcharge_paise": total_var,
                    },
                    recommended_action="Raise Razorpay Billing Dispute for MDR rate-card clawback credit note.",
                    owner="Tax & Billing",
                )
            )
        # 2. Check 18% GST calculation integrity on charged fee
        elif row.tax_paise != exp_tax_on_actual_fee:
            gst_var = row.tax_paise - exp_tax_on_actual_fee
            tax_impacted_entity_ids.add(row.entity_id)
            exceptions.append(
                ExceptionItem(
                    exception_id=next_exc_id(),
                    category="GST_TAX_VARIANCE",
                    severity="MEDIUM",
                    source="TAX_AUDIT",
                    primary_ref=row.entity_id,
                    order_id=row.order_id,
                    settlement_id=row.settlement_id,
                    utr=row.settlement_utr,
                    exposure_paise=abs(gst_var),
                    variance_paise=gst_var,
                    title=f"18% GST calculation mismatch on {row.entity_id}",
                    description=(
                        f"Charged GST {format_inr(row.tax_paise)} does not equal 18% of fee "
                        f"{format_inr(row.fee_paise)} (expected {format_inr(exp_tax_on_actual_fee)})."
                    ),
                    evidence={
                        "entity_id": row.entity_id,
                        "fee_paise": row.fee_paise,
                        "charged_tax_paise": row.tax_paise,
                        "expected_tax_paise": exp_tax_on_actual_fee,
                    },
                    recommended_action="Reconcile GST rounding/rate on gateway tax invoice.",
                    owner="Tax & Compliance",
                )
            )

        if row.settlement_id:
            sb = settled_gst_by_batch.setdefault(
                row.settlement_id,
                {
                    "settlement_id": row.settlement_id,
                    "settled_at": row.settled_at,
                    "fee_paise": 0,
                    "tax_paise": 0,
                },
            )
            sb["fee_paise"] += row.fee_paise
            sb["tax_paise"] += row.tax_paise

    # 3. GSTR-2B / Razorpay Tax Invoice ITC Reconciliation
    inv_by_setl = {inv.settlement_id: inv for inv in gst_invoices}
    total_itc_verified = 0
    total_itc_at_risk = 0
    gstr2b_rows: list[dict[str, Any]] = []

    for setl_id, sb in sorted(settled_gst_by_batch.items(), key=lambda kv: kv[1]["settled_at"]):
        deducted_tax = sb["tax_paise"]
        if deducted_tax <= 0:
            continue
        inv = inv_by_setl.get(setl_id)
        if inv is None:
            total_itc_at_risk += deducted_tax
            gstr2b_rows.append(
                {
                    "settlement_id": setl_id,
                    "settled_at": sb["settled_at"],
                    "recon_fee_paise": sb["fee_paise"],
                    "recon_gst_paise": deducted_tax,
                    "invoice_id": None,
                    "invoice_gst_paise": 0,
                    "gstr2b_status": "MISSING_INVOICE",
                    "variance_paise": -deducted_tax,
                }
            )
            exceptions.append(
                ExceptionItem(
                    exception_id=next_exc_id(),
                    category="ITC_MISSING_INVOICE",
                    severity="HIGH",
                    source="TAX_AUDIT",
                    primary_ref=setl_id,
                    order_id="",
                    settlement_id=setl_id,
                    utr="",
                    exposure_paise=deducted_tax,
                    variance_paise=-deducted_tax,
                    title=f"Missing GST tax invoice (GSTR-2B) for {setl_id} ({format_inr(deducted_tax)} ITC at risk)",
                    description=(
                        f"Razorpay deducted {format_inr(deducted_tax)} GST on {format_inr(sb['fee_paise'])} MDR "
                        f"in settlement {setl_id}, but no matching SAC 998599 tax invoice is present in GSTR-2B."
                    ),
                    evidence={
                        "settlement_id": setl_id,
                        "settled_at": sb["settled_at"],
                        "fee_paise": sb["fee_paise"],
                        "gst_deducted_paise": deducted_tax,
                    },
                    recommended_action="Download missing Razorpay monthly tax invoice / hold ITC claim until GSTR-2B reflects.",
                    owner="Tax & Compliance",
                )
            )
        else:
            var = inv.total_gst_paise - deducted_tax
            if var == 0 and inv.gstr2b_status == "AVAILABLE":
                total_itc_verified += inv.total_gst_paise
                status = "ITC_VERIFIED"
            else:
                total_itc_at_risk += abs(var) if var != 0 else inv.total_gst_paise
                status = "ITC_MISMATCH"
                exceptions.append(
                    ExceptionItem(
                        exception_id=next_exc_id(),
                        category="GST_TAX_VARIANCE",
                        severity="MEDIUM",
                        source="TAX_AUDIT",
                        primary_ref=inv.tax_invoice_id,
                        order_id="",
                        settlement_id=setl_id,
                        utr="",
                        exposure_paise=abs(var),
                        variance_paise=var,
                        title=f"GSTR-2B invoice mismatch on {inv.tax_invoice_id} ({setl_id})",
                        description=(
                            f"Tax invoice {inv.tax_invoice_id} reports {format_inr(inv.total_gst_paise)} GST "
                            f"vs settlement recon {format_inr(deducted_tax)}."
                        ),
                        evidence={"invoice": inv.to_dict(), "recon_gst_paise": deducted_tax},
                        recommended_action="Request revised GST credit/debit note from Razorpay.",
                        owner="Tax & Compliance",
                    )
                )
            gstr2b_rows.append(
                {
                    "settlement_id": setl_id,
                    "settled_at": sb["settled_at"],
                    "recon_fee_paise": sb["fee_paise"],
                    "recon_gst_paise": deducted_tax,
                    "invoice_id": inv.tax_invoice_id,
                    "invoice_gst_paise": inv.total_gst_paise,
                    "gstr2b_status": status,
                    "variance_paise": var,
                }
            )

    method_breakdown = [
        {
            "instrument": k,
            **v,
            "variance_paise": v["charged_fee_paise"] - v["expected_fee_paise"],
        }
        for k, v in sorted(method_agg.items(), key=lambda kv: kv[1]["gross_paise"], reverse=True)
    ]

    return TaxAuditResult(
        exceptions=exceptions,
        tax_impacted_entity_ids=tax_impacted_entity_ids,
        total_charged_fee_paise=total_charged_fee,
        total_expected_fee_paise=total_expected_fee,
        total_mdr_overcharge_paise=total_mdr_overcharge,
        total_gst_deducted_paise=total_gst_deducted,
        total_itc_verified_paise=total_itc_verified,
        total_itc_at_risk_paise=total_itc_at_risk,
        method_breakdown=method_breakdown,
        gstr2b_reconciliation=gstr2b_rows,
    )
