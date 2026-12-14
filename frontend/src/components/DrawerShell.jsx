import React, { useEffect } from "react";

export default function DrawerShell({
  id,
  open,
  onClose,
  title,
  subtitle,
  headerExtra = null,
  size = "lg",
  uploadOpen = false,
  children,
}) {
  useEffect(() => {
    if (!open) return undefined;
    function handleKeyDown(e) {
      if (e.key === "Escape" && !uploadOpen) {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, uploadOpen, onClose]);

  return (
    <div className={`drawer-root ${open ? "open" : ""}`} aria-hidden={!open}>
      <div className="drawer-backdrop" onClick={onClose} />

      <aside
        id={id}
        className={`drawer-panel drawer-${size}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="drawer-header">
          <div className="drawer-header-top">
            <div className="drawer-title-group">
              <div className="drawer-title-row">
                <h2>{title}</h2>
                {headerExtra}
              </div>
              {subtitle && <div className="drawer-subtitle">{subtitle}</div>}
            </div>

            <button
              type="button"
              className="btn btn-sm btn-secondary drawer-close-btn"
              onClick={onClose}
              aria-label={`Close ${title}`}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
              Close
            </button>
          </div>
        </div>

        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}
