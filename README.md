# Razorpay AI Finance Controller — Run the Books and the Cash Position

An autonomous, verification-first **AI Finance Controller** built for **Razorpay** finance-ops workflows. It closes a full 4-source finance-ops loop across a **120+ record synthetic batch** (scalable to 500+ records) — reconciling ERP orders, Razorpay Settlement Recon rows, HDFC Bank statements, and GSTR-2B tax invoices while projecting a 14-day RBI working-day cash forecast.

## Why Verification-First
Instead of cherry-picking matches or guessing on ambiguous records, the controller:
1. Enforces **integer-paise exact math** (zero float drift) and **4 accounting conservation invariants** (`Bank Balance Tie-Out`, `Razorpay Settlement Formula`, `100% Partition Completeness`, `Balanced Double-Entry JEs`).
2. Evaluates against a separated **Ground-Truth Oracle** (`ground_truth.json`, unseen during reconciliation) reporting **Auto-Match Precision (`100.0%`, `0` unsafe auto-matches)**, **Clean Match Recall**, **Exception Detection Recall**, and **Throughput (`records/sec`)**.
3. Publishes an **Honest Exception Register** — explicitly refusing to guess on ambiguous candidates (e.g., duplicate same-amount UPI payments missing `order_id`) and flagging real-world anomalies (`BANK_CREDIT_MISSING`, `BANK_SHORT_CREDIT`, `MDR_OVERCHARGE`, `ITC_MISSING_INVOICE`, `AMOUNT_MISMATCH`, `ORPHAN_GATEWAY_TXN`, `ORPHAN_BANK_CREDIT`, `CHARGEBACK_DISPUTE_HOLD`, `SETTLEMENT_OVERDUE`, `DUPLICATE_ERP_ENTRY`).

## Architecture & Capabilities
- **3-Way Multi-Source Reconciliation** ([reconciler.py](razorpay_controller/reconciler.py)): Exact `order_id` matching, Razorpay settlement-batch aggregation (`Payments - Refunds +/- Adj - MDR - GST = Bank UTR Credit`), strict deterministic uniqueness fallback, and T+2 RBI working-day in-transit classification.
- **Tax-Line, MDR & GSTR-2B Auditor** ([tax_auditor.py](razorpay_controller/tax_auditor.py)): Verifies every transaction against contracted MDR tiers (`UPI 0%`, `RuPay 0%`, `Domestic Card 2.00%`, `Amex 2.95%`, `Intl 3.00%`, `Netbanking 1.85%`, `Instant Refund ₹9.99 + 18% GST`) and reconciles Input Tax Credit (ITC) against GSTR-2B (`SAC 998599`).
- **Cash Position & 14-Day Forward Forecaster** ([cash_forecaster.py](razorpay_controller/cash_forecaster.py)): Separates cleared bank cash, confirmed T+2 in-transit pipeline, and at-risk missing/overdue cash; projects Conservative/Base/Optimistic liquidity skipping Sundays, 2nd/4th Saturdays, and RBI holidays.
- **Tool-Grounded Settlement Q&A Agent** ([qa_agent.py](razorpay_controller/qa_agent.py)): Answers investigative CFO/controller questions strictly from verified ledger tool calls with full audit traces.
- **Human-in-the-Loop Workbench & Close Pack Exporter** ([server.py](razorpay_controller/server.py), [exporter.py](razorpay_controller/exporter.py)): Web UI at `http://127.0.0.1:8765` with candidate disambiguation, adjustment JE booking, pre-drafted Razorpay support tickets, custom CSV upload, and `.md`/`.csv`/`.json` close-pack exports.

## Quick Start

### 1. Run the CLI Benchmark & Generate Close Pack
```bash
python main.py run --seed 42 --records 120
```

### 2. Ask the Grounded Settlement Q&A Agent
```bash
python main.py qa "Show MDR overcharges and GST ITC at risk"
python main.py qa "What is our projected cash on 2026-12-15?"
```

### 3. Launch the Interactive Web Workbench
```bash
python main.py serve --port 8765
# or using npm from either the root or frontend/ directory:
npm start
```
Then open `http://127.0.0.1:8765` in your browser.

### 4. Run Unit, Benchmark & Integration Tests
```bash
python -m unittest discover -s tests -v
```
