    const axios = require("axios");
    require("dotenv").config();

    /* =====================================================
      PROVIDER CONFIGURATIONS
    ===================================================== */

    // Temporary escape hatch for an expired server certificate. Applies to Fortifai ONLY (never Gemini,
    // Groq or Claude) and only when FORTIFAI_INSECURE_TLS=1. Remove the flag once the cert is renewed.
    const https = require("https");
    let insecureAgent;
    function fortifaiHttpsAgent() {
      if (process.env.FORTIFAI_INSECURE_TLS !== "1") return undefined;
      if (!insecureAgent) {
        insecureAgent = new https.Agent({ rejectUnauthorized: false });
        console.warn(
          "\n⚠️  [FORTIFAI] TLS certificate verification is DISABLED (FORTIFAI_INSECURE_TLS=1). " +
          "Renew the server certificate and remove this flag.\n"
        );
      }
      return insecureAgent;
    }

    // The provider/model picked at runtime from the app (PUT /api/llm). Held in memory only: a restart goes back to
    // LLM_PROVIDER and the *_MODEL variables in .env. null = nothing picked, use .env.
    let selection = null;
    function selectedModel(provider) {
      return selection && selection.provider === provider ? selection.model : undefined;
    }

    // ================= FORTIFAI (Fortifai GPU / vLLM) =================
    const FORTIFAI_CONFIG = {
      get httpsAgent() {
        return fortifaiHttpsAgent();
      },
      name: "fortifai",
      get baseURL() {
        return process.env.FORTIFAI_BASE_URL || "https://qwen.fortifai.io/v1/chat/completions";
      },
      get model() {
        return selectedModel("fortifai") || process.env.FORTIFAI_MODEL || "Qwen/Qwen3.6-35B-A3B-FP8";
      },
      get headers() {
        return {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${process.env.FORTIFAI_BEARER_TOKEN}`
        };
      },
      provider: "vllm",
      get timeout() {
        return Number(process.env.FORTIFAI_TIMEOUT_MS) || Number(process.env.LLM_PROXY_TIMEOUT_MS) || 30000;
      },
      extraBody: {
        chat_template_kwargs: { enable_thinking: false },
        response_format: { type: "json_object" }
      }
    };

    // ================= CLAUDE (Anthropic API) =================
    const CLAUDE_CONFIG = {
      name: "claude",
      get baseURL() {
        return process.env.CLAUDE_BASE_URL || process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com/v1/messages";
      },
      get model() {
        return selectedModel("claude") || process.env.CLAUDE_MODEL || process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
      },
      get headers() {
        return {
          "Content-Type": "application/json",
          "x-api-key": process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY || "",
          "anthropic-version": process.env.ANTHROPIC_VERSION || "2023-06-01"
        };
      },
      provider: "anthropic",
      get timeout() {
        return (
          Number(process.env.CLAUDE_TIMEOUT_MS) ||
          Number(process.env.ANTHROPIC_TIMEOUT_MS) ||
          Number(process.env.LLM_PROXY_TIMEOUT_MS) ||
          30000
        );
      }
    };

    // ================= FALLBACK (Groq Cloud API) =================
    const GROQ_CONFIG = {
      name: "groq",
      get baseURL() {
        return process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1/chat/completions";
      },
      get model() {
        return selectedModel("groq") || process.env.GROQ_MODEL || "qwen/qwen3.8-27b";
      },
      get headers() {
        return {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${process.env.GROQ_API_KEY}`
        };
      },
      provider: "groq",
      get timeout() {
        return Number(process.env.GROQ_TIMEOUT_MS) || Number(process.env.LLM_PROXY_TIMEOUT_MS) || 30000;
      },
      extraBody: {
        response_format: { type: "json_object" }
      }
    };

    // ================= GEMINI (Google AI Studio, OpenAI-compatible endpoint) =================
    const GEMINI_CONFIG = {
      name: "gemini",
      get baseURL() {
        return process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
      },
      get model() {
        return selectedModel("gemini") || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
      },
      get headers() {
        return {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${process.env.GEMINI_API_KEY}`
        };
      },
      provider: "gemini",
      get timeout() {
        return Number(process.env.GEMINI_TIMEOUT_MS) || Number(process.env.LLM_PROXY_TIMEOUT_MS) || 60000;
      },
      // Gemini "thinking" tokens count against max_tokens, so keep reasoning low for extraction.
      // Set GEMINI_REASONING_EFFORT=none|low|medium|high (not every model accepts "none").
      get extraBody() {
        return {
          response_format: { type: "json_object" },
          reasoning_effort: process.env.GEMINI_REASONING_EFFORT || "low"
        };
      }
    };

    /* =====================================================
      ACTIVE PROVIDER RESOLUTION
    ===================================================== */

    /**
     * Returns the active provider key based on the LLM_PROVIDER env variable:
     * - "claude" or "anthropic" -> claude
     * - "groq" -> groq
     * - "gemini" or "google" -> gemini
     * - "fortif", "fortifai", "vllm", or unset -> fortifai
     */
    function normalizeProviderName(value) {
      const v = String(value || "").toLowerCase().trim();
      if (v === "claude" || v === "anthropic") return "claude";
      if (v === "groq") return "groq";
      if (v === "gemini" || v === "google") return "gemini";
      return "fortifai";
    }

    function getActiveProviderName() {
      if (selection) return selection.provider;
      const envVal = (process.env.LLM_PROVIDER || "fortifai").toLowerCase().trim();
      if (envVal === "claude" || envVal === "anthropic") {
        return "claude";
      }
      if (envVal === "groq") {
        return "groq";
      }
      if (envVal === "gemini" || envVal === "google") {
        return "gemini";
      }
      return "fortifai";
    }

    function getPrimaryConfig() {
      const provider = getActiveProviderName();
      if (provider === "claude") return CLAUDE_CONFIG;
      if (provider === "groq") return GROQ_CONFIG;
      if (provider === "gemini") return GEMINI_CONFIG;
      return FORTIFAI_CONFIG;
    }

    const FALLBACK_CONFIG = GROQ_CONFIG;

    /* =====================================================
      MODEL CATALOG (what the app's model picker offers)
    ===================================================== */

    // Models offered per provider, with a one-line note. The model currently configured in .env is always added to
    // its provider's list, and <PROVIDER>_MODELS (comma separated) adds more without a code change.
    // Groq is the automatic fallback only, so it is not offered here.
    const MODEL_CATALOG = {
      gemini: {
        label: "Gemini",
        config: GEMINI_CONFIG,
        configured: () => Boolean(process.env.GEMINI_API_KEY),
        keyHint: "GEMINI_API_KEY",
        models: [
          { id: "gemini-3.5-flash-lite", note: "Fast and cheap; reads photos well (recommended)" },
          { id: "gemini-3.5-flash", note: "More capable, noticeably slower" }
        ]
      },
      fortifai: {
        label: "Fortifai",
        config: FORTIFAI_CONFIG,
        configured: () => Boolean(process.env.FORTIFAI_BEARER_TOKEN),
        keyHint: "FORTIFAI_BEARER_TOKEN",
        models: [{ id: "Qwen/Qwen3.6-35B-A3B-FP8", note: "Qwen on Fortifai's GPU server (vLLM); slow with many photos" }]
      },
      claude: {
        label: "Claude",
        config: CLAUDE_CONFIG,
        configured: () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY),
        keyHint: "ANTHROPIC_API_KEY",
        models: [
          { id: "claude-sonnet-5-5", note: "Balanced quality and speed" },
          { id: "claude-haiku-5-5", note: "Fastest and cheapest" },
          { id: "claude-opus-5-5", note: "Most capable, slower and costlier" },
          { id: "claude-fable-5-2", note: "Newest Claude family" }
        ]
      }
    };

    function modelsFor(name) {
      const entry = MODEL_CATALOG[name];
      if (!entry) return [];
      const extra = (process.env[`${name.toUpperCase()}_MODELS`] || "")
        .split(",").map((x) => x.trim()).filter(Boolean).map((id) => ({ id, note: "Added in .env" }));
      const envModel = process.env[`${name.toUpperCase()}_MODEL`] || (name === "claude" ? process.env.ANTHROPIC_MODEL : "");
      const all = [...(envModel ? [{ id: envModel, note: "Set in .env" }] : []), ...entry.models, ...extra];
      return all.filter((m, i) => all.findIndex((x) => x.id === m.id) === i);
    }

    /** Providers, their selectable models and which one is in use right now (for GET /api/llm). */
    function listProviders() {
      const active = getActiveProviderName();
      return Object.entries(MODEL_CATALOG).map(([id, entry]) => ({
        id,
        label: entry.label,
        active: id === active,
        configured: entry.configured(),
        key_hint: entry.keyHint,
        model: entry.config.model, // the model this provider would use (or is using, when active)
        models: modelsFor(id)
      }));
    }

    /**
     * Switch the primary provider and model for the running server. Throws a message safe to show the user
     * when the provider/model is unknown or the provider has no API key. Pass null to go back to .env.
     */
    function selectModel(providerName, model) {
      if (providerName === null || providerName === undefined) {
        selection = null;
        return;
      }
      const asked = String(providerName).toLowerCase().trim();
      const name = asked === "fortif" || asked === "vllm" ? "fortifai" : normalizeProviderName(asked);
      const entry = MODEL_CATALOG[name];
      // normalizeProviderName() maps anything unrecognised to fortifai; here that must be an error, not a silent switch.
      if (!entry || (name === "fortifai" && !["fortifai", "fortif", "vllm"].includes(asked))) throw new Error(`Unknown provider "${providerName}".`);
      if (!entry.configured()) throw new Error(`${entry.label} has no API key on the server (set ${entry.keyHint}).`);
      const chosen = model || entry.config.model;
      if (!modelsFor(name).some((m) => m.id === chosen)) throw new Error(`"${chosen}" is not one of the ${entry.label} models offered.`);
      selection = { provider: name, model: chosen };
    }

    // Proxy wrapper around the active primary configuration so existing imports
    // of LLM_CONFIG and PRIMARY_CONFIG remain fully compatible and dynamically resolve.
    const PRIMARY_CONFIG = new Proxy({}, {
      get(target, prop) {
        const active = getPrimaryConfig();
        return active[prop];
      },
      set(target, prop, value) {
        const active = getPrimaryConfig();
        active[prop] = value;
        return true;
      },
      ownKeys() {
        return Reflect.ownKeys(getPrimaryConfig());
      },
      getOwnPropertyDescriptor(target, prop) {
        return Reflect.getOwnPropertyDescriptor(getPrimaryConfig(), prop);
      }
    });

    const LLM_CONFIG = PRIMARY_CONFIG;

    /* =====================================================
      SAMPLING PROFILES
    ===================================================== */

    // Qwen3 pairs a temperature with a TRUNCATED tail; it does not expect temperature
    // to do the work alone. This config previously sent temperature 0.3 against vLLM's
    // defaults -- top_p 1.0 and top_k -1 (disabled) -- which flattens the head of the
    // distribution while keeping the entire tail in play.
    const SAMPLING_PROFILES = {
      structured: {
        temperature: 0.3,
        top_p: 0.8,
        top_k: 20,
        min_p: 0
      },

      descriptive: {
        temperature: 0.7,
        top_p: 0.8,
        top_k: 20,
        min_p: 0,
        presence_penalty: 1.0
      }
    };

    /* =====================================================
      UTIL & PAYLOAD HELPERS
    ===================================================== */

    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    const PROXY_TIMEOUT_MS = Number(process.env.LLM_PROXY_TIMEOUT_MS) || 30000;

    // OpenAI-style content (a string, or text / image_url parts as images.js builds them) -> Anthropic content blocks.
    function toClaudeBlocks(content) {
      if (typeof content === "string") return [{ type: "text", text: content }];
      if (!Array.isArray(content)) return [{ type: "text", text: JSON.stringify(content) }];
      const blocks = [];
      for (const part of content) {
        if (typeof part === "string") {
          blocks.push({ type: "text", text: part });
        } else if (part?.type === "text") {
          blocks.push({ type: "text", text: part.text ?? "" });
        } else if (part?.type === "image_url") {
          const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url || "";
          const m = /^data:([^;,]+);base64,([\s\S]+)$/.exec(url);
          if (m) blocks.push({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } });
          else if (/^https?:\/\//i.test(url)) blocks.push({ type: "image", source: { type: "url", url } });
        } else if (part) {
          blocks.push({ type: "text", text: JSON.stringify(part) });
        }
      }
      return blocks;
    }

    /**
     * Formats OpenAI-style message arrays for the Anthropic Claude Messages API:
     * - Extracts `system` role messages into a single top-level string.
     * - Enforces alternating user/assistant messages and ensures the conversation starts with `user`.
     * - Passes photos (image_url parts) through as Claude image blocks; plain-text messages stay plain strings.
     */
    function formatMessagesForClaude(messages = []) {
      const systemParts = [];
      const rawNonSystem = [];

      for (const m of messages) {
        if (!m) continue;
        if (m.role === "system") {
          if (m.content) {
            systemParts.push(typeof m.content === "string" ? m.content : JSON.stringify(m.content));
          }
        } else {
          rawNonSystem.push(m);
        }
      }

      const system = systemParts.length > 0 ? systemParts.join("\n\n") : undefined;

      const formattedMessages = [];
      for (const m of rawNonSystem) {
        const role = m.role === "assistant" ? "assistant" : "user";
        const content = typeof m.content === "string" ? m.content : toClaudeBlocks(m.content);
        const last = formattedMessages[formattedMessages.length - 1];
        if (last && last.role === role) {
          if (typeof last.content === "string" && typeof content === "string") {
            last.content += `\n\n${content}`;
          } else {
            const a = typeof last.content === "string" ? toClaudeBlocks(last.content) : last.content;
            const b = typeof content === "string" ? toClaudeBlocks(content) : content;
            last.content = [...a, ...b];
          }
        } else {
          formattedMessages.push({ role, content });
        }
      }

      if (formattedMessages.length === 0) {
        formattedMessages.push({ role: "user", content: "Please proceed." });
      } else if (formattedMessages[0].role !== "user") {
        formattedMessages.unshift({ role: "user", content: "Please proceed." });
      }

      return { system, messages: formattedMessages };
    }

    /**
     * Gemini's OpenAI-compatible endpoint has no input-token cap parameter, so the cap is enforced here:
     * the oldest non-system turns are dropped until the estimated prompt fits (the newest turn is always kept).
     * Estimate: ~4 characters per token, plus a flat cost per image. Set GEMINI_MAX_INPUT_TOKENS=0 to disable.
     */
    const GEMINI_DEFAULT_MAX_INPUT_TOKENS = 2800;
    const IMAGE_TOKEN_ESTIMATE = 260;

    function geminiMaxInputTokens() {
      const raw = process.env.GEMINI_MAX_INPUT_TOKENS;
      if (raw === undefined || raw === "") return GEMINI_DEFAULT_MAX_INPUT_TOKENS;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 ? n : GEMINI_DEFAULT_MAX_INPUT_TOKENS;
    }

    function estimateTokens(message) {
      const c = message?.content;
      if (typeof c === "string") return Math.ceil(c.length / 4) + 4;
      if (!Array.isArray(c)) return 4;
      return c.reduce((sum, part) => sum + (part?.type === "text" ? Math.ceil(String(part.text || "").length / 4) : IMAGE_TOKEN_ESTIMATE), 4);
    }

    function fitToInputBudget(messages, budget) {
      if (!budget) return messages;
      const total = (list) => list.reduce((sum, m) => sum + estimateTokens(m), 0);
      let kept = messages.slice();
      const before = total(kept);
      if (before <= budget) return kept;

      // Drop the oldest non-system message first, never the last one (the current turn).
      while (total(kept) > budget) {
        const i = kept.findIndex((m, idx) => m.role !== "system" && idx < kept.length - 1);
        if (i === -1) break;
        kept.splice(i, 1);
      }
      const after = total(kept);
      console.warn(
        `[LLM-LIMIT] Gemini input trimmed from ~${before} to ~${after} tokens (limit ${budget}); ${messages.length - kept.length} message(s) dropped` +
          (after > budget ? " - still over the limit: the system prompt and current turn alone exceed it" : "")
      );
      return kept;
    }

    /** Groq vision models accept at most 3 images per request; extra image parts are dropped (text is kept). */
    const GROQ_MAX_IMAGES = 3;
    function capImages(messages, max) {
      let seen = 0;
      return messages.map((m) => {
        if (!Array.isArray(m.content)) return m;
        const content = m.content.filter((part) => part?.type !== "image_url" || ++seen <= max);
        return content.length === m.content.length ? m : { ...m, content };
      });
    }

    function preparePayload(config, messages, sampling, maxTokens) {
      if (config.provider === "gemini") messages = fitToInputBudget(messages, geminiMaxInputTokens());
      if (config.provider === "groq") messages = capImages(messages, GROQ_MAX_IMAGES);
      const payload = {
        model: config.model,
        messages,
        temperature: sampling.temperature,
        top_p: sampling.top_p,
        max_tokens: maxTokens,
        ...(config.extraBody || {})
      };

      // Gemini rejects penalties ("Penalty is not enabled for this model").
      if (sampling.presence_penalty !== undefined && config.provider !== "gemini") {
        payload.presence_penalty = sampling.presence_penalty;
      }

      // vLLM-specific parameters only forwarded to vLLM providers
      if (config.provider === "vllm") {
        if (sampling.top_k !== undefined) payload.top_k = sampling.top_k;
        if (sampling.min_p !== undefined) payload.min_p = sampling.min_p;

        // Fortifai override: near-deterministic output and no presence penalty for every profile.
        // Tunable via FORTIFAI_TEMPERATURE (default 0.1) and FORTIFAI_PRESENCE_PENALTY (default 0).
        const envNum = (name, fallback) => {
          const raw = process.env[name];
          const n = raw === undefined || raw === "" ? NaN : Number(raw);
          return Number.isFinite(n) ? n : fallback;
        };
        payload.temperature = envNum("FORTIFAI_TEMPERATURE", 0.1);
        payload.presence_penalty = envNum("FORTIFAI_PRESENCE_PENALTY", 0);
      }

      return payload;
    }

    /* =====================================================
      CLAUDE SAMPLING CAPABILITIES
    ===================================================== */

    const modelsWithoutSampling = new Set();

    /**
     * Checks whether sampling parameters (temperature, top_p) should be omitted for Claude.
     * Newer Anthropic models (such as haiku-5, claude-4.x, claude-5.x, thinking models)
     * deprecate and reject temperature / top_p with an invalid_request_error.
     */
    function shouldOmitClaudeSampling(model = "") {
      const m = String(model).toLowerCase();
      if (modelsWithoutSampling.has(m)) return true;
      if (
        m.includes("haiku-5") ||
        m.includes("claude-4") ||
        m.includes("claude-5") ||
        m.includes("thinking")
      ) {
        return true;
      }
      return false;
    }

    /* =====================================================
      CLAUDE EXECUTION (Anthropic Messages API)
    ===================================================== */

    async function executeClaudeCall(config, messages, sampling, maxTokens) {
      const { system, messages: claudeMessages } = formatMessagesForClaude(messages);
      const start = Date.now();

      const payload = {
        model: config.model,
        messages: claudeMessages,
        max_tokens: maxTokens || 2000
      };

      if (system) {
        payload.system = system;
      }

      if (!shouldOmitClaudeSampling(config.model)) {
        if (sampling.temperature !== undefined) {
          payload.temperature = sampling.temperature;
        }
        if (sampling.top_p !== undefined) {
          payload.top_p = sampling.top_p;
        }
      }

      console.log(`\n================ LLM REQUEST [CLAUDE] ================\n`);
      console.log("PROVIDER:", config.provider);
      console.log("MODEL:", config.model);
      console.log("SAMPLING:", {
        temperature: payload.temperature ?? "(omitted)",
        top_p: payload.top_p ?? "(omitted)",
        max_tokens: payload.max_tokens
      });

      let response;
      try {
        response = await axios.post(config.baseURL, payload, {
          headers: config.headers,
          timeout: config.timeout || PROXY_TIMEOUT_MS
        });
      } catch (err) {
        const errMsg = err.response?.data?.error?.message || "";
        // Auto-recovery: If Anthropic rejects because temperature or top_p is deprecated for this model,
        // remember the model and immediately retry without sampling parameters.
        if (
          err.response?.status === 400 &&
          (payload.temperature !== undefined || payload.top_p !== undefined) &&
          /temperature|top_p|sampling/i.test(errMsg)
        ) {
          console.warn(
            `\n⚠️ [CLAUDE] Sampling parameter rejected for ${config.model} (${errMsg}). Retrying without temperature/top_p...\n`
          );
          modelsWithoutSampling.add(String(config.model).toLowerCase());
          delete payload.temperature;
          delete payload.top_p;

          try {
            response = await axios.post(config.baseURL, payload, {
              headers: config.headers,
              timeout: config.timeout || PROXY_TIMEOUT_MS
            });
          } catch (retryErr) {
            console.log("\n================ CLAUDE ERROR (AFTER RETRY) ================\n");
            if (retryErr.response) {
              console.log("STATUS:", retryErr.response.status);
              console.dir(retryErr.response.data, { depth: null });
            } else {
              console.log(retryErr.message);
            }
            console.log("\n================ END ERROR =================\n");
            throw retryErr;
          }
        } else {
          console.log("\n================ CLAUDE ERROR ================\n");
          if (err.response) {
            console.log("STATUS:", err.response.status);
            console.log("HEADERS:", err.response.headers);
            console.log("BODY:");
            console.dir(err.response.data, { depth: null });
          } else {
            console.log(err.message);
          }
          console.log("\n================ END ERROR =================\n");
          throw err;
        }
      }

      const text = response.data?.content
        ?.filter(item => item.type === "text")
        ?.map(item => item.text)
        ?.join("") || "";

      const finishReason = response.data?.stop_reason;

      const content = text
        .replace(/<think>[\s\S]*?<\/think>/g, "")
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();

      console.log("\nRAW RESPONSE ↓↓↓");
      console.log(content);
      console.log("\nMETA ↓↓↓");
      console.log({
        provider: config.name,
        status: response.status,
        elapsed_ms: Date.now() - start,
        usage: response.data?.usage || null
      });
      console.log(`\n================ END LLM [CLAUDE] ====================\n`);

      if (!content) {
        throw new Error(
          `LLM returned empty content (provider=${config.name}, model=${config.model}, ` +
          `stop_reason=${finishReason}, ` +
          `output_tokens=${response.data?.usage?.output_tokens})`
        );
      }

      if (finishReason === "max_tokens") {
        throw new Error(
          `LLM output truncated at max_tokens=${maxTokens} ` +
          `(provider=${config.name}, model=${config.model}) — response is incomplete ` +
          `and cannot be parsed. Raise this caller's maxTokens.`
        );
      }

      return content;
    }

    /* =====================================================
      OPENAI-COMPATIBLE EXECUTION (Fortifai vLLM & Groq)
    ===================================================== */

    async function executeOpenAICall(config, messages, sampling, maxTokens) {
      const payload = preparePayload(config, messages, sampling, maxTokens);
      const start = Date.now();

      console.log(`\n================ LLM REQUEST [${config.name.toUpperCase()}] ================\n`);
      console.log("PROVIDER:", config.provider);
      console.log("MODEL:", config.model);
      // Log what is actually sent (after provider-specific overrides), not the profile defaults.
      console.log("SAMPLING:", {
        temperature: payload.temperature,
        top_p: payload.top_p,
        top_k: payload.top_k,
        min_p: payload.min_p,
        presence_penalty: payload.presence_penalty,
        max_tokens: payload.max_tokens
      });

      const response = await axios.post(config.baseURL, payload, {
        httpsAgent: config.httpsAgent,
        headers: config.headers,
        timeout: config.timeout || PROXY_TIMEOUT_MS
      });

      const choice = response.data?.choices?.[0];
      const finishReason = choice?.finish_reason;
      const raw = choice?.message?.content || choice?.message?.reasoning_content;

      const content = (raw || "")
        .replace(/<think>[\s\S]*?<\/think>/g, "")
        .trim();

      console.log("\nRAW RESPONSE ↓↓↓");
      console.log(content);
      console.log("\nMETA ↓↓↓");
      console.log({
        provider: config.name,
        status: response.status,
        elapsed_ms: Date.now() - start,
        usage: response.data?.usage || null
      });
      console.log(`\n================ END LLM [${config.name.toUpperCase()}] ====================\n`);

      if (!content) {
        throw new Error(
          `LLM returned empty content (provider=${config.name}, model=${config.model}, ` +
          `finish_reason=${finishReason}, ` +
          `completion_tokens=${response.data?.usage?.completion_tokens})`
        );
      }

      if (finishReason === "length") {
        throw new Error(
          `LLM output truncated at max_tokens=${maxTokens} ` +
          `(provider=${config.name}, model=${config.model}) — response is incomplete ` +
          `and cannot be parsed. Raise this caller's maxTokens.`
        );
      }

      return content;
    }

    async function executeLLMCall(config, messages, sampling, maxTokens) {
      if (config.provider === "anthropic") {
        return executeClaudeCall(config, messages, sampling, maxTokens);
      }
      return executeOpenAICall(config, messages, sampling, maxTokens);
    }

    /* =====================================================
      RAW PASSTHROUGH (POST /v1/chat/completions)
    ===================================================== */

    /**
     * Raw OpenAI-compatible passthrough to the LLM gateway with fallback support.
     *
     * Tries the configured Primary provider (Fortifai or Claude); if unavailable
     * or returns a 5xx/network error, automatically falls back to Groq.
     *
     * @param {Object} body OpenAI chat-completions request body
     * @returns {Promise<{status:number, data:any}>} upstream status + body, unthrown
     */
    async function forwardChatCompletion(body) {
      const primary = getPrimaryConfig();

      // If primary provider is Claude (Anthropic), translate OpenAI request to Anthropic schema
      // and translate the Anthropic response back to OpenAI schema for the client.
      if (primary.provider === "anthropic") {
        try {
          const { system, messages: claudeMessages } = formatMessagesForClaude(body.messages || []);
          const claudePayload = {
            model: primary.model,
            messages: claudeMessages,
            max_tokens: body.max_tokens || 2000
          };
          if (system) claudePayload.system = system;
          if (!shouldOmitClaudeSampling(primary.model)) {
            if (body.temperature !== undefined) claudePayload.temperature = body.temperature;
            if (body.top_p !== undefined) claudePayload.top_p = body.top_p;
          }

          let response = await axios.post(primary.baseURL, claudePayload, {
            headers: primary.headers,
            timeout: primary.timeout || PROXY_TIMEOUT_MS,
            validateStatus: () => true
          });

          // Auto-retry if 400 indicates temperature/top_p deprecated
          if (
            response.status === 400 &&
            (claudePayload.temperature !== undefined || claudePayload.top_p !== undefined) &&
            /temperature|top_p|sampling/i.test(response.data?.error?.message || "")
          ) {
            console.warn(`[LLM-PROXY] Sampling parameter rejected for ${primary.model}. Retrying without temperature/top_p...`);
            modelsWithoutSampling.add(String(primary.model).toLowerCase());
            delete claudePayload.temperature;
            delete claudePayload.top_p;

            response = await axios.post(primary.baseURL, claudePayload, {
              headers: primary.headers,
              timeout: primary.timeout || PROXY_TIMEOUT_MS,
              validateStatus: () => true
            });
          }

          if (response.status >= 200 && response.status < 300) {
            const text = response.data?.content
              ?.filter(item => item.type === "text")
              ?.map(item => item.text)
              ?.join("") || "";

            return {
              status: response.status,
              data: {
                id: response.data?.id || `chatcmpl-${Date.now()}`,
                object: "chat.completion",
                created: Math.floor(Date.now() / 1000),
                model: response.data?.model || primary.model,
                choices: [
                  {
                    index: 0,
                    message: {
                      role: "assistant",
                      content: text
                    },
                    finish_reason: response.data?.stop_reason === "max_tokens" ? "length" : "stop"
                  }
                ],
                usage: {
                  prompt_tokens: response.data?.usage?.input_tokens || 0,
                  completion_tokens: response.data?.usage?.output_tokens || 0,
                  total_tokens: (response.data?.usage?.input_tokens || 0) + (response.data?.usage?.output_tokens || 0)
                }
              }
            };
          }

          // If client error (400 or 429), return as-is without falling back
          if (response.status === 400 || response.status === 429) {
            return { status: response.status, data: response.data };
          }

          console.warn(
            `[LLM-PROXY] Primary (${primary.name}) returned status ${response.status}. Attempting fallback to ${FALLBACK_CONFIG.name}...`
          );
        } catch (primaryErr) {
          console.warn(
            `[LLM-PROXY] Primary (${primary.name}) error (${primaryErr.code || primaryErr.message}). Attempting fallback to ${FALLBACK_CONFIG.name}...`
          );
        }
      } else {
        // Fortifai / Groq OpenAI-compatible request
        const primaryBody = {
          ...body,
          model: primary.model,
          stream: false,
          // vLLM-only parameter; other OpenAI-compatible providers (Groq, Gemini) reject unknown fields.
          ...(primary.provider === "vllm"
            ? { chat_template_kwargs: body.chat_template_kwargs || { enable_thinking: false } }
            : {})
        };

        try {
          const response = await axios.post(primary.baseURL, primaryBody, {
            httpsAgent: primary.httpsAgent,
            headers: primary.headers,
            timeout: primary.timeout || PROXY_TIMEOUT_MS,
            validateStatus: () => true
          });

          // If Primary succeeded or returned a client error (400/429), return as-is
          if (response.status < 500 && response.status !== 401 && response.status !== 403 && response.status !== 404) {
            return { status: response.status, data: response.data };
          }

          console.warn(
            `[LLM-PROXY] Primary (${primary.name}) returned status ${response.status}. Attempting fallback to ${FALLBACK_CONFIG.name}...`
          );
        } catch (primaryErr) {
          console.warn(
            `[LLM-PROXY] Primary (${primary.name}) error (${primaryErr.code || primaryErr.message}). Attempting fallback to ${FALLBACK_CONFIG.name}...`
          );
        }
      }

      // Fallback to Groq
      if (process.env.GROQ_API_KEY) {
        try {
          const fallbackBody = {
            ...body,
            model: FALLBACK_CONFIG.model,
            stream: false
          };
          delete fallbackBody.chat_template_kwargs;

          const fallbackRes = await axios.post(FALLBACK_CONFIG.baseURL, fallbackBody, {
            headers: FALLBACK_CONFIG.headers,
            timeout: FALLBACK_CONFIG.timeout || PROXY_TIMEOUT_MS,
            validateStatus: () => true
          });

          return { status: fallbackRes.status, data: fallbackRes.data };
        } catch (fallbackErr) {
          console.error(`[LLM-PROXY] Fallback (${FALLBACK_CONFIG.name}) also failed:`, fallbackErr.code || fallbackErr.message);
          throw fallbackErr;
        }
      }

      // If no fallback available, rethrow or return generic failure
      const err = new Error("Primary LLM unavailable and no fallback configured");
      err.code = "ENOTFOUND";
      throw err;
    }

    /* =====================================================
      MAIN runLLM WITH FALLBACK
    ===================================================== */

    /**
    * Executes an LLM prompt. Automatically attempts the configured Primary provider
    * (Fortifai GPU or Claude API depending on LLM_PROVIDER in .env), and seamlessly
    * falls back to Groq API if Primary fails or is unreachable.
    *
    * @param {Array}  messages
    * @param {Object} options
    *   @param {"structured"|"descriptive"} [options.profile="structured"]
    *   @param {number} [options.maxTokens=2000]
    * @param {number} attempt retry depth
    */
    async function runLLM(messages, options = {}, attempt = 0) {
      const { profile = "structured", maxTokens = 2000 } = options;
      const sampling = SAMPLING_PROFILES[profile] || SAMPLING_PROFILES.structured;
      const primary = getPrimaryConfig();

      // 1. Try Primary Provider (Fortifai or Claude based on LLM_PROVIDER)
      try {
        return await executeLLMCall(primary, messages, sampling, maxTokens);
      } catch (primaryErr) {
        console.warn(`\n⚠️ [LLM-FALLBACK] Primary (${primary.name}) failed: ${primaryErr.message}`);

        // If Primary is already Groq or no GROQ key is configured, re-throw primary error
        if (primary.name === "groq" || !process.env.GROQ_API_KEY) {
          throw primaryErr;
        }

        // 2. Fallback to Groq API
        console.log(`🔄 Switching to Fallback Provider (${FALLBACK_CONFIG.name} - ${FALLBACK_CONFIG.model})...\n`);

        try {
          return await executeLLMCall(FALLBACK_CONFIG, messages, sampling, maxTokens);
        } catch (fallbackErr) {
          console.log("\n================ GROQ FALLBACK ERROR =================\n");
          if (fallbackErr.response) {
            console.log("STATUS:", fallbackErr.response.status);
            console.log("HEADERS:", fallbackErr.response.headers);
            console.log("BODY:");
            console.dir(fallbackErr.response.data, { depth: null });
          } else {
            console.log(fallbackErr.message);
          }
          console.log("\n================ END ERROR =================\n");

          // Auto-retry on Groq 429 rate limit
          if (
            fallbackErr.response?.status === 429 &&
            attempt < 1
          ) {
            const wait = parseInt(fallbackErr.response.headers["retry-after"] || "2");
            console.log(`Groq 429 detected. Retrying fallback after ${wait}s...\n`);
            await sleep(wait * 1000);
            return runLLM(messages, options, attempt + 1);
          }

          throw new Error(
            `Both Primary (${primary.name}: ${primaryErr.message}) and Fallback (${FALLBACK_CONFIG.name}: ${fallbackErr.message}) failed.`
          );
        }
      }
    }

    module.exports = {
      runLLM,
      LLM_CONFIG,
      PRIMARY_CONFIG,
      FALLBACK_CONFIG,
      FORTIFAI_CONFIG,
      CLAUDE_CONFIG,
      GROQ_CONFIG,
      GEMINI_CONFIG,
      getActiveProviderName,
      getPrimaryConfig,
      listProviders,
      selectModel,
      formatMessagesForClaude,
      fitToInputBudget,
      estimateTokens,
      forwardChatCompletion
    };