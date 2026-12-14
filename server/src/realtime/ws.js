// WebSocket endpoint: presence plus the Yjs sync protocol, one room per document.
import * as Y from 'yjs';
import { WebSocketServer } from 'ws';
import { MAX_WS_PAYLOAD, MAX_YJS_UPDATE_B64 } from '../config.js';
import { currentRevision, readDocument } from '../db.js';
import { sessionToken, userFromCookie } from '../auth/session.js';
import { publicUser } from '../auth/roles.js';
import { logError } from '../lib/logger.js';
import { docAccessFor } from '../services/access.js';
import { wsOriginAllowed } from '../security/host.js';
import { broadcastPresence, currentRoomEpoch, roomFor, rooms, wsSend } from './bus.js';
import {
  applyClientYUpdate,
  b64,
  ensureYDoc,
  hydrateYDocIfMissing,
  updateHasYState
} from './crdt.js';

/**
 * A busy port otherwise surfaces as an unhandled 'error' event on the
 * WebSocketServer (it shares the HTTP server), which buries the real cause in a
 * stack trace. Explain the two fixes instead and exit with a normal status code.
 */
function explainListenError(err) {
  if (!err) return;
  const usedPort = String(process.env.PORT || 8787);
  if (err.code === 'EADDRINUSE') {
    console.error('[nouscanvas] port ' + usedPort + ' is already in use.');
    console.error('  hint: see what holds it with `lsof -nP -iTCP:' + usedPort + ' -sTCP:LISTEN`,');
    console.error('        stop that process, or start on another port: PORT=8788 npm start');
    process.exit(1);
  }
  if (err.code === 'EACCES') {
    console.error('[nouscanvas] no permission to listen on port ' + usedPort + ' (ports < 1024 need root).');
    console.error('  hint: use an unprivileged port, e.g. PORT=8787 npm start');
    process.exit(1);
  }
  console.error('[nouscanvas] server error: ' + (err && err.message ? err.message : err));
}

/** Attach the collaboration socket to a listening Fastify app. */
export function attachWebSocket(app) {
  const wss = new WebSocketServer({
    server: app.server,
    path: '/ws',
    // A Yjs update is normally a few KB; 1 MiB is already generous and stops an
    // authenticated client from buffering 100 MiB frames in memory.
    maxPayload: MAX_WS_PAYLOAD,
    perMessageDeflate: false
  });
  app.server.on('error', explainListenError);
  wss.on('error', explainListenError);

  wss.on('connection', (socket, req) => {
    const origin = req.headers && req.headers.origin;
    // Browsers always send Origin for WebSockets, so requiring it to match the
    // site defeats cross-site WebSocket hijacking even if the cookie policy
    // changes. Non-browser clients (smoke tests, sync tools) send no Origin.
    if (origin && !wsOriginAllowed(origin, req)) {
      try { socket.close(4403, 'origin not allowed'); } catch {}
      return;
    }
    const user = userFromCookie(sessionToken(req.headers && req.headers.cookie));
    if (!user) { try { socket.close(4401, 'authentication required'); } catch {} return; }
    socket.isAlive = true;
    socket.on('pong', () => { socket.isAlive = true; });
    let cid = null, roomKey = null, currentDoc = null, joinedEpoch = 0;
    const connId = 'k' + Math.random().toString(36).slice(2, 10);

    function leaveRoom() {
      if (!currentDoc || !roomKey) return;
      const room = rooms.get(currentDoc);
      if (!room) return;
      const u = room.get(roomKey);
      if (u) {
        u.sockets.delete(socket);
        if (u.sockets.size === 0) room.delete(roomKey);
        if (room.size === 0) rooms.delete(currentDoc);
      }
      broadcastPresence(currentDoc);
      currentDoc = null; roomKey = null;
    }

    socket.on('message', (raw) => {
      let msg; try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === 'join') {
        const docId = String(msg.docId || '');
        const access = docAccessFor(user.id, docId);
        if (!access) { wsSend(socket, { type: 'error', error: 'no access to this document' }); try { socket.close(4403, 'forbidden'); } catch {} return; }
        if (currentDoc && currentDoc !== docId) leaveRoom();
        currentDoc = docId;
        joinedEpoch = currentRoomEpoch(docId);
        cid = String(msg.clientId || '').slice(0, 64) || ('c' + Math.random().toString(36).slice(2));
        roomKey = user.id + ':' + cid;
        const room = roomFor(docId);
        const existing = room.get(roomKey);
        // Only a hex colour is accepted: the value is rebroadcast and applied to
        // CSS in every member's browser, so arbitrary strings must not pass.
        const rawColor = String(msg.color || '');
        const color = /^#[0-9a-f]{3,8}$/i.test(rawColor) ? rawColor.toLowerCase() : '#2563eb';
        if (existing) { existing.sockets.add(socket); existing.name = user.username; existing.color = color; }
        else room.set(roomKey, { clientId: cid, userId: user.id, name: user.username, color, selection: null, sockets: new Set([socket]) });
        wsSend(socket, { type: 'welcome', clientId: cid, connId, docId, role: access.role, user: publicUser(user), revision: currentRevision(docId) });
        broadcastPresence(docId);
      } else if (msg.type === 'presence' && currentDoc && roomKey) {
        const room = rooms.get(currentDoc);
        const u = room && room.get(roomKey);
        if (u) {
          const sel = msg.selection;
          // `iid` is the instance the peer clicked (root, root#0, …); keep it so
          // receivers can highlight that copy instead of the first matching one.
          const iidRaw = String((sel && sel.iid) || '');
          const iid = /^[A-Za-z0-9#_-]{1,120}$/.test(iidRaw) ? iidRaw : '';
          u.selection = (sel && sel.nodeId)
            ? { nodeId: String(sel.nodeId).slice(0, 120), iid, text: String(sel.text || '').slice(0, 80) }
            : null;
          broadcastPresence(currentDoc);
        }
      } else if ((msg.type === 'yjs-sync' || msg.type === 'yjs-update') && currentDoc) {
        let update;
        const rawUpdate = typeof msg.update === 'string' ? msg.update : '';
        if (rawUpdate.length > MAX_YJS_UPDATE_B64) {
          wsSend(socket, { type: 'error', error: 'update too large' });
          try { socket.close(1009, 'update too large'); } catch {}
          return;
        }
        try { update = Buffer.from(rawUpdate, 'base64'); } catch { return; }
        // A delta computed before a restore may resurrect replaced content.
        // Drop it; the client's next yjs-sync re-establishes the new epoch.
        if (msg.type === 'yjs-update' && joinedEpoch !== currentRoomEpoch(currentDoc)) return;
        if (msg.type === 'yjs-sync') joinedEpoch = currentRoomEpoch(currentDoc);
        try {
          // First sync with no local CRDT state: hydrate the server from SQLite.
          // Note: an empty Y.Doc encodes to a non-empty 2-byte update, so inspect
          // the decoded update rather than only checking update.length.
          if (!updateHasYState(update)) {
            const row = readDocument(currentDoc);
            if (row.content && row.content.rootId) hydrateYDocIfMissing(currentDoc, row.content);
          }
          if (update.length) applyClientYUpdate(currentDoc, update, connId);
          const y = ensureYDoc(currentDoc);
          if (msg.type === 'yjs-sync') {
            wsSend(socket, { type: 'yjs-state', docId: currentDoc, update: b64(Y.encodeStateAsUpdate(y)), revision: currentRevision(currentDoc) });
          }
          if (msg.seq != null) wsSend(socket, { type: 'yjs-ack', docId: currentDoc, seq: msg.seq });
        } catch (e) {
          logError(e);
        }
      }
    });
    socket.on('close', leaveRoom);
    socket.on('error', () => {});
  });

  // Drop sockets that stopped answering pings so a half-open connection cannot
  // keep a presence entry (and its buffers) alive forever.
  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) { try { client.terminate(); } catch {} continue; }
      client.isAlive = false;
      try { client.ping(); } catch {}
    }
  }, 30000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();
  wss.on('close', () => clearInterval(heartbeat));
  return wss;
}
