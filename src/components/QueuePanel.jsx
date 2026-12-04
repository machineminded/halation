import { COLORS, sectionHeaderStyle } from "../styles";

const KIND_LABEL = { chat: "Chat reply", other: "Other job" };

const smallButton = (color) => ({
  background: "transparent", border: `1px solid ${color}66`, borderRadius: 4, color,
  cursor: "pointer", padding: "2px 8px", fontSize: 10, fontFamily: "inherit",
});

// Title + detail line for one queue item. Prompts this app queued carry their own
// metadata; anything else (ComfyUI's UI, the chat pane) is described from its graph.
function describe(item, meta) {
  if (meta) {
    const typeLabel = meta.type === "inpaint" ? "Inpaint" : meta.type === "img2img" ? "img2img" : "txt2img";
    return { title: meta.tabName || "Prompt", detail: `${typeLabel} · Seed ${meta.seed}`, text: meta.positive };
  }
  if (item.kind === "image") return { title: "Other client", detail: "Queued outside Halation", text: item.text };
  return { title: KIND_LABEL[item.kind] ?? "Other job", detail: item.kind === "chat" ? "Halation chat" : "Queued outside Halation", text: "" };
}

function QueueItem({ item, meta, running, progress, onCancel }) {
  const { title, detail, text } = describe(item, meta);
  return (
    <div style={{
      background: running ? "#33ff6610" : COLORS.bgDarker,
      border: `1px solid ${running ? "#33ff6644" : COLORS.border}`,
      borderRadius: 6, padding: 8, display: "flex", flexDirection: "column", gap: 4,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ fontSize: 11, color: running ? COLORS.accent : COLORS.text, fontWeight: 600, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {title}
        </span>
        <button
          onClick={() => onCancel(item.promptId)}
          title={running ? "Interrupt this job (the rest of the queue keeps going)" : "Remove from the queue"}
          style={smallButton(COLORS.danger)}
        >
          {running ? "Stop" : "Remove"}
        </button>
      </div>
      <div style={{ fontSize: 9, color: COLORS.textDimmer }}>{detail}</div>
      {text && (
        <div style={{
          fontSize: 10, color: "#777", display: "-webkit-box", WebkitLineClamp: 2,
          WebkitBoxOrient: "vertical", overflow: "hidden", wordBreak: "break-word",
        }} title={text}>
          {text}
        </div>
      )}
      {running && meta && (
        <div style={{ height: 3, background: COLORS.border, borderRadius: 2, overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${progress}%`, background: COLORS.accent, transition: "width 0.3s" }} />
        </div>
      )}
    </div>
  );
}

// The live ComfyUI queue: what is running, what is waiting, with per-item removal.
// ComfyUI has no way to reorder queued prompts, so removal is the only management.
export default function QueuePanel({ queue, tracked, progress, onCancel, onClearPending }) {
  const { running, pending } = queue;

  if (running.length === 0 && pending.length === 0) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={sectionHeaderStyle}>Queue</div>
        <div style={{ color: COLORS.textDimmest, fontSize: 11, textAlign: "center", padding: 20 }}>
          Nothing queued.<br />
          <span style={{ color: COLORS.textDimmer, fontSize: 10 }}>Generate again while a job runs to line up more.</span>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {running.length > 0 && (
        <>
          <div style={sectionHeaderStyle}>Running</div>
          {running.map((item) => (
            <QueueItem key={item.promptId} item={item} meta={tracked[item.promptId]} running progress={progress} onCancel={onCancel} />
          ))}
        </>
      )}
      {pending.length > 0 && (
        <>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: running.length ? 6 : 0 }}>
            <div style={sectionHeaderStyle}>Waiting ({pending.length})</div>
            <button onClick={onClearPending} title="Remove every waiting prompt (the running one is untouched)" style={smallButton(COLORS.danger)}>
              Clear waiting
            </button>
          </div>
          {pending.map((item, i) => (
            <QueueItem key={item.promptId} item={item} meta={tracked[item.promptId]} progress={0} onCancel={onCancel} />
          ))}
        </>
      )}
    </div>
  );
}
