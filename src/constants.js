export const COMFYUI_DEFAULT = "http://127.0.0.1:8188";

// Krea2's own native training resolution tops out around 1024px (~1MP); ComfyUI's
// official Krea-2 workflow documents support up to ~2MP ("2K"). Real-world testing
// found ~2-3MP gives noticeably better results without needing an upscale pass,
// so that's the top tier here rather than pushing further (the reference workflow's
// 4MP/9MP presets were untested extrapolations beyond the documented range).
export const KREA2_CANVAS_SIZES = [
  { label: "1024 × 1024 (~1MP)",             w: 1024, h: 1024 },
  { label: "832 × 1216 — Portrait (~1MP)",   w: 832,  h: 1216 },
  { label: "1216 × 832 — Landscape (~1MP)",  w: 1216, h: 832  },
  { label: "768 × 1344 — Portrait (~1MP)",   w: 768,  h: 1344 },
  { label: "1344 × 768 — Landscape (~1MP)",  w: 1344, h: 768  },
  { label: "1152 × 1728 — Portrait (~2MP)",  w: 1152, h: 1728 },
  { label: "1728 × 1152 — Landscape (~2MP)", w: 1728, h: 1152 },
  { label: "1088 × 1856 — Portrait (~2MP)",  w: 1088, h: 1856 },
  { label: "1856 × 1088 — Landscape (~2MP)", w: 1856, h: 1088 },
  { label: "1440 × 2080 — Portrait (~3MP)",  w: 1440, h: 2080 },
  { label: "2080 × 1440 — Landscape (~3MP)", w: 2080, h: 1440 },
  { label: "1312 × 2304 — Portrait (~3MP)",  w: 1312, h: 2304 },
  { label: "2304 × 1312 — Landscape (~3MP)", w: 2304, h: 1312 },
];

export const KREA2_DEFAULT_CANVAS_INDEX = 1; // 832×1216 Portrait (~1MP)

// Text encoder shared by every workflow (txt2img, img2img, inpaint, chat).
export const TEXT_ENCODER = "qwen3-vl-4b-heretic_int8.safetensors";

// Required by the AnyPaint inpaint graph. It is always applied there, on top of
// the user's LoRA slots, and is hidden from the LoRA pickers.
export const INPAINT_LORA = { name: "krea2_anypaint_rank32.safetensors", strength: 1.0 };

// LLM chat pane — sampling values from workflow-refs/llm-chat.json. The system
// prompt is deliberately generic; task-specific instructions come from chat
// skills (src/data/chatSkills.json) loaded with /skill-name.
export const CHAT_DEFAULTS = {
  clipName: TEXT_ENCODER,
  systemPrompt: "You are a helpful assistant.",
  maxSteps: 6,
  maxLength: 8192,
  temperature: 0.7,
  maxImageSize: 1024,
  // Chat backend: "clip" = LoadedLLMAgent on a CLIP-loaded model (above);
  // "gguf" = the LLM Text Processor node running a .gguf through llama.cpp.
  backend: "clip",
  ggufModel: "",
  ggufMmproj: "none", // set to a matching mmproj-*.gguf to send images
  reasoning: "off",   // GGUF only: "off" | "auto" | "on"
  ggufExtraArgs: "",  // GGUF only: raw extra llama-cli flags, e.g. "-ot per_layer_token_embd=CPU"
};

// AnyPaint outpainting: pixels to add on each side of the canvas image.
export const NO_OUTPAINT = { left: 0, top: 0, right: 0, bottom: 0 };

// Loaded into the LoRA 1 slot at startup (4-step distillation LoRA, pairs with steps: 4)
export const DEFAULT_LORA_1 = "4-steps-dmd-lora.safetensors";

// Width of the mask fade (1 -> 0) added around the painted area when Feather is on
export const MASK_FEATHER_PX = 128;

export const KREA2_DEFAULTS = {
  steps: 4,
  cfg: 1.0,
  batchSize: 4, // txt2img/img2img only
  unetName: "kromafine_v1_turbo-int8convrot.safetensors",
  clipName: TEXT_ENCODER,
  vaeName: "wan_2.1_vae.safetensors",
  img2imgDenoise: 0.75,
  secondPass: false, // txt2img only: refine the first pass with a second KSampler
  secondPassDenoise: 0.1,
  brushSize: 80,
  maskFeather: true, // fade the exported inpaint mask outward by MASK_FEATHER_PX
  referenceMaxEdge: 384, // AnyPaint's reference_max_edge
};
