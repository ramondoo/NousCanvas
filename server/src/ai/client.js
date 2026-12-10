// Optional AI provider client.
//
// AI_API_STYLE selects which API dialect to speak, not which company serves it:
// the actual backend is whatever AI_BASE_URL points at (DeepSeek, OpenAI,
// Ollama, vLLM, a gateway, a proxy, ...). All three of base URL, model and API
// key are configurable for both styles:
//   openai    -> POST {base}/chat/completions  (OpenAI-compatible APIs)
//   anthropic -> POST {base}/v1/messages       (Anthropic Messages API)
import http from 'node:http';
import https from 'node:https';

export const AI_DISABLED = process.env.AI_DISABLED === '1' || process.env.NOUSCANVAS_AI_DISABLED === '1';

const AI_API_STYLES = {
  openai: {
    defaultBaseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    endpoint: (baseUrl) => baseUrl + '/chat/completions',
    headers: (apiKey) => ({ Authorization: 'Bearer ' + apiKey }),
    payload: ({ model, system, user, maxTokens }) => ({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0.2,
      max_tokens: maxTokens
    }),
    readText: (json) => {
      const message = json && json.choices && json.choices[0] && json.choices[0].message;
      return message && typeof message.content === 'string' ? message.content : '';
    },
    // OpenAI-compatible APIs report usage.prompt_tokens / completion_tokens.
    readUsage: (json) => {
      const u = json && json.usage;
      if (!u) return null;
      return {
        promptTokens: u.prompt_tokens,
        completionTokens: u.completion_tokens,
        totalTokens: u.total_tokens
      };
    }
  },
  anthropic: {
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
    // Accept both https://api.anthropic.com and .../v1 as the configured base.
    endpoint: (baseUrl) => (/\/v\d+$/.test(baseUrl) ? baseUrl : baseUrl + '/v1') + '/messages',
    headers: (apiKey) => ({
      'x-api-key': apiKey,
      'anthropic-version': process.env.ANTHROPIC_VERSION || '2023-06-01'
    }),
    payload: ({ model, system, user, maxTokens }) => ({
      model,
      max_tokens: maxTokens,
      temperature: 0.2,
      system,
      messages: [{ role: 'user', content: user }]
    }),
    readText: (json) => (json && Array.isArray(json.content)
      ? json.content.filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text).join('')
      : ''),
    // Anthropic reports usage.input_tokens / output_tokens (no total).
    readUsage: (json) => {
      const u = json && json.usage;
      if (!u) return null;
      const promptTokens = u.input_tokens;
      const completionTokens = u.output_tokens;
      return {
        promptTokens,
        completionTokens,
        totalTokens: Number.isFinite(promptTokens) && Number.isFinite(completionTokens)
          ? promptTokens + completionTokens
          : null
      };
    }
  }
};

function resolveAiApiStyle() {
  const explicit = String(process.env.AI_API_STYLE || '').trim().toLowerCase();
  // Unknown values are rejected by validateConfig(), so this is only a fallback.
  if (explicit && AI_API_STYLES[explicit]) return explicit;
  const configuredUrl = String(process.env.AI_BASE_URL || '');
  return /anthropic/i.test(configuredUrl) ? 'anthropic' : 'openai';
}

const aiApiStyle = resolveAiApiStyle();
const aiApi = AI_API_STYLES[aiApiStyle];
const aiBaseUrl = (process.env.AI_BASE_URL || aiApi.defaultBaseUrl).replace(/\/+$/, '');
// One key for every backend: vendor-specific key names are intentionally not
// read, so AI_API_KEY is the single source of truth.
export const aiApiKey = AI_DISABLED ? '' : (process.env.AI_API_KEY || '');
const aiModel = process.env.AI_MODEL || aiApi.defaultModel;
const aiTlsInsecure = process.env.AI_TLS_INSECURE === '1' || process.env.AI_TLS_INSECURE === 'true' ||
  (process.env.NODE_ENV !== 'production' && process.env.AI_TLS_INSECURE !== '0');

/** True when an API key is configured (AI endpoints that need one can 503). */
export function aiConfigured() {
  return !!aiApiKey;
}

function postJson(url, payload, timeout, extraHeaders) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(url); } catch (e) { reject(e); return; }
    // http:// is allowed so local OpenAI-compatible servers (Ollama, LM Studio,
    // vLLM, one-api) work without a TLS terminator in front of them.
    const transport = target.protocol === 'http:' ? http : https;
    const body = JSON.stringify(payload);
    const req = transport.request({
      hostname: target.hostname,
      port: target.port || (target.protocol === 'http:' ? 80 : 443),
      path: target.pathname + target.search,
      method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }, extraHeaders || {}),
      rejectUnauthorized: !aiTlsInsecure
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const err = new Error('AI http ' + res.statusCode +
            (data ? ': ' + data.replace(/\s+/g, ' ').slice(0, 200) : ''));
          // Kept on the error so the call log can record the upstream status.
          err.status = res.statusCode;
          reject(err);
          return;
        }
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeout || 20000, () => req.destroy(new Error('AI timeout')));
    req.write(body);
    req.end();
  });
}

/**
 * Ask the configured provider. Always resolves; callers fall back to the local
 * rules when `ok` is false. The result carries the provider-reported token usage
 * and latency so the route can append it to the `ai_calls` log.
 *
 * `skipped` is true when no key is configured (AI off): no request was made, so
 * the caller must not log a call.
 */
export async function askAI(system, user, maxTokens) {
  const startedAt = Date.now();
  const base = { style: aiApiStyle, model: aiModel };
  if (!aiApiKey) {
    return { ok: false, skipped: true, text: '', status: null, error: null, durationMs: 0,
      promptTokens: null, completionTokens: null, totalTokens: null, ...base };
  }
  try {
    const json = await postJson(
      aiApi.endpoint(aiBaseUrl),
      aiApi.payload({ model: aiModel, system, user, maxTokens: maxTokens || 800 }),
      20000,
      aiApi.headers(aiApiKey)
    );
    const text = aiApi.readText(json);
    const usage = aiApi.readUsage(json) || {};
    return {
      ok: !!(text && String(text).trim()),
      skipped: false,
      text: text ? String(text) : '',
      status: 200,
      error: null,
      durationMs: Date.now() - startedAt,
      promptTokens: usage.promptTokens == null ? null : usage.promptTokens,
      completionTokens: usage.completionTokens == null ? null : usage.completionTokens,
      totalTokens: usage.totalTokens == null ? null : usage.totalTokens,
      ...base
    };
  } catch (e) {
    const message = e && e.message ? e.message : String(e);
    console.warn('[nouscanvas] ai request failed (style=' + aiApiStyle + ' model=' + aiModel + '): ' + message);
    return {
      ok: false,
      skipped: false,
      text: '',
      status: e && Number.isFinite(e.status) ? e.status : null,
      error: message,
      durationMs: Date.now() - startedAt,
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      ...base
    };
  }
}
