// Per-document rooms and broadcast primitives.
//
// Kept independent of the WebSocket server so HTTP-side services (document
// deletion, snapshot commits, content saves) can notify connected clients without
// importing the socket layer (and without creating an import cycle).
// docId -> Map(roomKey -> { clientId, userId, name, color, selection, sockets })
export const rooms = new Map();

// Bumped whenever the canonical document is replaced (snapshot restore). Socket
// handlers drop deltas from connections that predate the current epoch and only
// accept them again after the client sends a full `yjs-sync`.
const roomEpochs = new Map();

/** Current replace-generation of a document room (0 before any restore). */
export function currentRoomEpoch(docId) {
  return roomEpochs.get(docId) || 0;
}

/** Start a new replace-generation and return it. */
export function bumpRoomEpoch(docId) {
  const next = currentRoomEpoch(docId) + 1;
  roomEpochs.set(docId, next);
  return next;
}

/** The presence map for a document, created on first use. */
export function roomFor(docId) {
  if (!rooms.has(docId)) rooms.set(docId, new Map());
  return rooms.get(docId);
}

/** Send one JSON message to a socket, ignoring closed/broken sockets. */
export function wsSend(socket, obj) {
  try { socket.send(JSON.stringify(obj)); } catch {}
}

/** Broadcast one JSON message to every socket in a document room. */
export function broadcastToDoc(docId, obj) {
  const s = JSON.stringify(obj);
  const room = rooms.get(docId);
  if (!room) return;
  for (const u of room.values()) for (const sock of u.sockets) { try { sock.send(s); } catch {} }
}

/** The presence message for a document (who is online and what they selected). */
export function presencePayload(docId) {
  const room = rooms.get(docId);
  return {
    type: 'presence',
    docId,
    users: room ? [...room.values()].map((u) => ({ clientId: u.clientId, userId: u.userId, name: u.name, color: u.color, selection: u.selection || null })) : []
  };
}

/** Re-broadcast the current presence list for a document. */
export function broadcastPresence(docId) {
  broadcastToDoc(docId, presencePayload(docId));
}

/**
 * Notify a room and close its sockets. Closing avoids a deleted document being
 * resurrected by a late Yjs update from an old tab.
 */
export function closeRoom(docId, notice) {
  const room = rooms.get(docId);
  if (!room) return;
  for (const user of room.values()) {
    for (const socket of user.sockets) {
      if (notice) try { wsSend(socket, notice); } catch {}
      try { socket.close(); } catch {}
    }
  }
  rooms.delete(docId);
}
