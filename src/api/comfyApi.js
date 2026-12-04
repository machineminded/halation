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
 * Open a WebSocket to ComfyUI and report real sampler progress for a given
 * prompt, so the UI's progress bar can track the same per-step callback that
 * drives ComfyUI's own console progress bar (instead of guessing from elapsed
 * time). Best-effort: any failure to connect is swallowed and results in a
 * no-op close() so callers never need to check availability — the caller's
 * own time-based estimate remains the fallback if no message ever arrives.
 *
 * Handles both current ComfyUI's "progress_state" (per-node dict) and the
 * older "progress" (single value/max) message shapes, since the exact
 * message format has changed across ComfyUI versions.
 */
export function openProgressSocket(serverUrl, { clientId, promptId, onProgress }) {
  try {
    const wsUrl = `${serverUrl.replace(/^http/, "ws")}/ws?clientId=${encodeURIComponent(clientId)}`;
    const ws = new WebSocket(wsUrl);

    ws.onmessage = (event) => {
      if (typeof event.data !== "string") return; // binary preview-image frame — ignore
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === "progress" && msg.data?.prompt_id === promptId) {
        onProgress?.(msg.data.value, msg.data.max);
      } else if (msg.type === "progress_state" && msg.data?.prompt_id === promptId) {
        const running = Object.values(msg.data.nodes || {}).find(
          (n) => n.state === "running" || n.value < n.max
        );
        if (running) onProgress?.(running.value, running.max);
      }
    };
    ws.onerror = () => {}; // swallow — fallback estimate covers this

    return () => ws.close();
  } catch {
    return () => {};
  }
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
        const messages = entry.status?.messages ?? [];

        // Detect external cancellation (interrupted from ComfyUI or by our interrupt call)
        if (messages.some((m) => m[0] === "execution_interrupted")) {
          throw new DOMException("Cancelled", "AbortError");
        }

        // Detect execution errors
        if (entry.status?.status_str === "error") {
          const errMsg = messages.find((m) => m[0] === "execution_error");
          if (errMsg) {
            console.error("[Halation] Execution error:", JSON.stringify(errMsg[1]));
            throw new Error(`ComfyUI execution error on node ${errMsg[1]?.node_id}: ${errMsg[1]?.exception_type} — ${errMsg[1]?.exception_message}`);
          }
        }

        if (entry.outputs && Object.keys(entry.outputs).length > 0) {
          onProgress?.(100);
          console.log("[Halation] Poll complete. Output nodes:", Object.keys(entry.outputs));
          return entry.outputs;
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
