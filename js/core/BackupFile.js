/** The file that holds all boards, and the names of single-board files. Pure. */
const KIND = 'cp-whiteboard-backup';
export const MAX_BACKUP_BYTES = 200 * 1024 * 1024;

/** boards: [{ title, text }], where text is the stored JSON of a board. Kept as text: boards can be large. */
export function createBackup(boards, createdAt = new Date().toISOString()) {
    const parts = boards.map(({ title, text }) => `{"title":${JSON.stringify(title)},"data":${text}}`);
    return `{"kind":"${KIND}","version":1,"createdAt":${JSON.stringify(createdAt)},"boards":[\n${parts.join(',\n')}\n]}`;
}

/**
 * Reads a backup or the exported JSON of a single board: [{ title, data }]. `fallbackTitle` names the latter.
 * Throws when it is neither.
 */
export function readBackup(text, fallbackTitle = '') {
    let content;
    try { content = JSON.parse(text); } catch { throw new TypeError('這不是有效的 JSON 檔案。'); }
    if (content?.kind === KIND && Array.isArray(content.boards)) {
        return content.boards.filter(board => Array.isArray(board?.data?.elements))
            .map(board => ({ title: String(board.title ?? ''), data: board.data }));
    }
    if (Array.isArray(content?.elements)) return [{ title: fallbackTitle, data: content }];
    throw new TypeError('這個檔案不是白板備份。');
}

export const isBackupText = text => new RegExp(`^\\s*\\{\\s*"kind"\\s*:\\s*"${KIND}"`).test(text.slice(0, 200));

/** A file name every system accepts, not in `taken` (lower-case names). */
export function backupFileName(title, taken = new Set()) {
    const base = String(title).replace(/[\\/:*?"<>|\p{C}\s]+/gu, ' ').trim().replace(/[. ]+$/, '').slice(0, 80) || 'whiteboard';
    // CON, NUL, COM1… are devices on Windows, with or without an extension.
    const safe = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(base) ? `_${base}` : base;
    let name = `${safe}.json`;
    for (let number = 2; taken.has(name.toLowerCase()); number++) name = `${safe} (${number}).json`;
    return name;
}

/** Cheap fingerprint, to skip writing a board that did not change. */
export function textKey(text) {
    let hash = 5381;
    for (let index = 0; index < text.length; index++) hash = (hash * 33 ^ text.charCodeAt(index)) >>> 0;
    return `${text.length}:${hash}`;
}
