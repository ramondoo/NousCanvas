// Document, membership and upload routes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GUEST_MAX_DOCS, MAX_DOCUMENTS_PER_USER, mailConfigured, uploadsDir } from '../config.js';
import { db } from '../db.js';
import { requireUser } from '../auth/session.js';
import { sendInvitationEmail } from '../auth/mail.js';
import { publicBase } from '../security/host.js';
import { normalizeLang, requestLang } from '../lib/lang.js';
import { docAccessFor, requireDoc } from '../services/access.js';
import {
  createDocument,
  deleteDocumentData,
  documentPayload,
  listDocuments,
  putDocumentContent
} from '../services/documents.js';
import { guestBlocked, guestDocCount, isGuest } from '../services/guest.js';
import { uploadResponse } from '../services/uploads.js';
import { normalizeEmail } from '../lib/util.js';

const INVITE_TOKEN = /^[a-f0-9]{32,64}$/;

/** Opaque, unguessable id for the shareable invitation link. */
function newInviteToken() {
  return crypto.randomBytes(24).toString('hex');
}

export function registerDocumentRoutes(app) {
  app.get('/api/documents', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    return { documents: listDocuments(user.id) };
  });

  app.post('/api/documents', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    // Sandboxes get a small budget so a guest account cannot be used as free storage.
    const owned = guestDocCount(user.id);
    const cap = isGuest(user) ? GUEST_MAX_DOCS : MAX_DOCUMENTS_PER_USER;
    if (owned >= cap) {
      return reply.code(409).send({
        error: isGuest(user)
          ? 'guest sandbox document limit reached (max ' + GUEST_MAX_DOCS + '); create an account for unlimited documents'
          : 'document limit reached (max ' + MAX_DOCUMENTS_PER_USER + ')',
        code: isGuest(user) ? 'guest_doc_limit' : 'doc_limit'
      });
    }
    const title = String((req.body && req.body.title) || '').trim().slice(0, 120) || 'New Document';
    return { document: createDocument(user.id, title), documents: listDocuments(user.id) };
  });

  app.patch('/api/documents/:docId', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId, true);
    if (!access) return;
    const title = String((req.body && req.body.title) || '').trim().slice(0, 120);
    if (!title) return reply.code(400).send({ error: 'title required' });
    db.prepare('UPDATE documents SET title = ? WHERE id = ?').run(title, docId);
    return { ok: true, id: docId, title };
  });

  app.delete('/api/documents/:docId', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId, true);
    if (!access) return;
    deleteDocumentData(docId);
    return { ok: true, id: docId, documents: listDocuments(access.user.id) };
  });

  app.get('/api/documents/:docId/content', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    return documentPayload(docId, access, '未命名');
  });

  app.put('/api/documents/:docId/content', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    return putDocumentContent(req, reply, docId);
  });

  app.get('/api/documents/:docId/members', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    const members = db.prepare(
      `SELECT u.id, u.email, u.username, m.role, m.created_at AS createdAt
       FROM document_members m JOIN users u ON u.id = m.user_id
       WHERE m.document_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, u.username`
    ).all(docId);
    // Pending invites are owner-only. Older rows may predate shareable links, so
    // fill in a token on first read instead of hiding the copy button.
    const pending = db.prepare(
      'SELECT email, role, token, created_at AS createdAt FROM document_invites WHERE document_id = ? AND accepted_at IS NULL ORDER BY created_at DESC'
    ).all(docId);
    for (const invite of pending) {
      if (!invite.token) {
        invite.token = newInviteToken();
        db.prepare('UPDATE document_invites SET token = ? WHERE document_id = ? AND email = ?')
          .run(invite.token, docId, invite.email);
      }
    }
    // Only the owner may see member addresses; editors see names and roles.
    // A sandbox owner sees its own placeholder address only as a masked value,
    // because @guest.invalid is not a real mailbox.
    const isOwner = access.role === 'owner';
    const visibleEmail = (email) => (isOwner && email && !/@guest\.invalid$/i.test(email) ? email : null);
    return {
      members: members.map((m) => ({ ...m, email: visibleEmail(m.email) })),
      invites: isOwner ? pending : [],
      role: access.role
    };
  });

  app.post('/api/documents/:docId/invites', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId, true);
    if (!access) return;
    // A sandbox is single-user by design: nothing to share it with yet.
    if (guestBlocked(reply, access.user, 'inviting members')) return;
    const email = normalizeEmail(req.body && req.body.email);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply.code(400).send({ error: 'invalid email' });
    if (email === access.user.email.toLowerCase()) return reply.code(400).send({ error: 'cannot invite yourself' });
    const user = db.prepare('SELECT id, email, username FROM users WHERE email = ?').get(email);
    if (user) {
      const already = db.prepare('SELECT 1 FROM document_members WHERE document_id = ? AND user_id = ?').get(docId, user.id);
      if (already) return reply.code(409).send({ error: 'already a member' });
      db.prepare("INSERT INTO document_members (document_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").run(docId, user.id, Date.now());
      return { ok: true, status: 'added', member: { id: user.id, email: user.email, username: user.username, role: 'editor' } };
    }
    const token = newInviteToken();
    db.prepare(
      `INSERT INTO document_invites (document_id, email, role, invited_by, created_at, accepted_at, token)
       VALUES (?, ?, 'editor', ?, ?, NULL, ?)
       ON CONFLICT(document_id, email) DO UPDATE SET role = 'editor', invited_by = excluded.invited_by,
         created_at = excluded.created_at, accepted_at = NULL, token = COALESCE(token, excluded.token)`
    ).run(docId, email, access.user.id, Date.now(), token);
    // Re-inviting the same address keeps its existing link alive; the stored
    // token is the one the invitee may already hold.
    const stored = db.prepare('SELECT token FROM document_invites WHERE document_id = ? AND email = ?')
      .get(docId, email);
    const invitePath = '/?invite=' + (stored && stored.token ? stored.token : token);

    // The invitee has no account yet: mail them a link in the inviter's language.
    // The invite row is already stored, so a mail failure must not fail the invite.
    let emailSent = false;
    let devInviteUrl;
    const mailReady = mailConfigured() || process.env.NODE_ENV !== 'production';
    if (mailReady) {
      try {
        const doc = db.prepare('SELECT title FROM documents WHERE id = ?').get(docId);
        const inviter = access.user.username || access.user.email;
        // The inviter's current UI language (sent by the sharing panel) wins;
        // the stored account language is the fallback for API callers.
        const lang = normalizeLang(req.body && req.body.lang) ||
          normalizeLang(access.user.lang) || requestLang(req);
        const delivery = await sendInvitationEmail(
          email, inviter, (doc && doc.title) || 'Nous Canvas',
          publicBase(req) + invitePath, lang
        );
        emailSent = !!(delivery.sent || delivery.devUrl);
        if (delivery.devUrl) devInviteUrl = delivery.devUrl;
      } catch (e) {
        req.log.error(e);
      }
    }
    const out = { ok: true, status: 'invited', email, invitePath, emailSent };
    if (devInviteUrl) out.devInviteUrl = devInviteUrl;
    return out;
  });

  // Public (token-gated) lookup used by the landing page to prefill the invited
  // address. The token itself is the capability; no account is required.
  app.get('/api/invites/:token', async (req, reply) => {
    const token = String(req.params.token || '');
    if (!INVITE_TOKEN.test(token)) return reply.code(404).send({ error: 'not found' });
    const row = db.prepare(
      `SELECT i.email, i.role, i.document_id AS docId, i.accepted_at AS acceptedAt,
              d.title AS docTitle, u.username AS inviter
       FROM document_invites i
       LEFT JOIN documents d ON d.id = i.document_id
       LEFT JOIN users u ON u.id = i.invited_by
       WHERE i.token = ?`
    ).get(token);
    if (!row || row.acceptedAt) return reply.code(404).send({ error: 'not found' });
    const hasAccount = !!db.prepare('SELECT 1 FROM users WHERE email = ?').get(row.email);
    return {
      email: row.email,
      role: row.role,
      docId: row.docId,
      docTitle: row.docTitle || '',
      inviter: row.inviter || '',
      hasAccount
    };
  });

  app.post('/api/documents/:docId/upload', async (req, reply) => {
    const docId = String(req.params.docId || '');
    const access = requireDoc(req, reply, docId);
    if (!access) return;
    // Uploads land on disk and are billed to the instance: not for sandboxes.
    if (guestBlocked(reply, access.user, 'uploading files')) return;
    return uploadResponse(reply, docId, access.user, req.body);
  });

  app.get('/uploads/:file', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    const file = path.basename(String(req.params.file || ''));
    const full = path.join(uploadsDir, file);
    if (!file || !fs.existsSync(full)) return reply.code(404).send({ error: 'not found' });
    const upload = db.prepare('SELECT document_id FROM uploads WHERE id = ?').get(file);
    if (!upload) return reply.code(404).send({ error: 'not found' });
    if (!docAccessFor(user.id, upload.document_id)) return reply.code(403).send({ error: 'no access to this image' });
    const ext = path.extname(file).toLowerCase();
    const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
    reply.type(types[ext] || 'application/octet-stream');
    if (ext === '.svg') {
      // An SVG is a document: on direct navigation it would run script in this
      // origin. A sandboxing CSP neutralises that while <img src> still renders it.
      reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      reply.header('Content-Disposition', 'inline; filename="' + file.replace(/[^\w.-]/g, '_') + '"');
    }
    return reply.send(fs.createReadStream(full));
  });
}
