/**
 * Who this browser is to the cloud. There are no accounts. The first board saved to the cloud comes with a sync
 * code: a long random password that this browser makes up and keeps. Whoever enters it on another device sees the
 * same boards; whoever loses it loses them, because the server only knows a hash of it (server/src/auth.mjs).
 * Boards of other people are opened with a share link, which this browser keeps as well.
 */
export const SYNC_CODES_KEY = 'cp_whiteboard_sync_codes';      // [{ code, id, noted }], the one in use first
const SHARED_KEY = 'cp_whiteboard_shared_boards';      // [{ id, title, role, token }], the last one opened first
const NAME_KEY = 'cp_whiteboard_display_name';
const MAX_SHARED_BOARDS = 100;
const MAX_NAME_LENGTH = 40;

/** Crockford's Base32: without the letters that are mistaken for digits. 25 of them are 125 random bits. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 25;
const SYNC_CODE = /^[0-9A-HJKMNP-TV-Z]{25}$/;

function readList(key, isValid) {
    try {
        const list = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(list) ? list.filter(item => item && isValid(item)) : [];
    } catch {
        return [];
    }
}

function writeCodes(codes) {
    try { localStorage.setItem(SYNC_CODES_KEY, JSON.stringify(codes)); } catch {
        throw new Error('瀏覽器不讓這個網站儲存資料，同步碼留不住。請先允許，再試一次。');
    }
}

// ── Sync codes ───────────────────────────────────────────────────────────────

/** Every code used on this device. `id` names it wherever this browser keeps something of its boards. */
export function syncCodes() {
    return readList(SYNC_CODES_KEY, ({ code, id }) => SYNC_CODE.test(code) && typeof id === 'string' && id);
}

/** The code whose boards are listed, or null before the first board is saved to the cloud. */
export function currentSyncCode() {
    return syncCodes()[0] || null;
}

/** The code somebody typed or pasted, however it was written; null when it cannot be one. */
export function parseSyncCode(text) {
    const code = String(text).normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    return SYNC_CODE.test(code) ? code : null;
}

export function formatSyncCode(code) {
    return code.match(/.{5}/g).join('-');
}

/** Enough to tell two codes apart, and too little to use one: boards are often shown on a projector. */
export function maskSyncCode(code) {
    return `${code.slice(0, 5)}-•••••-•••••-•••••-•••••`;
}

export function createSyncCode() {
    const code = [...crypto.getRandomValues(new Uint8Array(CODE_LENGTH))].map(byte => ALPHABET[byte % 32]).join('');
    return useSyncCode(code);
}

/** List the boards of this code from now on. The others stay on this device, to go back to. */
export function useSyncCode(code, { noted = false } = {}) {
    const codes = syncCodes();
    const entry = codes.find(item => item.code === code) || { code, id: crypto.randomUUID() };
    if (noted) entry.noted = true;
    writeCodes([entry, ...codes.filter(item => item !== entry)]);
    return entry;
}

/** The user has copied the code: no need to remind them any more. */
export function markSyncCodeNoted(code) {
    writeCodes(syncCodes().map(item => (item.code === code ? { ...item, noted: true } : item)));
}

export function forgetSyncCode(code) {
    writeCodes(syncCodes().filter(item => item.code !== code));
}

// ── Boards of other people ───────────────────────────────────────────────────

export function sharedBoards() {
    return readList(SHARED_KEY, ({ id, token, role }) =>
        /^[a-f0-9]{32}$/.test(id) && typeof token === 'string' && ['editor', 'viewer'].includes(role));
}

function writeSharedBoards(boards) {
    try { localStorage.setItem(SHARED_KEY, JSON.stringify(boards.slice(0, MAX_SHARED_BOARDS))); } catch { /* the link still works */ }
}

const isSameLink = (a, b) => a.id === b.id && a.role === b.role;

export function rememberSharedBoard({ id, title, role, token }) {
    const board = { id, title, role, token };
    writeSharedBoards([board, ...sharedBoards().filter(item => !isSameLink(item, board))]);
}

export function forgetSharedBoard(board) {
    writeSharedBoards(sharedBoards().filter(item => !isSameLink(item, board)));
}

// ── Name next to the cursor ──────────────────────────────────────────────────

export function displayName() {
    try { return (localStorage.getItem(NAME_KEY) || '').slice(0, MAX_NAME_LENGTH); } catch { return ''; }
}

export function setDisplayName(name) {
    const text = name.trim().slice(0, MAX_NAME_LENGTH);
    try { localStorage.setItem(NAME_KEY, text); } catch { /* used until the page is closed */ }
    return text;
}
