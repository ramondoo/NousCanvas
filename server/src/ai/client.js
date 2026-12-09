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
      : '')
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
          reject(new Error('AI http ' + res.statusCode + (data ? ': ' + data.replace(/\s+/g, ' ').slice(0, 200) : '')));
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
 * Ask the configured provider. Always resolves: a missing key, timeout or
 * upstream error returns null so callers can fall back to local rules.
 */
export async function askAI(system, user, maxTokens) {
  if (!aiApiKey) return null;
  try {
    const json = await postJson(
      aiApi.endpoint(aiBaseUrl),
      aiApi.payload({ model: aiModel, system, user, maxTokens: maxTokens || 800 }),
      20000,
      aiApi.headers(aiApiKey)
    );
    const text = aiApi.readText(json);
    return text ? String(text) : null;
  } catch (e) {
    console.warn('[nouscanvas] ai request failed (style=' + aiApiStyle + ' model=' + aiModel + '): ' +
      (e && e.message ? e.message : e));
    return null;
  }
}
