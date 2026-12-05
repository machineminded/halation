// LLM chat workflow — adapted from workflow-refs/llm-chat.json:
//   CLIPLoader ("1") → LoadedLLMAgent ("3") → PreviewAny ("4")
// The optional vision path (LoadImage "5" → agent.image) follows the image
// branch of workflow-refs/krea2-text-to-image.json, which is also the API-format
// export that pins down LoadedLLMAgent's input names.
//
// The agent's LLM_HISTORY output is an in-process object that can't round-trip
// through the HTTP API, so multi-turn context is folded into the prompt text
// instead (see buildChatPrompt).

export const CHAT_OUTPUT_NODE = "4";
const CHAT_REASONING_NODE = "6"; // GGUF backend only: the REASONING output

// Keep the folded transcript bounded so long chats don't blow past max_length.
const MAX_HISTORY_MESSAGES = 20;

export function buildChatWorkflow({
  prompt, systemPrompt, clipName, seed,
  maxSteps, maxLength, temperature, maxImageSize,
  imageName,
}) {
  const workflow = {
    "1": {
      class_type: "CLIPLoader",
      inputs: { clip_name: clipName, type: "krea2", device: "default" },
      _meta: { title: "Load CLIP (LLM)" },
    },
    "3": {
      class_type: "LoadedLLMAgent",
      inputs: {
        prompt,
        system_prompt: systemPrompt || "",
        max_steps: maxSteps,
        max_length: maxLength,
        temperature,
        seed,
        max_image_size: maxImageSize,
        preview: "",
        clip: ["1", 0],
      },
      _meta: { title: "LLM Agent" },
    },
    [CHAT_OUTPUT_NODE]: {
      class_type: "PreviewAny",
      inputs: { source: ["3", 0] },
      _meta: { title: "Preview Any (reply)" },
    },
  };

  if (imageName) {
    workflow["5"] = {
      class_type: "LoadImage",
      inputs: { image: imageName },
      _meta: { title: "Load Image (chat attachment)" },
    };
    workflow["3"].inputs.image = ["5", 0];
  }

  return workflow;
}

/**
 * GGUF chat via the "LLM Text Processor" custom node (KingManiya/ComfyUI-LLM-text-processor),
 * which runs llama.cpp's llama-cli on a .gguf file:
 *   LLMTextProcessor ("3") → RESPONSE → PreviewAny ("4"), REASONING → PreviewAny ("6")
 * The node is single-turn and its system prompt is a dropdown of .txt files, so the
 * system prompt is folded into the prompt text (history is already folded by
 * buildChatPrompt). Images need an mmproj file; the node errors without one.
 */
export function buildGgufChatWorkflow({
  prompt, systemPrompt, model, mmproj, seed,
  maxLength, temperature, reasoning, extraArgs, imageName,
}) {
  const fullPrompt = systemPrompt ? `System instructions:\n${systemPrompt}\n\n${prompt}` : prompt;
  const maxTokens = Math.min(Math.max(maxLength, 1), 32768);
  const ctxSize = Math.min(Math.ceil((maxTokens + 8192) / 512) * 512, 1048576); // room for the prompt + reply
  const workflow = {
    "3": {
      class_type: "LLMTextProcessor",
      inputs: {
        model, mmproj: mmproj || "none", system_prompt: "none", prompt: fullPrompt,
        max_tokens: maxTokens, temperature, top_p: 0.8, top_k: 20, repeat_penalty: 1.0,
        ctx_size: ctxSize, memory_mode: "auto", n_gpu_layers: 99, n_cpu_moe_layers: 1,
        seed, timeout_seconds: 600, reasoning: reasoning || "off",
      },
      _meta: { title: "LLM Text Processor" },
    },
    [CHAT_OUTPUT_NODE]: {
      class_type: "PreviewAny",
      inputs: { source: ["3", 0] },
      _meta: { title: "Preview Any (reply)" },
    },
    [CHAT_REASONING_NODE]: {
      class_type: "PreviewAny",
      inputs: { source: ["3", 1] },
      _meta: { title: "Preview Any (reasoning)" },
    },
  };
  if (extraArgs?.trim()) workflow["3"].inputs.extra_args = extraArgs.trim(); // passed straight to llama-cli
  if (imageName) {
    workflow["5"] = {
      class_type: "LoadImage",
      inputs: { image: imageName },
      _meta: { title: "Load Image (chat attachment)" },
    };
    workflow["3"].inputs.image = ["5", 0];
  }
  return workflow;
}

/**
 * Turn the chat transcript + new message into a single prompt string.
 * `history` is the list of prior { role, text } messages (errors excluded).
 */
export function buildChatPrompt(history, message) {
  const turns = history
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.text)
    .slice(-MAX_HISTORY_MESSAGES);
  if (turns.length === 0) return message;

  const transcript = turns
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text}`)
    .join("\n\n");
  return `Conversation so far:\n\n${transcript}\n\nUser's new message:\n${message}`;
}

/**
 * Pull the reply out of PreviewAny's history output, separating any reasoning.
 * Returns { reply, thinking, truncated } or null if there was no output.
 *   - thinking:  the model's <think> text (null if none)
 *   - truncated: the model hit max_length mid-thought (opened <think>, never closed it)
 */
export function extractChatReply(outputs) {
  const raw = outputs?.[CHAT_OUTPUT_NODE]?.text;
  let text = Array.isArray(raw) ? raw.join("") : typeof raw === "string" ? raw : null;
  if (text == null) return null;

  const thoughts = [];
  let truncated = false;

  // The opening tag sometimes lives in the chat template, not the output, so a
  // bare leading "...</think>" is reasoning too.
  if (!/<think>/i.test(text.split(/<\/think>/i)[0])) {
    const m = text.match(/^([\s\S]*?)<\/think>/i);
    if (m) { thoughts.push(m[1]); text = text.slice(m[0].length); }
  }

  text = text.replace(/<think>([\s\S]*?)<\/think>/gi, (_, t) => { thoughts.push(t); return ""; });

  // An unclosed <think> means generation stopped while still reasoning.
  const open = text.search(/<think>/i);
  if (open !== -1) {
    thoughts.push(text.slice(open + "<think>".length));
    text = text.slice(0, open);
    truncated = true;
  }

  // GGUF backend: reasoning arrives already separated, on its own output
  const rawReasoning = outputs?.[CHAT_REASONING_NODE]?.text;
  const separate = Array.isArray(rawReasoning) ? rawReasoning.join("") : typeof rawReasoning === "string" ? rawReasoning : "";
  if (separate.trim()) thoughts.push(separate);

  const thinking = thoughts.map((t) => t.trim()).filter(Boolean).join("\n\n");
  return { reply: text.trim(), thinking: thinking || null, truncated };
}
