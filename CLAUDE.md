# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Rules

You are to only stay within c:\projects\chroma-ui to do work.  Exploring and reading files outside of this folder are prohibited.  Inspecting docker containers or other virtual machines is prohibited.


## Commands

```bash
# Local development
npm install
npm run dev        # Vite dev server at http://localhost:3000

# Build
npm run build      # Output to dist/
npm run preview    # Serve the dist/ build at http://localhost:3000

# Docker
docker build -t chroma-ui .
docker run --rm -p 3000:3000 chroma-ui
```

There is no test suite and no linter configured.

## Architecture

Chroma UI is a Photoshop-style single-page app for generating images with Krea2 diffusion models, plus an LLM chat pane. (The name is historical — Chroma model support was removed.) All API calls are made from the **browser** directly to a ComfyUI backend (default `http://127.0.0.1:8188`).

### State and data flow

All application state lives in `src/ChromaUI.jsx` and is passed down to child components via props. There is no global state library. The component tree is flat:

```
ChromaUI (all state)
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

`ChromaUI.handleGenerate` dispatches based on UI state, using the builders in `src/workflows/krea2.js`:
- **txt2img** — default, uses `buildTxt2Img`
- **img2img** — when img2img is enabled with a source image; same `buildTxt2Img` graph with `initImageName`
- **inpaint / outpaint** — when the inpaint tool is active, there is a `currentImage`, and either a mask is painted or any outpaint padding is non-zero; uses `buildInpaint` (the AnyPaint graph from `workflow-refs/krea2-anypaint.json`: the whole canvas image is sent at its own size, always at denoise 1; needs the `alexw5702-afk/krea2-anypaint` custom nodes). `INPAINT_LORA` is always applied after the user's LoRA slots and is hidden from the LoRA pickers

There is no upscale mode — Krea2 generates at native high resolutions.

### API layer

`src/api/comfyApi.js` contains all ComfyUI communication:
- `queuePrompt` / `getHistory` / `pollForCompletion` — job lifecycle
- `uploadImage` — uploads canvas/mask PNGs to ComfyUI `/upload/image`
- Workflow graphs live in `src/workflows/` (`krea2.js` for images, `chat.js` for the LLM chat)

**ComfyUI node IDs are hardcoded** in the workflow builders and in `ChromaUI.jsx`. Key output nodes:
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

`src/data/styles.json` contains a list of style objects with `{ name, prompt, preview? }`. `StylesPanel` renders these and `ChromaUI` appends the selected style's prompt to the positive prompt at generation time.

### Chat skills

`src/data/chatSkills.json` holds `{ name, description, instructions }` entries. Typing `/name` in the chat loads a skill, whose instructions are appended to the chat system prompt until it is unloaded or the conversation is cleared.
