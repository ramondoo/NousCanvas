// Smoke: configurable AI API styles. A local fake upstream plays both the
// OpenAI-compatible (/chat/completions) and Anthropic (/v1/messages) wire
// formats, so no real API key or network access is required.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- fake upstream ----
const captured = [];
const upstream = http.createServer((req, res) => {
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    let body = null;
    try { body = JSON.parse(raw); } catch {}
    captured.push({ url: req.url, headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/chat/completions') {
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OPENAI_OK' } }] }));
      return;
    }
    if (req.url.endsWith('/v1/messages')) {
      res.end(JSON.stringify({ content: [{ type: 'text', text: 'ANTHROPIC_OK' }] }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'unknown path ' + req.url }));
  });
});
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const upstreamPort = upstream.address().port;

const doc = {
  rootId: 'r',
  nodes: {
    r: { id: 'r', parentId: null, text: 'Root', children: ['a'], refs: [], collapsed: false },
    a: { id: 'a', parentId: 'r', text: 'Branch', children: [], refs: [], collapsed: false }
  }
};

async function runCase({ style = '', model, baseSuffix = '', key }) {
  const port = 9100 + Math.floor(Math.random() * 60);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-ai-'));
  const base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: serverDir,
    env: {
      ...process.env,
      PORT: String(port),
      NOUSCANVAS_DATA_DIR: dataDir,
      NODE_ENV: 'development',
      NOUSCANVAS_EMAIL_VERIFICATION: '',
      AI_DISABLED: '0',
      AI_API_STYLE: style,
      AI_BASE_URL: 'http://127.0.0.1:' + upstreamPort + baseSuffix,
      AI_MODEL: model,
      AI_API_KEY: key || ('test-key-' + (style || 'inferred'))
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += String(d); });
  child.stderr.on('data', (d) => { logs += String(d); });
  try {
    let healthy = false;
    for (let i = 0; i < 60 && !healthy; i++) {
      try { healthy = (await fetch(base + '/api/health')).ok; } catch {}
      if (!healthy) await wait(100);
    }
    if (!healthy) throw new Error('server not healthy');

    const tag = Date.now() + '-' + style;
    const reg = await fetch(base + '/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: tag + '@example.com', username: 'u' + tag.slice(-8), password: 'password123', passwordConfirm: 'password123' })
    });
    if (reg.status !== 200) throw new Error('register ' + reg.status);
    const cookie = String(reg.headers.get('set-cookie') || '').split(';')[0];

    captured.length = 0;
    const summaryRes = await fetch(base + '/api/ai/summary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: doc, title: 'Test' })
    });
    const summary = await summaryRes.json();
    const call = captured[0] || { url: '', headers: {}, body: {} };
    return {
      status: summaryRes.status,
      source: summary.source,
      summary: summary.summary,
      hitPath: call.url,
      authHeader: String(call.headers.authorization || ''),
      apiKeyHeader: String(call.headers['x-api-key'] || ''),
      anthropicVersion: String(call.headers['anthropic-version'] || ''),
      bodyModel: call.body && call.body.model,
      bodySystem: call.body && typeof call.body.system === 'string',
      bodyFirstRole: call.body && call.body.messages && call.body.messages[0] && call.body.messages[0].role,
      bodyMaxTokens: call.body && call.body.max_tokens,
      logs
    };
  } finally {
    child.kill('SIGTERM');
    await wait(200);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
}

let ok = false;
let out = {};
try {
  const openai = await runCase({ style: 'openai', model: 'gpt-test' });
  // Trailing /v1 on the configured base must not be doubled for Anthropic.
  const anthropic = await runCase({ style: 'anthropic', model: 'claude-test', baseSuffix: '/v1' });
  // Empty AI_API_STYLE must be inferred from a base URL containing "anthropic".
  const inferred = await runCase({ style: '', model: 'claude-infer', baseSuffix: '/anthropic' });

  out = {
    openai: {
      status: openai.status,
      source: openai.source,
      summary: openai.summary,
      hitPath: openai.hitPath,
      bearer: openai.authHeader === 'Bearer test-key-openai',
      model: openai.bodyModel,
      systemRole: openai.bodyFirstRole === 'system',
      maxTokens: openai.bodyMaxTokens
    },
    anthropic: {
      status: anthropic.status,
      source: anthropic.source,
      summary: anthropic.summary,
      hitPath: anthropic.hitPath,
      apiKey: anthropic.apiKeyHeader === 'test-key-anthropic',
      version: anthropic.anthropicVersion === '2023-06-01',
      model: anthropic.bodyModel,
      topLevelSystem: anthropic.bodySystem,
      userRole: anthropic.bodyFirstRole === 'user',
      maxTokens: anthropic.bodyMaxTokens
    },
    inferred: {
      status: inferred.status,
      source: inferred.source,
      summary: inferred.summary,
      hitPath: inferred.hitPath,
      apiKey: inferred.apiKeyHeader === 'test-key-inferred',
      model: inferred.bodyModel
    }
  };

  ok = out.openai.status === 200 && out.openai.source === 'ai' && out.openai.summary === 'OPENAI_OK' &&
    out.openai.hitPath === '/chat/completions' && out.openai.bearer && out.openai.model === 'gpt-test' &&
    out.openai.systemRole && out.openai.maxTokens === 700 &&
    out.anthropic.status === 200 && out.anthropic.source === 'ai' && out.anthropic.summary === 'ANTHROPIC_OK' &&
    out.anthropic.hitPath === '/v1/messages' && out.anthropic.apiKey && out.anthropic.version &&
    out.anthropic.model === 'claude-test' && out.anthropic.topLevelSystem && out.anthropic.userRole &&
    out.anthropic.maxTokens === 700 &&
    out.inferred.status === 200 && out.inferred.source === 'ai' && out.inferred.summary === 'ANTHROPIC_OK' &&
    out.inferred.hitPath === '/anthropic/v1/messages' && out.inferred.apiKey &&
    out.inferred.model === 'claude-infer';

  if (!ok) {
    console.error('FAIL details', JSON.stringify(out, null, 2));
    if (openai.logs) console.error('openai logs:', openai.logs.slice(-800));
    if (anthropic.logs) console.error('anthropic logs:', anthropic.logs.slice(-800));
    if (inferred.logs) console.error('inferred logs:', inferred.logs.slice(-800));
  }
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
} finally {
  upstream.close();
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
