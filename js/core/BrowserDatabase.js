/**
 * Small promise wrapper around the app's IndexedDB database. Everything rejects when the browser does not
 * offer IndexedDB (private windows of some browsers); callers decide what that means for the user.
 *   updates    cloud edits the server has not confirmed yet (network/PendingUpdates.js)
 *   snapshots  autosaves too large for localStorage (core/StoredBoard.js)
 *   settings   what cannot be stored as text, such as the backup folder (app/Backup.js)
 */
const DB_NAME = 'cp-whiteboard';
const STORES = ['updates', 'snapshots', 'settings'];

let opening = null;

function openDatabase() {
    opening ??= new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 2);
        request.onupgradeneeded = () => {
            for (const name of STORES) {
                if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: 'key' });
            }
        };
        request.onsuccess = () => {
            request.result.onversionchange = () => { request.result.close(); opening = null; };
            request.result.onclose = () => { opening = null; };
            resolve(request.result);
        };
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('IndexedDB is blocked.'));
    }).catch(error => { opening = null; throw error; });
    return opening;
}

/** Run `action(store)` in one transaction; resolves with the result of the request it returns, once it is on disk. */
export async function withStore(name, mode, action) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(name, mode);
        const request = action(transaction.objectStore(name));
        // Without this the browser drops the write when the page is closed right now. Actions issue all requests at once.
        if (mode === 'readwrite') transaction.commit?.();
        transaction.oncomplete = () => resolve(request?.result);
        transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction failed.'));
    });
}
