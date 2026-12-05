// ComfyUI API layer — all communication with the ComfyUI backend
import { buildUiWorkflow } from "./workflowMetadata";

export async function queuePrompt(serverUrl, workflow, clientId, { embedMetadata = true } = {}) {
  const body = clientId ? { prompt: workflow, client_id: clientId } : { prompt: workflow };

  // Embed a UI-format workflow so saved PNGs can be dragged back into ComfyUI.
  // Best-effort: metadata must never block generation. Skipped for workflows
  // that save no image (e.g. chat).
  if (embedMetadata) try {
    const uiWorkflow = await buildUiWorkflow(serverUrl, workflow);
    if (uiWorkflow) body.extra_data = { extra_pnginfo: { workflow: uiWorkflow } };
    else console.warn("[Halation] Couldn't build UI workflow metadata — PNG will only contain the API prompt");
  } catch (err) {
    console.warn("[Halation] Workflow metadata failed:", err);
  }

  const res = await fetch(`${serverUrl}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`ComfyUI error: ${res.status}`);
  return res.json();
}

/**
 * Pull a sampler progress reading out of a ComfyUI WebSocket message, or null.
 * Handles both current ComfyUI's "progress_state" (per-node dict) and the older
 * "progress" (single value/max) shapes, since the format has changed across
 * ComfyUI versions. promptId may be undefined on old servers.
 */
export function progressFromMessage(msg) {
  if (msg?.type === "progress" && msg.data?.max) {
    return { promptId: msg.data.prompt_id, value: msg.data.value, max: msg.data.max };
  }
  if (msg?.type === "progress_state") {
    const running = Object.values(msg.data?.nodes || {}).find((n) => n.state === "running" || n.value < n.max);
    if (running?.max) return { promptId: msg.data.prompt_id, value: running.value, max: running.max };
  }
  return null;
}

/**
 * Keep a WebSocket open to ComfyUI for this client ID and hand every JSON
 * message to onMessage (real sampler progress, queue status, execution events).
 * Best-effort: failures never throw, and it reconnects on its own — callers
 * fall back to polling when no messages arrive. Returns a close() function.
 */
export function openQueueSocket(serverUrl, clientId, onMessage) {
  let ws = null;
  let closed = false;
  let retry = null;
  const connect = () => {
    try {
      ws = new WebSocket(`${serverUrl.replace(/^http/, "ws")}/ws?clientId=${encodeURIComponent(clientId)}`);
      ws.onmessage = (event) => {
        if (typeof event.data !== "string") return; // binary preview-image frame — ignore
        try { onMessage(JSON.parse(event.data)); } catch { /* malformed frame */ }
      };
      ws.onclose = () => { if (!closed) retry = setTimeout(connect, 3000); };
      ws.onerror = () => {}; // onclose follows and retries
    } catch {
      if (!closed) retry = setTimeout(connect, 3000);
    }
  };
  connect();
  return () => {
    closed = true;
    clearTimeout(retry);
    try { ws?.close(); } catch { /* already closed */ }
  };
}

export async function getHistory(serverUrl, promptId) {
  const res = await fetch(`${serverUrl}/history/${promptId}`);
  return res.json();
}

export function getImageUrl(serverUrl, filename, subfolder, type) {
  const params = new URLSearchParams({
    filename,
    subfolder: subfolder || "",
    type: type || "output",
  });
  return `${serverUrl}/view?${params}`;
}

export async function fetchLoras(serverUrl) {
  try {
    const res = await fetch(`${serverUrl}/object_info/LoraLoaderModelOnly`);
    if (!res.ok) return [];
    const data = await res.json();
    const loraList = data?.LoraLoaderModelOnly?.input?.required?.lora_name?.[0];
    return Array.isArray(loraList) ? loraList : [];
  } catch {
    return [];
  }
}

/**
 * Upload an image to ComfyUI's /upload/image endpoint.
 * Returns { name, subfolder, type } on success.
 * For LoadImage node, use the name directly (ComfyUI resolves it from the input dir).
 */
export async function uploadImage(serverUrl, blob, filename = "halation_input.png") {
  const form = new FormData();
  form.append("image", blob, filename);
  form.append("overwrite", "true");
  form.append("type", "input");
  const res = await fetch(`${serverUrl}/upload/image`, { method: "POST", body: form });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Upload failed (${res.status}): ${text}`);
  }
  const result = await res.json();
  console.log("[Halation] Upload response:", JSON.stringify(result));
  // Return the full reference path that LoadImage expects
  const fullName = result.subfolder ? `${result.subfolder}/${result.name}` : result.name;
  return { ...result, fullName };
}

/**
 * Upload a mask image to ComfyUI. Masks are stored alongside the original.
 */
export async function uploadMask(serverUrl, blob, originalFilename, maskFilename = "halation_mask.png") {
  const form = new FormData();
  form.append("image", blob, maskFilename);
  form.append("original_ref", JSON.stringify({ filename: originalFilename }));
  form.append("overwrite", "true");
  const res = await fetch(`${serverUrl}/upload/image`, { method: "POST", body: form });
  if (!res.ok) throw new Error(`Mask upload failed: ${res.status}`);
  return res.json();
}

/**
 * Interrupt the currently running ComfyUI workflow.
 */
export async function interruptExecution(serverUrl) {
  try {
    await fetch(`${serverUrl}/interrupt`, { method: "POST" });
  } catch {
    // Best-effort — ignore network errors
  }
}

/**
 * Cancel ONE queued or running prompt without touching anything else in the
 * queue — so stopping a chat reply never kills an image generation. Pending
 * prompts are deleted from the queue; a running one gets a targeted interrupt.
 */
export async function cancelPrompt(serverUrl, promptId) {
  const post = (path, body) => fetch(`${serverUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  try {
    const queue = await (await fetch(`${serverUrl}/queue`)).json();
    const running = (queue.queue_running || []).some((item) => item[1] === promptId);
    if (running) await post("/interrupt", { prompt_id: promptId });
    else await post("/queue", { delete: [promptId] });
  } catch {
    // Best-effort — ignore network errors
  }
}

/**
 * Current ComfyUI queue, normalized: { running: [item], pending: [item] } with
 * item = { number, promptId, kind: "image" | "chat" | "other", text }.
 * kind/text are read off the prompt graph so jobs from ComfyUI's own UI (or the
 * chat pane) can be labelled too.
 */
export async function getQueue(serverUrl) {
  const res = await fetch(`${serverUrl}/queue`);
  if (!res.ok) throw new Error(`ComfyUI error: ${res.status}`);
  const data = await res.json();
  const norm = ([number, promptId, graph]) => {
    const nodes = Object.values(graph || {});
    const kind = nodes.some((n) => n.class_type === "LoadedLLMAgent" || n.class_type === "LLMTextProcessor") ? "chat"
      : nodes.some((n) => n.class_type === "SaveImage" || n.class_type === "PreviewImage") ? "image"
      : "other";
    const text = nodes.find((n) => n.class_type === "CLIPTextEncode" && typeof n.inputs?.text === "string")?.inputs.text ?? "";
    return { number, promptId, kind, text };
  };
  return {
    running: (data.queue_running || []).map(norm),
    pending: (data.queue_pending || []).map(norm),
  };
}

/** Drop every pending (not yet running) prompt from the queue. The running one is untouched. */
export async function clearPending(serverUrl) {
  await fetch(`${serverUrl}/queue`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clear: true }),
  });
}

/**
 * Interpret a /history entry: { state: "pending" } while there is nothing
 * conclusive yet, otherwise "cancelled", "error" (with .error text) or
 * "success" (with .outputs).
 */
export function historyOutcome(entry) {
  const messages = entry?.status?.messages ?? [];
  if (messages.some((m) => m[0] === "execution_interrupted")) return { state: "cancelled" };
  if (entry?.status?.status_str === "error") {
    const errMsg = messages.find((m) => m[0] === "execution_error");
    if (errMsg) {
      console.error("[Halation] Execution error:", JSON.stringify(errMsg[1]));
      return { state: "error", error: `ComfyUI execution error on node ${errMsg[1]?.node_id}: ${errMsg[1]?.exception_type} — ${errMsg[1]?.exception_message}` };
    }
  }
  if (entry?.outputs && Object.keys(entry.outputs).length > 0) return { state: "success", outputs: entry.outputs };
  return { state: "pending" };
}

/**
 * Poll /history/{promptId} until outputs appear.
 * Calls onProgress(0-100) during polling and returns the outputs object.
 * Pass an AbortSignal via `signal` to cancel polling (e.g. when the user
 * clicks Cancel). Also detects execution_interrupted from ComfyUI itself
 * so external cancellations (via ComfyUI's own UI) recover cleanly.
 */
export async function pollForCompletion(serverUrl, promptId, { steps = 8, maxAttempts = 300, onProgress, signal } = {}) {
  let attempts = 0;
  while (attempts < maxAttempts) {
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");

    await new Promise((r) => setTimeout(r, 1000));
    attempts++;
    onProgress?.(Math.min(95, (attempts / (steps * 1.2)) * 100));

    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");

    try {
      const history = await getHistory(serverUrl, promptId);
      const entry = history[promptId];
      if (entry) {
        const outcome = historyOutcome(entry);
        if (outcome.state === "cancelled") throw new DOMException("Cancelled", "AbortError");
        if (outcome.state === "error") throw new Error(outcome.error);
        if (outcome.state === "success") {
          onProgress?.(100);
          console.log("[Halation] Poll complete. Output nodes:", Object.keys(outcome.outputs));
          return outcome.outputs;
        }
      }
    } catch (e) {
      if (e.name === "AbortError" || e.message?.includes("ComfyUI execution error")) throw e;
      // Keep polling through transient network blips
    }
  }
  throw new Error("Generation timed out");
}

/** Find the first image in an outputs object, preferring a specific node. */
export function findOutputImage(outputs, preferredNodeId) {
  if (preferredNodeId && outputs[preferredNodeId]?.images?.[0]) {
    return outputs[preferredNodeId].images[0];
  }
  for (const nodeId of Object.keys(outputs)) {
    if (outputs[nodeId].images?.[0]) {
      return outputs[nodeId].images[0];
    }
  }
  return null;
}

/** Find ALL images from the preferred output node (falling back to any node with images). */
export function findOutputImages(outputs, preferredNodeId) {
  if (preferredNodeId && outputs[preferredNodeId]?.images?.length) {
    return outputs[preferredNodeId].images;
  }
  for (const nodeId of Object.keys(outputs)) {
    if (outputs[nodeId].images?.length) return outputs[nodeId].images;
  }
  return [];
}

/**
 * Model and mmproj files the LLM Text Processor node can see. installed=false when
 * the custom node isn't present on the server; lists are empty if no .gguf is found.
 */
export async function fetchGgufOptions(serverUrl) {
  const none = { installed: false, models: [], mmprojs: [] };
  try {
    const res = await fetch(`${serverUrl}/object_info/LLMTextProcessor`);
    if (!res.ok) return none;
    const req = (await res.json())?.LLMTextProcessor?.input?.required;
    if (!req) return none;
    const list = (key) => (Array.isArray(req[key]?.[0]) ? req[key][0] : []);
    return {
      installed: true,
      models: list("model").filter((m) => !/^No GGUF/i.test(m)),
      mmprojs: list("mmproj"),
    };
  } catch { return none; }
}

/**
 * Fetch available UNET, CLIP, and VAE model lists from ComfyUI.
 */
export async function fetchModels(serverUrl) {
  async function getList(node, field) {
    try {
      const res = await fetch(`${serverUrl}/object_info/${node}`);
      if (!res.ok) return [];
      const data = await res.json();
      const list = data?.[node]?.input?.required?.[field]?.[0];
      return Array.isArray(list) ? list : [];
    } catch { return []; }
  }
  const [unets, clips, vaes] = await Promise.all([
    getList("UNETLoader", "unet_name"),
    getList("CLIPLoader", "clip_name"),
    getList("VAELoader", "vae_name"),
  ]);
  return { unets, clips, vaes };
}
