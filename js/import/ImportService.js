/**
 * ImportService — runs an import end to end:
 *   payload → normalize → read files → pick importer → parse → validate →
 *   place at the target point → add to the board as one undo step.
 *
 * Imports run one at a time (queued). Read-only cloud boards reject imports.
 */
import { ELEMENT_TYPES } from '../core/Serializer.js';
import { Serializer } from '../core/Serializer.js';
import { freeSpot } from '../core/FreeSpot.js';
import { validateWhiteboardElement } from '../core/WhiteboardElementValidation.js';
import { IMPORT_LIMITS, importError, normalizeImportInput, normalizeHint, sanitizeOptions } from './ImportInput.js';
import { readSample } from './textUtils.js';

const RASTER_EXTENSIONS = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const TEXT_EXTENSIONS = /\.(txt|in|out|ans|csv|tsv|md|markdown|text|log)$/i;
const BATCH_GAP = 40;
const ALTERNATIVE_MIN_CONFIDENCE = 0.1;
// The collaboration server rejects elements over 4 MB (server/src/index.js MAX_ELEMENT_BYTES).
const MAX_CLOUD_ELEMENT_CHARS = 3_900_000;
const MAX_ALTERNATIVES = 4;

// They draw the data of a pasted sample; every other importer gets the text with its labels and names.
const DATA_IMPORTERS = new Set(['graph', 'tree', 'matrix', 'stack', 'queue']);

const isJson = text => { try { JSON.parse(text); return true; } catch { return false; } };
const isElementInstance = value => Boolean(value) && typeof value === 'object' &&
    typeof value.serialize === 'function' && typeof value.draw === 'function';

function boundsOf(elements) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of elements) {
        const b = typeof el.getRotatedBounds === 'function' ? el.getRotatedBounds()
            : { x: el.x, y: el.y, w: el.width, h: el.height };
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
    }
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return { x: 0, y: 0, w: 0, h: 0 };
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function moveElement(el, dx, dy) {
    if (!dx && !dy) return;
    if (typeof el.translate === 'function') {
        el.translate(dx, dy);
        return;
    }
    el.x += dx;
    el.y += dy;
    if (Array.isArray(el.points)) el.points = el.points.map(point => ({ ...point, x: point.x + dx, y: point.y + dy }));
}

export class ImportService {
    /**
     * @param app     the App (or a compatible test double)
     * @param registry ImportRegistry with importers installed
     * @param env     browser hooks: { readText(file), readDataURL(file), prepareImage(dataUrl), measureText(el), confirm(msg) }
     */
    constructor(app, registry, env = {}) {
        this.app = app;
        this.registry = registry;
        this.env = env;
        this.lastImport = null;
        this._queue = Promise.resolve();
    }

    get readOnly() {
        return Boolean(this.app?.cloudBoards?.isReadOnly);
    }

    /** Queue an import. Resolves to a result object; rejects with a readable error. */
    import(payload, options = {}) {
        const run = () => this._import(payload, options);
        const next = this._queue.then(run, run);
        this._queue = next.catch(() => {});
        return next;
    }

    async _import(payload, options) {
        if (this.readOnly) throw importError('唯讀白板無法匯入內容。');
        const opts = this._options(options);
        const items = Array.isArray(payload) ? payload : [payload];
        // A backup of several boards adds them, as in the file menu.
        const [file] = items;
        if (items.length === 1 && typeof file?.slice === 'function' && /\.json$/i.test(file.name || '') &&
            await this.app._restoreIfBackup?.(file)) return { ok: true, mode: 'backup', count: 0, elementIds: [], alternatives: [] };
        if (!items.length) throw importError('沒有可匯入的內容。');
        if (items.length > IMPORT_LIMITS.maxBatchItems) throw importError(`一次最多匯入 ${IMPORT_LIMITS.maxBatchItems} 項。`);

        const groups = [];
        let first = null;
        for (const item of items) {
            const input = await this.resolveInput(normalizeImportInput(item));
            const parsed = await this.parse(input, opts);
            if (parsed.result.mode === 'replace') {
                if (items.length > 1) throw importError('取代整個白板時只能匯入一份白板 JSON。');
                return this._replaceBoard(parsed.result.board, parsed);
            }
            const elements = this.materialize(parsed.result.elements, { built: parsed.importer.id !== 'board' });
            if (!elements.length) throw importError('匯入內容沒有任何物件。');
            groups.push(elements);
            first ||= { input, parsed };
        }
        const elements = this._place(groups, opts);
        this._commit(elements, opts);
        this.lastImport = items.length === 1 ? {
            input: first.input,
            elements,
            importerId: first.parsed.importer.id,
            center: this._centerOf(elements),
            options: opts
        } : null;
        return {
            ok: true,
            mode: 'merge',
            importer: first.parsed.importer.id,
            label: first.parsed.importer.label,
            count: elements.length,
            elementIds: elements.map(el => el.id),
            unread: items.length === 1 && !first.parsed.input.isSample ? first.parsed.result.unread : undefined,
            alternatives: items.length === 1 ? first.parsed.alternatives : []
        };
    }

    _options(options) {
        if (options === undefined || options === null) return {};
        if (typeof options !== 'object' || Array.isArray(options)) throw importError('匯入選項格式錯誤。');
        const { at, keepPosition, select, fit, ...rest } = options;
        const opts = sanitizeOptions(rest);
        if (opts.as !== undefined) opts.as = normalizeHint(opts.as);
        if (at && Number.isFinite(at.x) && Number.isFinite(at.y) &&
            Math.abs(at.x) <= 1e8 && Math.abs(at.y) <= 1e8) opts.at = { x: at.x, y: at.y };
        opts.keepPosition = keepPosition === true;
        opts.select = select !== false;
        opts.fit = fit !== false;
        return opts;
    }

    /** Read a File/Blob into a text, json or image input. Other inputs pass through. */
    async resolveInput(input) {
        if (input.kind !== 'file') return input;
        const { file } = input;
        const name = String(input.name || file.name || '');
        const mime = String(input.mime || file.type || '').toLowerCase();
        const base = { name: name.slice(0, IMPORT_LIMITS.maxNameLength), options: input.options || {} };
        if (input.hint) base.hint = input.hint;
        const size = Number(file.size);
        if (!Number.isFinite(size) || size < 0) throw importError('檔案無效。');
        const readText = this.env.readText || (blob => blob.text());

        if (mime === 'image/svg+xml' || /\.svg$/i.test(name)) {
            if (size > IMPORT_LIMITS.maxSvgLength) throw importError('SVG 檔案超過 2 MB。');
            return { kind: 'text', text: await readText(file), ...base, hint: base.hint || 'svg' };
        }
        if (mime.startsWith('image/') || RASTER_EXTENSIONS.test(name)) {
            if (size > IMPORT_LIMITS.maxImageFileBytes) throw importError('圖片檔案超過 20 MB。');
            if (!this.env.readDataURL) throw importError('此環境無法讀取圖片。');
            const dataUrl = await this.env.readDataURL(file);
            return { kind: 'image', dataUrl, mime, ...base };
        }
        if (mime === 'application/json' || /\.json$/i.test(name)) {
            if (size > IMPORT_LIMITS.maxJsonLength) throw importError('檔案超過 25 MB，請改用「備份與還原」開啟。');
            const text = await readText(file);
            let json;
            try { json = JSON.parse(text); } catch { throw importError('JSON 檔案格式錯誤。'); }
            return { kind: 'json', json, ...base };
        }
        if (mime.startsWith('text/') || TEXT_EXTENSIONS.test(name) || (!mime && size <= IMPORT_LIMITS.maxTextLength)) {
            if (size > IMPORT_LIMITS.maxTextLength) throw importError('文字檔超過 1 MB。');
            const text = await readText(file);
            if (mime === 'text/html' || /\.html?$/i.test(name)) return { kind: 'html', html: text, ...base };
            if (!base.hint && /\.(md|markdown)$/i.test(name)) base.hint = 'markdown';
            if (!base.hint && /\.(csv|tsv)$/i.test(name)) base.hint = 'matrix';
            return { kind: 'text', text, ...base };
        }
        throw importError('不支援的檔案類型：' + (name || mime || '未知').slice(0, 80));
    }

    /** The input plus derived views of it (e.g. JSON text also tried as parsed JSON). */
    candidates(input) {
        const list = [input];
        if (input.kind === 'text') {
            const trimmed = input.text.trim();
            // A board copied only in part would otherwise be read as an edge list of its words.
            if (/^\{[^]*"elements"\s*:\s*\[/.test(trimmed) && !isJson(trimmed)) throw importError('JSON 檔案格式錯誤。');
            if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
                try {
                    list.unshift({ ...input, kind: 'json', json: JSON.parse(trimmed), text: undefined });
                } catch { /* not JSON */ }
            }
            const sample = input.text.length <= IMPORT_LIMITS.maxTextLength ? readSample(input.text) : null;
            if (sample) {
                const { prefer, options, ...data } = sample;
                list.push({ ...input, text: undefined, ...data, kind: data.json ? 'json' : 'text', prefer, isSample: true,
                    options: { ...options, ...input.options } });
            }
        }
        return list;
    }

    /** Those of `variants` that an importer may read. */
    _readable(variants, id) {
        const hasSample = variants.some(({ isSample }) => isSample);
        return hasSample ? variants.filter(({ isSample }) => Boolean(isSample) === DATA_IMPORTERS.has(id)) : variants;
    }

    /** Importers for `variants`, the surest first, each with the variant it is surest of. */
    _rank(variants, ctx) {
        const best = new Map();
        for (const variant of variants) {
            for (const { importer, confidence: detected } of this.registry.rank(variant, ctx)) {
                if (!this._readable(variants, importer.id).includes(variant)) continue;
                const confidence = variant.prefer === importer.id ? 0.95 : detected;
                if (!best.has(importer.id) || best.get(importer.id).confidence < confidence) {
                    best.set(importer.id, { importer, confidence, input: variant });
                }
            }
        }
        return [...best.values()].sort((a, b) => b.confidence - a.confidence);
    }

    _context(opts) {
        return {
            options: Object.fromEntries(Object.entries(opts).filter(([key]) => !['at', 'keepPosition', 'select', 'fit', 'as'].includes(key))),
            types: ELEMENT_TYPES,
            registry: this.registry,
            viewport: this._viewportWorldSize(),
            env: this.env,
            parseNested: input => this.parse(input, { ...opts, as: undefined }).then(parsed => parsed.result)
        };
    }

    /**
     * Choose an importer and parse. `opts.as` (or the input's hint) forces one.
     * Falls back to the next candidate when the best guess fails to parse.
     * Resolves to { importer, input, result, alternatives }.
     */
    async parse(input, opts = {}) {
        const ctx = this._context(opts);
        const variants = this.candidates(input);
        const forcedId = opts.as || input.hint;
        ctx.forced = Boolean(forcedId);
        let ranked;
        if (forcedId) {
            const importer = this.registry.get(forcedId);
            if (!importer) throw importError('未知的匯入類型：' + forcedId);
            const readable = this._readable(variants, forcedId);
            const variant = readable.find(candidate => {
                try { return Number(importer.detect(candidate, ctx)) > 0; } catch { return false; }
            }) || readable[readable.length - 1];
            ranked = [{ importer, confidence: 1, input: variant }];
        } else ranked = this._rank(variants, ctx);
        if (!ranked.length) throw importError('無法辨識要匯入的內容。');

        let firstError = null;
        for (let index = 0; index < ranked.length; index++) {
            const candidate = ranked[index];
            try {
                const result = await candidate.importer.parse(candidate.input, ctx);
                if (!result || typeof result !== 'object') throw importError('Importer 沒有傳回結果。');
                if (result.mode !== 'replace' && !Array.isArray(result.elements)) throw importError('Importer 結果缺少 elements。');
                const alternatives = forcedId ? this._alternatives(variants, ctx, candidate.importer.id)
                    : ranked.filter(item => item !== candidate && item.confidence >= ALTERNATIVE_MIN_CONFIDENCE)
                        .slice(0, MAX_ALTERNATIVES)
                        .map(({ importer, confidence }) => ({ id: importer.id, label: importer.label, confidence }));
                return { importer: candidate.importer, input: candidate.input, result, alternatives };
            } catch (error) {
                firstError ||= error;
                if (forcedId) break;
            }
        }
        throw firstError instanceof Error ? firstError : importError('匯入失敗。');
    }

    _alternatives(variants, ctx, chosenId) {
        return this._rank(variants, ctx).filter(({ importer, confidence }) => importer.id !== chosenId && confidence >= ALTERNATIVE_MIN_CONFIDENCE)
            .slice(0, MAX_ALTERNATIVES).map(({ importer, confidence }) => ({ id: importer.id, label: importer.label, confidence }));
    }

    /**
     * Turn importer output into board elements. Instances of the registered
     * class are kept; anything else is rebuilt from its data. Every element's
     * serialized form passes WhiteboardElementValidation. Ids are always fresh
     * (line connections inside the import are remapped, outside ones dropped).
     */
    materialize(items, { built = false } = {}) {
        if (!Array.isArray(items)) throw importError('匯入結果格式錯誤。');
        if (items.length > 10000) throw importError('匯入物件超過 10,000 個上限。');
        const idMap = new Map();
        const elements = [];
        for (const item of items) {
            const Cls = item && typeof item.type === 'string' && Object.prototype.hasOwnProperty.call(ELEMENT_TYPES, item.type)
                ? ELEMENT_TYPES[item.type] : null;
            if (!Cls) throw importError('不支援的白板物件類型：' + String(item?.type ?? '').slice(0, 32));
            if (isElementInstance(item) && item instanceof Cls) {
                validateWhiteboardElement(item.serialize());
                if (built) this._applyDefaults(item);
                elements.push(item);
                continue;
            }
            const data = JSON.parse(JSON.stringify(isElementInstance(item) ? item.serialize() : item));
            validateWhiteboardElement(data);
            const oldId = data.id;
            delete data.id;
            const el = Cls.fromData ? Cls.fromData(data) : new Cls();
            el.deserialize(data);
            if (typeof oldId === 'string') idMap.set(oldId, el.id);
            validateWhiteboardElement(el.serialize());
            elements.push(el);
        }
        for (const el of elements) {
            if (!el.connections || (el.shapeType !== 'line' && el.shapeType !== 'arrow')) continue;
            for (const endpoint of ['p1', 'p2']) {
                const connection = el.connections[endpoint];
                if (!connection) continue;
                const mapped = idMap.get(connection.elementId);
                el.connections[endpoint] = mapped ? { ...connection, elementId: mapped } : null;
            }
        }
        return elements;
    }

    _applyDefaults(el) {
        if (['image', 'mermaid'].includes(el.type)) return;
        try { this.app._applyInheritedColor?.(el); } catch { /* optional */ }
        const stroke = this.app.settings?.defaultStrokeWidth;
        if (Number.isFinite(stroke) && stroke > 0 && el.type !== 'text') el.strokeWidth = stroke;
    }

    _viewportWorldSize() {
        const canvas = this.app?.canvas;
        const zoom = this.app?.camera?.zoom;
        if (!canvas || !(zoom > 0)) return null;
        return { width: (canvas.clientWidth || 0) / zoom, height: (canvas.clientHeight || 0) / zoom };
    }

    /** World point at the centre of the visible canvas. */
    viewportCenter() {
        const app = this.app;
        if (!app?.camera || !app.canvas) return { x: 0, y: 0 };
        return app.camera.screenToWorld((app.canvas.clientWidth || 0) / 2, (app.canvas.clientHeight || 0) / 2);
    }

    _centerOf(elements) {
        const b = boundsOf(elements);
        return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    }

    /** Lay groups out left → right and centre them on the target point. */
    _place(groups, opts) {
        const elements = groups.flat();
        if (opts.keepPosition) return elements;
        let cursor = 0;
        for (const group of groups) {
            const b = boundsOf(group);
            for (const el of group) moveElement(el, cursor - b.x, -b.y - b.h / 2);
            cursor += b.w + BATCH_GAP;
        }
        const target = opts.at || this.viewportCenter();
        const all = boundsOf(elements);
        let dx = Math.round(target.x - (all.x + all.w / 2));
        let dy = Math.round(target.y - (all.y + all.h / 2));
        if (!opts.at) {
            const spot = this._freeSpot({ ...all, x: all.x + dx, y: all.y + dy });
            dx += Math.round(spot.dx);
            dy += Math.round(spot.dy);
        }
        for (const el of elements) moveElement(el, dx, dy);
        return elements;
    }

    /** Pasting twice, or onto a busy board, must not pile objects up in the middle of the screen. */
    _freeSpot(box) {
        const size = this._viewportWorldSize();
        if (!size || !(size.width > 0)) return { dx: 0, dy: 0 };
        const centre = this.viewportCenter();
        const view = { x: centre.x - size.width / 2, y: centre.y - size.height / 2, w: size.width, h: size.height };
        const taken = this.app.elements.filter(el => !el.hidden).map(el => boundsOf([el]))
            .filter(b => b.x < view.x + view.w && b.x + b.w > view.x && b.y < view.y + view.h && b.y + b.h > view.y);
        return freeSpot(box, taken, view);
    }

    _commit(elements, opts) {
        const app = this.app;
        if (this.readOnly) throw importError('唯讀白板無法匯入內容。');
        if (app.cloudBoards?.isCloudBoard && elements.some(el => JSON.stringify(el.serialize()).length > MAX_CLOUD_ELEMENT_CHARS)) {
            throw importError('雲端白板的單一物件不得超過 4 MB；請縮小圖片後再匯入。');
        }
        app.elements.push(...elements);
        app.layerManager?._reindex?.();
        app.history?.pushAdd(app, elements, { discardable: true });
        if (opts.select && app.selectionManager) {
            app.selectionManager.selectedElements = elements.filter(el => !el.locked && !el.hidden);
        }
        try { app._updateConnectedLines?.(elements.map(el => el.id)); } catch { /* optional */ }
        app._refreshUI?.();
        app.renderer?.markDirty?.();
        if (opts.fit && !opts.keepPosition) this._revealIfNeeded(elements);
    }

    _revealIfNeeded(elements) {
        const view = this._viewportWorldSize();
        if (!view) return;
        const b = boundsOf(elements);
        const centre = this.viewportCenter();
        if (b.w > view.width * 0.95 || b.h > view.height * 0.95) {
            try { this.app._fitView?.(elements); } catch { /* optional */ }
            return;
        }
        // Placed beside other objects, it can stick out of the view: move the view just far enough.
        const { camera } = this.app;
        const excess = (from, size, middle, length) => Math.min(0, from - middle + length / 2) || Math.max(0, from + size - middle - length / 2);
        const dx = excess(b.x, b.w, centre.x, view.width * 0.95), dy = excess(b.y, b.h, centre.y, view.height * 0.95);
        if ((dx || dy) && camera?.pan) camera.pan(-dx * camera.zoom, -dy * camera.zoom);
    }

    async _replaceBoard(board, parsed) {
        const app = this.app;
        if (app.cloudBoards?.isCloudBoard) throw importError('請先返回本機白板，再以取代模式匯入，以免覆蓋雲端內容。');
        const confirm = this.env.confirm || (() => false);
        if (app.elements.length > 0 && !(await confirm('匯入會取代目前白板的所有內容，且無法復原。要繼續嗎？'))) {
            throw importError('已取消匯入。');
        }
        if (await app._mayOverwriteDamagedSave?.() === false) throw importError('已取消匯入。');
        app._keepOpenEdits?.();          // an editor closed later would put its object on the new board
        app._skipAutosave = true;
        try {
            Serializer.loadJSONData(app, board);
        } finally {
            app._skipAutosave = false;
        }
        app.autosaveStore?.unlock?.(app.autosaveKey);
        app._refreshUI?.();
        app._flushAutosave?.();
        this.lastImport = null;
        return {
            ok: true,
            mode: 'replace',
            importer: parsed.importer.id,
            label: parsed.importer.label,
            count: app.elements.length,
            elementIds: app.elements.map(el => el.id),
            alternatives: []
        };
    }

    /**
     * Re-import the last import with another importer ("匯入為：樹"), replacing
     * the elements it added. Only possible while that import is still the
     * latest undo step and its elements are untouched on the board.
     */
    canSwitchLast() {
        const last = this.lastImport;
        if (!last || this.readOnly) return false;
        const top = this.app.history?.undoStack?.at(-1);
        return Boolean(top?.addedElements && top.addedElements.length === last.elements.length &&
            last.elements.every(el => top.addedElements.includes(el) && this.app.elements.includes(el)));
    }

    async switchLast(importerId) {
        if (!this.canSwitchLast()) throw importError('目前無法切換匯入類型（已有其他變更）。');
        const last = this.lastImport;
        const removed = new Set(last.elements);
        const previousSelection = this.app.selectionManager?.selectedElements;
        this.app.elements = this.app.elements.filter(el => !removed.has(el));
        this.app.history.discardAdd(last.elements);
        if (this.app.selectionManager) this.app.selectionManager.selectedElements = [];
        try {
            return await this.import(last.input, { ...last.options, as: importerId, at: last.center });
        } catch (error) {
            // Put the previous import back exactly as it was.
            this.app.elements.push(...last.elements);
            this.app.layerManager?._reindex?.();
            this.app.history.pushAdd(this.app, last.elements, { discardable: true });
            if (this.app.selectionManager) this.app.selectionManager.selectedElements = previousSelection || [];
            this.lastImport = last;
            this.app._refreshUI?.();
            throw error;
        }
    }
}
