/**
 * ImportRegistry — pluggable importers.
 *
 * An importer is a plain object:
 *   {
 *     id: 'graph',                       // lowercase, also usable as a payload hint
 *     label: '圖',                        // shown in "匯入為：…" and the import dialog
 *     detect(input, ctx) → number 0..1,  // confidence; must be cheap and side-effect free
 *     parse(input, ctx) → ImportResult | Promise<ImportResult>
 *   }
 * ImportResult = { elements: Array<Element | serializedElementData>, mode?: 'merge'|'replace',
 *                  board?: { elements, camera } }
 * Everything an importer returns is validated by WhiteboardElementValidation
 * before it touches the board, so third-party importers cannot inject bad data.
 */
import { importError } from './ImportInput.js';

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_IMPORTERS = 64;

export class ImportRegistry {
    constructor() {
        this._importers = new Map();
    }

    /** Register an importer. Returns a function that unregisters it. */
    register(importer, { replace = false } = {}) {
        if (!importer || typeof importer !== 'object') throw importError('Importer 必須是物件。');
        const { id, label, detect, parse } = importer;
        if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw importError('Importer id 格式錯誤。');
        if (typeof detect !== 'function' || typeof parse !== 'function') {
            throw importError('Importer 需要 detect() 與 parse()。');
        }
        if (this._importers.has(id) && !replace) throw importError('Importer 已存在：' + id);
        if (!this._importers.has(id) && this._importers.size >= MAX_IMPORTERS) throw importError('Importer 數量過多。');
        const entry = Object.freeze({
            id,
            label: typeof label === 'string' && label ? label.slice(0, 64) : id,
            detect,
            parse,
            // Hidden importers are never auto-detected; they run only when named.
            manualOnly: importer.manualOnly === true,
            // Shown in the import dialog's type selector.
            listed: importer.listed !== false
        });
        this._importers.set(id, entry);
        return () => { if (this._importers.get(id) === entry) this._importers.delete(id); };
    }

    unregister(id) {
        return this._importers.delete(id);
    }

    get(id) {
        return this._importers.get(id) || null;
    }

    has(id) {
        return this._importers.has(id);
    }

    list() {
        return [...this._importers.values()].map(({ id, label, listed }) => ({ id, label, listed }));
    }

    /**
     * Rank importers for an input, most confident first. A throwing or
     * non-numeric detect() counts as 0. Only confidences > 0 are returned.
     */
    rank(input, ctx = {}) {
        const ranked = [];
        for (const importer of this._importers.values()) {
            if (importer.manualOnly) continue;
            let confidence = 0;
            try {
                confidence = Number(importer.detect(input, ctx));
            } catch {
                confidence = 0;
            }
            if (!Number.isFinite(confidence) || confidence <= 0) continue;
            ranked.push({ importer, confidence: Math.min(1, confidence) });
        }
        // Stable: registration order breaks ties.
        return ranked.sort((a, b) => b.confidence - a.confidence);
    }
}
