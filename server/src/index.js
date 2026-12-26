import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { createClerkClient, verifyToken } from '@clerk/backend';
import { DurableObject } from 'cloudflare:workers';
import {
  validateWhiteboardElement, MAX_MARKS, MAX_TREE_PATH_LENGTH, MAX_WORLD_COORDINATE
} from '../../js/core/WhiteboardElementValidation.js';
import { validateTreeElementSource } from './tree-source.mjs';
import { MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM } from '../../js/canvas/Camera.js';
import { joinElement } from '../../js/core/SharedElement.js';
import { authenticateRequest, getAllowedOrigins, getRoomId, isAllowedOrigin } from './auth.mjs';
import { consumeConnectTicket, handleApiRequest } from './api.mjs';

const MAX_WEBSOCKET_MESSAGE_BYTES = 5 * 1024 * 1024;
const MAX_MESSAGES_PER_MINUTE = 600;
const MAX_BYTES_PER_MINUTE = 64 * 1024 * 1024;
const MAX_ROOM_CONNECTIONS = 50;
// Presence (who is here, where their cursor is) is only relayed, never stored.
const MAX_PRESENCE_BYTES = 512;
const MAX_PRESENCE_PER_SECOND = 15;
const MAX_PRESENCE_NAME_LENGTH = 40;
const MAX_ELEMENTS = 10000;
const MAX_BOARD_BYTES = 25 * 1024 * 1024;
const MAX_ELEMENT_BYTES = 4 * 1024 * 1024;
// The stored document also holds what Yjs keeps for merging, such as the field names of deleted content.
const MAX_STORED_BYTES = 2 * MAX_BOARD_BYTES;
// SQLite rows in a Durable Object have a hard size cap (2 MB historically, 8 MB now), while a board
// may be 25 MB. Every stored update is therefore split into rows of at most this many bytes.
const STORAGE_CHUNK_BYTES = 1024 * 1024;
const COMPACT_AFTER_UPDATES = 100;
// Access changes are pushed to the room (`/_invalidate`), so the database is only re-read as a safety
// net: at most this stale while a socket is sending, and at every alarm while it is idle.
const ROLE_CACHE_MS = 15_000;
const ACCESS_RECHECK_MS = 5 * 60_000;
const STORAGE_RETRY_MS = 30_000;
const ARRAY_VALUE_PREFIX = '\u0000cpwb-array-v1:';
const ALLOWED_ELEMENT_TYPES = new Set([
  'rectangle', 'circle', 'ellipse', 'line', 'arrow', 'text', 'matrix', 'stack', 'queue',
  'pen', 'mermaid', 'markdown', 'tree', 'graph', 'image'
]);

function maxTextLength(key) {
  if (key === 'src') return MAX_ELEMENT_BYTES;      // image data URL; the element cap still applies
  return key === 'svgString' ? 2_000_000 : 1_000_000;
}

/**
 * Check the field names of an object. The limits must never be stricter than validateWhiteboardElement: the
 * client applies an edit that passes there right away, and refusing it here throws the user out of the board.
 */
function checkedFields(entries) {
  if (entries.length > MAX_MARKS) throw new Error('Whiteboard object field limit exceeded.');
  for (const [key] of entries) {
    if (['__proto__', 'constructor', 'prototype'].includes(key) || key.length > MAX_TREE_PATH_LENGTH) {
      throw new Error('Whiteboard field name is invalid.');
    }
  }
  return entries.filter(([, value]) => value !== undefined);      // the same as a missing field
}

/**
 * Yjs also accepts content that reading a map, list or text never returns: list items in a map, map entries or
 * formats in a text, several values under one key. It would be stored without being checked or counted.
 */
function rejectHiddenContent(type) {
  const list = [];
  for (let item = type._start; item; item = item.right) list.push(item);
  const entries = [...type._map.values()];
  const isMap = type instanceof Y.Map;
  const [expected, unexpected] = isMap ? [entries, list] : [list, entries];
  const contents = type instanceof Y.Text ? [Y.ContentString] : [Y.ContentAny, Y.ContentType];
  const isReadable = item => contents.includes(item.content.constructor) && (!isMap || item.length === 1);
  if (unexpected.some(item => !item.deleted) || expected.some(item => !item.deleted && !isReadable(item))) {
    throw new Error('Whiteboard contains hidden content.');
  }
}

function validatePlainJsonValue(value, depth = 0, key = '') {
  if (depth > 12) throw new Error('Whiteboard data nesting limit exceeded.');
  if (Array.isArray(value)) {
    if (value.length > 100000) throw new Error('Whiteboard list limit exceeded.');
    return value.map(child => validatePlainJsonValue(child, depth + 1, key));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(checkedFields(Object.entries(value))
      .map(([childKey, child]) => [childKey, validatePlainJsonValue(child, depth + 1, childKey)]));
  }
  if (typeof value === 'string') {
    if (value.length > maxTextLength(key)) {
      throw new Error('Whiteboard text limit exceeded.');
    }
    return value;
  }
  if (value === null || Number.isFinite(value) || typeof value === 'boolean') return value;
  throw new Error('Whiteboard contains an unsupported data value.');
}

function toPlainYValue(value, depth = 0, key = '') {
  if (depth > 12) throw new Error('Whiteboard data nesting limit exceeded.');
  if (value instanceof Y.AbstractType) rejectHiddenContent(value);
  if (value instanceof Y.Text) {
    const text = value.toString();
    if (text.length > maxTextLength(key)) throw new Error('Whiteboard text limit exceeded.');
    return text;
  }
  if (value instanceof Y.Array) {
    if (value.length > 100000) throw new Error('Whiteboard list limit exceeded.');
    return value.toArray().map(child => toPlainYValue(child, depth + 1, key));
  }
  if (Array.isArray(value)) {
    if (value.length > 100000) throw new Error('Whiteboard list limit exceeded.');
    return value.map(child => toPlainYValue(child, depth + 1, key));
  }
  if (typeof value === 'string' && value.startsWith(ARRAY_VALUE_PREFIX)) {
    const json = value.slice(ARRAY_VALUE_PREFIX.length);
    if (new TextEncoder().encode(json).byteLength > MAX_ELEMENT_BYTES) {
      throw new Error('Whiteboard value exceeds the size limit.');
    }
    let nesting = 0;
    let inString = false;
    let escaped = false;
    for (const char of json) {
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '[' || char === '{') {
        nesting++;
        if (nesting + depth > 12) throw new Error('Whiteboard data nesting limit exceeded.');
      } else if (char === ']' || char === '}') nesting--;
    }
    let parsed;
    try { parsed = JSON.parse(json); } catch { throw new Error('Whiteboard value is not valid JSON.'); }
    return validatePlainJsonValue(parsed, depth + 1, key);
  }
  if (value && typeof value === 'object') {
    const entries = value instanceof Y.Map ? [...value.entries()] : Object.entries(value);
    return Object.fromEntries(checkedFields(entries)
      .map(([childKey, child]) => [childKey, toPlainYValue(child, depth + 1, childKey)]));
  }
  if (typeof value === 'string') {
    if (value.length > maxTextLength(key)) throw new Error('Whiteboard text limit exceeded.');
    return value;
  }
  if (value === null || Number.isFinite(value) || typeof value === 'boolean') return value;
  throw new Error('Whiteboard contains an unsupported data value.');
}

function validateElement(id, shared) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !(shared instanceof Y.Map)) {
    throw new Error('Whiteboard element ID or record is invalid.');
  }
  const data = joinElement(toPlainYValue(shared));
  validateWhiteboardElement(data);
  if (data.type === 'tree') validateTreeElementSource(data);
  if (data.id !== id || !ALLOWED_ELEMENT_TYPES.has(data.type) ||
      ![data.x, data.y, data.width, data.height].every(Number.isFinite)) {
    throw new Error('Whiteboard element schema is invalid.');
  }
  const size = new TextEncoder().encode(JSON.stringify(data)).byteLength;
  if (size > MAX_ELEMENT_BYTES) throw new Error('Whiteboard element exceeds the size limit.');
  return size;
}

function validateDocumentMetadata(doc) {
  for (const name of doc.share.keys()) {
    if (name !== 'elements' && name !== 'meta') throw new Error('Unknown whiteboard document root.');
  }
  if (!doc.share.has('meta')) return;
  // share.get() returns an untyped placeholder until the root has been requested as a map.
  const metadata = doc.getMap('meta');
  rejectHiddenContent(metadata);
  if (metadata.size > 1) throw new Error('Whiteboard metadata is invalid.');
  for (const key of metadata.keys()) if (key !== 'camera') throw new Error('Unknown whiteboard metadata field.');
  if (!metadata.has('camera')) return;
  const camera = metadata.get('camera');
  if (!(camera instanceof Y.Map)) throw new Error('Whiteboard camera metadata is invalid.');
  const value = toPlainYValue(camera);
  if (Object.keys(value).sort().join(',') !== 'x,y,zoom' ||
      !Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.zoom) ||
      Math.abs(value.x) > MAX_WORLD_COORDINATE || Math.abs(value.y) > MAX_WORLD_COORDINATE ||
      value.zoom < MIN_CAMERA_ZOOM || value.zoom > MAX_CAMERA_ZOOM) {
    throw new Error('Whiteboard camera metadata is invalid.');
  }
}

/** One presence message: { name } once after connecting, { x, y } for the cursor, { gone: true } when it leaves. */
function parsePresence(payload) {
  if (payload.byteLength > MAX_PRESENCE_BYTES) throw new Error('Presence message exceeds the size limit.');
  const value = JSON.parse(new TextDecoder().decode(payload));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Presence message is invalid.');
  if (typeof value.name === 'string') {
    return { name: value.name.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, MAX_PRESENCE_NAME_LENGTH) };
  }
  if (value.gone === true) return { gone: true };
  if (Number.isFinite(value.x) && Number.isFinite(value.y)) {
    // Zoomed far out, a window reaches beyond the positions a board has. That is no reason to disconnect.
    const onBoard = Math.max(Math.abs(value.x), Math.abs(value.y)) <= MAX_WORLD_COORDINATE;
    return onBoard ? { x: value.x, y: value.y } : { gone: true };
  }
  throw new Error('Presence message is invalid.');
}

function presenceMessage(value) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 1);
  encoding.writeVarUint8Array(encoder, new TextEncoder().encode(JSON.stringify(value)));
  return encoding.toUint8Array(encoder);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function corsResponse(response, origin) {
  if (!origin || response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  headers.set('Access-Control-Max-Age', '600');
  headers.append('Vary', 'Origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function joinChunks(parts) {
  if (parts.length === 1) return parts[0];
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) { joined.set(part, offset); offset += part.byteLength; }
  return joined;
}

async function getSocketRole(env, attachment) {
  if (!env.DB) return null;
  const board = await env.DB.prepare(
    'SELECT owner_user_id FROM boards WHERE id = ? AND deleted_at IS NULL'
  ).bind(attachment.boardId).first();
  if (!board) return null;

  if (attachment.shareLinkId) {
    const link = await env.DB.prepare(
      `SELECT 1 AS valid FROM share_links
        WHERE id = ? AND board_id = ? AND revoked_at IS NULL AND expires_at > ?`
    ).bind(attachment.shareLinkId, attachment.boardId, Date.now()).first();
    return link ? 'viewer' : null;
  }

  if (board.owner_user_id === attachment.userId) return 'owner';
  const member = await env.DB.prepare(
    'SELECT role FROM board_members WHERE board_id = ? AND user_id = ?'
  ).bind(attachment.boardId, attachment.userId).first();
  return member?.role ?? null;
}

export class WhiteboardRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.sql = ctx.storage.sql;
    this.storageError = false;
    this.storageErrorAt = 0;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS update_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        is_last INTEGER NOT NULL,
        data BLOB NOT NULL
      )
    `);
    // Answered by the runtime without waking a hibernated room, so keep-alives cost nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.roleCache = new WeakMap();
    this.messageQueues = new WeakMap();
    this.updateRejected = false;
    this.doc = new Y.Doc();
    this.presenceRate = new WeakMap();
    this.dirtyElementIds = new Set();
    this.elementBytes = new Map();
    this.loadDocFromSqlite();
    this.bindDocumentEvents();
  }

  failStorage() {
    this.storageError = true;
    this.storageErrorAt = Date.now();
  }

  /** After a failed write: go on from what is stored. Not at once, or a lasting failure would throw everybody out again and again. */
  recoverStorage() {
    if (Date.now() - this.storageErrorAt < STORAGE_RETRY_MS) return false;
    try {
      this.restoreDocFromSqlite();
      this.storageError = false;
      return true;
    } catch (err) {
      this.failStorage();
      console.error('Whiteboard storage is still unavailable.', err);
      return false;
    }
  }

  loadDocFromSqlite() {
    this.updateCount = 0;
    this.storedBytes = 0;
    let parts = [];
    for (const row of this.sql.exec('SELECT is_last, data FROM update_chunks ORDER BY id ASC')) {
      parts.push(new Uint8Array(row.data));
      this.storedBytes += parts.at(-1).byteLength;
      if (!row.is_last) continue;
      Y.applyUpdate(this.doc, joinChunks(parts), this);
      parts = [];
      this.updateCount++;
    }
    this.measureStoredElements();
  }

  restoreDocFromSqlite() {
    this.doc.destroy();
    this.doc = new Y.Doc();
    this.dirtyElementIds.clear();
    this.elementBytes.clear();
    this.loadDocFromSqlite();
    this.bindDocumentEvents();
  }

  bindDocumentEvents() {
    const elements = this.doc.getMap('elements');
    elements.observeDeep(events => {
      for (const event of events) {
        if (event.path?.length) this.dirtyElementIds.add(String(event.path[0]));
        else for (const id of event.changes?.keys?.keys?.() || []) this.dirtyElementIds.add(String(id));
      }
    });
    this.doc.on('update', (update, origin) => {
      if (origin === this || this.storageError) return;
      let persisting = false;
      try {
        this.validateDirtyElements();
        if (update.byteLength > MAX_WEBSOCKET_MESSAGE_BYTES) throw new Error('Update limit exceeded.');
        this.checkStoredSize(update);
        persisting = true;
        this.saveUpdateToSqlite(update);
      } catch (err) {
        this.updateRejected = true;
        if (!persisting) {
          // Yjs has already applied the update in memory. Rebuild from the
          // durable log so rejected input cannot poison the room or evict peers.
          try {
            this.restoreDocFromSqlite();
            console.warn('Rejected invalid whiteboard update.', err);
            try { origin?.close(4001, 'Whiteboard update was rejected.'); } catch {}
            return;
          } catch (restoreError) {
            console.error('Unable to restore the last saved whiteboard state.', restoreError);
          }
        }
        // Never advertise an update that was not durably recorded. A failure
        // after validation indicates a storage/compaction problem, not bad input.
        this.failStorage();
        console.error('Failed to persist Yjs update; closing room sockets.', err);
        for (const ws of this.ctx.getWebSockets()) {
          try { ws.close(1011, 'Whiteboard storage is unavailable.'); } catch {}
        }
        return;
      }
      try {
        const boardId = origin?.deserializeAttachment?.()?.boardId;
        if (boardId) this.touchBoardActivity(boardId);
      } catch (err) {
        console.error('Unable to read whiteboard activity metadata.', err);
      }
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      syncProtocol.writeUpdate(encoder, update);
      const broadcastMessage = encoding.toUint8Array(encoder);
      this.broadcast(broadcastMessage, origin);
    });
  }

  validateDirtyElements() {
    const elements = this.doc.getMap('elements');
    rejectHiddenContent(elements);
    if (elements.size > MAX_ELEMENTS) throw new Error('Whiteboard element count limit exceeded.');
    for (const id of this.dirtyElementIds) {
      const element = elements.get(id);
      if (element === undefined) this.elementBytes.delete(id);
      else this.elementBytes.set(id, validateElement(id, element));
    }
    this.dirtyElementIds.clear();
    let total = 0;
    for (const size of this.elementBytes.values()) total += size;
    if (total > MAX_BOARD_BYTES) throw new Error('Whiteboard document size limit exceeded.');
    validateDocumentMetadata(this.doc);
  }

  /** Limits what is stored, which can grow far beyond the content that elementBytes counts. */
  checkStoredSize(update) {
    if (this.storedBytes + update.byteLength <= MAX_STORED_BYTES) return;
    // The update log also holds replaced content, so only the size after compaction counts.
    if (Y.encodeStateAsUpdate(this.doc).byteLength > MAX_STORED_BYTES) {
      throw new Error('Whiteboard storage limit exceeded.');
    }
  }

  /**
   * Rebuild the size index from stored data. Everything here was validated before it was saved, so a
   * record that no longer passes (for example after the validator became stricter) is only logged:
   * refusing to load would lock the owner out of the whole board.
   */
  measureStoredElements() {
    this.elementBytes.clear();
    for (const [id, element] of this.doc.getMap('elements').entries()) {
      try {
        this.elementBytes.set(id, validateElement(id, element));
      } catch (err) {
        console.warn(`Stored whiteboard element ${id} no longer validates.`, err);
      }
    }
    this.dirtyElementIds.clear();
  }

  insertUpdate(update) {
    for (let offset = 0; offset < update.byteLength || offset === 0; offset += STORAGE_CHUNK_BYTES) {
      const end = Math.min(offset + STORAGE_CHUNK_BYTES, update.byteLength);
      this.sql.exec('INSERT INTO update_chunks (is_last, data) VALUES (?, ?)',
        end === update.byteLength ? 1 : 0, update.slice(offset, end).buffer);
    }
  }

  saveUpdateToSqlite(update) {
    this.ctx.storage.transactionSync(() => this.insertUpdate(update));
    this.updateCount++;
    this.storedBytes += update.byteLength;
  }

  compactIfNeeded() {
    if (this.updateCount < COMPACT_AFTER_UPDATES && this.storedBytes <= MAX_STORED_BYTES) return;
    try {
      this.compactSqlite();
    } catch (err) {
      // The updates themselves are stored; compaction only saves space, so try again later.
      this.updateCount = Math.floor(COMPACT_AFTER_UPDATES / 2);
      console.error('Unable to compact whiteboard storage; will retry.', err);
    }
  }

  touchBoardActivity(boardId) {
    const now = Date.now();
    if (!this.env.DB || (this.lastBoardTouchAt && now - this.lastBoardTouchAt < 30_000)) return;
    this.lastBoardTouchAt = now;
    this.env.DB.prepare('UPDATE boards SET updated_at = MAX(updated_at, ?) WHERE id = ? AND deleted_at IS NULL')
      .bind(now, boardId).run()
      .catch(err => console.error('Unable to refresh whiteboard activity time.', err));
  }

  compactSqlite() {
    const state = Y.encodeStateAsUpdate(this.doc);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM update_chunks');
      this.insertUpdate(state);
    });
    this.updateCount = 1;
    this.storedBytes = state.byteLength;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/_invalidate') && request.method === 'POST') {
      let criteria;
      try { criteria = await request.json(); } catch { return new Response('Invalid request.', { status: 400 }); }
      for (const ws of this.ctx.getWebSockets()) {
        const attachment = ws.deserializeAttachment() || {};
        if (criteria.all ||
          (criteria.userId && attachment.userId === criteria.userId) ||
          (criteria.shareLinkId && attachment.shareLinkId === criteria.shareLinkId)) {
          try { ws.close(4001, 'Whiteboard access changed.'); } catch {}
        }
      }
      return new Response(null, { status: 204 });
    }

    if (url.pathname.endsWith('/_purge') && request.method === 'POST') {
      for (const ws of this.ctx.getWebSockets()) {
        try { ws.close(4001, 'Whiteboard was deleted.'); } catch {}
      }
      try {
        this.ctx.storage.transactionSync(() => this.sql.exec('DELETE FROM update_chunks'));
        this.doc.destroy();
        this.doc = new Y.Doc();
        this.updateCount = 0;
        this.storedBytes = 0;
        this.dirtyElementIds = new Set();
        this.elementBytes = new Map();
        this.storageError = false;
        this.bindDocumentEvents();
        await this.ctx.storage.deleteAlarm();
      } catch (err) {
        this.failStorage();
        console.error('Failed to purge deleted whiteboard content.', err);
        return new Response('Unable to purge room data.', { status: 500 });
      }
      return new Response(null, { status: 204 });
    }

    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('Expected websocket.', { status: 400 });
    }
    if (this.storageError && !this.recoverStorage()) return new Response('Whiteboard storage is unavailable.', { status: 503 });

    const boardId = request.headers.get('X-Whiteboard-Board');
    const role = request.headers.get('X-Whiteboard-Role');
    const userId = request.headers.get('X-Whiteboard-User') || null;
    const shareLinkId = request.headers.get('X-Whiteboard-Share') || null;
    if (!getRoomId(`/${boardId || ''}`) || !['owner', 'editor', 'viewer'].includes(role) ||
      (role === 'viewer' && !userId && !shareLinkId) || (role !== 'viewer' && !userId)) {
      return new Response('Invalid room access.', { status: 403 });
    }
    if (this.ctx.getWebSockets().length >= MAX_ROOM_CONNECTIONS) {
      return new Response('This whiteboard has reached its active connection limit.', { status: 429 });
    }

    const tags = [`board:${boardId}`];
    if (userId) tags.push(`user:${userId}`);
    if (shareLinkId) tags.push(`share:${shareLinkId}`);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, tags);
    server.serializeAttachment({
      boardId, userId, role, shareLinkId, peerId: crypto.randomUUID().slice(0, 8), name: '',
      rateWindowStartedAt: Date.now(), messageCount: 0, byteCount: 0
    });
    if (await this.ctx.storage.getAlarm() === null) {
      await this.ctx.storage.setAlarm(Date.now() + ACCESS_RECHECK_MS);
    }
    this.announcePeers();
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      const attachment = ws.deserializeAttachment();
      if (!attachment) {
        try { ws.close(4001, 'Whiteboard access changed.'); } catch {}
        continue;
      }
      try {
        const currentRole = await getSocketRole(this.env, attachment);
        if (!currentRole || currentRole !== attachment.role) ws.close(4001, 'Whiteboard access changed.');
      } catch {
        // Fail closed if the ACL database cannot be checked at revalidation time.
        try { ws.close(1011, 'Unable to confirm whiteboard access.'); } catch {}
      }
    }
    if (this.ctx.getWebSockets().length) await this.ctx.storage.setAlarm(Date.now() + ACCESS_RECHECK_MS);
  }

  /** Role of a socket, re-read from D1 at most every ROLE_CACHE_MS (one query per message would dominate latency). */
  async currentRole(ws, attachment) {
    const cached = this.roleCache.get(ws);
    if (cached && Date.now() - cached.checkedAt < ROLE_CACHE_MS) return cached.role;
    const role = await getSocketRole(this.env, attachment);
    this.roleCache.set(ws, { role, checkedAt: Date.now() });
    return role;
  }

  /**
   * Handlers may interleave while one awaits D1. Yjs updates that overtake each other would be parked as
   * "pending" and never acknowledged, so each socket's messages are processed strictly in order.
   */
  webSocketMessage(ws, message) {
    const previous = this.messageQueues.get(ws) || Promise.resolve();
    const next = previous.then(() => this.handleMessage(ws, message));
    this.messageQueues.set(ws, next.catch(() => {}));
    return next;
  }

  async handleMessage(ws, message) {
    if (ws.readyState !== 1) return;
    const bytes = message instanceof ArrayBuffer
      ? new Uint8Array(message)
      : ArrayBuffer.isView(message)
        ? new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
        : null;
    if (!bytes) {
      ws.close(1003, 'Binary messages are required.');
      return;
    }
    if (bytes.byteLength > MAX_WEBSOCKET_MESSAGE_BYTES) {
      ws.close(1009, 'Message too large.');
      return;
    }

    try {
      const attachment = ws.deserializeAttachment();
      if (attachment && bytes[0] === 1) {
        this.relayPresence(ws, attachment, bytes);
        return;
      }
      if (!attachment || !await this.checkMessageRate(ws, attachment, bytes.byteLength)) {
        ws.close(1008, 'Message rate limit exceeded.');
        return;
      }
      let currentRole;
      try { currentRole = await this.currentRole(ws, attachment); } catch (err) {
        // Not the client's fault, so not 1003: it tries again later.
        console.error('Unable to check whiteboard access.', err);
        ws.close(1011, 'Unable to confirm whiteboard access.');
        return;
      }
      if (!currentRole || currentRole !== attachment.role) {
        ws.close(4001, 'Whiteboard access changed.');
        return;
      }

      const decoder = decoding.createDecoder(bytes);
      const messageType = decoding.readVarUint(decoder);
      if (messageType === 0) {
        const syncMessageType = decoding.readVarUint(decoder);
        if (currentRole === 'viewer' && syncMessageType !== syncProtocol.messageYjsSyncStep1) {
          ws.close(1008, 'This whiteboard is read-only.');
          return;
        }
        const payload = decoding.readVarUint8Array(decoder);
        if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, 0);
          syncProtocol.writeSyncStep2(encoder, this.doc, payload);
          if (currentRole !== 'viewer') {
            encoding.writeVarUint(encoder, 0);
            syncProtocol.writeSyncStep1(encoder, this.doc);
          }
          ws.send(encoding.toUint8Array(encoder));
        } else if (syncMessageType === syncProtocol.messageYjsSyncStep2 ||
          syncMessageType === syncProtocol.messageYjsUpdate) {
          this.applyClientUpdate(ws, payload, syncMessageType);
        } else {
          ws.close(1003, 'Unknown synchronization message.');
        }
      } else {
        ws.close(1003, 'Unknown synchronization message.');
      }
    } catch (err) {
      console.error('Invalid WebSocket synchronization message.', err);
      try { ws.close(1003, 'Invalid synchronization message.'); } catch {}
    }
  }

  /**
   * Cursors do not count towards the edit limit; whatever exceeds their own limit is dropped. The ID comes
   * from the server, and the name is a label its owner chose. Read-only visitors are listed but stay silent.
   */
  relayPresence(ws, attachment, bytes) {
    const now = Date.now();
    const rate = this.presenceRate.get(ws);
    if (!rate || now - rate.startedAt >= 1000) this.presenceRate.set(ws, { startedAt: now, count: 1 });
    else if (++rate.count > MAX_PRESENCE_PER_SECOND) return;
    const decoder = decoding.createDecoder(bytes);
    decoding.readVarUint(decoder);
    const value = parsePresence(decoding.readVarUint8Array(decoder));
    if (attachment.role === 'viewer' && (value.name === undefined || !attachment.userId)) return;
    if (value.name === undefined) {
      this.broadcast(presenceMessage({ id: attachment.peerId, ...value }), ws);
    } else if (value.name !== attachment.name) {
      ws.serializeAttachment({ ...attachment, name: value.name });
      this.announcePeers();
    }
  }

  /** Tell everyone who else is in the room (after someone joins, leaves or gives a name). */
  announcePeers(leaving = null) {
    const sockets = this.ctx.getWebSockets().filter(ws => ws !== leaving && ws.readyState === 1);
    const peers = sockets.map(ws => {
      const { peerId, name, role } = ws.deserializeAttachment() || {};
      return { id: peerId, name: name || '', role };
    });
    sockets.forEach((ws, index) => {
      try { ws.send(presenceMessage({ peers: peers.filter((_, other) => other !== index) })); } catch {}
    });
  }

  /** Apply one client update. It is acknowledged only once everything in it is durably stored. */
  applyClientUpdate(ws, update, syncMessageType) {
    this.updateRejected = false;
    let incomplete;
    try {
      // Persisting and broadcasting happen synchronously in the document's 'update' listener.
      Y.applyUpdate(this.doc, update, ws);
    } finally {
      // Yjs keeps whatever builds on changes this room never saw. Left in the document, it would be compacted
      // into the database or sent to others, and every later edit would look incomplete as well.
      incomplete = Boolean(this.doc.store.pendingStructs || this.doc.store.pendingDs);
      if (incomplete) this.restoreDocFromSqlite();
      if (!this.updateRejected) this.compactIfNeeded();
    }
    if (this.updateRejected) return;       // the listener already closed the socket
    if (incomplete) {
      // Reconnecting makes the client send everything that is missing.
      ws.close(1012, 'Resynchronization required.');
      return;
    }
    // The client expects an acknowledgement for each update and each non-empty step 2, including
    // ones that change nothing here (for example a retry after a reconnect).
    if (syncMessageType === syncProtocol.messageYjsSyncStep2 && update.byteLength <= 2) return;
    const ack = encoding.createEncoder();
    encoding.writeVarUint(ack, 2);
    ws.send(encoding.toUint8Array(ack));
  }

  async checkMessageRate(ws, attachment, messageBytes) {
    const now = Date.now();
    if (now - attachment.rateWindowStartedAt >= 60_000) {
      attachment.rateWindowStartedAt = now;
      attachment.messageCount = 0;
      attachment.byteCount = 0;
    }
    attachment.messageCount++;
    attachment.byteCount = (attachment.byteCount || 0) + messageBytes;
    ws.serializeAttachment(attachment);
    return attachment.messageCount <= MAX_MESSAGES_PER_MINUTE && attachment.byteCount <= MAX_BYTES_PER_MINUTE;
  }

  webSocketClose(ws, code, reason) {
    // Complete the closing handshake; otherwise the browser waits and reports an abnormal closure.
    const reserved = code === 1005 || code === 1006 || code === 1015;
    try { ws.close(reserved ? 1000 : code, reason); } catch {}
    this.announcePeers(ws);
  }

  webSocketError(ws) {
    this.announcePeers(ws);
  }

  broadcast(bytes, except = null) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try { if (ws.readyState === 1) ws.send(bytes); } catch {}
    }
  }
}

async function handleWebSocket(request, env, boardId) {
  if (!request.headers.get('Origin') || !isAllowedOrigin(request.headers.get('Origin'), env)) {
    return new Response('Origin is not allowed.', { status: 403 });
  }
  if (!env.DB || !env.WHITEBOARD_ROOM) return new Response('Cloud storage is not configured.', { status: 503 });
  const url = new URL(request.url);
  const ticket = url.searchParams.get('ticket');
  const claims = await consumeConnectTicket(env, ticket, boardId);
  if (!claims) return new Response('Connection ticket is invalid or expired.', { status: 401 });

  const room = env.WHITEBOARD_ROOM.get(env.WHITEBOARD_ROOM.idFromName(boardId));
  // The room trusts these headers, so nothing of the visitor's own request is passed on.
  const headers = new Headers({ Upgrade: 'websocket', 'X-Whiteboard-Board': boardId, 'X-Whiteboard-Role': claims.role });
  if (claims.user_id) headers.set('X-Whiteboard-User', claims.user_id);
  if (claims.share_link_id) headers.set('X-Whiteboard-Share', claims.share_link_id);
  return room.fetch(new Request(request, { headers }));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const boardConnection = url.pathname.match(/^\/api\/boards\/([a-f0-9]{32})\/connect$/i);

    if (boardConnection && (request.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
      const boardId = boardConnection[1].toLowerCase();
      return handleWebSocket(request, env, boardId);
    }

    if (!url.pathname.startsWith('/api/')) return new Response('Not found.', { status: 404 });
    if (origin && !isAllowedOrigin(origin, env)) return new Response('Origin is not allowed.', { status: 403 });
    if (request.method === 'OPTIONS') {
      if (!origin || !getAllowedOrigins(env).has(origin)) return new Response('Origin is not allowed.', { status: 403 });
      return corsResponse(new Response(null, { status: 204 }), origin);
    }

    try {
      let userId = null;
      const anonymousShareAccess = url.pathname === '/api/share/access' && request.method === 'POST';
      if (!anonymousShareAccess) {
        const auth = await authenticateRequest(request, env, verifyToken);
        if (auth.error) return corsResponse(json({ error: auth.error.message }, auth.error.status), origin);
        userId = auth.userId;
      }
      const needsAccountLookup = request.method === 'POST' && /\/api\/boards\/[a-f0-9]{32}\/members$/i.test(url.pathname);
      const clerkClient = needsAccountLookup
        ? createClerkClient({ secretKey: env.CLERK_SECRET_KEY })
        : null;
      const response = await handleApiRequest(request, env, userId, clerkClient);
      return corsResponse(response, origin);
    } catch (err) {
      console.error('Whiteboard API request failed.', err);
      const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
      return corsResponse(json({ error: status < 500 ? err.message : 'The request could not be completed.' }, status), origin);
    }
  }
};
