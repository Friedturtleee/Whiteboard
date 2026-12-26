import { getUserId, hex } from './auth.mjs';

const MAX_BODY_BYTES = 32 * 1024;
const MAX_TITLE_LENGTH = 80;
const MAX_BOARDS_PER_USER = 500;
// Anybody can make up as many sync codes as they like, so new boards are limited per network as well.
const MAX_NEW_BOARDS_PER_DAY = 30;
const BOARD_LIST_PAGE_SIZE = 200;
const MAX_BOARD_LIST_OFFSET = 1_000_000;
const MAX_LINKS_PER_BOARD = 100;
const LINK_ROLES = ['editor', 'viewer'];
const TICKET_LIFETIME_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LINK_LIFETIME_MS = 90 * DAY_MS;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }
  });
}

function error(message, status = 400) {
  return json({ error: message }, status);
}

function hasDatabase(env) {
  return env?.DB && typeof env.DB.prepare === 'function';
}

function randomToken(byteLength = 32) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function randomId() {
  return hex(crypto.getRandomValues(new Uint8Array(16)));
}

async function hashToken(value, secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('TICKET_HASH_SECRET is not configured.');
  }
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value)));
}

async function readJson(request) {
  const declaredLength = Number(request.headers.get('Content-Length') || 0);
  if (declaredLength > MAX_BODY_BYTES) return { error: error('Request body is too large.', 413) };
  const chunks = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        return { error: error('Request body is too large.', 413) };
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object.');
    return { value };
  } catch {
    return { error: error('Invalid JSON body.') };
  }
}

async function getOwnBoard(env, boardId, userId) {
  return env.DB.prepare(
    'SELECT id, title, created_at, updated_at, cleanup_pending FROM boards WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL'
  ).bind(boardId, userId).first();
}

async function createTicket(env, { boardId, userId = null, role, shareLinkId = null }) {
  const ticket = randomToken();
  const now = Date.now();
  const tokenHash = await hashToken(ticket, env.TICKET_HASH_SECRET);
  await env.DB.prepare('DELETE FROM connect_tickets WHERE expires_at <= ?').bind(now).run();
  await env.DB.prepare(
    `INSERT INTO connect_tickets (token_hash, board_id, user_id, role, share_link_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(tokenHash, boardId, userId, role, shareLinkId, now + TICKET_LIFETIME_MS, now).run();
  return { ticket, expiresAt: now + TICKET_LIFETIME_MS };
}

/** A household or a server usually has a whole /64 of IPv6 addresses, so those count as one. */
function networkOf(address) {
  if (!address.includes(':')) return address;
  const [left, right] = address.toLowerCase().split('::').map(part => part.split(':').filter(Boolean));
  const groups = right ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return groups.slice(0, 4).map(group => parseInt(group, 16)).join(':');
}

async function mayCreateBoard(env, address) {
  const day = Math.floor(Date.now() / DAY_MS);
  const network = await hashToken(`${day}|${networkOf(address)}`, env.TICKET_HASH_SECRET);
  const [, counted] = await env.DB.batch([
    env.DB.prepare('DELETE FROM board_creations WHERE day < ?').bind(day),
    env.DB.prepare(
      `INSERT INTO board_creations (network_hash, day, count) VALUES (?, ?, 1)
       ON CONFLICT (network_hash) DO UPDATE SET count = count + 1 RETURNING count`
    ).bind(network, day)
  ]);
  return counted.results[0].count <= MAX_NEW_BOARDS_PER_DAY;
}

async function createBoard(env, userId, title) {
  const id = randomId();
  const now = Date.now();
  const result = await env.DB.prepare(
    `INSERT INTO boards (id, owner_user_id, title, created_at, updated_at, cleanup_pending, schema_version)
     SELECT ?, ?, ?, ?, ?, 0, 1
      WHERE (SELECT COUNT(*) FROM boards WHERE owner_user_id = ? AND deleted_at IS NULL) < ?`
  ).bind(id, userId, title, now, now, userId, MAX_BOARDS_PER_USER).run();
  if (result?.meta?.changes !== 1) return null;
  return { id, title, created_at: now, updated_at: now, cleanup_pending: 0 };
}

async function getBoardByShareToken(env, token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null;
  let tokenHash;
  try {
    tokenHash = await hashToken(token, env.TICKET_HASH_SECRET);
  } catch {
    return null;
  }
  return env.DB.prepare(
    `SELECT b.id, b.title, l.role, l.id AS share_link_id
       FROM share_links l JOIN boards b ON b.id = l.board_id
      WHERE l.token_hash = ? AND l.revoked_at IS NULL AND l.expires_at > ? AND b.deleted_at IS NULL`
  ).bind(tokenHash, Date.now()).first();
}

async function listBoards(env, userId, offset) {
  return env.DB.prepare(
    `SELECT id, title, created_at, updated_at, cleanup_pending
       FROM boards WHERE owner_user_id = ? AND (deleted_at IS NULL OR cleanup_pending = 1)
     ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`
  ).bind(userId, BOARD_LIST_PAGE_SIZE + 1, offset).all();
}

/** Active links only: the limit would otherwise let newer inactive ones hide a link that still works. */
async function listLinks(env, boardId) {
  return env.DB.prepare(
    `SELECT id, role, expires_at, created_at FROM share_links
      WHERE board_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT ?`
  ).bind(boardId, Date.now(), MAX_LINKS_PER_BOARD).all();
}

/** What a socket may do on this board right now, or null: its owner everything, everybody else what their link allows. */
export async function getCurrentRole(env, { boardId, userId, shareLinkId }) {
  if (!shareLinkId) return await getOwnBoard(env, boardId, userId) ? 'owner' : null;
  const link = await env.DB.prepare(
    `SELECT l.role FROM share_links l JOIN boards b ON b.id = l.board_id
      WHERE l.id = ? AND l.board_id = ? AND l.revoked_at IS NULL
        AND l.expires_at > ? AND b.deleted_at IS NULL`
  ).bind(shareLinkId, boardId, Date.now()).first();
  return link?.role ?? null;
}

/** Consume a short-lived ticket exactly once before handing the socket to its room. */
export async function consumeConnectTicket(env, ticket, boardId) {
  if (typeof ticket !== 'string' || ticket.length < 32 || ticket.length > 128 || !hasDatabase(env)) return null;
  let tokenHash;
  try {
    tokenHash = await hashToken(ticket, env.TICKET_HASH_SECRET);
  } catch {
    return null;
  }
  const now = Date.now();
  const results = await env.DB.batch([
    env.DB.prepare(
      `SELECT board_id, user_id, role, share_link_id, expires_at
         FROM connect_tickets WHERE token_hash = ? AND board_id = ? AND expires_at > ?`
    ).bind(tokenHash, boardId, now),
    env.DB.prepare(
      `DELETE FROM connect_tickets WHERE token_hash = ? AND board_id = ? AND expires_at > ?`
    ).bind(tokenHash, boardId, now)
  ]);
  const ticketRow = results?.[0]?.results?.[0];
  const removedCount = results?.[1]?.meta?.changes ?? 0;
  if (!ticketRow || removedCount !== 1) return null;
  const role = await getCurrentRole(env, { boardId, userId: ticketRow.user_id, shareLinkId: ticketRow.share_link_id });
  return role === ticketRow.role ? ticketRow : null;
}

/** Disconnect everybody on the board, or only those who came in through one link. */
async function invalidateRoom(env, boardId, { shareLinkId, all = false }) {
  const id = env.WHITEBOARD_ROOM.idFromName(boardId);
  const room = env.WHITEBOARD_ROOM.get(id);
  const url = new URL(`https://room.internal/${boardId}/_invalidate`);
  const headers = { 'Content-Type': 'application/json' };
  const response = await room.fetch(new Request(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ shareLinkId, all })
  }));
  if (!response.ok) throw new Error('Unable to invalidate active connections.');
}

async function purgeRoom(env, boardId) {
  const id = env.WHITEBOARD_ROOM.idFromName(boardId);
  const room = env.WHITEBOARD_ROOM.get(id);
  const response = await room.fetch(new Request(`https://room.internal/${boardId}/_purge`, { method: 'POST' }));
  if (!response.ok) throw new Error('Unable to purge deleted whiteboard data.');
}

export async function handleApiRequest(request, env) {
  if (!hasDatabase(env)) return error('Cloud board storage is not configured.', 503);
  const userId = await getUserId(request);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  if (path === '/api/boards' && method === 'GET') {
    if (!userId) return error('Unauthorized.', 401);
    const offset = url.searchParams.has('offset') ? Number(url.searchParams.get('offset')) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > MAX_BOARD_LIST_OFFSET) {
      return error('Board list offset is invalid.');
    }
    const result = await listBoards(env, userId, offset);
    const fetched = result.results || [];
    const hasMore = fetched.length > BOARD_LIST_PAGE_SIZE;
    const boards = fetched.slice(0, BOARD_LIST_PAGE_SIZE);
    return json({
      boards,
      hasMore,
      nextOffset: hasMore ? offset + boards.length : null
    });
  }

  if (path === '/api/boards' && method === 'POST') {
    if (!userId) return error('Unauthorized.', 401);
    const body = await readJson(request);
    if (body.error) return body.error;
    const title = typeof body.value.title === 'string' ? body.value.title.trim() : '';
    if (!title || title.length > MAX_TITLE_LENGTH) return error(`Title must be 1 to ${MAX_TITLE_LENGTH} characters.`);
    if (!await mayCreateBoard(env, request.headers.get('CF-Connecting-IP') || '')) {
      return error('Too many new boards from this network today.', 429);
    }
    const board = await createBoard(env, userId, title);
    if (!board) return error('Board limit reached.', 409);
    return json({ board }, 201);
  }

  if (path === '/api/share/access' && method === 'POST') {
    const body = await readJson(request);
    if (body.error) return body.error;
    const shared = await getBoardByShareToken(env, body.value.token);
    if (!shared) return error('Share link is invalid or expired.', 404);
    const connection = await createTicket(env, {
      boardId: shared.id,
      role: shared.role,
      shareLinkId: shared.share_link_id
    });
    return json({ board: { id: shared.id, title: shared.title, role: shared.role }, ...connection });
  }

  const connectionPath = path.match(/^\/api\/boards\/([a-f0-9]{32})\/connect-ticket$/i);
  if (connectionPath && method === 'POST') {
    if (!userId) return error('Unauthorized.', 401);
    const boardId = connectionPath[1].toLowerCase();
    const board = await getOwnBoard(env, boardId, userId);
    if (!board) return error('Board not found.', 404);
    const connection = await createTicket(env, { boardId, userId, role: 'owner' });
    return json({ board: { id: boardId, title: board.title, role: 'owner' }, ...connection });
  }

  const boardPath = path.match(/^\/api\/boards\/([a-f0-9]{32})(?:\/(links)(?:\/([a-f0-9]{32}))?)?$/i);
  if (!boardPath) return error('Not found.', 404);
  if (!userId) return error('Unauthorized.', 401);
  const [, rawBoardId, links, linkId] = boardPath;
  const boardId = rawBoardId.toLowerCase();
  const board = await getOwnBoard(env, boardId, userId);

  if (!links) {
    if (!board) {
      if (method === 'DELETE') {
        const deletedBoard = await env.DB.prepare(
          'SELECT owner_user_id, deleted_at, cleanup_pending FROM boards WHERE id = ?'
        ).bind(boardId).first();
        if (deletedBoard?.owner_user_id === userId && deletedBoard.deleted_at !== null && deletedBoard.cleanup_pending === 1) {
          try { await invalidateRoom(env, boardId, { all: true }); } catch (err) {
            console.error('Retrying deleted board socket invalidation failed.', err);
          }
          try {
            await purgeRoom(env, boardId);
            await env.DB.prepare('UPDATE boards SET cleanup_pending = 0 WHERE id = ? AND owner_user_id = ?')
              .bind(boardId, userId).run();
            return new Response(null, { status: 204 });
          } catch (err) {
            console.error('Retrying deleted board cleanup failed.', err);
            return json({
              error: 'Board access is revoked, but stored content cleanup failed. Retry deletion to finish cleanup.',
              cleanup_pending: true
            }, 503);
          }
        }
      }
      return error('Board not found.', 404);
    }
    if (method === 'GET') return json({ board: { ...board, role: 'owner' } });
    if (method === 'PATCH') {
      const body = await readJson(request);
      if (body.error) return body.error;
      const title = typeof body.value.title === 'string' ? body.value.title.trim() : '';
      if (!title || title.length > MAX_TITLE_LENGTH) return error(`Title must be 1 to ${MAX_TITLE_LENGTH} characters.`);
      const now = Date.now();
      await env.DB.prepare('UPDATE boards SET title = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
        .bind(title, now, boardId).run();
      return json({ board: { ...board, title, updated_at: now } });
    }
    if (method === 'DELETE') {
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare('UPDATE boards SET deleted_at = ?, cleanup_pending = 1, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
          .bind(now, now, boardId),
        env.DB.prepare('DELETE FROM connect_tickets WHERE board_id = ?').bind(boardId),
        env.DB.prepare('UPDATE share_links SET revoked_at = ? WHERE board_id = ? AND revoked_at IS NULL')
          .bind(now, boardId)
      ]);
      try { await invalidateRoom(env, boardId, { all: true }); } catch (err) {
        console.error('Board marked deleted, but active socket invalidation failed.', err);
      }
      try {
        await purgeRoom(env, boardId);
        await env.DB.prepare('UPDATE boards SET cleanup_pending = 0 WHERE id = ? AND owner_user_id = ?')
          .bind(boardId, userId).run();
      } catch (err) {
        console.error('Board access is revoked, but stored room data could not be purged.', err);
        return json({
          error: 'Board access is revoked, but stored content cleanup failed. Retry deletion to finish cleanup.',
          cleanup_pending: true
        }, 503);
      }
      return new Response(null, { status: 204 });
    }
    return error('Method not allowed.', 405);
  }

  if (!board) return error('Board not found.', 404);
  if (method === 'GET' && !linkId) {
    const result = await listLinks(env, boardId);
    return json({ links: result.results || [] });
  }
  if (method === 'POST' && !linkId) {
    const body = await readJson(request);
    if (body.error) return body.error;
    const role = body.value.role ?? 'viewer';
    if (!LINK_ROLES.includes(role)) return error('A link must allow editing or viewing.');
    const requestedExpiry = Number(body.value.expiresInDays ?? 7);
    if (!Number.isFinite(requestedExpiry) || requestedExpiry < 1 || requestedExpiry > 90) {
      return error('Link expiry must be between 1 and 90 days.');
    }
    const now = Date.now();
    const count = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM share_links WHERE board_id = ? AND revoked_at IS NULL AND expires_at > ?'
    ).bind(boardId, now).first();
    if ((count?.n ?? 0) >= MAX_LINKS_PER_BOARD) return error('Active share link limit reached.', 409);
    const token = randomToken();
    const id = randomId();
    const expiresAt = now + Math.min(MAX_LINK_LIFETIME_MS, Math.floor(requestedExpiry * DAY_MS));
    const tokenHash = await hashToken(token, env.TICKET_HASH_SECRET);
    const result = await env.DB.prepare(
      `INSERT INTO share_links (id, board_id, token_hash, role, expires_at, created_at)
       SELECT ?, ?, ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM share_links
                WHERE board_id = ? AND revoked_at IS NULL AND expires_at > ?) < ?`
    ).bind(id, boardId, tokenHash, role, expiresAt, now, boardId, now, MAX_LINKS_PER_BOARD).run();
    if (result?.meta?.changes !== 1) return error('Active share link limit reached.', 409);
    return json({ link: { id, token, role, expires_at: expiresAt } }, 201);
  }
  if (method === 'DELETE' && linkId) {
    const now = Date.now();
    await env.DB.prepare('UPDATE share_links SET revoked_at = ? WHERE id = ? AND board_id = ? AND revoked_at IS NULL')
      .bind(now, linkId.toLowerCase(), boardId).run();
    try { await invalidateRoom(env, boardId, { shareLinkId: linkId.toLowerCase() }); } catch (err) {
      console.error('Share link revoked, but active socket closure failed.', err);
    }
    return new Response(null, { status: 204 });
  }
  return error('Method not allowed.', 405);
}

