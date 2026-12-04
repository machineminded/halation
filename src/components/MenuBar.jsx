import { useEffect, useRef, useState } from "react";
import Icons from "./Icons";
import { COLORS } from "../styles";

const MENU_NAMES = ["File"];

export default function MenuBar({ connected, onLoadImage, onClearAll }) {
  const [openMenu, setOpenMenu] = useState(null);
  const rootRef = useRef(null);

  const menus = {
    File: [
      { label: "Load Image…", shortcut: "Ctrl+O", onClick: onLoadImage },
      { label: "Clear All…", onClick: onClearAll },
    ],
  };

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e) => { if (!rootRef.current?.contains(e.target)) setOpenMenu(null); };
    const onKey = (e) => { if (e.key === "Escape") setOpenMenu(null); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);

  return (
    <div
      ref={rootRef}
      style={{
        height: 32,
        background: COLORS.bgDark,
        borderBottom: `1px solid ${COLORS.border}`,
        display: "flex",
        alignItems: "center",
        padding: "0 12px",
        gap: 16,
        flexShrink: 0,
        position: "relative",
        zIndex: 40,
      }}
    >
      <span style={{ fontWeight: 700, color: COLORS.accent, letterSpacing: 2, fontSize: 13, textTransform: "uppercase" }}>
        ◆ Halation
      </span>
      <span style={{ color: COLORS.textDimmer, fontSize: 11 }}>|</span>
      {MENU_NAMES.map((m) => {
        const items = menus[m];
        const isOpen = openMenu === m;
        return (
          <div key={m} style={{ position: "relative" }}>
            <span
              onClick={() => items && setOpenMenu(isOpen ? null : m)}
              // Like desktop menus: once one is open, hovering another switches to it
              onMouseEnter={() => { if (openMenu && items) setOpenMenu(m); }}
              style={{
                cursor: items ? "pointer" : "default", padding: "2px 6px", borderRadius: 3, fontSize: 11,
                color: isOpen ? "#ccc" : COLORS.textDim,
                background: isOpen ? "#ffffff12" : "transparent",
              }}
            >
              {m}
            </span>
            {isOpen && (
              <div style={{
                position: "absolute", top: "calc(100% + 6px)", left: 0, minWidth: 200,
                background: COLORS.bgDarker, border: `1px solid ${COLORS.border}`, borderRadius: 6,
                boxShadow: "0 6px 24px rgba(0,0,0,0.5)", padding: "4px 0",
              }}>
                {items.map((item) => (
                  <div
                    key={item.label}
                    onClick={() => { setOpenMenu(null); item.onClick?.(); }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "#ffffff10")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                    style={{
                      display: "flex", justifyContent: "space-between", gap: 16,
                      padding: "6px 12px", fontSize: 11, color: COLORS.text, cursor: "pointer",
                    }}
                  >
                    <span>{item.label}</span>
                    {item.shortcut && <span style={{ color: COLORS.textDimmer }}>{item.shortcut}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <div style={{ flex: 1 }} />
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        {connected ? <Icons.Connected /> : <Icons.Disconnected />}
        <span style={{ fontSize: 10, color: connected ? COLORS.success : COLORS.danger }}>
          {connected ? "ComfyUI" : "Offline"}
        </span>
      </div>
    </div>
  );
}
