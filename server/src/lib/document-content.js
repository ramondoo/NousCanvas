// Document content validation and text normalisation.
//
// These rules are shared by the HTTP API, the AI endpoints and the realtime
// layer, so they live in one place instead of being repeated per route.
import { MAX_DOC_NODES } from '../config.js';
import { isReservedKey } from './util.js';

/**
 * Structural check for a projected document: `{ rootId, nodes }` with a
 * reachable-looking root and safe node ids. Deep link checking is left to the
 * callers that need it (AI normalisation, cycle detection).
 */
export function validDocContent(content) {
  if (!content || typeof content !== 'object' || typeof content.rootId !== 'string') return false;
  if (content.rootId.length > 200 || isReservedKey(content.rootId)) return false;
  const nodes = content.nodes;
  if (!nodes || typeof nodes !== 'object') return false;
  const ids = Object.keys(nodes);
  if (!ids.length || ids.length > MAX_DOC_NODES) return false;
  if (!Object.prototype.hasOwnProperty.call(nodes, content.rootId)) return false;
  for (const id of ids) {
    // __proto__ / constructor / prototype as node ids would shadow object
    // internals when the map is rebuilt (server projection or browser state).
    if (id.length > 200 || isReservedKey(id)) return false;
    const node = nodes[id];
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  }
  const root = nodes[content.rootId];
  return !!root && typeof root === 'object';
}

/** Collapse Markdown decoration into a short, single-line node title. */
export function cleanMindmapText(value) {
  return String(value == null ? '' : value)
    .replace(/\r/g, '')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/[*_`~]/g, '')
    .trim()
    .slice(0, 120);
}
