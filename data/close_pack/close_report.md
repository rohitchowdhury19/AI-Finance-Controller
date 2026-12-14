# Razorpay AI Finance Controller — Close & Cash Report (2026-12-09)

**Merchant:** Kaveri Commerce Pvt Ltd (`merch_RzpDemoFin2026`) | **GSTIN:** `29AABCK1234F1Z5`

## 1. Executive Scorecard & Verification Proof

| Metric | Value |
| :--- | :--- |
| Gateway Batch Size | 120 Razorpay Recon records |
| Cleanly Closed + T+2 In-Transit | 99 / 120 (**82.5%**) |
| Cleanly Matched (Settled to Bank) | 87 |
| Verified T+2 In-Transit Asset | 12 (₹1,16,719.83) |
| Honest Exceptions Escalated | 20 items (20 open) |
| Unresolved Rupee Exposure | **₹2,63,924.19** |
| Rupee Coverage (Verified) | 79.44% (₹13,41,659.00 / ₹16,88,855.00) |
| Throughput & Latency | **56645.9 records/sec** (4.52 ms) |

### Conservation Invariants
- **[PASS]** Bank Cash Conservation (Opening + Credits - Debits = Closing) — Drift: 0 paise across 10 bank lines
- **[PASS]** Razorpay Settlement Formula (Gross - Refunds +/- Adj - Fee - GST = Net) — Verified 10 settlement batches; unbalanced: 0
- **[PASS]** Zero Silent Drops (100% Partition Completeness) — All 120 Razorpay rows explicitly classified; drops: 0
- **[PASS]** Double-Entry Journal Balance (Total Dr == Total Cr) — Generated 3 balanced JEs; unbalanced: 0

### Independent Ground-Truth Accuracy
- **Auto-Match Precision:** 100.0% (`0` unsafe auto-matches out of `123` oracle items)
- **Clean Match Recall:** 100.0%
- **Exception Detection Recall:** 100.0% (`24` caught, `0` missed)
- **Exception Category Accuracy:** 100.0%

## 2. Cash Position & 14-Day Forward Forecast

- **Cleared Bank Balance (2026-12-09):** ₹38,73,690.24
- **Confirmed T+2 In-Transit Pipeline:** ₹1,16,719.83
- **Cash at Risk (Missing Bank / Short Credit / Overdue):** ₹1,29,908.40
- **Projected Minimum Cash (14d Base):** ₹38,05,410.07 on 2026-12-11
- **Projected Day-14 Closing Cash (Base):** ₹49,27,983.99

## 3. Tax-Line, MDR Rate-Card & GST ITC Audit

- **Contracted MDR Expected:** ₹22,058.07
- **MDR Actually Billed:** ₹22,758.07 (Overcharge: **₹700.00**)
- **18% GST Deducted on MDR:** ₹4,096.46
- **GSTR-2B Verified Input Tax Credit (ITC):** ₹3,262.77
- **ITC At Risk (Missing Invoice / Mismatch):** **₹244.79**

## 4. Honest Exception Register (Items Agent Refused to Guess or Flagged)

| ID | Category | Severity | Ref | Exposure | Status | Summary |
| :--- | :--- | :--- | :--- | ---: | :--- | :--- |
| EXC-0003 | `ORPHAN_BANK_CREDIT` | HIGH | `HDFC-0010` | ₹74,500.00 | OPEN | Unmatched bank entry HDFC-0010 (₹74,500.00) |
| EXC-0002 | `BANK_CREDIT_MISSING` | HIGH | `setl_LF8oaD4rmZ` | ₹55,654.80 | OPEN | Missing bank credit for settled batch setl_LF8oaD4rmZ |
| EXC-0008 | `SETTLEMENT_OVERDUE` | HIGH | `pay_GNz9hxU45r55` | ₹38,567.80 | OPEN | Overdue settlement for pay_GNz9hxU45r55 (expected 2026-12-01) |
| EXC-0007 | `SETTLEMENT_OVERDUE` | HIGH | `pay_QLqTPQk6KRKg` | ₹33,685.80 | OPEN | Overdue settlement for pay_QLqTPQk6KRKg (expected 2026-12-01) |
| EXC-0009 | `CHARGEBACK_DISPUTE_HOLD` | HIGH | `adj_ffunZktDRSuE` | ₹15,000.00 | OPEN | Unreconciled chargeback/adjustment adj_ffunZktDRSuE (₹15,000.00) |
| EXC-0012 | `AMBIGUOUS_CANDIDATE` | HIGH | `ERP-INV-05103` | ₹4,999.00 | OPEN | Ambiguous match refused for ERP-INV-05103 (₹4,999.00 UPI) |
| EXC-0013 | `AMBIGUOUS_CANDIDATE` | HIGH | `ERP-INV-05104` | ₹4,999.00 | OPEN | Ambiguous match refused for ERP-INV-05104 (₹4,999.00 UPI) |
| EXC-0010 | `AMBIGUOUS_CANDIDATE` | HIGH | `ERP-INV-05101` | ₹2,499.00 | OPEN | Ambiguous match refused for ERP-INV-05101 (₹2,499.00 UPI) |
| EXC-0011 | `AMBIGUOUS_CANDIDATE` | HIGH | `ERP-INV-05102` | ₹2,499.00 | OPEN | Ambiguous match refused for ERP-INV-05102 (₹2,499.00 UPI) |
| EXC-0001 | `BANK_SHORT_CREDIT` | HIGH | `setl_8lQX7l4USn` | ₹2,000.00 | OPEN | Bank short credit on settlement setl_8lQX7l4USn |
| EXC-0006 | `AMOUNT_MISMATCH` | HIGH | `pay_OTNgyliyYQbl` | ₹450.00 | OPEN | Amount mismatch on order_Rzp001106: ERP ₹12,400.00 vs RZP ₹12,850.00 |
| EXC-0005 | `AMOUNT_MISMATCH` | HIGH | `pay_82y2JV76FuY8` | ₹250.00 | OPEN | Amount mismatch on order_Rzp001105: ERP ₹18,500.00 vs RZP ₹18,250.00 |
| TAX-0004 | `ITC_MISSING_INVOICE` | HIGH | `setl_5DEWc1ZCjf` | ₹244.79 | OPEN | Missing GST tax invoice (GSTR-2B) for setl_5DEWc1ZCjf (₹244.79 ITC at risk) |
| EXC-0015 | `ORPHAN_GATEWAY_TXN` | MEDIUM | `pay_c948HdebZjKO` | ₹9,800.00 | OPEN | Orphan gateway payment pay_c948HdebZjKO (₹9,800.00) |
| EXC-0016 | `ORPHAN_GATEWAY_TXN` | MEDIUM | `pay_PRh6VjwS4v5K` | ₹9,800.00 | OPEN | Orphan gateway payment pay_PRh6VjwS4v5K (₹9,800.00) |
| EXC-0014 | `ORPHAN_GATEWAY_TXN` | MEDIUM | `rfnd_cXITWcR6oi7s` | ₹4,500.00 | OPEN | Orphan gateway refund rfnd_cXITWcR6oi7s (₹4,500.00) |
| EXC-0004 | `DUPLICATE_ERP_ENTRY` | MEDIUM | `ERP-INV-05118` | ₹3,649.00 | OPEN | Duplicate ERP booking ERP-INV-05118 for order_Rzp001002 |
| TAX-0001 | `MDR_OVERCHARGE` | MEDIUM | `pay_k9uQf6rVdQyy` | ₹280.25 | OPEN | MDR overcharge on pay_k9uQf6rVdQyy (CARD): billed ₹737.50 vs contracted ₹500.00 |
| TAX-0002 | `MDR_OVERCHARGE` | MEDIUM | `pay_hNYvfM3PHCz7` | ₹280.25 | OPEN | MDR overcharge on pay_hNYvfM3PHCz7 (CARD): billed ₹737.50 vs contracted ₹500.00 |
| TAX-0003 | `MDR_OVERCHARGE` | MEDIUM | `pay_H2iNDSSyFsN6` | ₹265.50 | OPEN | MDR overcharge on pay_H2iNDSSyFsN6 (UPI): billed ₹225.00 vs contracted ₹0.00 |

## 5. Double-Entry Journal Entries

- **JE-2026-001** (2026-12-09): Razorpay settled batches (10 batches): Bank receipts, MDR, GST ITC & claims — Dr ₹13,94,839.00 / Cr ₹13,94,839.00 (`balanced=True`)
- **JE-2026-002** (2026-12-09): Period-end T+2 Settlements-in-Transit accrual (14 unsettled txns) — Dr ₹1,92,834.00 / Cr ₹1,92,834.00 (`balanced=True`)
- **JE-2026-003** (2026-12-09): Unidentified bank credits parked in suspense (1 lines) — Dr ₹74,500.00 / Cr ₹74,500.00 (`balanced=True`)
