/**
 * Board importer — whiteboard JSON ({ version, elements, camera }), a bare
 * array of element data, or the clipboard envelope written by Ctrl+C
 * ({ type: 'cp-whiteboard/clipboard', elements }).
 *
 * Default mode is "merge": elements get fresh ids and land at the target
 * point as one undo step. `options.mode = 'replace'` replaces the whole board
 * through Serializer.loadJSONData (validated off-canvas first).
 */
import { validateWhiteboardElement } from '../../core/WhiteboardElementValidation.js';
import { importError } from '../ImportInput.js';

export const CLIPBOARD_ENVELOPE_TYPE = 'cp-whiteboard/clipboard';
const MAX_ELEMENTS = 10000;

/** Board-shaped JSON → { elements, camera?, envelope? } or null. */
export function boardDataFromJson(json) {
    if (Array.isArray(json)) {
        if (json.length && json.every(item => item && typeof item === 'object' && !Array.isArray(item) &&
            typeof item.type === 'string' && Number.isFinite(item.x) && Number.isFinite(item.y))) {
            return { elements: json };
        }
        return null;
    }
    if (!json || typeof json !== 'object' || !Array.isArray(json.elements)) return null;
    return { elements: json.elements, camera: json.camera, envelope: json.type === CLIPBOARD_ENVELOPE_TYPE ? json : null };
}

/**
 * Validate every element (shape, limits, unique ids) before anything is built.
 * Returns deep-copied element data.
 */
export function validateBoardElements(elements, types) {
    if (!Array.isArray(elements) || elements.length === 0) throw importError('白板 JSON 沒有任何物件。');
    if (elements.length > MAX_ELEMENTS) throw importError('檔案超過 10,000 個物件，請改用「備份與還原」開啟。');
    const ids = new Set();
    return elements.map(data => {
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw importError('JSON 檔案含無效的白板物件。');
        validateWhiteboardElement(data);
        if (types && !Object.prototype.hasOwnProperty.call(types, data.type)) {
            throw importError('不支援的白板物件類型：' + data.type);
        }
        if (data.id !== undefined) {
            if (ids.has(data.id)) throw importError('白板物件 ID 重複。');
            ids.add(data.id);
        }
        return JSON.parse(JSON.stringify(data));
    });
}

export const boardImporter = {
    id: 'board',
    label: '白板 JSON',
    detect(input) {
        if (input.kind !== 'json') return 0;
        const board = boardDataFromJson(input.json);
        if (!board) return 0;
        return board.envelope || !Array.isArray(input.json) ? 0.98 : 0.9;
    },
    parse(input, ctx) {
        const board = input.kind === 'json' ? boardDataFromJson(input.json) : null;
        if (!board) throw importError('不是有效的白板 JSON。');
        const elements = validateBoardElements(board.elements, ctx?.types);
        const options = { ...(input.options || {}), ...(ctx?.options || {}) };
        if (options.mode === 'replace' && !board.envelope) {
            return { mode: 'replace', board: { version: 1, elements, camera: board.camera } };
        }
        return { elements, envelope: board.envelope || null };
    }
};
