// AI endpoints: summary, report, text-to-map and natural-language edit.
import { GUEST_AI_ENABLED } from '../config.js';
import { aiApiKey, askAI } from '../ai/client.js';
import {
  buildDocumentText,
  localDocReport,
  localDocSummary,
  localMindmap,
  mindmapDocFromTree,
  normalizeAIDoc,
  outlineForAI,
  parseAITree
} from '../ai/fallback.js';
import { requireUser } from '../auth/session.js';
import { validDocContent } from '../lib/document-content.js';
import { aiRateLimited } from '../security/rate-limit.js';
import { guestBlocked, isGuest } from '../services/guest.js';
import { recordAiCall } from '../services/ai-usage.js';

/**
 * One AI attempt: run the provider, append it to the `ai_calls` log (unless AI
 * is switched off, so an unconfigured install never reports phantom calls) and
 * return the text. '' means the caller should fall back to the local rules.
 */
async function ask(user, kind, system, prompt, maxTokens) {
  const result = await askAI(system, prompt, maxTokens);
  if (!result.skipped) recordAiCall({ userId: user.id, kind, ...result });
  return result.text;
}

/**
 * Shared prerequisite for every AI route: signed in, sandbox allowed to spend,
 * and within the per-account budget. Returns the user, or null after replying.
 */
function requireAiAccess(req, reply) {
  const user = requireUser(req, reply);
  if (!user) return null;
  // AI calls cost real money upstream; sandboxes are excluded by default.
  if (isGuest(user) && !GUEST_AI_ENABLED) { guestBlocked(reply, user, 'AI'); return null; }
  if (aiRateLimited(reply, user)) return null;
  return user;
}

export function registerAiRoutes(app) {
  app.post('/api/ai/summary', async (req, reply) => {
    const user = requireAiAccess(req, reply);
    if (!user) return;
    const body = req.body || {};
    const content = body.content;
    if (!validDocContent(content)) return reply.code(400).send({ error: 'invalid document' });
    const title = String(body.title || '').slice(0, 120);
    const outline = outlineForAI(content);
    const ai = await ask(
      user, 'summary',
      '你是 Nous Canvas 的中文文档总结助手。只输出简洁、准确的中文总结，不要编造文档中没有的内容，不要输出 Markdown 代码块。',
      '请总结这份思维导图文档。标题：' + (title || '未命名') + '\n\n文档大纲：\n' + outline,
      700
    );
    const summary = (ai && ai.trim()) ? ai.trim() : localDocSummary(content, title);
    return { summary, source: ai && ai.trim() ? 'ai' : 'local' };
  });

  app.post('/api/ai/report', async (req, reply) => {
    const user = requireAiAccess(req, reply);
    if (!user) return;
    const body = req.body || {};
    const content = body.content;
    if (!validDocContent(content)) return reply.code(400).send({ error: 'invalid document' });
    const title = String(body.title || '').slice(0, 120);
    const instruction = String(body.instruction || '').trim().slice(0, 4000);
    const fullDocumentText = buildDocumentText(content, title);
    const promptText = fullDocumentText.slice(0, 120000);
    const ai = await ask(
      user, 'report',
      '你是 Nous Canvas 的中文思维导图报告助手。输入是从导图展开的完整文本，包含结构、节点详情、帖子全文、引用、标签和扩展字段。' +
      '请把这些原本镶嵌在图中的全部信息转化为结构清晰的 Markdown 报告；不要遗漏帖子、标签、引用和重要分支；只基于输入内容，不编造。' +
      '使用标题、列表、引用等 Markdown；不要输出代码块包裹整份报告。',
      '标题：' + (title || '未命名') + '\n用户关注点：' + (instruction || '无，按默认结构完整整理') +
        '\n\n导图完整文本：\n' + promptText,
      1800
    );
    const report = (ai && ai.trim())
      ? ai.trim() + '\n\n---\n\n## 附录：图中完整信息\n\n' + fullDocumentText
      : localDocReport(content, title, instruction);
    return { report, source: ai && ai.trim() ? 'ai' : 'local' };
  });

  app.post('/api/ai/mindmap', async (req, reply) => {
    const user = requireAiAccess(req, reply);
    if (!user) return;
    const body = req.body || {};
    const text = String(body.text || '').trim().slice(0, 20000);
    if (text.length < 2) return reply.code(400).send({ error: 'text required' });
    const ai = await ask(
      user, 'mindmap',
      '你是中文思维导图整理助手。把用户输入整理成树形结构，只输出严格 JSON，不要解释，不要 Markdown 代码块。格式：{"title":"中心主题","children":[{"text":"分支","children":[{"text":"子分支","children":[]}]}]}。',
      '请整理以下文字：\n' + text,
      1600
    );
    const tree = parseAITree(ai);
    if (tree) {
      const content = mindmapDocFromTree(tree.title, tree);
      if (validDocContent(content)) {
        return { title: String(tree.title || 'AI 思维图').trim().slice(0, 120) || 'AI 思维图', content, source: 'ai' };
      }
    }
    return localMindmap(text);
  });

  app.post('/api/ai/edit', async (req, reply) => {
    const user = requireAiAccess(req, reply);
    if (!user) return;
    const body = req.body || {};
    const content = body.content;
    const instruction = String(body.instruction || '').trim().slice(0, 12000);
    if (!validDocContent(content)) return reply.code(400).send({ error: 'invalid document' });
    if (instruction.length < 2) return reply.code(400).send({ error: 'instruction required' });
    if (!aiApiKey) return reply.code(503).send({ error: 'AI is not configured' });
    const source = JSON.stringify(content);
    if (source.length > 120000) return reply.code(413).send({ error: 'document too large for AI edit' });
    const ai = await ask(
      user, 'edit',
      '你是思维导图编辑助手。根据用户指令直接修改当前文档。只输出修改后的完整文档 JSON，不要解释，不要 Markdown 代码块。' +
      '必须保持 {"rootId":"...","nodes":{...}} 结构；每个节点包含 id、parentId、text、children、refs、collapsed、post。' +
      '规则：保留未被要求修改的节点 id、parentId 和内容；新增节点使用唯一 id；删除节点时同步从父节点 children 中移除；' +
      '引用写入 refs 数组且只能引用已有节点；帖子内容写入 post 字符串；children 必须与 parentId 对应；不要丢失原有帖子。',
      '当前文档标题：' + (String(body.title || '').slice(0, 120) || '未命名') + '\n当前文档 JSON：\n' + source +
        '\n\n用户修改要求：\n' + instruction,
      5000
    );
    const next = ai ? normalizeAIDoc(parseAITree(ai) || (function () {
      const s = String(ai || '');
      const a = s.indexOf('{'), b = s.lastIndexOf('}');
      if (a < 0 || b <= a) return null;
      try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
    })()) : null;
    if (!next) return reply.code(502).send({ error: 'AI returned an invalid document' });
    return { content: next, source: 'ai' };
  });
}
