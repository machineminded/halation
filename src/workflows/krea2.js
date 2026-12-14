// Krea2 model family — workflow graphs, defaults, and metadata.
//
// txt2img is adapted from workflow-refs/krea2-text-to-image.json,
// and inpaint from workflow-refs/krea2-anypaint.json (needs the
// alexw5702-afk/krea2-anypaint custom nodes), with these deliberate
// simplifications vs. those exports:
//  - Plain CLIPTextEncode for the negative prompt (no ApplyKrea2NegPiP custom node,
//    so this app doesn't require an extra ComfyUI custom-node install).
//  - No UltimateSDUpscale pass — Krea2 generates cleanly at native high resolutions
//    (see canvasSizes below), so the app has no upscale mode.
//  - No resize pass before inpainting — the canvas image is used at its own size.
import { buildLoraChain } from "./loraChain";
import { KREA2_CANVAS_SIZES, KREA2_DEFAULT_CANVAS_INDEX, KREA2_DEFAULTS, INPAINT_LORA, NO_OUTPAINT } from "../constants";

function julianDayNumber() {
  return Math.floor(Date.now() / 86400000) + 2440588;
}

/**
 * Build txt2img workflow. Krea2's graph has no flow-shift node — the (possibly
 * LoRA-chained) UNET model feeds directly into KSampler.
 *
 * Pass `initImageName` to turn it into img2img:
 * the EmptySD3LatentImage is swapped for
 * LoadImage → VAEEncode, and KSampler runs at `denoise` instead of 1. The
 * uploaded image must already be width × height — cropping/scaling happens
 * client-side (see utils/crop.js).
 *
 * `secondPass` (txt2img only, adapted from krea2-t2i-2pass.json) feeds the first
 * KSampler's latent into a second one with the same settings at
 * `secondPassDenoise`, and decodes that instead.
 */
function buildTxt2ImgWorkflow({
  positive, negative, width, height, seed, steps, cfg,
  unetName, clipName, vaeName,
  loras,
  initImageName, denoise, batchSize = 1,
  secondPass = false, secondPassDenoise,
}) {
  const { topModelRef, nodes: loraNodes } = buildLoraChain(loras, "731");
  const isImg2Img = !!initImageName;
  const useSecondPass = secondPass && !isImg2Img;

  const latentNodes = isImg2Img
    ? {
        "741": {
          class_type: "LoadImage",
          inputs: { image: initImageName },
          _meta: { title: "Load Image (img2img source)" },
        },
        "737": {
          class_type: "VAEEncode",
          inputs: { pixels: ["741", 0], vae: ["710", 0] },
          _meta: { title: "VAE Encode" },
        },
        "742": {
          class_type: "RepeatLatentBatch",
          inputs: { samples: ["737", 0], amount: batchSize },
          _meta: { title: "Repeat Latent Batch" },
        },
      }
    : {
        "737": {
          class_type: "EmptySD3LatentImage",
          inputs: { width, height, batch_size: batchSize },
          _meta: { title: "EmptySD3LatentImage" },
        },
      };

  const secondPassNodes = useSecondPass
    ? {
        "757": {
          class_type: "KSampler",
          inputs: {
            // Offset so the second pass doesn't reuse the first pass's noise,
            // while a fixed seed still reproduces the same image.
            seed: seed + 1, steps: steps || 8, cfg: cfg || 1,
            sampler_name: "er_sde", scheduler: "simple",
            denoise: secondPassDenoise ?? KREA2_DEFAULTS.secondPassDenoise,
            model: topModelRef,
            positive: ["748", 0], negative: ["749", 0], latent_image: ["747", 0],
          },
          _meta: { title: "KSampler (second pass)" },
        },
      }
    : {};

  return {
    "710": {
      class_type: "VAELoader",
      inputs: { vae_name: vaeName || KREA2_DEFAULTS.vaeName },
      _meta: { title: "Load VAE" },
    },
    "731": {
      class_type: "UNETLoader",
      inputs: { unet_name: unetName || KREA2_DEFAULTS.unetName, weight_dtype: "default" },
      _meta: { title: "Load Diffusion Model" },
    },
    "733": {
      class_type: "CLIPLoader",
      inputs: { clip_name: clipName || KREA2_DEFAULTS.clipName, type: "krea2", device: "default" },
      _meta: { title: "Load CLIP" },
    },
    ...latentNodes,
    "748": {
      class_type: "CLIPTextEncode",
      inputs: { text: positive || "", clip: ["733", 0] },
      _meta: { title: "CLIP Text Encode (Positive Prompt)" },
    },
    "749": {
      class_type: "CLIPTextEncode",
      inputs: { text: negative || "", clip: ["733", 0] },
      _meta: { title: "CLIP Text Encode (Negative Prompt)" },
    },
    "747": {
      class_type: "KSampler",
      inputs: {
        seed, steps: steps || 8, cfg: cfg || 1,
        sampler_name: "er_sde", scheduler: "simple",
        denoise: isImg2Img ? (denoise ?? 0.75) : 1,
        model: topModelRef,
        positive: ["748", 0], negative: ["749", 0], latent_image: [isImg2Img ? "742" : "737", 0],
      },
      _meta: { title: "KSampler" },
    },
    "298": {
      class_type: "VAEDecode",
      inputs: { samples: [useSecondPass ? "757" : "747", 0], vae: ["710", 0] },
      _meta: { title: "VAE Decode" },
    },
    "740": {
      class_type: "SaveImage",
      inputs: { filename_prefix: `${julianDayNumber()}`, images: ["298", 0] },
      _meta: { title: "Save Image" },
    },
    ...secondPassNodes,
    ...loraNodes,
  };
}

/**
 * Build the AnyPaint inpaint workflow:
 *   Krea2AnyPaintPrepare → Krea2AnyPaintEncode → sample → decode.
 *
 * Model chain: UNET → user LoRAs → AnyPaint LoRA → Krea2AnyPaintModelPatch.
 *
 * `maskName` is white where the image should be repainted. `outpaint`
 * ({ left, top, right, bottom } in pixels) extends the image beyond its edges.
 * Node 7 = "Save Image (Result)".
 */
function buildInpaintWorkflow({
  imageName, maskName, positive, negative, seed, steps, cfg,
  unetName, clipName, vaeName,
  loras,
  outpaint, referenceMaxEdge,
}) {
  const { topModelRef, nodes: loraNodes } = buildLoraChain(loras, "731");
  const { left, top, right, bottom } = { ...NO_OUTPAINT, ...outpaint };

  return {
    "731": {
      class_type: "UNETLoader",
      inputs: { unet_name: unetName || KREA2_DEFAULTS.unetName, weight_dtype: "default" },
      _meta: { title: "Load Diffusion Model" },
    },
    "710": {
      class_type: "VAELoader",
      inputs: { vae_name: vaeName || KREA2_DEFAULTS.vaeName },
      _meta: { title: "Load VAE" },
    },
    "733": {
      class_type: "CLIPLoader",
      inputs: { clip_name: clipName || KREA2_DEFAULTS.clipName, type: "krea2", device: "default" },
      _meta: { title: "Load CLIP" },
    },
    ...loraNodes,
    "20": {
      class_type: "LoraLoaderModelOnly",
      inputs: { lora_name: INPAINT_LORA.name, strength_model: INPAINT_LORA.strength, model: topModelRef },
      _meta: { title: "Load AnyPaint LoRA" },
    },
    "21": {
      class_type: "Krea2AnyPaintModelPatch",
      inputs: { kv_cache: true, model: ["20", 0] },
      _meta: { title: "AnyPaint Model Patch" },
    },
    "3": {
      class_type: "LoadImage",
      inputs: { image: imageName },
      _meta: { title: "Load Image" },
    },
    "50": {
      class_type: "LoadImageMask",
      inputs: { image: maskName, channel: "red" },
      _meta: { title: "Load Mask" },
    },
    "23": {
      class_type: "Krea2AnyPaintPrepare",
      inputs: {
        source: ["3", 0], generated_mask: ["50", 0],
        left, top, right, bottom,
        reference_max_edge: referenceMaxEdge ?? KREA2_DEFAULTS.referenceMaxEdge,
        boundary_redraw_px: 32, reference_erase_px: 16,
      },
      _meta: { title: "AnyPaint Prepare" },
    },
    "8": {
      class_type: "Krea2AnyPaintEncode",
      inputs: {
        prompt: positive || "", vlm_reference: true,
        clip: ["733", 0], vae: ["710", 0],
        semantic_reference: ["23", 0], known_image: ["23", 1], keep_mask: ["23", 3],
      },
      _meta: { title: "AnyPaint Encode (Positive Prompt)" },
    },
    "12": {
      class_type: "CLIPTextEncode",
      inputs: { text: negative || "", clip: ["733", 0] },
      _meta: { title: "CLIP Text Encode (Negative Prompt)" },
    },
    "14": {
      class_type: "KSampler",
      inputs: {
        seed, steps: steps || 8, cfg: cfg || 1,
        sampler_name: "euler", scheduler: "beta",
        denoise: 1,
        model: ["21", 0],
        positive: ["8", 0], negative: ["12", 0], latent_image: ["8", 1],
      },
      _meta: { title: "KSampler" },
    },
    "15": {
      class_type: "VAEDecode",
      inputs: { samples: ["14", 0], vae: ["710", 0] },
      _meta: { title: "VAE Decode" },
    },
    "7": {
      class_type: "SaveImage",
      inputs: { filename_prefix: `${julianDayNumber()}_inpaint`, images: ["15", 0] },
      _meta: { title: "Save Image (Result)" },
    },
  };
}

const krea2 = {
  id: "krea2",
  label: "Krea2",
  loraSlots: 6,
  canvasSizes: KREA2_CANVAS_SIZES,
  defaultCanvasIndex: KREA2_DEFAULT_CANVAS_INDEX,
  defaults: KREA2_DEFAULTS,
  outputNodes: {
    txt2img: { node: "740" }, // img2img reuses the txt2img graph and output node
    inpaint: { node: "7" },
  },
  hiddenLoras: [INPAINT_LORA.name], // applied automatically, so not user-selectable
  buildTxt2Img: buildTxt2ImgWorkflow,
  buildInpaint: buildInpaintWorkflow,
};

export default krea2;
