'use strict';
// LLM provider abstraction.
// Three adapters, chosen by env:
//   LLM_PROVIDER=gemini  + GEMINI_API_KEY   (+ GEMINI_MODEL)
//   LLM_PROVIDER=groq    + GROQ_API_KEY     (+ GROQ_MODEL)
//   LLM_PROVIDER=openai  + OPENAI_API_KEY   (+ OPENAI_BASE_URL, OPENAI_MODEL)
// With no provider or no key, getConfig().configured is false and the app
// falls back to the rule engine in src/lib/bot.js.

const PROVIDERS = {
  gemini: {
    defaultModel: 'gemini-3.1-flash-lite',
    keyEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    modelEnv: 'GEMINI_MODEL',
  },
  groq: {
    defaultModel: 'llama-3.3-70b-versatile',
    keyEnv: ['GROQ_API_KEY'],
    modelEnv: 'GROQ_MODEL',
    baseUrl: 'https://api.groq.com/openai/v1',
  },
  openai: {
    defaultModel: 'gpt-4o-mini',
    keyEnv: ['OPENAI_API_KEY'],
    modelEnv: 'OPENAI_MODEL',
    baseUrlEnv: 'OPENAI_BASE_URL',
    defaultBaseUrl: 'https://api.openai.com/v1',
  },
};

function readEnv(...names) {
  for (const name of names) {
    const value = process.env[name];
    if (value && String(value).trim()) return String(value).trim();
  }
  return '';
}

function getConfig() {
  const raw = readEnv('LLM_PROVIDER').toLowerCase();
  const provider = raw === 'google' ? 'gemini' : raw;
  if (!provider || provider === 'none' || provider === 'rules' || provider === 'off') {
    return { provider: 'rules', configured: false, model: null, baseUrl: null };
  }
  const spec = PROVIDERS[provider];
  if (!spec) return { provider, configured: false, model: null, error: `unknown LLM_PROVIDER "${provider}"` };

  const apiKey = readEnv(...spec.keyEnv);
  const model = readEnv(spec.modelEnv) || spec.defaultModel;
  const baseUrl = spec.baseUrlEnv ? (readEnv(spec.baseUrlEnv) || spec.defaultBaseUrl) : spec.baseUrl;
  // An OpenAI-compatible endpoint can be a local model server that needs no key.
  const configured = provider === 'openai'
    ? Boolean(apiKey || readEnv('OPENAI_BASE_URL'))
    : Boolean(apiKey);

  return { provider, apiKey, model, baseUrl, configured };
}

function safeJson(text) {
  if (text && typeof text === 'object') return text;
  try {
    return JSON.parse(String(text || '{}'));
  } catch (e) {
    return {};
  }
}

function normaliseBase(url) {
  return String(url || '').replace(/\/+$/, '');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A rate-limited provider (429, or a free tier that answers 402) is retried a
// few times, waiting what the provider asks for, capped by
// LLM_RETRY_MAX_SECONDS (default 20; 0 = do not wait, fail fast and let the
// rules answer). Gemini's free tier allows ~15 requests/minute, so a busy demo
// can hit 429 and this is what keeps the answer coming from the model.
function retryWaitMs(res, text) {
  const capMs = Math.max(0, Number(process.env.LLM_RETRY_MAX_SECONDS || 20)) * 1000;
  if (!capMs) return 0;
  const headerWait = Number(res.headers.get('retry-after') || 0) * 1000;
  const afterMatch = /retry after (\d+)\s*s/i.exec(text || '');
  const delayMatch = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(text || '');
  const bodyWait = Math.max(afterMatch ? Number(afterMatch[1]) * 1000 : 0, delayMatch ? Number(delayMatch[1]) * 1000 : 0);
  const wait = Math.max(headerWait, bodyWait, 2000);
  return Math.min(wait, capMs);
}

async function postJson(url, body, headers, attempt) {
  const tryNo = attempt || 1;
  const res = await fetch(url, {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    if ((res.status === 429 || res.status === 402) && tryNo < 4) {
      const wait = retryWaitMs(res, text);
      if (wait > 0) {
        console.warn(`[llm] rate limited (${res.status}), retrying in ${Math.round(wait / 1000)}s`);
        await sleep(wait);
        return postJson(url, body, headers, tryNo + 1);
      }
    }
    throw new Error(`llm_http_${res.status}: ${text.slice(0, 400)}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error('llm_bad_json: ' + text.slice(0, 200));
  }
}

/* ---------------- OpenAI-compatible (OpenAI, Groq, any compatible server) ---------------- */

function toOpenAiMessages(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: m.content || null };
      if (m.toolCalls && m.toolCalls.length) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id || 'call_' + Math.random().toString(36).slice(2, 8),
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) },
        }));
      }
      out.push(msg);
    } else if (m.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: m.id,
        content: typeof m.result === 'string' ? m.result : JSON.stringify(m.result),
      });
    }
  }
  return out;
}

async function openAiCompatibleChat(cfg, { system, messages, tools }) {
  const body = {
    model: cfg.model,
    messages: toOpenAiMessages(system, messages),
    temperature: 0.3,
  };
  if (tools && tools.length) {
    body.tools = tools.map((t) => ({ type: 'function', function: t }));
    body.tool_choice = 'auto';
  }
  const data = await postJson(
    normaliseBase(cfg.baseUrl) + '/chat/completions',
    body,
    cfg.apiKey ? { authorization: 'Bearer ' + cfg.apiKey } : {}
  );
  const message = (data.choices && data.choices[0] && data.choices[0].message) || {};
  // What the provider says this reply cost. The cap is counted in these, so the
  // number is read here rather than guessed from the length of the text.
  const u = data.usage || {};
  const usage = {
    input: Number(u.prompt_tokens) || 0,
    output: Number(u.completion_tokens) || 0,
    total: Number(u.total_tokens) || 0,
  };
  const toolCalls = (message.tool_calls || []).map((tc) => ({
    id: tc.id,
    name: tc.function && tc.function.name,
    args: safeJson(tc.function && tc.function.arguments),
  })).filter((tc) => tc.name);
  return { text: String(message.content || '').trim(), toolCalls, usage };
}

/* ---------------- Google Gemini ---------------- */

function toGeminiContents(messages) {
  const contents = [];
  for (const m of messages) {
    if (m.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: m.content }] });
    } else if (m.role === 'assistant') {
      // Gemini 3 / 2.5 thinking models require the exact parts we got back
      // (functionCall parts carry a thoughtSignature). Re-send them verbatim.
      if (Array.isArray(m.rawParts) && m.rawParts.length) {
        contents.push({ role: 'model', parts: m.rawParts });
        continue;
      }
      const parts = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.toolCalls || []) {
        parts.push({ functionCall: { name: tc.name, args: tc.args || {} } });
      }
      if (parts.length) contents.push({ role: 'model', parts });
    } else if (m.role === 'tool') {
      contents.push({
        role: 'user',
        parts: [{ functionResponse: { name: m.name, response: { result: m.result } } }],
      });
    }
  }
  return contents;
}

async function geminiChat(cfg, { system, messages, tools }) {
  const body = {
    contents: toGeminiContents(messages),
    systemInstruction: { parts: [{ text: system }] },
    generationConfig: { temperature: 0.3 },
  };
  if (tools && tools.length) body.tools = [{ functionDeclarations: tools }];

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
  const data = await postJson(url, body);
  const parts = (data.candidates && data.candidates[0] && data.candidates[0].content
    && data.candidates[0].content.parts) || [];
  let text = '';
  const toolCalls = [];
  for (const part of parts) {
    if (part.text) text += part.text;
    if (part.functionCall) {
      toolCalls.push({
        id: 'gcall_' + Math.random().toString(36).slice(2, 8),
        name: part.functionCall.name,
        args: part.functionCall.args || {},
      });
    }
  }
  const meta = data.usageMetadata || {};
  const usage = {
    input: Number(meta.promptTokenCount) || 0,
    output: Number(meta.candidatesTokenCount) || 0,
    total: Number(meta.totalTokenCount) || 0,
  };
  // Keep the raw parts (with thoughtSignature) so a multi-step tool loop can
  // send them back unchanged.
  return { text: text.trim(), toolCalls, rawParts: parts, usage };
}

/* ---------------- public API ---------------- */

// A provider config built from a clinic's own key instead of the environment.
// The same adapters serve both, so a clinic's key goes through the same retry
// and the same tool loop as the platform's.
function configFor(provider, apiKey, model) {
  const spec = PROVIDERS[provider];
  if (!spec) return { provider, configured: false, error: 'unknown_provider' };
  const key = String(apiKey || '').trim();
  return {
    provider,
    apiKey: key,
    model: String(model || '').trim() || spec.defaultModel,
    baseUrl: spec.baseUrl || spec.defaultBaseUrl || null,
    configured: Boolean(key),
  };
}

function getProvider(cfg) {
  const config = cfg || getConfig();
  if (!config.configured) return null;
  const chat = (req) => {
    if (config.provider === 'gemini') return geminiChat(config, req);
    return openAiCompatibleChat(config, req);
  };
  return {
    name: config.provider,
    model: config.model,
    chat,
  };
}

function statusLabel() {
  const cfg = getConfig();
  if (cfg.configured) return `ذكاء اصطناعي · ${cfg.provider} (${cfg.model})`;
  return 'ردود جاهزة (بدون مفتاح)';
}

module.exports = { getConfig, getProvider, configFor, statusLabel, PROVIDERS, safeJson };
