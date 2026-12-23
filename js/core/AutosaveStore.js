/**
 * AutosaveStore — safe localStorage persistence for the board snapshot.
 *
 * - A failed load (bad JSON / failed validation) backs the raw string up under
 *   `<key>_corrupt_<timestamp>` (newest MAX_BACKUPS kept) and write-locks the
 *   key, so a debounced autosave or the pagehide flush can never overwrite the
 *   only copy of the damaged data until the user explicitly unlocks it.
 * - Save failures (quota, security errors) are reported as a result object so
 *   the UI can warn instead of silently dropping data.
 *
 * Pure module: storage and clock are injectable for tests.
 */

export const CORRUPT_INFIX = '_corrupt_';
export const MAX_CORRUPT_BACKUPS = 3;
const LARGE_STORE = 'indexeddb';

export const isLargeBoardNote = data => data?.storedIn === LARGE_STORE;

export function isQuotaError(error) {
    if (!error) return false;
    return error.name === 'QuotaExceededError' ||
        error.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        error.code === 22 || error.code === 1014;
}

export class AutosaveStore {
    /**
     * @param {object} [options]
     * @param {() => Storage|null} [options.getStorage] resolves the storage lazily
     *        (accessing window.localStorage itself can throw).
     * @param {() => number} [options.now]
     * @param {number} [options.maxBackups]
     */
    constructor({ getStorage = defaultStorage, now = Date.now, maxBackups = MAX_CORRUPT_BACKUPS } = {}) {
        this._getStorage = getStorage;
        this._now = now;
        this.maxBackups = maxBackups;
        this._locked = new Set();
    }

    _storage() {
        try { return this._getStorage() || null; } catch { return null; }
    }

    // ── Write lock ───────────────────────────────────────
    isLocked(key) { return this._locked.has(key); }
    lock(key) { this._locked.add(key); }
    unlock(key) { this._locked.delete(key); }

    // ── Saving ───────────────────────────────────────────
    /**
     * @param {string} key
     * @param {object|string} snapshot object (JSON.stringify'd) or a pre-serialized string
     * @returns {{ok: true} | {ok: false, reason: 'locked'|'quota'|'error'|'unavailable', error?: Error, text?: string}}
     */
    save(key, snapshot) {
        if (this._locked.has(key)) return { ok: false, reason: 'locked' };
        const storage = this._storage();
        if (!storage) return { ok: false, reason: 'unavailable' };
        let text;
        try {
            text = typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot);
            storage.setItem(key, text);
            return { ok: true };
        } catch (error) {
            return { ok: false, reason: isQuotaError(error) ? 'quota' : 'error', error, text };
        }
    }

    /** Replace the snapshot at `key` with a note that the board is in IndexedDB. The `id` makes every save an event for other tabs. */
    markLarge(key) {
        if (this._locked.has(key)) return false;
        try {
            this._storage().setItem(key, JSON.stringify({ version: 1, storedIn: LARGE_STORE, savedAt: this._now(), id: crypto.randomUUID() }));
            return true;
        } catch { return false; }
    }

    // ── Loading ──────────────────────────────────────────
    /** The text stored at `key` right now, or null. */
    read(key) {
        try { return this._storage()?.getItem(key) ?? null; } catch { return null; }
    }

    /**
     * Read and restore the snapshot at `key`.
     * `restore(data)` must validate and apply the data, throwing when it is invalid; it may return how many
     * objects it had to leave out.
     * @returns {{status: 'unavailable'} | {status: 'empty'|'large', raw: string|null} |   ('large': the board itself is in IndexedDB)
     *           {status: 'ok', raw: string, leftOut: number} |
     *           {status: 'corrupt', error: Error, backupKey: string|null, raw: string}}
     */
    load(key, restore) {
        const storage = this._storage();
        if (!storage) return { status: 'unavailable' };
        let raw;
        try { raw = storage.getItem(key); } catch { return { status: 'unavailable' }; }
        if (raw == null || raw === '') return { status: 'empty', raw };
        try {
            const data = JSON.parse(raw);
            if (isLargeBoardNote(data)) return { status: 'large', raw };
            if (!data || typeof data !== 'object' || !Array.isArray(data.elements)) {
                throw new TypeError('Autosave does not contain an elements array.');
            }
            const leftOut = restore(data) || 0;
            return { status: 'ok', raw, leftOut };
        } catch (error) {
            const backupKey = this.backupCorrupt(key, raw);
            this.lock(key);
            return { status: 'corrupt', error, backupKey, raw };
        }
    }

    // ── Corrupt backups ──────────────────────────────────
    /** @returns {string[]} backup keys for `key`, oldest first */
    listBackups(key) {
        const storage = this._storage();
        if (!storage) return [];
        const prefix = key + CORRUPT_INFIX;
        const found = [];
        try {
            for (let i = 0; i < storage.length; i++) {
                const name = storage.key(i);
                if (typeof name !== 'string' || !name.startsWith(prefix)) continue;
                const stamp = Number(name.slice(prefix.length).split('_')[0]);
                if (Number.isFinite(stamp)) found.push({ name, stamp });
            }
        } catch { return []; }
        return found
            .sort((a, b) => a.stamp - b.stamp || (a.name < b.name ? -1 : 1))
            .map(entry => entry.name);
    }

    _pruneBackups(key, keep = this.maxBackups) {
        const storage = this._storage();
        if (!storage) return;
        const backups = this.listBackups(key);
        for (const name of backups.slice(0, Math.max(0, backups.length - keep))) {
            try { storage.removeItem(name); } catch { /* ignore */ }
        }
    }

    /** Copy `raw` to a timestamped backup key, unless the newest backup is that text. Returns the key, or null on failure. */
    backupCorrupt(key, raw) {
        const storage = this._storage();
        if (!storage || typeof raw !== 'string') return null;
        const backups = this.listBackups(key);
        if (backups.length && this.read(backups.at(-1)) === raw) return backups.at(-1);
        let stamp = this._now();
        const existing = new Set(backups);
        let backupKey = `${key}${CORRUPT_INFIX}${stamp}`;
        while (existing.has(backupKey)) backupKey = `${key}${CORRUPT_INFIX}${++stamp}`;
        // Make room first so the newest backup is never the one that gets dropped.
        this._pruneBackups(key, this.maxBackups - 1);
        try {
            storage.setItem(backupKey, raw);
        } catch {
            // Quota: free older backups and retry once.
            this._pruneBackups(key, 0);
            try { storage.setItem(backupKey, raw); } catch { return null; }
        }
        return backupKey;
    }
}

function defaultStorage() {
    return typeof localStorage === 'undefined' ? null : localStorage;
}
