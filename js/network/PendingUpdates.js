/**
 * Edits the server has not confirmed yet, kept in this browser (IndexedDB) so that closing the tab while
 * offline loses nothing. Each connection writes one record; the next time the board is opened its records
 * are applied and delivered, then removed. Applying a record twice is harmless (Yjs updates are idempotent).
 */
import { withStore } from '../core/BrowserDatabase.js';

const run = (mode, action) => withStore('updates', mode, action);

export class PendingUpdates {
    constructor(userId, boardId) {
        this.prefix = `${userId}|${boardId}|`;
        this.key = this.prefix + crypto.randomUUID();
    }

    /** Records left behind by earlier sessions: [{ key, update }], each with a list of updates. Unavailable storage reads as empty. */
    async load() {
        try {
            const range = IDBKeyRange.bound(this.prefix, this.prefix + '\uffff');
            return (await run('readonly', store => store.getAll(range))) || [];
        } catch (error) {
            console.warn('[Pending updates] cannot read', error);
            return [];
        }
    }

    /** IDs of the boards for which this account still has undelivered edits on this device. */
    static async boardIds(userId) {
        try {
            const range = IDBKeyRange.bound(`${userId}|`, `${userId}|\uffff`);
            const keys = (await run('readonly', store => store.getAllKeys(range))) || [];
            return new Set(keys.map(key => key.split('|')[1]));
        } catch {
            return new Set();
        }
    }

    /** Returns true once these updates are on disk. */
    async save(updates) {
        try {
            await run('readwrite', store => store.put({ key: this.key, update: updates, savedAt: Date.now() }));
            return true;
        } catch (error) {
            console.warn('[Pending updates] cannot save', error);
            return false;
        }
    }

    async remove(keys = [this.key]) {
        try {
            await run('readwrite', store => { for (const key of keys) store.delete(key); });
        } catch (error) {
            console.warn('[Pending updates] cannot clean up', error);
        }
    }
}
