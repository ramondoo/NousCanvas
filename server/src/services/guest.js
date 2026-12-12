// Guest sandbox (the /try page).
//
// A guest is an ordinary `users` row flagged is_guest with an expiry, so every
// existing permission path (requireDoc, WS join, snapshots, content) keeps working
// unchanged. What differs is deliberate: no invitations, no uploads, no AI spend,
// a small document budget, and the whole sandbox is deleted when it expires.
import crypto from 'node:crypto';
import {
  GUEST_AI_ENABLED,
  GUEST_MAX_DOCS,
  GUEST_TTL_HOURS,
  adminEmails,
  guestTtlMs,
  unverifiedTtlMs
} from '../config.js';
import { db } from '../db.js';
import { makePassword } from '../auth/passwords.js';
import { normalizeLang } from '../lib/lang.js';
import { newId } from '../lib/util.js';
import { deleteDocumentData } from './documents.js';

/** True for a sandbox account. */
export function isGuest(user) {
  return !!(user && user.isGuest);
}

/** Client-facing sandbox limits and expiry (null for real accounts). */
export function guestMeta(user) {
  if (!isGuest(user)) return null;
  return {
    enabled: true,
    expiresAt: user.guestExpiresAt || null,
    ttlHours: GUEST_TTL_HOURS,
    maxDocs: GUEST_MAX_DOCS,
    ai: GUEST_AI_ENABLED
  };
}

/** One shared 403 for everything a sandbox must not consume (cost / abuse). */
export function guestBlocked(reply, user, what) {
  if (!isGuest(user)) return false;
  reply.code(403).send({
    error: (what || 'this feature') + ' is not available in the guest sandbox',
    code: 'guest_restricted'
  });
  return true;
}

/**
 * UI language for server-generated sandbox data. An explicit body.lang (the web
 * client sends it) wins; otherwise the first Accept-Language entry decides.
 * Defaults to English, matching the UI fallback for non-Chinese browsers.
 */
export function guestLang(req, explicit) {
  const forced = String(explicit || '').trim().toLowerCase();
  if (forced === 'zh' || forced === 'en') return forced;
  const header = String((req && req.headers && req.headers['accept-language']) || '');
  const first = header.split(',')[0].trim().toLowerCase();
  return /^zh(?:[-_]|$)/.test(first) ? 'zh' : 'en';
}

/** A starter tree so /try opens on something meaningful instead of a root. */
export function guestStarterContent(lang) {
  const zh = lang === 'zh';
  const text = zh ? {
    root: '试用 Nous Canvas',
    canvas: '无限画布',
    focus: '引用与聚焦',
    history: '历史与协作',
    tab: 'Tab 新增子节点',
    enter: 'Enter 新增同级节点',
    dbl: '双击节点聚焦分支',
    undo: 'Ctrl/⌘+Z 撤销 · Ctrl/⌘+⇧+Z 重做',
    tagCanvas: '画布',
    tagInteraction: '交互',
    post: '这是试用沙盒：过期后数据会自动删除，注册账号即可长期保存。\n\n'
      + '· 双击节点聚焦分支\n· Tab / Enter 新增节点\n· Shift+Tab 添加引用\n· 右键查看更多操作'
  } : {
    root: 'Try Nous Canvas',
    canvas: 'Infinite canvas',
    focus: 'References & focus',
    history: 'History & collaboration',
    tab: 'Tab adds a child node',
    enter: 'Enter adds a sibling',
    dbl: 'Double-click a node to focus its branch',
    undo: 'Ctrl/⌘+Z undo · Ctrl/⌘+⇧+Z redo',
    tagCanvas: 'Canvas',
    tagInteraction: 'Interaction',
    post: 'This is a trial workspace: it is deleted when the countdown ends. Create an account to keep it.\n\n'
      + '· Double-click a node to focus its branch\n· Tab / Enter add nodes\n· Shift+Tab adds a reference\n· Right-click for more actions'
  };
  const nodes = {};
  const add = (id, parentId, label, extra) => {
    nodes[id] = Object.assign(
      { id, parentId, text: label, post: '', tags: [], children: [], refs: [], collapsed: false },
      extra || {}
    );
  };
  add('root', null, text.root);
  add('n1', 'root', text.canvas);
  add('n2', 'root', text.focus);
  add('n3', 'root', text.history);
  add('n11', 'n1', text.tab);
  add('n12', 'n1', text.enter);
  add('n21', 'n2', text.dbl);
  add('n31', 'n3', text.undo);
  nodes.root.children = ['n1', 'n2', 'n3'];
  nodes.n1.children = ['n11', 'n12'];
  nodes.n2.children = ['n21'];
  nodes.n3.children = ['n31'];
  // A reference instance (dashed node) is the hardest feature to discover, so the
  // starter document demonstrates it directly.
  nodes.n2.refs = ['n31'];
  nodes.n1.tags = [text.tagCanvas];
  nodes.n2.tags = [text.tagInteraction];
  nodes.root.post = text.post;
  return { rootId: 'root', nodes };
}

/**
 * Create a sandbox account. Guests get an address in the reserved .invalid TLD:
 * it can never receive mail and can never collide with a real registration.
 */
export function createGuestUser(lang) {
  const now = Date.now();
  const expiresAt = now + guestTtlMs();
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = newId('u_guest_');
    const email = 'guest-' + crypto.randomBytes(8).toString('hex') + '@guest.invalid';
    const username = (lang === 'zh' ? '来访者 ' : 'Guest ') + crypto.randomBytes(3).toString('hex').toUpperCase();
    const pw = makePassword(crypto.randomBytes(18).toString('hex'));
    try {
      db.prepare(
        `INSERT INTO users (id, email, username, password_hash, password_salt, created_at,
                            email_verified, email_verified_at, is_guest, guest_expires_at, lang)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?)`
      ).run(id, email, username, pw.hash, pw.salt, now, now, expiresAt, lang);
      return { id, email, username, isGuest: true, guestExpiresAt: expiresAt, lang };
    } catch (e) {
      // Username/email collision is astronomically unlikely; retry rather than fail.
      if (attempt === 4) throw e;
    }
  }
  throw new Error('could not create guest account');
}

/**
 * Move a sandbox's documents onto a real account after sign-in, then remove the
 * sandbox. Without this, a visitor who edits in /try and then logs into an
 * existing account would lose those drafts when the sandbox expires.
 *
 * The guest id comes from the request's own session cookie, so a login can only
 * claim documents this browser created; the account id is the identity that just
 * authenticated. Snapshots keep their stored author_name, so history stays
 * readable after the sandbox row is gone.
 */
export function claimGuestDocuments(guestId, accountId) {
  if (!guestId || !accountId || guestId === accountId) return 0;
  const guest = db.prepare('SELECT id FROM users WHERE id = ? AND is_guest = 1').get(guestId);
  if (!guest) return 0;
  const docs = db.prepare('SELECT id FROM documents WHERE owner_id = ?').all(guestId);
  const now = Date.now();
  db.exec('BEGIN');
  try {
    for (const doc of docs) {
      db.prepare('UPDATE documents SET owner_id = ? WHERE id = ?').run(accountId, doc.id);
      // Upsert: if the account was somehow already a member, it must become owner.
      db.prepare(
        `INSERT INTO document_members (document_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(document_id, user_id) DO UPDATE SET role = 'owner'`
      ).run(doc.id, accountId, 'owner', now);
    }
    // Drop every remaining trace of the sandbox identity (owner memberships of
    // the moved documents, other memberships, pending upgrade, sessions, ...).
    db.prepare('DELETE FROM document_members WHERE user_id = ?').run(guestId);
    db.prepare('DELETE FROM guest_upgrades WHERE user_id = ?').run(guestId);
    db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(guestId);
    db.prepare('DELETE FROM oauth_accounts WHERE user_id = ?').run(guestId);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(guestId);
    db.prepare('DELETE FROM users WHERE id = ?').run(guestId);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
  return docs.length;
}

/** Delete every expired sandbox and everything it owns. */
export function sweepGuests(now) {
  const at = Number(now) || Date.now();
  const rows = db.prepare('SELECT id FROM users WHERE is_guest = 1 AND guest_expires_at IS NOT NULL AND guest_expires_at <= ?').all(at);
  let removed = 0;
  for (const row of rows) {
    const owned = db.prepare('SELECT id FROM documents WHERE owner_id = ?').all(row.id);
    for (const doc of owned) {
      try { deleteDocumentData(doc.id); } catch {}
    }
    // A remaining membership would belong to someone else's document: drop only the row.
    db.prepare('DELETE FROM document_members WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM guest_upgrades WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM oauth_accounts WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
    removed++;
  }
  return removed;
}

/**
 * Turn a sandbox into a real account in place, so every document, snapshot and
 * membership it already has stays attached to the same user id.
 */
export function applyGuestUpgrade(userId, email, username, password, verified, lang) {
  const pw = makePassword(password);
  const now = Date.now();
  db.prepare(
    `UPDATE users SET email = ?, username = ?, password_hash = ?, password_salt = ?,
                      password_set = 1, is_guest = 0, guest_expires_at = NULL,
                      email_verified = ?, email_verified_at = ?, unverified_expires_at = ?,
                      lang = COALESCE(?, lang)
     WHERE id = ?`
  ).run(email, username, pw.hash, pw.salt, verified ? 1 : 0, verified ? now : null,
    verified ? null : now + unverifiedTtlMs(), normalizeLang(lang), userId);
  db.prepare('DELETE FROM guest_upgrades WHERE user_id = ?').run(userId);
  return {
    id: userId, email, username, isGuest: false,
    emailVerified: !!verified,
    isAdmin: adminEmails.has(email),
    unverifiedExpiresAt: verified ? null : now + unverifiedTtlMs()
  };
}

/** Number of documents a sandbox owns (its storage budget). */
export function guestDocCount(userId) {
  const row = db.prepare(
    "SELECT count(*) AS c FROM documents d JOIN document_members m ON m.document_id = d.id WHERE m.user_id = ? AND m.role = 'owner'"
  ).get(userId);
  return row ? row.c : 0;
}