import { useEffect, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { COLORS, labelStyle, inputStyle, selectStyle, sliderStyle, valStyle } from "../styles";

// iMessage-style chat pane. All chat state lives in Halation; this only renders
// it and reports user intent via callbacks.

const IM = {
  blue: "#0a84ff",
  gray: "#3a3a3c",
  bubbleText: "#f5f5f7",
  meta: "#8e8e93",
  font: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif",
};

const PANEL_W = 320;
const TIMESTAMP_GAP_MS = 15 * 60 * 1000; // iMessage shows a centered time after a pause

const KEYFRAMES = `
@keyframes halation-chat-dot { 0%, 60%, 100% { opacity: .3; transform: translateY(0) } 30% { opacity: 1; transform: translateY(-3px) } }
`;

function formatStamp(ts) {
  const d = new Date(ts);
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  return `${d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} ${time}`;
}

const IconButton = ({ title, onClick, children, active, disabled }) => (
  <button
    title={title} onClick={onClick} disabled={disabled}
    style={{
      width: 26, height: 26, borderRadius: 13, border: "none", padding: 0,
      display: "flex", alignItems: "center", justifyContent: "center",
      background: active ? "rgba(10,132,255,0.18)" : "transparent",
      color: active ? IM.blue : COLORS.textDim,
      cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.4 : 1,
    }}
  >
    {children}
  </button>
);

const svg = (d, size = 15) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
);
const GearIcon = () => svg(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>);
const TrashIcon = () => svg(<><path d="M3 6h18" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /></>);
const CollapseIcon = () => svg(<path d="M15 18l-6-6 6-6" />);
const ChatIcon = () => svg(<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />, 18);
const ImageIcon = () => svg(<><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="M21 15l-5-5L5 21" /></>, 17);

function TypingIndicator() {
  return (
    <div style={{ display: "flex", justifyContent: "flex-start", marginTop: 10 }}>
      <div style={{ background: IM.gray, borderRadius: 18, borderBottomLeftRadius: 5, padding: "11px 14px", display: "flex", gap: 4 }}>
        {[0, 1, 2].map((i) => (
          <span key={i} style={{
            width: 7, height: 7, borderRadius: "50%", background: IM.meta,
            animation: `halation-chat-dot 1.2s ${i * 0.15}s infinite ease-in-out`,
          }} />
        ))}
      </div>
    </div>
  );
}

// Collapsed-by-default disclosure for the model's <think> reasoning
function ThinkingBlock({ thinking, truncated }) {
  const [open, setOpen] = useState(false);
  const words = thinking.split(/\s+/).filter(Boolean).length;
  return (
    <div style={{ maxWidth: "88%", marginBottom: 3 }}>
      <button onClick={() => setOpen((v) => !v)} style={{
        ...linkBtn, color: IM.meta, display: "inline-flex", alignItems: "center", gap: 4,
      }} title={open ? "Hide reasoning" : "Show reasoning"}>
        <span style={{ display: "inline-block", transform: open ? "rotate(90deg)" : "none", transition: "transform .12s" }}>▸</span>
        {truncated ? "Thinking (cut off)" : "Thought"} · {words.toLocaleString()} words
      </button>
      {open && (
        <div style={{
          marginTop: 4, padding: "6px 10px", borderLeft: `2px solid ${IM.gray}`,
          color: IM.meta, fontSize: 11.5, lineHeight: 1.4, whiteSpace: "pre-wrap", wordBreak: "break-word",
          maxHeight: 220, overflowY: "auto", userSelect: "text",
        }}>
          {thinking}
        </div>
      )}
    </div>
  );
}

// Compact markdown styling for assistant bubbles (first/last child margins trimmed via wrapper margins)
const mdCode = { background: "rgba(0,0,0,0.3)", borderRadius: 4, padding: "1px 4px", fontSize: "0.9em", fontFamily: "ui-monospace, Consolas, monospace" };
const mdComponents = {
  p: (p) => <p style={{ margin: "0 0 6px" }} {...strip(p)} />,
  ul: (p) => <ul style={{ margin: "0 0 6px", paddingLeft: 18 }} {...strip(p)} />,
  ol: (p) => <ol style={{ margin: "0 0 6px", paddingLeft: 20 }} {...strip(p)} />,
  li: (p) => <li style={{ margin: "1px 0" }} {...strip(p)} />,
  h1: (p) => <div style={{ fontSize: 16, fontWeight: 700, margin: "4px 0 4px" }} {...strip(p)} />,
  h2: (p) => <div style={{ fontSize: 15, fontWeight: 700, margin: "4px 0 4px" }} {...strip(p)} />,
  h3: (p) => <div style={{ fontSize: 14, fontWeight: 700, margin: "4px 0 4px" }} {...strip(p)} />,
  h4: (p) => <div style={{ fontWeight: 700, margin: "4px 0 4px" }} {...strip(p)} />,
  h5: (p) => <div style={{ fontWeight: 700, margin: "4px 0 4px" }} {...strip(p)} />,
  h6: (p) => <div style={{ fontWeight: 700, margin: "4px 0 4px" }} {...strip(p)} />,
  a: (p) => <a target="_blank" rel="noreferrer noopener" style={{ color: "#64b5ff" }} {...strip(p)} />,
  blockquote: (p) => <blockquote style={{ margin: "0 0 6px", paddingLeft: 8, borderLeft: `3px solid ${IM.meta}`, color: "#d1d1d6" }} {...strip(p)} />,
  hr: () => <hr style={{ border: "none", borderTop: `1px solid ${IM.meta}`, margin: "6px 0" }} />,
  pre: (p) => <pre style={{ margin: "0 0 6px", padding: "6px 8px", background: "rgba(0,0,0,0.35)", borderRadius: 8, overflowX: "auto", whiteSpace: "pre" }} {...strip(p)} />,
  code: ({ className, children }) => className
    ? <code style={{ fontFamily: mdCode.fontFamily, fontSize: 12 }}>{children}</code>
    : <code style={mdCode}>{children}</code>,
  table: (p) => <div style={{ overflowX: "auto", margin: "0 0 6px" }}><table style={{ borderCollapse: "collapse", fontSize: 12 }} {...strip(p)} /></div>,
  th: (p) => <th style={{ border: `1px solid ${IM.meta}`, padding: "2px 6px", textAlign: "left" }} {...strip(p)} />,
  td: (p) => <td style={{ border: `1px solid ${IM.meta}`, padding: "2px 6px" }} {...strip(p)} />,
};
function strip({ node, ...rest }) { return rest; }

function Bubble({ msg, isLastInGroup, isFirstInGroup, onUsePrompt }) {
  const [hover, setHover] = useState(false);
  const [copied, setCopied] = useState(false);
  const mine = msg.role === "user";

  if (msg.role === "error" || msg.role === "system") {
    return (
      <div style={{
        textAlign: "center", fontSize: 11, margin: "10px 12px", lineHeight: 1.4,
        color: msg.role === "error" ? COLORS.danger : IM.meta,
      }}>
        {msg.text}
      </div>
    );
  }

  // Grouped bubbles tuck their sender-side corners in; the last one keeps the
  // small "tail" corner at the bottom, like iMessage.
  const r = 18;
  const tail = 5;
  const radius = mine
    ? `${r}px ${isFirstInGroup ? r : tail}px ${tail}px ${r}px`
    : `${isFirstInGroup ? r : tail}px ${r}px ${r}px ${tail}px`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(msg.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch { /* clipboard unavailable */ }
  };

  return (
    <div
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      style={{
        display: "flex", flexDirection: "column", alignItems: mine ? "flex-end" : "flex-start",
        marginTop: isFirstInGroup ? 10 : 2,
      }}
    >
      {msg.image && (
        <img src={msg.image} alt="attachment" style={{
          maxWidth: "62%", maxHeight: 160, borderRadius: 14, marginBottom: 2, display: "block",
          border: `1px solid ${COLORS.border}`,
        }} />
      )}
      {!mine && msg.thinking && <ThinkingBlock thinking={msg.thinking} truncated={msg.truncated} />}
      {msg.text ? (
        <div style={{
          maxWidth: "78%", padding: "7px 12px", borderRadius: radius,
          background: mine ? IM.blue : IM.gray, color: IM.bubbleText,
          fontSize: 13.5, lineHeight: 1.35, wordBreak: "break-word", overflowWrap: "anywhere",
          userSelect: "text", cursor: "text",
          ...(mine ? { whiteSpace: "pre-wrap" } : {}),
        }}>
          {mine ? msg.text : (
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={mdComponents}>{msg.text}</ReactMarkdown>
          )}
        </div>
      ) : msg.truncated && (
        <div style={{ maxWidth: "88%", fontSize: 11, lineHeight: 1.4, color: COLORS.danger }}>
          Ran out of length while thinking, so there's no answer. It may have been stuck in a loop.
          Try again, raise Max length, or use a non-thinking model.
        </div>
      )}
      {!mine && msg.text && (
        <div style={{
          display: "flex", gap: 10, padding: "3px 6px 0", fontSize: 11,
          visibility: hover ? "visible" : "hidden",
        }}>
          <button onClick={() => onUsePrompt(msg.text)} style={linkBtn} title="Put this reply in the active prompt tab">
            Use as prompt
          </button>
          <button onClick={copy} style={linkBtn}>{copied ? "Copied" : "Copy"}</button>
        </div>
      )}
    </div>
  );
}

const linkBtn = {
  border: "none", background: "transparent", padding: 0, color: IM.blue,
  cursor: "pointer", fontSize: 11, fontFamily: IM.font,
};

function SettingsSheet({ settings, setSettings, availableClips, availableGguf, onReset }) {
  const set = (k) => (v) => setSettings((s) => ({ ...s, [k]: v }));
  const clips = availableClips.includes(settings.clipName) || !settings.clipName
    ? availableClips
    : [settings.clipName, ...availableClips];

  return (
    <div style={{
      padding: 12, borderBottom: `1px solid ${COLORS.border}`, background: COLORS.bgDarker,
      display: "flex", flexDirection: "column", gap: 10, fontFamily: "inherit",
    }}>
      <label style={labelStyle}>
        Backend
        <select value={settings.backend} onChange={(e) => set("backend")(e.target.value)} style={selectStyle}>
          <option value="clip">CLIP-loaded model (LoadedLLMAgent)</option>
          <option value="gguf">GGUF via llama.cpp (LLM Text Processor)</option>
        </select>
      </label>
      {settings.backend === "gguf" ? (
        <>
          {!availableGguf.installed ? (
            <div style={{ fontSize: 10, color: COLORS.danger }}>
              The "LLM Text Processor" node isn't installed on this ComfyUI (install it from ComfyUI Manager, then restart).
            </div>
          ) : (
            <>
              <label style={labelStyle}>
                GGUF model
                <select value={settings.ggufModel} onChange={(e) => set("ggufModel")(e.target.value)} style={selectStyle}>
                  <option value="">{availableGguf.models.length ? "— choose —" : "No .gguf files in models/LLM"}</option>
                  {availableGguf.models.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </label>
              <label style={labelStyle}>
                mmproj (only needed to send images)
                <select value={settings.ggufMmproj} onChange={(e) => set("ggufMmproj")(e.target.value)} style={selectStyle}>
                  {(availableGguf.mmprojs.length ? availableGguf.mmprojs : ["none"]).map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </label>
            </>
          )}
          <label style={labelStyle} title="Passed straight to llama-cli, e.g. --load-mode mmap --lazy-mode on -ot per_layer_token_embd=CPU">
            Extra llama.cpp args
            <input value={settings.ggufExtraArgs ?? ""} onChange={(e) => set("ggufExtraArgs")(e.target.value)}
              placeholder="--load-mode mmap --lazy-mode on -ot per_layer_token_embd=CPU"
              style={{ ...inputStyle, width: "100%", marginTop: 4, boxSizing: "border-box" }} />
          </label>
          <label style={labelStyle}>
            Thinking
            <select value={settings.reasoning} onChange={(e) => set("reasoning")(e.target.value)} style={selectStyle}>
              <option value="off">Off</option>
              <option value="auto">Auto (model decides)</option>
              <option value="on">On</option>
            </select>
          </label>
        </>
      ) : (
      <label style={labelStyle}>
        LLM (CLIP) model
        {clips.length > 0 ? (
          <select value={settings.clipName} onChange={(e) => set("clipName")(e.target.value)} style={selectStyle}>
            {clips.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        ) : (
          <input value={settings.clipName} onChange={(e) => set("clipName")(e.target.value)}
            style={{ ...inputStyle, width: "100%", marginTop: 4, boxSizing: "border-box" }} />
        )}
      </label>
      )}
      <label style={labelStyle}>
        System prompt
        <textarea value={settings.systemPrompt} onChange={(e) => set("systemPrompt")(e.target.value)} rows={5}
          style={{ ...inputStyle, width: "100%", marginTop: 4, boxSizing: "border-box", resize: "vertical", lineHeight: 1.4 }} />
      </label>
      <label style={labelStyle}>
        Temperature <span style={valStyle}>{settings.temperature.toFixed(2)}</span>
        <input type="range" min={0} max={2} step={0.05} value={settings.temperature}
          onChange={(e) => set("temperature")(parseFloat(e.target.value))} style={sliderStyle} />
      </label>
      <label style={labelStyle}>
        Max length <span style={valStyle}>{settings.maxLength}</span>
        <input type="range" min={256} max={settings.backend === "gguf" ? 32768 : 8192} step={256} value={Math.min(settings.maxLength, settings.backend === "gguf" ? 32768 : 8192)}
          onChange={(e) => set("maxLength")(parseInt(e.target.value, 10))} style={sliderStyle} />
      </label>
      <button onClick={onReset} style={{ ...linkBtn, alignSelf: "flex-start", fontFamily: "inherit" }}>
        Reset to defaults
      </button>
    </div>
  );
}

// Built-in commands shown in the slash picker alongside skills
const BUILTIN_COMMANDS = [{ name: "clear", description: "Clear the conversation" }];

function SlashMenu({ items, highlight, onPick, onHover }) {
  return (
    <div style={{
      position: "absolute", left: 0, right: 0, bottom: "100%", marginBottom: 6,
      background: "#1c1c1e", border: "1px solid #3a3a3c", borderRadius: 12,
      overflow: "hidden", boxShadow: "0 8px 24px rgba(0,0,0,0.5)", zIndex: 5,
    }}>
      {items.map((item, i) => (
        <div
          key={item.name}
          onMouseDown={(e) => { e.preventDefault(); onPick(item); }}
          onMouseEnter={() => onHover(i)}
          style={{
            padding: "7px 12px", cursor: "pointer",
            background: i === highlight ? "rgba(10,132,255,0.22)" : "transparent",
          }}
        >
          <div style={{ fontSize: 13, color: IM.bubbleText }}>/{item.name}</div>
          {item.description && <div style={{ fontSize: 11, color: IM.meta, marginTop: 1 }}>{item.description}</div>}
        </div>
      ))}
    </div>
  );
}

export default function ChatPanel({
  messages, sending, connected,
  onSend, onStop, onClear, onUsePrompt,
  skills, activeSkill, onUnloadSkill,
  settings, setSettings, onResetSettings, availableClips, availableGguf,
  canAttachImage,
  collapsed, setCollapsed,
}) {
  const [draft, setDraft] = useState("");
  const [attachCanvas, setAttachCanvas] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [slashHighlight, setSlashHighlight] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const scrollRef = useRef(null);
  const inputRef = useRef(null);

  // Slash picker: open while the draft is "/" + a partial command name
  const slashQuery = /^\/[\w-]*$/.test(draft) ? draft.slice(1).toLowerCase() : null;
  const slashItems = slashQuery === null || slashDismissed ? [] : [...skills, ...BUILTIN_COMMANDS]
    .filter((s) => s.name.toLowerCase().includes(slashQuery));
  useEffect(() => { setSlashHighlight(0); }, [slashQuery]);
  useEffect(() => { if (slashQuery === null) setSlashDismissed(false); }, [slashQuery]);

  const pickSlash = (item) => {
    setDraft("");
    onSend(`/${item.name}`, false);
    inputRef.current?.focus();
  };

  // Stick to the newest message
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending, collapsed]);

  // Auto-grow the input like iMessage's field (up to ~6 lines)
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [draft, collapsed]);

  useEffect(() => { if (!canAttachImage) setAttachCanvas(false); }, [canAttachImage]);

  // Slash commands work offline (loading a skill needs no server); messages don't
  const canSend = !sending && draft.trim().length > 0 && (connected || draft.trim().startsWith("/"));
  const send = () => {
    if (!canSend) return;
    onSend(draft.trim(), attachCanvas && canAttachImage);
    setDraft("");
    setAttachCanvas(false);
  };

  if (collapsed) {
    return (
      <div style={{
        width: 36, flexShrink: 0, background: COLORS.bgDark, borderRight: `1px solid ${COLORS.border}`,
        display: "flex", flexDirection: "column", alignItems: "center", paddingTop: 8,
      }}>
        <button title="Open chat" onClick={() => setCollapsed(false)} style={{
          border: "none", background: "transparent", color: sending ? IM.blue : COLORS.textDim,
          cursor: "pointer", padding: 6,
        }}>
          <ChatIcon />
        </button>
      </div>
    );
  }

  return (
    <div style={{
      width: PANEL_W, flexShrink: 0, background: "#000", borderRight: `1px solid ${COLORS.border}`,
      display: "flex", flexDirection: "column", overflow: "hidden", fontFamily: IM.font,
    }}>
      <style>{KEYFRAMES}</style>

      {/* Header — iMessage-style centered contact */}
      <div style={{
        position: "relative", padding: "10px 8px 8px", borderBottom: `1px solid ${COLORS.border}`,
        background: "rgba(28,28,30,0.95)", display: "flex", flexDirection: "column", alignItems: "center",
      }}>
        <div style={{ position: "absolute", left: 6, top: 8 }}>
          <IconButton title="Collapse chat" onClick={() => setCollapsed(true)}><CollapseIcon /></IconButton>
        </div>
        <div style={{ position: "absolute", right: 6, top: 8, display: "flex", gap: 2 }}>
          <IconButton title="Chat settings" onClick={() => setShowSettings((v) => !v)} active={showSettings}><GearIcon /></IconButton>
          <IconButton title="Clear conversation" onClick={onClear} disabled={messages.length === 0 || sending}><TrashIcon /></IconButton>
        </div>
        <div style={{
          width: 38, height: 38, borderRadius: "50%",
          background: "linear-gradient(180deg, #33ff66, #00b33c)",
          display: "flex", alignItems: "center", justifyContent: "center",
          color: "#fff", fontSize: 16, fontWeight: 600,
        }}>
          ◆
        </div>
        <div style={{ fontSize: 11, color: COLORS.text, marginTop: 4 }}>
          Assistant
        </div>
      </div>

      {showSettings && (
        <SettingsSheet settings={settings} setSettings={setSettings}
          availableClips={availableClips} availableGguf={availableGguf} onReset={onResetSettings} />
      )}

      {/* Transcript */}
      <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", padding: "4px 10px 12px" }}>
        {messages.length === 0 && !sending && (
          <div style={{ textAlign: "center", color: IM.meta, fontSize: 12, marginTop: 40, lineHeight: 1.5, padding: "0 16px" }}>
            Ask anything. Type <span style={{ color: IM.bubbleText }}>/</span> to load a skill
            {skills[0] && <> such as <span style={{ color: IM.bubbleText }}>/{skills[0].name}</span></>}.
            {!connected && <div style={{ color: COLORS.danger, marginTop: 8 }}>Not connected to ComfyUI</div>}
          </div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const next = messages[i + 1];
          const showStamp = !prev || m.timestamp - prev.timestamp > TIMESTAMP_GAP_MS;
          const sameAsPrev = prev && prev.role === m.role && !showStamp;
          const nextStamp = next && next.timestamp - m.timestamp > TIMESTAMP_GAP_MS;
          const sameAsNext = next && next.role === m.role && !nextStamp;
          return (
            <div key={m.id}>
              {showStamp && (
                <div style={{ textAlign: "center", fontSize: 10.5, color: IM.meta, margin: "14px 0 4px" }}>
                  {formatStamp(m.timestamp)}
                </div>
              )}
              <Bubble msg={m} isFirstInGroup={!sameAsPrev} isLastInGroup={!sameAsNext} onUsePrompt={onUsePrompt} />
            </div>
          );
        })}
        {sending && <TypingIndicator />}
      </div>

      {/* Composer */}
      <div style={{ padding: "8px 10px 10px", borderTop: `1px solid ${COLORS.border}`, background: "rgba(28,28,30,0.95)" }}>
        {activeSkill && (
          <div style={{ display: "flex", marginBottom: 6 }}>
            <span title={activeSkill.description} style={{
              display: "inline-flex", alignItems: "center", gap: 6,
              padding: "3px 4px 3px 10px", borderRadius: 12, fontSize: 11.5,
              background: "rgba(10,132,255,0.18)", color: IM.blue,
            }}>
              /{activeSkill.name}
              <button title="Unload skill" onClick={onUnloadSkill} disabled={sending} style={{
                border: "none", background: "transparent", color: IM.blue, cursor: "pointer",
                padding: "0 4px", fontSize: 13, lineHeight: 1,
              }}>×</button>
            </span>
          </div>
        )}
        <div style={{ position: "relative", display: "flex", alignItems: "flex-end", gap: 6 }}>
          {slashItems.length > 0 && (
            <SlashMenu items={slashItems} highlight={slashHighlight} onPick={pickSlash} onHover={setSlashHighlight} />
          )}
          <IconButton
            title={canAttachImage ? (attachCanvas ? "Don't attach the canvas image" : "Attach the canvas image") : "No canvas image to attach"}
            onClick={() => setAttachCanvas((v) => !v)} active={attachCanvas} disabled={!canAttachImage}
          >
            <ImageIcon />
          </IconButton>
          <div style={{
            flex: 1, display: "flex", alignItems: "flex-end",
            border: `1px solid ${attachCanvas ? IM.blue : "#3a3a3c"}`, borderRadius: 18,
            background: "#1c1c1e", padding: "3px 3px 3px 12px",
          }}>
            <textarea
              ref={inputRef} value={draft} rows={1}
              placeholder={attachCanvas ? "Ask about the canvas image" : "iMessage  ·  / for skills"}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (slashItems.length > 0) {
                  if (e.key === "ArrowDown") { e.preventDefault(); setSlashHighlight((h) => (h + 1) % slashItems.length); return; }
                  if (e.key === "ArrowUp") { e.preventDefault(); setSlashHighlight((h) => (h - 1 + slashItems.length) % slashItems.length); return; }
                  if (e.key === "Tab") { e.preventDefault(); setDraft(`/${slashItems[slashHighlight].name} `); return; }
                  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); pickSlash(slashItems[slashHighlight]); return; }
                  if (e.key === "Escape") { e.preventDefault(); setSlashDismissed(true); return; }
                }
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
              }}
              style={{
                flex: 1, resize: "none", border: "none", outline: "none", background: "transparent",
                color: IM.bubbleText, fontFamily: IM.font, fontSize: 13.5, lineHeight: "20px",
                padding: "4px 0", maxHeight: 120, userSelect: "text",
              }}
            />
            {sending ? (
              <button title="Stop" onClick={onStop} style={sendBtn(true)}>
                <span style={{ width: 9, height: 9, background: "#fff", borderRadius: 2 }} />
              </button>
            ) : (
              <button title="Send" onClick={send} disabled={!canSend} style={sendBtn(canSend)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 19V5M5 12l7-7 7 7" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const sendBtn = (enabled) => ({
  width: 28, height: 28, borderRadius: 14, border: "none", flexShrink: 0, marginLeft: 6,
  display: "flex", alignItems: "center", justifyContent: "center",
  background: enabled ? IM.blue : "#3a3a3c", cursor: enabled ? "pointer" : "default",
});
