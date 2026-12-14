import React from "react";
import ExportsPanel from "./ExportsPanel.jsx";
import QaPanel from "./QaPanel.jsx";

export default function QaAndExportsTab({ runState }) {
  return (
    <section className="tab-panel">
      <div className="two-col-qa">
        <QaPanel runState={runState} />
        <ExportsPanel runState={runState} />
      </div>
    </section>
  );
}
