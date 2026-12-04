# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Rules

You are to only stay within the current working directory to do work.  Exploring and reading files outside of this folder are prohibited.  Inspecting docker containers or other virtual machines is prohibited.


## Commands

```bash
# Local development
npm install
npm run dev        # Vite dev server at http://localhost:3000

# Build
npm run build      # Output to dist/
npm run preview    # Serve the dist/ build at http://localhost:3000

# Docker
docker build -t halation .
docker run --rm -p 3000:3000 halation
```

There is no test suite and no linter configured.

## Architecture

Halation is a Photoshop-style single-page app for generating images with Krea2 diffusion models, plus an LLM chat pane. All API calls are made from the **browser** directly to a ComfyUI backend (default `http://127.0.0.1:8188`).

### State and data flow

All application state lives in `src/Halation.jsx` and is passed down to child components via props. There is no global state library. The component tree is flat:

```
Halation (all state)
├── MenuBar
├── ChatPanel        (left — iMessage-style LLM chat with /skill commands)
├── Toolbar          (tool selection + generate button)
├── Canvas           (image display + inpaint brush canvas overlay)
├── PromptBar        (positive/negative prompt inputs)
├── ConfigPanel      (tabs: Config / Styles / History)
│   └── StylesPanel
└── StatusBar
```

### Generation modes

`Halation.handleGenerate` dispatches based on UI state, using the builders in `src/workflows/krea2.js`:
- **txt2img** — default, uses `buildTxt2Img`
- **img2img** — when img2img is enabled with a source image; same `buildTxt2Img` graph with `initImageName`
- **inpaint / outpaint** — only when the inpaint tool is active, there is a `currentImage`, and a mask is painted (outpaint padding is applied alongside a mask but never triggers inpaint on its own); uses `buildInpaint` (the AnyPaint graph from `workflow-refs/krea2-anypaint.json`: the whole canvas image is sent at its own size, always at denoise 1; needs the `alexw5702-afk/krea2-anypaint` custom nodes). `INPAINT_LORA` is always applied after the user's LoRA slots and is hidden from the LoRA pickers

Generate never blocks: `submitGeneration` uploads inputs and POSTs the prompt to ComfyUI's queue, then records it in `tracked` (promptId -> metadata). A poller in `Halation.jsx` reads `/queue` (kicked by the `/ws` socket on execution events), mirrors it into `queue` for the Queue tab, and files each tracked job into History when it leaves the queue. Only the last tracked job to finish replaces the canvas. Inputs get unique filenames while anything of ours is still queued. ComfyUI can't reorder the queue, so management is per-item remove/stop and "Clear waiting".

There is no upscale mode — Krea2 generates at native high resolutions.

### API layer

`src/api/comfyApi.js` contains all ComfyUI communication:
- `queuePrompt` / `getHistory` / `pollForCompletion` — job lifecycle
- `uploadImage` — uploads canvas/mask PNGs to ComfyUI `/upload/image`
- Workflow graphs live in `src/workflows/` (`krea2.js` for images, `chat.js` for the LLM chat)

**ComfyUI node IDs are hardcoded** in the workflow builders and in `Halation.jsx`. Key output nodes:
- Node `"7"` — inpaint result
- Node `"740"` — txt2img / img2img output
- Node `"4"` — chat reply text (`PreviewAny`, in `chat.js`)

### Styling

All styles are inline React objects — there are no CSS files. Shared style constants are in `src/styles.js`:
- `COLORS` — the full color palette (dark theme, accent `#33ff66`)
- `inputStyle`, `selectStyle`, `sliderStyle`, `labelStyle`, etc. — reused across components

### Constants and defaults

`src/constants.js` holds canvas size presets, the default ComfyUI URL, `KREA2_DEFAULTS` for generation parameters, `TEXT_ENCODER` (shared by every workflow), `INPAINT_LORA`, and `CHAT_DEFAULTS` for the chat pane (steps, cfg, model filenames, brush size, etc.).

### Style presets

`src/data/styles.json` contains a list of style objects with `{ name, prompt, preview? }`. `StylesPanel` renders these and `Halation` appends the selected style's prompt to the positive prompt at generation time.

### Chat skills

`src/data/chatSkills.json` holds `{ name, description, instructions }` entries. Typing `/name` in the chat loads a skill, whose instructions are appended to the chat system prompt until it is unloaded or the conversation is cleared.
