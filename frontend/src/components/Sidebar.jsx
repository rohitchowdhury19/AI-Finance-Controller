import React from "react";

function MenuIcon({ id }) {
  const props = {
    width: 17,
    height: 17,
    viewBox: "0 0 20 20",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.7",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
  };
  switch (id) {
    case "home":
      return (
        <svg {...props}>
          <path d="M3 9.5L10 3.5l7 6V16.5a1 1 0 01-1 1h-4v-4.5H8v4.5H4a1 1 0 01-1-1V9.5z" />
        </svg>
      );
    case "qa":
      return (
        <svg {...props}>
          <path d="M4 4.5h12a1.5 1.5 0 011.5 1.5v7A1.5 1.5 0 0116 14.5H8l-4 3v-3a1.5 1.5 0 01-1.5-1.5V6A1.5 1.5 0 014 4.5z" />
        </svg>
      );
    case "exceptions":
      return (
        <svg {...props}>
          <path d="M10 3.5l7 12.5H3L10 3.5z" />
          <path d="M10 8v3.5" />
          <circle cx="10" cy="13.8" r="0.75" fill="currentColor" stroke="none" />
        </svg>
      );
    case "settlements":
      return (
        <svg {...props}>
          <rect x="3" y="4" width="14" height="12" rx="2" />
          <path d="M3 8.5h14M7.5 12h5" />
        </svg>
      );
    case "tax":
      return (
        <svg {...props}>
          <path d="M5 3.5h10l1.5 2.5v10.5l-2.2-1.3-2.1 1.3-2.2-1.3-2.2 1.3-2.1-1.3L3.5 16.5V6L5 3.5z" />
          <path d="M7 8h6M7 11.5h4" />
        </svg>
      );
    case "cash":
      return (
        <svg {...props}>
          <path d="M3.5 14.5l4-4 3 2.5 5.5-6.5" />
          <path d="M12.5 6.5h3.5V10" />
        </svg>
      );
    case "overview":
      return (
        <svg {...props}>
          <rect x="3" y="3" width="6" height="6" rx="1.5" />
          <rect x="11" y="3" width="6" height="6" rx="1.5" />
          <rect x="3" y="11" width="6" height="6" rx="1.5" />
          <rect x="11" y="11" width="6" height="6" rx="1.5" />
        </svg>
      );
    case "batch":
      return (
        <svg {...props}>
          <circle cx="10" cy="10" r="6.5" />
          <path d="M8.5 7.2l4.5 2.8-4.5 2.8V7.2z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "exports":
      return (
        <svg {...props}>
          <path d="M10 3.5v9m0 0l-3.5-3.5M10 12.5l3.5-3.5M4 15.5h12" />
        </svg>
      );
    default:
      return null;
  }
}

export default function Sidebar({
  runState,
  activeDrawer,
  onSelectHome,
  onSelectDrawer,
  mobileOpen,
  onCloseMobile,
}) {
  const { rate_card: rc, verification: v, run_id: runId } = runState;
  const initials = rc.merchant_name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] || "")
    .join("")
    .toUpperCase();

  const mainMenu = [
    { id: "home", label: "Dashboard" },
    { id: "qa", label: "AI Controller" },
    { id: "exceptions", label: "Exceptions", badge: v.open_exceptions_count },
    { id: "settlements", label: "Transactions" },
    { id: "tax", label: "Tax & GST" },
    { id: "cash", label: "Cash Forecast" },
    { id: "overview", label: "Audit & JEs" },
  ];

  const opsMenu = [
    { id: "batch", label: "Batch & Upload" },
    { id: "exports", label: "Reports & Exports" },
  ];

  function handleItemClick(id) {
    if (id === "home") {
      onSelectHome();
    } else {
      onSelectDrawer(id);
    }
    onCloseMobile();
  }

  return (
    <>
      {mobileOpen && <div className="sidebar-mobile-backdrop" onClick={onCloseMobile} />}
      <aside className={`sidebar ${mobileOpen ? "mobile-open" : ""}`} aria-label="Main Navigation">
        <div className="sidebar-top">
          <div className="sidebar-brand">
            <div className="brand-orb" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                <path d="M14.5 2L5 14h6.5L9.5 22 19 10h-6.5L14.5 2z" fill="#ffffff" />
              </svg>
            </div>
            <div>
              <div className="sidebar-brand-name">PayClose AI</div>
              <div className="sidebar-brand-sub">AI Finance Controller</div>
            </div>
          </div>

          <button
            type="button"
            className="account-card"
            onClick={() => handleItemClick("batch")}
            title="Open Batch & Upload settings"
          >
            <div className="account-avatar">{initials || "RZ"}</div>
            <div className="account-meta">
              <div className="account-name">{rc.merchant_name}</div>
              <div className="account-id">
                {rc.merchant_id} • {runId}
              </div>
            </div>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M4.5 6.2L8 9.7l3.5-3.5"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>

        <div className="sidebar-scroll">
          <div className="menu-group">
            <div className="menu-heading">MAIN MENU</div>
            <nav className="menu-list">
              {mainMenu.map((item) => {
                const isActive =
                  item.id === "home" ? activeDrawer === null : activeDrawer === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`menu-item ${isActive ? "active" : ""}`}
                    onClick={() => handleItemClick(item.id)}
                  >
                    <MenuIcon id={item.id} />
                    <span className="menu-item-label">{item.label}</span>
                    {item.badge !== undefined && item.badge > 0 && (
                      <span className="menu-badge">{item.badge}</span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="menu-group">
            <div className="menu-heading">OPERATIONS</div>
            <nav className="menu-list">
              {opsMenu.map((item) => {
                const isActive = activeDrawer === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`menu-item ${isActive ? "active" : ""}`}
                    onClick={() => handleItemClick(item.id)}
                  >
                    <MenuIcon id={item.id} />
                    <span className="menu-item-label">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>

        <div className="sidebar-footer">
          <div className={`conservation-chip ${v.all_conservation_passed ? "pass" : "fail"}`}>
            <span className="status-dot" />
            <span>
              {v.all_conservation_passed ? "0 Drift Conservation Pass" : "Conservation Check Fail"}
            </span>
          </div>
        </div>
      </aside>
    </>
  );
}
