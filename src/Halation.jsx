import { useState, useRef, useEffect, useCallback } from "react";
import * as api from "./api/comfyApi";
import { tools } from "./components/Toolbar";
import { COMFYUI_DEFAULT, KREA2_DEFAULTS, MASK_FEATHER_PX, DEFAULT_LORA_1, CHAT_DEFAULTS, NO_OUTPAINT } from "./constants";
import family from "./workflows/krea2";
import { buildChatWorkflow, buildGgufChatWorkflow, buildChatPrompt, extractChatReply } from "./workflows/chat";
import CHAT_SKILLS from "./data/chatSkills.json";
import { COLORS } from "./styles";
import { featherMaskImageData } from "./utils/maskFeather";
import { DEFAULT_CROP, loadImageSize, renderCrop } from "./utils/crop";

import MenuBar from "./components/MenuBar";
import Toolbar from "./components/Toolbar";
import Canvas from "./components/Canvas";
import PromptBar from "./components/PromptBar";
import ConfigPanel from "./components/ConfigPanel";
import StatusBar from "./components/StatusBar";
import CropEditor from "./components/CropEditor";
import ChatPanel from "./components/ChatPanel";
import { loadJSON, saveJSON } from "./utils/storage";

const CHAT_MESSAGES_KEY = "halation.chatMessages";
const CHAT_SETTINGS_KEY = "halation.chatSettings.v3"; // v3 resets the saved text encoder to the shared one
const CHAT_SETTINGS_V2_KEY = "halation.chatSettings.v2"; // v1 saved the old Krea-specific system prompt
const CHAT_COLLAPSED_KEY = "halation.chatCollapsed";
const CHAT_SKILL_KEY = "halation.chatSkill";
const CHAT_MESSAGE_LIMIT = 300;
const PROMPT_TABS_KEY = "halation.promptTabs";
const PROMPT_HISTORY_KEY = "halation.promptHistory";
const PROMPT_HISTORY_LIMIT = 200; // unstarred entries; starred ones are always kept

// One-time copy of saved data from the app's old "chroma-ui." localStorage keys
// (before the Halation rename) so existing prompt tabs, history and chat survive.
try {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith("chroma-ui.")) continue;
    const next = "halation." + key.slice("chroma-ui.".length);
    if (localStorage.getItem(next) === null) localStorage.setItem(next, localStorage.getItem(key));
  }
} catch { /* storage unavailable */ }

function newPromptTab(existingTabs = []) {
  const used = new Set(existingTabs.map((t) => t.name));
  let n = existingTabs.length + 1;
  while (used.has(`Prompt ${n}`)) n++;
  return { id: crypto.randomUUID(), name: `Prompt ${n}`, positive: "", negative: "", style: null };
}

function loadPromptTabs() {
  const saved = loadJSON(PROMPT_TABS_KEY, null);
  if (Array.isArray(saved?.tabs) && saved.tabs.length > 0) {
    const tabs = saved.tabs.map((t) => ({ ...newPromptTab(), ...t }));
    return { tabs, activeId: tabs.some((t) => t.id === saved.activeId) ? saved.activeId : tabs[0].id };
  }
  const tab = newPromptTab();
  return { tabs: [tab], activeId: tab.id };
}

// v2 settings carry over, except the text encoder they had saved.
function loadChatSettings() {
  const saved = loadJSON(CHAT_SETTINGS_KEY, null);
  if (saved) return { ...CHAT_DEFAULTS, ...saved };
  return { ...CHAT_DEFAULTS, ...loadJSON(CHAT_SETTINGS_V2_KEY, {}), clipName: CHAT_DEFAULTS.clipName };
}

const promptKey = ({ positive, negative, style }) => JSON.stringify([positive, negative ?? "", style?.name ?? null]);

const tabToJob = (t) => ({ positive: t.positive, negative: t.negative, style: t.style, tabName: t.name });

export default function Halation() {
  // ---- Connection ----
  const [serverUrl, setServerUrl] = useState(COMFYUI_DEFAULT);
  const [connected, setConnected] = useState(false);
  const connectedRef = useRef(false); // lets the background poll detect offline → online
  const [checking, setChecking] = useState(false);

  // ---- Tools ----
  const [activeTool, setActiveTool] = useState("move");

  // ---- Prompt tabs (each holds its own prompts + style; workflow settings are shared) ----
  const [promptTabState, setPromptTabState] = useState(loadPromptTabs);
  const { tabs: promptTabs, activeId: activePromptTabId } = promptTabState;
  const activePromptTab = promptTabs.find((t) => t.id === activePromptTabId) ?? promptTabs[0];
  useEffect(() => { saveJSON(PROMPT_TABS_KEY, promptTabState); }, [promptTabState]);

  const updatePromptTab = useCallback((id, patch) => {
    setPromptTabState((s) => ({ ...s, tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  }, []);
  const addPromptTab = useCallback((init = {}) => {
    setPromptTabState((s) => {
      const tab = { ...newPromptTab(s.tabs), ...init };
      return { tabs: [...s.tabs, tab], activeId: tab.id };
    });
  }, []);
  const closePromptTab = useCallback((id) => {
    setPromptTabState((s) => {
      if (s.tabs.length <= 1) return s;
      const idx = s.tabs.findIndex((t) => t.id === id);
      const tabs = s.tabs.filter((t) => t.id !== id);
      const activeId = s.activeId === id ? tabs[Math.min(idx, tabs.length - 1)].id : s.activeId;
      return { tabs, activeId };
    });
  }, []);
  const selectPromptTab = useCallback((id) => setPromptTabState((s) => ({ ...s, activeId: id })), []);

  // The rest of the app reads/writes the active tab through these
  const positive = activePromptTab.positive;
  const negative = activePromptTab.negative;
  const selectedStyle = activePromptTab.style;
  const setPositive = useCallback((v) => updatePromptTab(activePromptTab.id, { positive: v }), [activePromptTab.id, updatePromptTab]);
  const setNegative = useCallback((v) => updatePromptTab(activePromptTab.id, { negative: v }), [activePromptTab.id, updatePromptTab]);
  const setSelectedStyle = useCallback(
    (style) => updatePromptTab(activePromptTab.id, { style: style ? { name: style.name, prompt: style.prompt } : null }),
    [activePromptTab.id, updatePromptTab]
  );

  // ---- Prompt history (every prompt generated with; persisted) ----
  const [promptHistory, setPromptHistory] = useState(() => loadJSON(PROMPT_HISTORY_KEY, []));
  useEffect(() => { saveJSON(PROMPT_HISTORY_KEY, promptHistory); }, [promptHistory]);

  // An identical prompt (positive + negative + style) moves to the top instead of
  // duplicating; unstarred entries beyond the cap fall off the end.
  const recordPromptHistory = useCallback(({ positive, negative, style }) => {
    setPromptHistory((prev) => {
      const key = promptKey({ positive, negative, style });
      const existing = prev.find((h) => promptKey(h) === key);
      const entry = { id: existing?.id ?? crypto.randomUUID(), positive, negative, style, timestamp: Date.now(), starred: !!existing?.starred };
      const rest = prev.filter((h) => h !== existing);
      let unstarred = 0;
      return [entry, ...rest].filter((h) => h.starred || ++unstarred <= PROMPT_HISTORY_LIMIT);
    });
  }, []);
  const toggleHistoryStar = useCallback((id) => {
    setPromptHistory((prev) => prev.map((h) => (h.id === id ? { ...h, starred: !h.starred } : h)));
  }, []);
  const clearPromptHistory = useCallback((keepStarred) => {
    setPromptHistory((prev) => (keepStarred ? prev.filter((h) => h.starred) : []));
  }, []);
  const deleteHistoryEntry = useCallback((id) => {
    setPromptHistory((prev) => prev.filter((h) => h.id !== id));
  }, []);

  // Load a saved prompt (history entry or a generated image's prompt) into the active tab
  const loadPromptIntoTab = useCallback(({ positive, negative, style }) => {
    updatePromptTab(activePromptTab.id, { positive: positive ?? "", negative: negative ?? "", style: style ?? null });
  }, [activePromptTab.id, updatePromptTab]);
  const openPromptInNewTab = useCallback(({ positive, negative, style }) => {
    addPromptTab({ positive: positive ?? "", negative: negative ?? "", style: style ?? null });
  }, [addPromptTab]);

  // ---- Canvas ----
  const defaultSize = family.canvasSizes[family.defaultCanvasIndex];
  const [canvasSize, setCanvasSize] = useState(defaultSize);
  // genSize is the size the user wants for the NEXT txt2img generation (controlled by the
  // dropdown). It is intentionally decoupled from canvasSize, which tracks whatever image
  // is currently loaded on the canvas.
  const [genSize, setGenSize] = useState(defaultSize);
  const [batchSize, setBatchSize] = useState(KREA2_DEFAULTS.batchSize); // txt2img/img2img only
  const [batchResults, setBatchResults] = useState([]); // images from the last txt2img/img2img run
  const [zoom, setZoom] = useState(1);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });

  // ---- Generation ----
  // Generation goes through ComfyUI's own queue: submitting only uploads + queues a
  // prompt, so more can be added while one runs. `tracked` holds the prompts THIS
  // app queued (promptId -> metadata) so finished ones can be filed into History;
  // `queue` mirrors what ComfyUI reports, including other clients' jobs.
  const [submitting, setSubmitting] = useState(false); // uploading + queueing right now
  const submittingRef = useRef(false);
  const [queue, setQueue] = useState({ running: [], pending: [] });
  const [tracked, setTracked] = useState({});
  const trackedRef = useRef({});
  const updateTracked = useCallback((fn) => {
    trackedRef.current = fn(trackedRef.current);
    setTracked(trackedRef.current);
  }, []);
  const kickQueueRef = useRef(null); // asks the queue poller to refresh right now
  const runningIdRef = useRef(null); // promptId of our job that is executing
  const [progress, setProgress] = useState(0);
  const generating = queue.running.some((i) => tracked[i.promptId]); // one of OUR jobs is executing
  const [statusMsg, setStatusMsg] = useState("Ready");
  const [currentImageFilename, setCurrentImageFilename] = useState(null);
  const [generatedImages, setGeneratedImages] = useState([]);
  const [currentImage, setCurrentImage] = useState(null);

  // ---- Model config (Krea2 — the only supported model family) ----
  const [seed, setSeed] = useState(-1);
  const [steps, setSteps] = useState(KREA2_DEFAULTS.steps);
  const [cfg, setCfg] = useState(KREA2_DEFAULTS.cfg);
  const [unetName, setUnetName] = useState(KREA2_DEFAULTS.unetName);
  const [clipName, setClipName] = useState(KREA2_DEFAULTS.clipName);
  const [vaeName, setVaeName] = useState(KREA2_DEFAULTS.vaeName);

  // ---- Second pass (txt2img only) ----
  const [secondPass, setSecondPass] = useState(KREA2_DEFAULTS.secondPass);
  const [secondPassDenoise, setSecondPassDenoise] = useState(KREA2_DEFAULTS.secondPassDenoise);

  // ---- LoRA ----
  const [loras, setLoras] = useState(
    Array.from({ length: family.loraSlots }, (_, i) => ({ name: i === 0 ? DEFAULT_LORA_1 : "(none)", strength: i === 0 ? 0.3 : 1.0 }))
  );
  const setLoraName = useCallback((i, name) => {
    setLoras((prev) => prev.map((l, idx) => (idx === i ? { ...l, name } : l)));
  }, []);
  const setLoraStrength = useCallback((i, strength) => {
    setLoras((prev) => prev.map((l, idx) => (idx === i ? { ...l, strength } : l)));
  }, []);
  const [availableLoras, setAvailableLoras] = useState([]);
  const [availableUnets, setAvailableUnets] = useState([]);
  const [availableClips, setAvailableClips] = useState([]);
  const [availableGguf, setAvailableGguf] = useState({ installed: false, models: [], mmprojs: [] });
  const [availableVaes, setAvailableVaes] = useState([]);

  // ---- Inpaint ----
  const [hasMask, setHasMask] = useState(false);
  const [brushSize, setBrushSize] = useState(KREA2_DEFAULTS.brushSize);
  const [maskFeather, setMaskFeather] = useState(KREA2_DEFAULTS.maskFeather);
  const [outpaint, setOutpaint] = useState(NO_OUTPAINT);
  const [referenceMaxEdge, setReferenceMaxEdge] = useState(KREA2_DEFAULTS.referenceMaxEdge);
  const maskCanvasRef = useRef(null);
  // Stable per-tab client ID so ComfyUI's WebSocket progress messages can be
  // correlated with prompts this app queues (see openQueueSocket).
  const clientIdRef = useRef(crypto.randomUUID());

  // ---- Img2Img ----
  const [img2imgEnabled, setImg2imgEnabled] = useState(false);
  const [img2imgDenoise, setImg2imgDenoise] = useState(KREA2_DEFAULTS.img2imgDenoise);
  const [img2imgSource, setImg2imgSource] = useState(null); // { url, w, h, name }
  const [img2imgCrop, setImg2imgCrop] = useState(DEFAULT_CROP);
  const [cropEditorOpen, setCropEditorOpen] = useState(false);

  // ---- Panel ----
  const [activeTab, setActiveTab] = useState("Config");

  // ---- Chat pane (LLM via ComfyUI's LoadedLLMAgent; persisted) ----
  // Attached images are stored as ComfyUI /view URLs, so old thumbnails only
  // render while that server still has the uploaded input file.
  const [chatMessages, setChatMessages] = useState(() => loadJSON(CHAT_MESSAGES_KEY, []));
  useEffect(() => { saveJSON(CHAT_MESSAGES_KEY, chatMessages.slice(-CHAT_MESSAGE_LIMIT)); }, [chatMessages]);
  const [chatSettings, setChatSettings] = useState(loadChatSettings);
  useEffect(() => { saveJSON(CHAT_SETTINGS_KEY, chatSettings); }, [chatSettings]);
  const [chatCollapsed, setChatCollapsed] = useState(() => loadJSON(CHAT_COLLAPSED_KEY, false));
  useEffect(() => { saveJSON(CHAT_COLLAPSED_KEY, chatCollapsed); }, [chatCollapsed]);
  const [chatSending, setChatSending] = useState(false);
  const chatJobRef = useRef(null); // { promptId, abort } for the in-flight reply
  // Active skill (by name) — its instructions are appended to the system prompt
  // for every message until it's unloaded or the conversation is cleared.
  const [chatSkillName, setChatSkillName] = useState(() => loadJSON(CHAT_SKILL_KEY, null));
  useEffect(() => { saveJSON(CHAT_SKILL_KEY, chatSkillName); }, [chatSkillName]);
  const activeChatSkill = CHAT_SKILLS.find((s) => s.name === chatSkillName) ?? null;

  // The inpaint workflow runs with the inpaint tool selected, an image on the canvas,
  // and either a painted mask (inpaint) or any outpaint padding above 0 (outpaint).
  const hasOutpaint = Object.values(outpaint).some((v) => v > 0);
  const willInpaint = activeTool === "inpaint" && !!currentImage && (hasMask || hasOutpaint);

  // ===========================================================================
  // Connection
  // ===========================================================================
  // Only replace a list in state when its contents changed, so the background
  // poll doesn't re-render the whole UI every few seconds for nothing.
  const setIfChanged = (setter) => (next) =>
    setter((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));

  // silent = background poll: no "checking" spinner, and the status bar is only
  // touched when the connection flips or the LoRA list changes.
  const checkConnection = useCallback(async (silent = false) => {
    if (!silent) setChecking(true);
    try {
      const res = await fetch(`${serverUrl}/system_stats`);
      if (res.ok) {
        if (silent && !connectedRef.current) setStatusMsg("Reconnected to ComfyUI");
        connectedRef.current = true;
        setConnected(true);
        const [allLoras, models, gguf] = await Promise.all([
          api.fetchLoras(serverUrl),
          api.fetchModels(serverUrl),
          api.fetchGgufOptions(serverUrl),
        ]);
        setIfChanged(setAvailableGguf)(gguf);
        // Drop LoRAs the workflows apply on their own (matched in any subfolder)
        const loraList = allLoras.filter((l) => !family.hiddenLoras.includes(l.split(/[\\/]/).pop()));
        let loraCountChanged = false;
        // If the default LoRA lives in a subfolder, point the slot at its real path
        const defaultPath = loraList.find((l) => l !== DEFAULT_LORA_1 && l.split(/[\\/]/).pop() === DEFAULT_LORA_1);
        if (defaultPath && !loraList.includes(DEFAULT_LORA_1)) {
          setLoras((prev) => prev.map((l, i) => (i === 0 && l.name === DEFAULT_LORA_1 ? { ...l, name: defaultPath } : l)));
        }
        setAvailableLoras((prev) => {
          if (JSON.stringify(prev) === JSON.stringify(loraList)) return prev;
          loraCountChanged = prev.length !== loraList.length;
          return loraList;
        });
        setIfChanged(setAvailableUnets)(models.unets);
        setIfChanged(setAvailableClips)(models.clips);
        setIfChanged(setAvailableVaes)(models.vaes);
        if (!silent) {
          setStatusMsg(loraList.length > 0
            ? `Connected — ${loraList.length} LoRA${loraList.length !== 1 ? "s" : ""} found`
            : "Connected to ComfyUI"
          );
        } else if (loraCountChanged) {
          setStatusMsg(`LoRA list updated — ${loraList.length} found`);
        }
      } else {
        connectedRef.current = false;
        setConnected(false);
        setStatusMsg("ComfyUI not responding");
      }
    } catch {
      connectedRef.current = false;
      setConnected(false);
      setStatusMsg("Cannot reach ComfyUI");
    }
    if (!silent) setChecking(false);
  }, [serverUrl]);

  useEffect(() => { checkConnection(); }, []);

  // Health check + model/LoRA rescan every 2s (skipped while the tab is hidden)
  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) checkConnection(true);
    }, 2000);
    return () => clearInterval(id);
  }, [checkConnection]);

  // ===========================================================================
  // Canvas size — derived from the loaded image
  // Whenever currentImage changes, read its actual pixel dimensions and sync
  // canvasSize so that the canvas always matches the image being displayed.
  // ===========================================================================
  useEffect(() => {
    if (!currentImage) return;
    const img = new window.Image();
    img.onload = () => {
      setCanvasSize(prev =>
        prev.w === img.naturalWidth && prev.h === img.naturalHeight
          ? prev
          : { w: img.naturalWidth, h: img.naturalHeight }
      );
    };
    img.src = currentImage;
  }, [currentImage]);

  // ===========================================================================
  // Keyboard shortcuts
  // ===========================================================================
  useEffect(() => {
    const handler = (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      const tool = tools.find((t) => t.shortcut === e.key.toLowerCase());
      if (tool) setActiveTool(tool.id);
      if (e.key === "=" || e.key === "+") setZoom((z) => Math.min(z + 0.1, 5));
      if (e.key === "-") setZoom((z) => Math.max(z - 0.1, 0.1));
      if (e.key === "0") { setZoom(1); setPanOffset({ x: 0, y: 0 }); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // ===========================================================================
  // Helper: upload current canvas image + mask as SEPARATE files to ComfyUI
  // Returns { imageName, maskName }
  // ===========================================================================
  // `tag` makes the filenames unique so a still-queued job's inputs aren't overwritten.
  const uploadCanvasAndMask = useCallback(async (tag = "") => {
    // 1) Upload the source image (no alpha manipulation needed)
    const imgCanvas = document.createElement("canvas");
    imgCanvas.width = canvasSize.w;
    imgCanvas.height = canvasSize.h;
    const imgCtx = imgCanvas.getContext("2d");

    if (currentImage) {
      // Fetch as blob to avoid any CORS/tainted-canvas issues
      const response = await fetch(currentImage);
      const imgBlob = await response.blob();
      const bitmap = await createImageBitmap(imgBlob);
      imgCtx.drawImage(bitmap, 0, 0, canvasSize.w, canvasSize.h);
      bitmap.close();
    }

    const imageBlob = await new Promise((r) => imgCanvas.toBlob(r, "image/png"));
    const imageResult = await api.uploadImage(serverUrl, imageBlob, `halation_source${tag}.png`);
    console.log("[Halation] Uploaded source image:", imageResult.fullName);

    // 2) Upload the mask as a separate image
    //    White pixels = inpaint area, black = keep
    //    LoadImageMask with channel="red" will read the R channel as the mask
    const maskCanvas = maskCanvasRef.current;
    const maskExportCanvas = document.createElement("canvas");
    maskExportCanvas.width = canvasSize.w;
    maskExportCanvas.height = canvasSize.h;
    const maskExportCtx = maskExportCanvas.getContext("2d");

    // Fill black (no mask)
    maskExportCtx.fillStyle = "black";
    maskExportCtx.fillRect(0, 0, canvasSize.w, canvasSize.h);

    if (maskCanvas) {
      // Our mask canvas has white strokes where user painted
      // Copy it onto the export canvas
      maskExportCtx.drawImage(maskCanvas, 0, 0);

      // Count mask pixels for debug
      const maskData = maskExportCtx.getImageData(0, 0, canvasSize.w, canvasSize.h);
      let count = 0;
      for (let i = 0; i < maskData.data.length; i += 4) {
        if (maskData.data[i] > 128) count++;
      }
      console.log(`[Halation] Mask: ${count} pixels out of ${canvasSize.w * canvasSize.h} (${(100 * count / (canvasSize.w * canvasSize.h)).toFixed(1)}%)`);

      // Feather: keep the painted area fully opaque and fade the mask 1 -> 0 over
      // MASK_FEATHER_PX beyond it, so the repaint blends into the original.
      if (maskFeather) maskExportCtx.putImageData(featherMaskImageData(maskData, MASK_FEATHER_PX), 0, 0);
    }

    const maskBlob = await new Promise((r) => maskExportCanvas.toBlob(r, "image/png"));
    const maskResult = await api.uploadImage(serverUrl, maskBlob, `halation_mask${tag}.png`);
    console.log("[Halation] Uploaded mask:", maskResult.fullName);

    return { imageName: imageResult.fullName, maskName: maskResult.fullName };
  }, [serverUrl, currentImage, canvasSize, maskCanvasRef, maskFeather]);

  // ===========================================================================
  // Queue management — cancel one prompt, or drop everything still waiting.
  // Cancelling touches only the chosen prompt; the rest of the queue carries on.
  // ===========================================================================
  const handleQueueCancel = useCallback(async (promptId) => {
    const wasPending = queue.pending.some((i) => i.promptId === promptId);
    setStatusMsg(wasPending ? "Removed from queue" : "Cancelling...");
    // A pending prompt never reaches History, so stop tracking it now; a running
    // one stays tracked and reports "Cancelled" when ComfyUI confirms the interrupt.
    if (wasPending) updateTracked(({ [promptId]: _gone, ...rest }) => rest);
    await api.cancelPrompt(serverUrl, promptId);
    kickQueueRef.current?.();
  }, [serverUrl, queue.pending, updateTracked]);

  const handleCancel = useCallback(() => {
    if (runningIdRef.current) handleQueueCancel(runningIdRef.current);
  }, [handleQueueCancel]);

  const handleClearPending = useCallback(async () => {
    const ids = new Set(queue.pending.map((i) => i.promptId));
    if (ids.size === 0) return;
    await api.clearPending(serverUrl);
    updateTracked((t) => Object.fromEntries(Object.entries(t).filter(([id]) => !ids.has(id))));
    setStatusMsg(`Cleared ${ids.size} queued prompt${ids.size === 1 ? "" : "s"}`);
    kickQueueRef.current?.();
  }, [serverUrl, queue.pending, updateTracked]);

  // ===========================================================================
  // Clear mask
  // ===========================================================================
  const handleClearMask = useCallback(() => {
    const mask = maskCanvasRef.current;
    if (mask) {
      const ctx = mask.getContext("2d");
      ctx.clearRect(0, 0, mask.width, mask.height);
    }
    setHasMask(false);
  }, []);

  // ===========================================================================
  // Clear everything: canvas (image, mask, outpaint, view), the text in every prompt
  // tab, the saved prompt history (starred entries too), the History tab's images, and the chat conversation. The ComfyUI queue is left alone.
  // ===========================================================================
  const handleClearAll = useCallback(() => {
    handleClearMask();
    setCurrentImage(null);
    setCurrentImageFilename(null);
    setBatchResults([]);
    setGeneratedImages([]); // the History tab
    setOutpaint(NO_OUTPAINT);
    setGenSize(defaultSize); // resolution back to the default
    setCanvasSize(defaultSize);
    setZoom(1);
    setPanOffset({ x: 0, y: 0 });
    setPromptTabState((st) => ({ ...st, tabs: st.tabs.map((t) => ({ ...t, positive: "", negative: "" })) }));
    setPromptHistory([]);
    // LoRAs back to the default view: the 4-step LoRA in slot 1, nothing else.
    // (It may live in a subfolder, so use the real path from the server's list.)
    const defaultLora = availableLoras.includes(DEFAULT_LORA_1)
      ? DEFAULT_LORA_1
      : availableLoras.find((l) => l.split(/[\\/]/).pop() === DEFAULT_LORA_1) ?? DEFAULT_LORA_1;
    setLoras(Array.from({ length: family.loraSlots }, (_, i) => ({ name: i === 0 ? defaultLora : "(none)", strength: i === 0 ? 0.3 : 1.0 })));
    // Chat: stop a reply that's still being generated (so it can't reappear), then wipe
    // the conversation and unload any skill — same as /clear.
    const chatJob = chatJobRef.current;
    if (chatJob) {
      chatJob.abort.abort();
      if (chatJob.promptId) api.cancelPrompt(serverUrl, chatJob.promptId);
    }
    setChatMessages([]);
    setChatSkillName(null);
    setStatusMsg("Cleared canvas, prompts, prompt history, image history, LoRAs, resolution and chat");
  }, [handleClearMask, defaultSize, serverUrl, availableLoras, family.loraSlots]);

  // ===========================================================================
  // Load a local image file onto the canvas (File → Load Image, or drag & drop).
  // canvasSize follows via the currentImage effect; the mask is cleared since it
  // belongs to the previous image.
  // ===========================================================================
  const handleLoadLocalImage = useCallback(async (file) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setStatusMsg(`Can't load "${file.name}": not an image`);
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const { w, h } = await loadImageSize(url);
      handleClearMask();
      setCurrentImage(url);
      setCurrentImageFilename(file.name);
      // Keep it in History so it can go back on the canvas without re-opening the file
      setGeneratedImages((prev) => [{
        url, filename: file.name, timestamp: Date.now(), type: "loaded",
        seed: null, prompt: "", negative: "", style: null, tabName: "",
      }, ...prev]);
      setStatusMsg(`Loaded ${file.name} (${w} × ${h}) — press I to paint an inpaint mask`);
    } catch {
      URL.revokeObjectURL(url);
      setStatusMsg(`Can't load "${file.name}": the browser couldn't decode it`);
    }
  }, [handleClearMask]);

  const fileInputRef = useRef(null);
  const openLoadImageDialog = useCallback(() => fileInputRef.current?.click(), []);

  // Ctrl/Cmd+O opens the file picker
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
        e.preventDefault();
        openLoadImageDialog();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openLoadImageDialog]);

  // A file dropped outside the canvas would otherwise make the browser navigate
  // away to it, losing the session.
  useEffect(() => {
    const block = (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  // ===========================================================================
  // Img2Img source — from a local file or the current canvas image. The crop
  // resets and the crop editor opens so the user can frame it right away.
  // ===========================================================================
  const setImg2imgSourceFromUrl = useCallback(async (url, name) => {
    try {
      const size = await loadImageSize(url);
      setImg2imgSource((prev) => {
        if (prev?.url.startsWith("blob:") && prev.url !== url) URL.revokeObjectURL(prev.url);
        return { url, name, ...size };
      });
      setImg2imgCrop(DEFAULT_CROP);
      setImg2imgEnabled(true);
      setCropEditorOpen(true);
    } catch (err) {
      setStatusMsg(`Img2Img: ${err.message}`);
    }
  }, []);

  const handleImg2imgLoadFile = useCallback((file) => {
    if (file) setImg2imgSourceFromUrl(URL.createObjectURL(file), file.name);
  }, [setImg2imgSourceFromUrl]);

  const handleImg2imgUseCanvas = useCallback(() => {
    if (currentImage) setImg2imgSourceFromUrl(currentImage, currentImageFilename || "canvas");
  }, [currentImage, currentImageFilename, setImg2imgSourceFromUrl]);

  const handleImg2imgClear = useCallback(() => {
    setImg2imgSource((prev) => {
      if (prev?.url.startsWith("blob:")) URL.revokeObjectURL(prev.url);
      return null;
    });
    setImg2imgEnabled(false);
  }, []);

  // ===========================================================================
  // Generate (txt2img, img2img, or inpaint depending on mode)
  // ===========================================================================
  // submitGeneration builds ONE prompt from the current settings, uploads any
  // inputs, queues it on ComfyUI and starts tracking it; it throws on failure and
  // does NOT wait for the result (the queue poller below files it when done).
  // runJobs wraps it with validation and prompt-history recording for 1..N prompts.
  const submitGeneration = useCallback(async ({ positive, negative, style, tabName }, statusPrefix = "") => {
    const status = (msg) => setStatusMsg(statusPrefix + msg);
    status("Queueing prompt...");

    const effectivePositive = style ? `${positive}, ${style.prompt}` : positive;
    const actualSeed = seed === -1 ? Math.floor(Math.random() * 2 ** 32) : seed;
    // Uploaded inputs use fixed filenames; if anything of ours is still queued,
    // give these a unique name so we don't overwrite what that job will read.
    const tag = Object.keys(trackedRef.current).length > 0 ? `_${Date.now().toString(36)}` : "";
    let workflow;
    let isInpaint = false;
    let genType = "txt2img";

    if (willInpaint) {
      // ---- INPAINT / OUTPAINT ----
      isInpaint = true;
      genType = "inpaint";
      status("Uploading image + mask...");
      const { imageName, maskName } = await uploadCanvasAndMask(tag);

      workflow = family.buildInpaint({
        imageName, maskName, positive: effectivePositive, negative,
        seed: actualSeed, steps, cfg,
        unetName, clipName, vaeName,
        loras,
        outpaint, referenceMaxEdge,
      });
    } else {
      // ---- TXT2IMG / IMG2IMG ----
      // Img2img reuses the txt2img graph with the empty latent swapped for the
      // encoded source, cropped/scaled client-side to exactly genSize.
      let initImageName;
      if (img2imgEnabled) {
        if (!img2imgSource) throw new Error("Img2Img is on but no source image is loaded");
        genType = "img2img";
        status("Uploading img2img source...");
        const blob = await renderCrop(img2imgSource, img2imgCrop, genSize.w, genSize.h);
        initImageName = (await api.uploadImage(serverUrl, blob, `halation_img2img_source${tag}.png`)).fullName;
      }

      workflow = family.buildTxt2Img({
        positive: effectivePositive, negative,
        width: genSize.w, height: genSize.h,
        seed: actualSeed, steps, cfg,
        unetName, clipName, vaeName,
        loras,
        initImageName, denoise: img2imgDenoise, batchSize,
        secondPass, secondPassDenoise,
      });
    }

    const { prompt_id } = await api.queuePrompt(serverUrl, workflow, clientIdRef.current);
    const { node: outputNode } = isInpaint ? family.outputNodes.inpaint : family.outputNodes.txt2img;
    updateTracked((t) => ({
      ...t,
      [prompt_id]: {
        positive, negative, style, tabName, seed: actualSeed, type: genType,
        isInpaint, outputNode, steps, submittedAt: Date.now(),
      },
    }));
    return prompt_id;
  }, [
    seed, steps, cfg, willInpaint, batchSize, secondPass, secondPassDenoise,
    serverUrl, genSize, unetName, clipName, vaeName,
    loras, outpaint, referenceMaxEdge,
    img2imgEnabled, img2imgSource, img2imgCrop, img2imgDenoise,
    uploadCanvasAndMask, updateTracked,
  ]);

  // Keep the queue view fresh and file finished jobs. Polls /queue (fast while
  // there is work, slow when idle); the WebSocket below kicks it on execution
  // events so completions show up immediately instead of on the next tick.
  useEffect(() => {
    if (!connected) { setQueue((q) => (q.running.length || q.pending.length ? { running: [], pending: [] } : q)); return; }

    let stopped = false, timer = null, busyNow = false, rerun = false;
    const misses = new Map(); // promptId -> consecutive polls where it was in neither queue nor History
    let wasRunning = null;

    const finishJob = (meta, outcome) => {
      if (outcome.state === "cancelled") { setStatusMsg("Cancelled"); return; }
      if (outcome.state === "error") { setStatusMsg(`Error: ${outcome.error}`); return; }
      const imgs = api.findOutputImages(outcome.outputs, meta.outputNode);
      if (!imgs.length) { setStatusMsg("Error: No output image found"); return; }
      const now = Date.now();
      const entries = imgs.map((im) => ({
        url: api.getImageUrl(serverUrl, im.filename, im.subfolder, im.type),
        filename: im.filename, timestamp: now, seed: meta.seed, type: meta.type,
        prompt: meta.positive, negative: meta.negative, style: meta.style, tabName: meta.tabName,
      }));
      setGeneratedImages((prev) => {
        const seen = new Set(prev.map((h) => h.url));
        return [...entries.filter((e) => !seen.has(e.url)), ...prev];
      });
      // Every result lands in History, and each finished job shows on the canvas
      // so you can watch a queue progress.
      const isLast = Object.keys(trackedRef.current).length === 0;
      if (!meta.isInpaint) {
        setCurrentImage(entries[0].url); // canvasSize is synced by the currentImage effect
        setCurrentImageFilename(entries[0].filename);
        setBatchResults(entries);
      }
      // Inpaint: result goes to History only — canvas image and mask are preserved
      // so the user can re-run until satisfied, then pick a result from History.
      if (meta.isInpaint) setActiveTab("History");
      setStatusMsg(isLast ? "Done!" : `Finished — ${meta.tabName}`);
    };

    const settle = async (q, fetchedAt) => {
      const live = new Set([...q.running, ...q.pending].map((i) => i.promptId));
      for (const [id, meta] of Object.entries(trackedRef.current)) {
        if (live.has(id)) { misses.delete(id); continue; }
        if (meta.submittedAt >= fetchedAt) continue; // queued after this snapshot was taken
        let outcome = { state: "pending" };
        try {
          const entry = (await api.getHistory(serverUrl, id))[id];
          if (entry) outcome = api.historyOutcome(entry);
        } catch { /* transient — treated like "not in History yet" */ }
        if (outcome.state === "pending") {
          // Out of the queue but no result: either History is a beat behind, or the
          // prompt was deleted before it ran. Give it a few polls, then drop it.
          const n = (misses.get(id) ?? 0) + 1;
          misses.set(id, n);
          if (n >= 4) {
            misses.delete(id);
            updateTracked(({ [id]: _gone, ...rest }) => rest);
            setStatusMsg("A queued prompt was removed");
          }
          continue;
        }
        misses.delete(id);
        updateTracked(({ [id]: _gone, ...rest }) => rest);
        finishJob(meta, outcome);
      }
    };

    const tick = async () => {
      if (busyNow) { rerun = true; return; }
      busyNow = true; rerun = false;
      let busy = Object.keys(trackedRef.current).length > 0;
      try {
        const fetchedAt = Date.now();
        const q = await api.getQueue(serverUrl);
        if (stopped) return;
        setQueue((prev) => (JSON.stringify(prev) === JSON.stringify(q) ? prev : q));
        busy = busy || q.running.length > 0 || q.pending.length > 0;

        // A different one of our jobs started executing
        const runId = q.running.find((i) => trackedRef.current[i.promptId])?.promptId ?? null;
        runningIdRef.current = runId;
        if (runId !== wasRunning) {
          wasRunning = runId;
          setProgress(0);
          if (runId) {
            const waiting = q.pending.length;
            setStatusMsg(`Generating — ${trackedRef.current[runId].tabName}${waiting ? ` (${waiting} queued)` : ""}`);
          }
        }
        await settle(q, fetchedAt);
        busy = busy || Object.keys(trackedRef.current).length > 0;
      } catch { /* server unreachable — the connection check handles reporting that */ }
      busyNow = false;
      if (!stopped) { clearTimeout(timer); timer = setTimeout(tick, rerun ? 0 : busy ? 1500 : 5000); }
    };

    kickQueueRef.current = () => {
      if (stopped) return;
      if (busyNow) rerun = true;
      else { clearTimeout(timer); timer = setTimeout(tick, 0); }
    };
    tick();
    return () => { stopped = true; clearTimeout(timer); kickQueueRef.current = null; };
  }, [connected, serverUrl, updateTracked]);

  // Real per-step progress + queue events from ComfyUI's WebSocket. Progress for
  // the running job; any execution event refreshes the queue straight away.
  useEffect(() => {
    if (!connected) return;
    const QUEUE_EVENTS = new Set(["status", "execution_start", "execution_success", "execution_error", "execution_interrupted"]);
    return api.openQueueSocket(serverUrl, clientIdRef.current, (msg) => {
      const p = api.progressFromMessage(msg);
      if (p) {
        const runId = runningIdRef.current;
        if (runId && (p.promptId == null || p.promptId === runId)) setProgress(Math.min(99, (p.value / p.max) * 100));
      } else if (QUEUE_EVENTS.has(msg.type)) {
        kickQueueRef.current?.();
      }
    });
  }, [connected, serverUrl]);

  // jobs: [{ positive, negative, style, tabName }] — each is uploaded and added to
  // ComfyUI's queue in order; they then run one after another on the server.
  const runJobs = useCallback(async (jobs) => {
    if (submittingRef.current) return; // a click is already mid-upload (double-click guard)
    if (!connected) { setStatusMsg("Not connected to ComfyUI"); return; }
    if (jobs.length === 0) { setStatusMsg("Enter a prompt first"); return; }

    submittingRef.current = true;
    setSubmitting(true);
    let queued = 0;
    try {
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        recordPromptHistory(job);
        const prefix = jobs.length > 1 ? `[${i + 1}/${jobs.length}] ${job.tabName} — ` : "";
        await submitGeneration(job, prefix);
        queued++;
      }
      kickQueueRef.current?.();
      setStatusMsg(queued > 1 ? `Queued ${queued} prompts` : "Queued");
    } catch (err) {
      setStatusMsg(queued > 0 ? `Queued ${queued}, then failed: ${err.message}` : `Error: ${err.message}`);
      kickQueueRef.current?.();
    }
    submittingRef.current = false;
    setSubmitting(false);
  }, [connected, submitGeneration, recordPromptHistory]);

  const handleGenerate = useCallback(() => {
    runJobs(activePromptTab.positive.trim() ? [tabToJob(activePromptTab)] : []);
  }, [runJobs, activePromptTab]);

  const handleGenerateAll = useCallback(() => {
    runJobs(promptTabs.filter((t) => t.positive.trim()).map(tabToJob));
  }, [runJobs, promptTabs]);

  // ===========================================================================
  // Chat — one LoadedLLMAgent run per message. Runs independently of image
  // generation (ComfyUI just queues it), and Stop only cancels this prompt.
  // ===========================================================================
  const addChatNote = useCallback((role, text) => {
    setChatMessages((prev) => [...prev, { id: crypto.randomUUID(), role, text, timestamp: Date.now() }]);
  }, []);

  const loadChatSkill = useCallback((skill) => {
    setChatSkillName(skill?.name ?? null);
    addChatNote("system", skill ? `Loaded /${skill.name}` : "Skill unloaded");
  }, [addChatNote]);

  const clearChat = useCallback(() => {
    setChatMessages([]);
    setChatSkillName(null);
  }, []);

  const sendChatMessage = useCallback(async (text, attachCanvas, skill) => {
    const history = chatMessages;
    const userMsg = { id: crypto.randomUUID(), role: "user", text, timestamp: Date.now() };
    setChatMessages((prev) => [...prev, userMsg]);
    setChatSending(true);

    const abort = new AbortController();
    chatJobRef.current = { promptId: null, abort };
    const addReply = (role, replyText, extra) =>
      setChatMessages((prev) => [...prev, { id: crypto.randomUUID(), role, text: replyText, timestamp: Date.now(), ...extra }]);

    try {
      let imageName;
      if (attachCanvas && currentImage) {
        const blob = await (await fetch(currentImage)).blob();
        const uploaded = await api.uploadImage(serverUrl, blob, `halation_chat_${Date.now()}.png`);
        imageName = uploaded.fullName;
        const thumb = api.getImageUrl(serverUrl, uploaded.name, uploaded.subfolder, "input");
        setChatMessages((prev) => prev.map((m) => (m.id === userMsg.id ? { ...m, image: thumb } : m)));
      }

      let workflow;
      if (chatSettings.backend === "gguf") {
        if (!chatSettings.ggufModel) throw new Error("Pick a GGUF model in the chat settings");
        if (imageName && (!chatSettings.ggufMmproj || chatSettings.ggufMmproj === "none")) {
          throw new Error("Pick the matching mmproj file in the chat settings to send an image");
        }
        workflow = buildGgufChatWorkflow({
          prompt: buildChatPrompt(history, text),
          systemPrompt: skill
            ? `${chatSettings.systemPrompt}\n\n${skill.instructions}`.trim()
            : chatSettings.systemPrompt,
          model: chatSettings.ggufModel,
          mmproj: chatSettings.ggufMmproj,
          seed: Math.floor(Math.random() * 2 ** 32),
          maxLength: chatSettings.maxLength,
          temperature: chatSettings.temperature,
          reasoning: chatSettings.reasoning,
          extraArgs: chatSettings.ggufExtraArgs,
          imageName,
        });
      } else workflow = buildChatWorkflow({
        prompt: buildChatPrompt(history, text),
        systemPrompt: skill
          ? `${chatSettings.systemPrompt}\n\n${skill.instructions}`.trim()
          : chatSettings.systemPrompt,
        clipName: chatSettings.clipName,
        seed: Math.floor(Math.random() * 2 ** 32),
        maxSteps: chatSettings.maxSteps,
        maxLength: Math.min(chatSettings.maxLength, 8192), // slider range for this backend; GGUF allows more
        temperature: chatSettings.temperature,
        maxImageSize: chatSettings.maxImageSize,
        imageName,
      });

      if (abort.signal.aborted) throw new DOMException("Cancelled", "AbortError");
      const { prompt_id } = await api.queuePrompt(serverUrl, workflow, clientIdRef.current, { embedMetadata: false });
      chatJobRef.current.promptId = prompt_id;
      if (abort.signal.aborted) { api.cancelPrompt(serverUrl, prompt_id); throw new DOMException("Cancelled", "AbortError"); }

      const outputs = await api.pollForCompletion(serverUrl, prompt_id, { maxAttempts: 600, signal: abort.signal });
      const result = extractChatReply(outputs);
      if (!result || (!result.reply && !result.thinking)) throw new Error("The model returned an empty reply");
      // Truncated-while-thinking still gets a message so the reasoning stays inspectable
      addReply("assistant", result.reply, { thinking: result.thinking, truncated: result.truncated });
    } catch (err) {
      addReply("error", err.name === "AbortError" ? "Stopped" : `Couldn't get a reply: ${err.message}`);
    } finally {
      chatJobRef.current = null;
      setChatSending(false);
    }
  }, [chatMessages, chatSettings, currentImage, serverUrl]);

  // Composer input: "/skill" loads a skill, "/skill text" loads it and sends
  // the text, "/clear" clears the conversation; anything else is a message.
  const handleChatInput = useCallback((raw, attachCanvas) => {
    if (chatSending) return;
    const cmd = raw.match(/^\/([\w-]+)(?:\s+([\s\S]*))?$/);
    let skill = activeChatSkill;
    let text = raw;

    if (cmd) {
      const [, name, rest = ""] = cmd;
      if (name === "clear") { clearChat(); return; }
      const found = CHAT_SKILLS.find((s) => s.name === name);
      if (!found) { addChatNote("error", `Unknown skill /${name}`); return; }
      if (found.name !== activeChatSkill?.name) loadChatSkill(found);
      skill = found;
      text = rest.trim();
      if (!text) return;
    }

    if (!connected) { addChatNote("error", "Not connected to ComfyUI"); return; }
    sendChatMessage(text, attachCanvas, skill);
  }, [chatSending, connected, activeChatSkill, clearChat, addChatNote, loadChatSkill, sendChatMessage]);

  const handleChatStop = useCallback(() => {
    const job = chatJobRef.current;
    if (!job) return;
    job.abort.abort();
    if (job.promptId) api.cancelPrompt(serverUrl, job.promptId);
  }, [serverUrl]);

  const handleChatUsePrompt = useCallback((text) => {
    setPositive(text);
    setStatusMsg(`Chat reply copied into "${activePromptTab.name}"`);
  }, [setPositive, activePromptTab.name]);

  // ===========================================================================
  // Render
  // ===========================================================================
  return (
    <div
      style={{
        width: "100vw", height: "100vh",
        display: "flex", flexDirection: "column",
        background: COLORS.bg, color: COLORS.text,
        fontFamily: "'JetBrains Mono', 'SF Mono', 'Fira Code', monospace",
        fontSize: 12, overflow: "hidden", userSelect: "none",
      }}
    >
      <MenuBar connected={connected} onLoadImage={openLoadImageDialog} onClearAll={handleClearAll} />
      <input
        ref={fileInputRef} type="file" accept="image/*" style={{ display: "none" }}
        onChange={(e) => { handleLoadLocalImage(e.target.files?.[0]); e.target.value = ""; }}
      />

      <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>
        <ChatPanel
          messages={chatMessages} sending={chatSending} connected={connected}
          onSend={handleChatInput} onStop={handleChatStop}
          onClear={clearChat}
          skills={CHAT_SKILLS} activeSkill={activeChatSkill}
          onUnloadSkill={() => loadChatSkill(null)}
          onUsePrompt={handleChatUsePrompt}
          settings={chatSettings} setSettings={setChatSettings}
          onResetSettings={() => setChatSettings(CHAT_DEFAULTS)}
          availableClips={availableClips} availableGguf={availableGguf}
          canAttachImage={!!currentImage}
          collapsed={chatCollapsed} setCollapsed={setChatCollapsed}
        />
        <Toolbar activeTool={activeTool} setActiveTool={setActiveTool} />

        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <Canvas
            canvasSize={canvasSize} currentImage={currentImage} currentImageFilename={currentImageFilename}
            activeTool={activeTool}
            generating={generating} progress={progress} statusMsg={statusMsg}
            zoom={zoom} setZoom={setZoom} panOffset={panOffset} setPanOffset={setPanOffset}
            maskCanvasRef={maskCanvasRef} hasMask={hasMask} setHasMask={setHasMask}
            brushSize={brushSize} setBrushSize={setBrushSize}
            maskFeather={maskFeather} setMaskFeather={setMaskFeather}
            outpaint={outpaint} setOutpaint={setOutpaint}
            referenceMaxEdge={referenceMaxEdge} setReferenceMaxEdge={setReferenceMaxEdge}
            onClearMask={handleClearMask}
            onCancel={handleCancel}
            onDropImage={handleLoadLocalImage}
            batchResults={batchResults}
            onSelectBatchImage={(im) => { setCurrentImage(im.url); setCurrentImageFilename(im.filename); }}
          />
          <PromptBar
            positive={positive} setPositive={setPositive}
            negative={negative} setNegative={setNegative} cfg={cfg}
            onGenerate={handleGenerate} submitting={submitting} queueCount={queue.running.length + queue.pending.length}
            generateLabel={!willInpaint ? "Generate" : hasMask ? "Inpaint" : "Outpaint"}
            selectedStyle={selectedStyle}
            promptTabs={promptTabs} activePromptTabId={activePromptTab.id}
            onSelectTab={selectPromptTab} onAddTab={() => addPromptTab()} onCloseTab={closePromptTab}
            onRenameTab={(id, name) => updatePromptTab(id, { name })}
            onGenerateAll={handleGenerateAll}
            promptHistory={promptHistory}
            onLoadHistory={loadPromptIntoTab} onOpenHistoryInNewTab={openPromptInNewTab}
            onToggleHistoryStar={toggleHistoryStar} onDeleteHistory={deleteHistoryEntry}
            onClearHistory={clearPromptHistory}
          />
        </div>

        <ConfigPanel
          activeTab={activeTab} setActiveTab={setActiveTab}
          selectedStyle={selectedStyle} setSelectedStyle={setSelectedStyle}
          serverUrl={serverUrl} setServerUrl={setServerUrl}
          connected={connected} checking={checking} onCheckConnection={() => checkConnection()}
          family={family}
          unetName={unetName} setUnetName={setUnetName}
          clipName={clipName} setClipName={setClipName}
          vaeName={vaeName} setVaeName={setVaeName}
          loras={loras} setLoraName={setLoraName} setLoraStrength={setLoraStrength}
          availableLoras={availableLoras}
          availableUnets={availableUnets}
          availableClips={availableClips}
          availableVaes={availableVaes}
          genSize={genSize} setGenSize={setGenSize}
          batchSize={batchSize} setBatchSize={setBatchSize}
          steps={steps} setSteps={setSteps} cfg={cfg} setCfg={setCfg}
          seed={seed} setSeed={setSeed}
          secondPass={secondPass} setSecondPass={setSecondPass}
          secondPassDenoise={secondPassDenoise} setSecondPassDenoise={setSecondPassDenoise}
          queue={queue} tracked={tracked} queueProgress={progress}
          onQueueCancel={handleQueueCancel} onQueueClear={handleClearPending}
          generatedImages={generatedImages} currentImage={currentImage}
          setCurrentImage={(url, filename) => { setCurrentImage(url); setCurrentImageFilename(filename ?? null); }}
          onUsePrompt={loadPromptIntoTab}
          img2img={{
            enabled: img2imgEnabled, setEnabled: setImg2imgEnabled,
            denoise: img2imgDenoise, setDenoise: setImg2imgDenoise,
            source: img2imgSource, crop: img2imgCrop,
            canUseCanvas: !!currentImage,
            onLoadFile: handleImg2imgLoadFile,
            onUseCanvas: handleImg2imgUseCanvas,
            onClear: handleImg2imgClear,
            onEditCrop: () => setCropEditorOpen(true),
          }}
        />
      </div>

      <StatusBar statusMsg={statusMsg} canvasSize={canvasSize} activeTool={activeTool} zoom={zoom} queueRunning={queue.running.length} queuePending={queue.pending.length} />

      {cropEditorOpen && img2imgSource && (
        <CropEditor
          source={img2imgSource} crop={img2imgCrop}
          targetW={genSize.w} targetH={genSize.h}
          onChange={setImg2imgCrop}
          onClose={() => setCropEditorOpen(false)}
        />
      )}
    </div>
  );
}
