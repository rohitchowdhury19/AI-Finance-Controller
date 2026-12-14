import React, { useRef, useState } from "react";
import BatchPanel from "./components/BatchPanel.jsx";
import CashForecastTab from "./components/CashForecastTab.jsx";
import DrawerShell from "./components/DrawerShell.jsx";
import ExceptionsTab from "./components/ExceptionsTab.jsx";
import ExportsPanel from "./components/ExportsPanel.jsx";
import HomeDashboard from "./components/HomeDashboard.jsx";
import KpisPanel from "./components/KpisPanel.jsx";
import OverviewTab from "./components/OverviewTab.jsx";
import QaPanel from "./components/QaPanel.jsx";
import SettlementsTab from "./components/SettlementsTab.jsx";
import Sidebar from "./components/Sidebar.jsx";
import TaxAuditTab from "./components/TaxAuditTab.jsx";
import UploadCsvModal from "./components/UploadCsvModal.jsx";
import { resolveExceptionInState, runFinanceController } from "./engine/controller.js";
import { buildCustomBatchFromCsv, generateRazorpayBatch } from "./engine/generator.js";
import { answerFinanceQuestion } from "./engine/qaAgent.js";

function createInitialState() {
  const batch = generateRazorpayBatch(42, 120);
  return runFinanceController(batch, "RUN-001");
}

export default function App() {
  const [runSeq, setRunSeq] = useState(1);
  const [batchSize, setBatchSize] = useState(120);
  const [seed, setSeed] = useState(42);
  const [runState, setRunState] = useState(createInitialState);
  const [activeDrawer, setActiveDrawer] = useState(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [settlementSearch, setSettlementSearch] = useState("");
  const [qaHistory, setQaHistory] = useState([]);
  const [toast, setToast] = useState("");
  const toastTimerRef = useRef(null);

  function showToast(msg) {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast(msg);
    toastTimerRef.current = setTimeout(() => setToast(""), 3200);
  }

  function runBatchWithSeed(targetSeed, targetSize) {
    const nextSeq = runSeq + 1;
    const batch = generateRazorpayBatch(targetSeed, targetSize);
    const next = runFinanceController(batch, `RUN-${String(nextSeq).padStart(3, "0")}`);
    setRunSeq(nextSeq);
    setRunState(next);
    setQaHistory([]);
    setSettlementSearch("");
    showToast(
      `Closed ${next.verification.total_recon_records} Razorpay records (seed ${targetSeed}) at ${next.verification.throughput_records_per_sec} rec/sec`
    );
  }

  function handleRunBatch() {
    runBatchWithSeed(Number(seed) || 42, Number(batchSize) || 120);
  }

  function handleRunFreshBatch() {
    const nextSeed = ((Number(seed) || 42) % 9999) + 1;
    setSeed(nextSeed);
    runBatchWithSeed(nextSeed, Number(batchSize) || 120);
  }

  function handleCustomBatch(csvBundle) {
    try {
      const nextSeq = runSeq + 1;
      const batch = buildCustomBatchFromCsv(csvBundle);
      const next = runFinanceController(batch, `CUSTOM-${String(nextSeq).padStart(3, "0")}`);
      setRunSeq(nextSeq);
      setRunState(next);
      setQaHistory([]);
      setSettlementSearch("");
      setUploadOpen(false);
      showToast("Custom CSV batch reconciled!");
    } catch (err) {
      showToast(`Custom batch failed: ${err.message}`);
    }
  }

  function handleResolveException(exceptionId, action, candidateId = null) {
    try {
      const { nextState, event } = resolveExceptionInState(runState, exceptionId, action, candidateId);
      setRunState(nextState);
      showToast(`${exceptionId} updated to ${event.resolution_status}`);
      return event;
    } catch (err) {
      showToast(err.message);
      return null;
    }
  }

  function handleOpenDrawer(id) {
    if (id === "settlements") setSettlementSearch("");
    setActiveDrawer(id);
  }

  function handleToggleDrawer(id) {
    setActiveDrawer((curr) => {
      if (curr === id) return null;
      if (id === "settlements") setSettlementSearch("");
      return id;
    });
  }

  function handleAskQa(questionText) {
    const q = questionText.trim();
    if (!q) return;
    const result = answerFinanceQuestion(runState, q);
    setQaHistory((prev) => [...prev, { role: "user", text: q }, { role: "agent", result }]);
  }

  function handleSearchTransactions(query) {
    setSettlementSearch(query);
    setActiveDrawer("settlements");
  }

  const { rate_card: rc, verification: v, batch_stats: stats } = runState;
  const metaSubtitle = `${rc.merchant_name} (${rc.merchant_id}) • As of ${rc.as_of_date} • ${stats.total_records} source records`;

  const drawers = [
    {
      id: "batch",
      title: "Batch Runner & Data Upload",
      subtitle: metaSubtitle,
      size: "sm",
      render: () => (
        <BatchPanel
          runState={runState}
          batchSize={batchSize}
          onBatchSizeChange={setBatchSize}
          seed={seed}
          onSeedChange={setSeed}
          onRunBatch={handleRunBatch}
          onOpenUpload={() => setUploadOpen(true)}
        />
      ),
    },
    {
      id: "kpis",
      title: "Close KPIs & Headline Position",
      subtitle: metaSubtitle,
      size: "md",
      headerExtra: (
        <span className={`status-pill ${v.all_conservation_passed ? "pass" : "fail"}`}>
          {v.all_conservation_passed ? "CONSERVATION PASS" : "CHECK FAIL"}
        </span>
      ),
      render: () => <KpisPanel runState={runState} />,
    },
    {
      id: "overview",
      title: "Overview, Verification & Journal Entries",
      subtitle: metaSubtitle,
      size: "lg",
      headerExtra: <span className="mono-tag">{runState.run_id}</span>,
      render: () => <OverviewTab runState={runState} />,
    },
    {
      id: "exceptions",
      title: "Honest Exceptions Register",
      subtitle: metaSubtitle,
      size: "lg",
      headerExtra: <span className="badge">{v.open_exceptions_count} OPEN</span>,
      render: () => <ExceptionsTab runState={runState} onResolve={handleResolveException} />,
    },
    {
      id: "settlements",
      title: "Transactions, Settlements & 3-Way Ledger",
      subtitle: metaSubtitle,
      size: "xl",
      render: () => (
        <SettlementsTab
          runState={runState}
          externalQuery={settlementSearch}
          onQueryChange={setSettlementSearch}
        />
      ),
    },
    {
      id: "tax",
      title: "Tax-Line, MDR & GSTR-2B Audit",
      subtitle: metaSubtitle,
      size: "lg",
      render: () => <TaxAuditTab runState={runState} />,
    },
    {
      id: "cash",
      title: "Cash Position & 14-Day RBI Forecast",
      subtitle: metaSubtitle,
      size: "lg",
      render: () => <CashForecastTab runState={runState} />,
    },
    {
      id: "qa",
      title: "PayClose AI — Settlement & Cash Q&A",
      subtitle: metaSubtitle,
      size: "md",
      render: () => (
        <QaPanel runState={runState} externalHistory={qaHistory} onAsk={handleAskQa} />
      ),
    },
    {
      id: "exports",
      title: "Close Pack Exports & Report",
      subtitle: metaSubtitle,
      size: "md",
      render: () => <ExportsPanel runState={runState} />,
    },
  ];

  return (
    <div className="fynix-shell">
      <Sidebar
        runState={runState}
        activeDrawer={activeDrawer}
        onSelectHome={() => setActiveDrawer(null)}
        onSelectDrawer={handleToggleDrawer}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="workspace-stage">
        <HomeDashboard
          runState={runState}
          onRunBatch={handleRunFreshBatch}
          onOpenUpload={() => setUploadOpen(true)}
          onOpenDrawer={handleOpenDrawer}
          onSearchTransactions={handleSearchTransactions}
          qaHistory={qaHistory}
          onAskQa={handleAskQa}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
        />

        {drawers.map((d) => (
          <DrawerShell
            key={d.id}
            id={`drawer-${d.id}`}
            open={activeDrawer === d.id}
            onClose={() => setActiveDrawer(null)}
            title={d.title}
            subtitle={d.subtitle}
            headerExtra={d.headerExtra}
            size={d.size}
            uploadOpen={uploadOpen}
          >
            {d.render()}
          </DrawerShell>
        ))}
      </div>

      <UploadCsvModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onSubmitCustom={handleCustomBatch}
      />

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
