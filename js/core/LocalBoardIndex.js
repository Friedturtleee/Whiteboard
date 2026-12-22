/**
 * The list of boards kept in this browser: [{ id, title, updatedAt }]. Each board's content lives under its
 * own autosave key (AutosaveStore). The first board keeps the key the app has always used, so boards made
 * before there was a list simply become its first entry. Pure: storages and clock are injectable for tests.
 */
export const FIRST_BOARD_KEY = 'cp_whiteboard_autosave_whiteboard';
const LIST_KEY = 'cp_whiteboard_local_boards';
const CURRENT_KEY = 'cp_whiteboard_local_current';
const FIRST_ID = 'first';
export const MAX_TITLE_LENGTH = 80;

export const cleanTitle = value => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH);

const safeStorage = get => { try { return get() || null; } catch { return null; } };

export class LocalBoardIndex {
    constructor({
        storage = safeStorage(() => globalThis.localStorage),
        session = safeStorage(() => globalThis.sessionStorage),
        now = Date.now, newId = () => globalThis.crypto.randomUUID().slice(0, 13)
    } = {}) {
        Object.assign(this, { storage, session, now, newId });
        // Each tab keeps its own board across reloads; a new tab opens the one used last.
        const wanted = this._read(this.session, CURRENT_KEY) || this._read(this.storage, CURRENT_KEY);
        this.currentId = this.list().some(board => board.id === wanted) ? wanted : this.list()[0].id;
    }

    _read(storage, key) { try { return storage?.getItem(key) ?? null; } catch { return null; } }
    _write(storage, key, value) { try { storage?.setItem(key, value); return Boolean(storage); } catch { return false; } }

    /** Always re-read: another tab may have added or renamed a board. */
    list() {
        let saved = null;
        try { saved = JSON.parse(this._read(this.storage, LIST_KEY)); } catch { /* damaged list: start over with the first board */ }
        const seen = new Set();
        const boards = (Array.isArray(saved) ? saved : []).filter(board => {
            if (!board || typeof board.id !== 'string' || !/^[\w-]{1,64}$/.test(board.id) || seen.has(board.id)) return false;
            seen.add(board.id);
            return true;
        }).map(board => ({ id: board.id, title: cleanTitle(board.title), updatedAt: Number(board.updatedAt) || 0 }));
        return boards.length ? boards : [{ id: FIRST_ID, title: '', updatedAt: 0 }];
    }

    _save(boards) { return this._write(this.storage, LIST_KEY, JSON.stringify(boards)); }

    get current() { return this.list().find(board => board.id === this.currentId) || this.list()[0]; }

    keyOf(id) { return id === FIRST_ID ? FIRST_BOARD_KEY : `${FIRST_BOARD_KEY}_${id}`; }

    idOfKey(key) { return this.list().find(board => this.keyOf(board.id) === key)?.id ?? null; }

    setCurrent(id) {
        this.currentId = id;
        this._write(this.session, CURRENT_KEY, id);
        this._write(this.storage, CURRENT_KEY, id);
    }

    /** Returns the new board, or null when the browser refuses to store the list. */
    add(title) {
        const board = { id: this.newId(), title: cleanTitle(title), updatedAt: this.now() };
        return this._save([...this.list(), board]) ? board : null;
    }

    update(id, changes) {
        const next = { ...changes, ...('title' in changes && { title: cleanTitle(changes.title) }) };
        return this._save(this.list().map(board => board.id === id ? { ...board, ...next } : board));
    }

    /** Forget a board (its content is removed by the caller). The last one cannot be removed. */
    remove(id) {
        const boards = this.list(), at = boards.findIndex(board => board.id === id);
        if (at < 0 || boards.length < 2 || !this._save(boards.filter(board => board.id !== id))) return null;
        return boards[at + 1] || boards[at - 1];
    }
}
