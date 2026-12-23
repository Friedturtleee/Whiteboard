/**
 * The content of a local board as text, wherever it is kept: in localStorage, or in IndexedDB when it is too
 * large for that. Also used by the error screen (index.html), so it must work without the app.
 */
import { isLargeBoardNote } from './AutosaveStore.js';
import { withStore } from './BrowserDatabase.js';

/**
 * Chrome stores a value above 64 KB in the background, and drops it when the page is reloaded in the meantime.
 * So a large board is stored in pieces: `key`, `key#000001`… (earlier versions: everything under `key`).
 */
const PIECE_LENGTH = 30_000;
const piecesOf = key => IDBKeyRange.bound(key, `${key}#\uffff`);

export async function readLargeBoard(key) {
    const pieces = await withStore('snapshots', 'readonly', store => store.getAll(piecesOf(key)));
    return pieces.length ? pieces.map(piece => piece.text).join('') : null;
}

/** Resolves when the board is on disk. `issued` runs before that, and also when the page is closing. */
export async function writeLargeBoard(key, text, issued = () => {}) {
    await withStore('snapshots', 'readwrite', store => {
        store.delete(piecesOf(key));
        for (let number = 0; number * PIECE_LENGTH < text.length; number++) {
            const start = number * PIECE_LENGTH;
            store.put({ key: number ? `${key}#${String(number).padStart(6, '0')}` : key, text: text.slice(start, start + PIECE_LENGTH) });
        }
        issued();
    });
}

/** Does not fail: without IndexedDB there is nothing to delete. */
export async function deleteLargeBoard(key) {
    try { await withStore('snapshots', 'readwrite', store => store.delete(piecesOf(key))); } catch (error) { console.warn('[IndexedDB]', error); }
}

/** The text stored under `key`, damaged or not; null when there is none. */
export async function readBoard(key) {
    const text = localStorage.getItem(key);
    let isLarge = false;
    // The note is short: no need to parse whole boards for this.
    try { isLarge = text?.length < 200 && isLargeBoardNote(JSON.parse(text)); } catch { /* damaged */ }
    return isLarge ? readLargeBoard(key) : text;
}

export async function deleteBoard(key) {
    localStorage.removeItem(key);
    await deleteLargeBoard(key);
}
