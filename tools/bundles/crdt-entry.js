import * as Y from 'yjs';
import {
  createYDoc as createYDocWith,
  hydrateYDoc as hydrateYDocWith,
  projectYDoc,
  syncDocToY as syncDocToYWith,
  toBase64,
  fromBase64
} from '../../shared/yjs-model.js';

export { Y, projectYDoc, toBase64, fromBase64 };

export function project(ydoc) {
  return projectYDoc(ydoc);
}

export function createDoc(content) {
  return createYDocWith(Y, content);
}
export function hydrateDoc(ydoc, content) {
  hydrateYDocWith(Y, ydoc, content);
}
export function syncDoc(ydoc, doc, origin) {
  syncDocToYWith(Y, ydoc, doc, origin);
}
