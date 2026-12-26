/**
 * Serializer — JSON export/import, and drawing elements to a canvas for PNG export (js/app/ImageExport.js).
 */
import { ShapeElement } from '../elements/ShapeElement.js';
import { TextElement } from '../elements/TextElement.js';
import { MatrixElement } from '../elements/MatrixElement.js';
import { StackElement } from '../elements/StackElement.js';
import { QueueElement } from '../elements/QueueElement.js';
import { PenElement } from '../elements/PenElement.js';
import { MermaidElement } from '../elements/MermaidElement.js';
import { MarkdownElement } from '../elements/MarkdownElement.js';
import { ImageElement } from '../elements/ImageElement.js';
import { TreeElement } from '../tree/TreeElement.js';
import { GraphElement } from '../graph/GraphElement.js';
import { validateWhiteboardElement } from './WhiteboardElementValidation.js';
import { MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM, MIN_VIEW_ZOOM } from '../canvas/Camera.js';
import { elementsInPaintOrder } from './ElementOrder.js';

const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024;
const MAX_IMPORTED_ELEMENTS = 10000;
const MAX_WORLD_COORDINATE = 100_000_000;
const MAX_EXPORT_CANVAS_DIMENSION = 16384;
const MAX_EXPORT_CANVAS_PIXELS = 16_000_000;

export function downloadBlob(blob, filename) {
    if (!(blob instanceof Blob)) return false;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    // Give the browser time to start the download before releasing its object URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
}

const TYPE_MAP = {
    rectangle: ShapeElement,
    circle: ShapeElement,
    ellipse: ShapeElement,
    line: ShapeElement,
    arrow: ShapeElement,
    text: TextElement,
    matrix: MatrixElement,
    stack: StackElement,
    queue: QueueElement,
    pen: PenElement,
    mermaid: MermaidElement,
    markdown: MarkdownElement,
    tree: TreeElement,
    graph: GraphElement,
    image: ImageElement,
};

const isValidCamera = camera => typeof camera === 'object' &&
    [camera.x, camera.y, camera.zoom].every(Number.isFinite) &&
    Math.abs(camera.x) <= MAX_WORLD_COORDINATE && Math.abs(camera.y) <= MAX_WORLD_COORDINATE &&
    camera.zoom >= MIN_CAMERA_ZOOM && camera.zoom <= MAX_CAMERA_ZOOM;

/** Element type → class used to rebuild serialized elements (read-only view for importers). */
export const ELEMENT_TYPES = Object.freeze({ ...TYPE_MAP });

/** One element from its serialized form; throws when that is invalid. */
export function buildElement(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.type !== 'string') {
        throw new TypeError('JSON 檔案含無效的白板物件。');
    }
    validateWhiteboardElement(data);
    if (!Object.prototype.hasOwnProperty.call(TYPE_MAP, data.type)) {
        throw new TypeError('不支援的白板物件類型：' + data.type);
    }
    const Cls = TYPE_MAP[data.type];
    const element = Cls.fromData ? Cls.fromData(data) : new Cls();
    element.deserialize(data);
    return element;
}

/** 'board name 2026-12-22 2230', with characters that file systems refuse left out. */
export function exportName(app, date = new Date()) {
    const title = app.cloudBoards?.isCloudBoard ? app.cloudBoards.activeBoard?.title : app.localBoards && app._boardTitle?.();
    const name = String(title || 'whiteboard').replace(/[\\/:*?"<>|\p{C}\s]+/gu, ' ').trim().slice(0, 80) || 'whiteboard';
    const two = value => String(value).padStart(2, '0');
    return `${name} ${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}${two(date.getMinutes())}`;
}

/** Draw without what belongs to editing: highlighted cells, selected nodes and edges. */
function withoutHighlights(el, draw) {
    const saved = [];
    const set = (target, key, value) => { saved.push([target, key, target[key]]); target[key] = value; };
    if (el.selectedCells?.size) set(el, 'selectedCells', new Set());
    if (el.selectedIndices?.size) set(el, 'selectedIndices', new Set());
    if (el.type === 'graph') {
        for (const item of [...el.nodes.values(), ...el.edges]) if (item.selected) set(item, 'selected', false);
    }
    try { draw(); } finally { for (const [target, key, value] of saved) target[key] = value; }
}

/** Draw `elements` onto a new canvas that just fits them. Returns null when there is nothing to draw or no canvas. */
export function renderElements(elements, { padding = 40, maxScale = 2 } = {}) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of elements) {
        const b = el.getRotatedBounds ? el.getRotatedBounds() : el.getBounds();
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
    }
    const w = maxX - minX + padding * 2;
    const h = maxY - minY + padding * 2;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;

    // Keep large boards exportable without allocating an unbounded bitmap.
    const scale = Math.min(
        maxScale,
        MAX_EXPORT_CANVAS_DIMENSION / w,
        MAX_EXPORT_CANVAS_DIMENSION / h,
        Math.sqrt(MAX_EXPORT_CANVAS_PIXELS / (w * h))
    );
    if (!Number.isFinite(scale) || scale <= 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(w * scale));
    canvas.height = Math.max(1, Math.ceil(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#1e1e1e';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.translate(-minX + padding, -minY + padding);
    for (const el of elementsInPaintOrder(elements)) {
        ctx.save();
        withoutHighlights(el, () => el.draw(ctx, { zoom: 1 }));
        ctx.restore();
    }
    return canvas;
}

export function canvasToPNG(canvas) {
    return new Promise((resolve, reject) => canvas.toBlob(
        blob => (blob ? resolve(blob) : reject(new Error('The browser could not encode the canvas.'))), 'image/png'));
}

export class Serializer {
    static exportJSON(app) {
        const data = {
            version: 1,
            elements: app.elements.map(el => el.serialize()),
            camera: { x: app.camera.x, y: app.camera.y, zoom: app.camera.zoom }
        };
        // Without line breaks: indented, handwriting takes more than twice the space and could exceed the import limit.
        const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
        downloadBlob(blob, `${exportName(app)}.json`);
    }

    static importJSON(app, file) {
        return new Promise((resolve, reject) => {
            if (!file || !Number.isFinite(file.size) || file.size > MAX_IMPORT_FILE_BYTES) {
                reject(new TypeError('檔案超過 25 MB，請改用「備份與還原」開啟。'));
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                let data;
                try { data = JSON.parse(reader.result); } catch { reject(new TypeError('JSON 檔案格式錯誤。')); return; }
                try {
                    Serializer.loadJSONData(app, data);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            };
            reader.onerror = () => reject(new Error('無法讀取檔案。'));
            reader.readAsText(file);
        });
    }

    /**
     * Validate and build a board off-canvas before replacing the current one.
     * `saved`: a board this app stored itself. It may hold any number of objects, one that cannot be read is
     * left out instead of refusing all the others, and an invalid view is ignored.
     * @returns {number} how many objects were left out (always 0 without `saved`)
     */
    static loadJSONData(app, data, { preserveExternalConnections = false, saved = false } = {}) {
        if (!data || typeof data !== 'object' || !Array.isArray(data.elements)) {
            throw new TypeError('JSON 檔案格式錯誤，缺少物件清單。');
        }
        if (!saved && data.elements.length > MAX_IMPORTED_ELEMENTS) {
            throw new TypeError('檔案超過 10,000 個物件，請改用「備份與還原」開啟。');
        }

        const importedElements = [];
        const elementIds = new Set();
        let leftOut = 0, firstError = null;
        for (const ed of data.elements) {
            try {
                const el = buildElement(ed);
                // Shape and format are checked by the shared validator; ids must also be unique on the board.
                if (elementIds.has(ed.id)) throw new TypeError('白板物件 ID 重複。');
                if (ed.id !== undefined) elementIds.add(ed.id);
                importedElements.push(el);
            } catch (error) {
                if (!saved) throw error;
                firstError ??= error;
                leftOut++;
            }
        }
        if (leftOut && !importedElements.length) throw firstError;
        if (leftOut) console.warn(`[Whiteboard] Left out ${leftOut} objects that cannot be read; the first one:`, firstError);

        let camera = data.camera ?? null;
        if (camera && !isValidCamera(camera)) {
            if (!saved) throw new TypeError('白板視角設定無效。');
            camera = null;
        }
        // Older versions could zoom out further than the view goes now: stay where the view is.
        if (camera?.zoom < MIN_VIEW_ZOOM) camera = null;

        const importedById = new Map(importedElements.map(element => [element.id, element]));
        const validPortsById = new Map();
        const hasPort = (elementId, portId) => {
            const target = importedById.get(elementId);
            if (!target) return false;
            let ports = validPortsById.get(elementId);
            if (!ports) {
                ports = new Set((target.getConnectionPorts?.() || []).map(port => port.id));
                validPortsById.set(elementId, ports);
            }
            return ports.has(portId);
        };
        for (const element of importedElements) {
            if (element.shapeType !== 'line' && element.shapeType !== 'arrow') continue;
            for (const endpoint of ['p1', 'p2']) {
                const connection = element.connections?.[endpoint];
                if (connection && preserveExternalConnections &&
                    !importedById.has(connection.elementId)) continue;
                if (connection && !hasPort(connection.elementId, connection.portId)) {
                    element.connections[endpoint] = null;
                }
            }
        }

        app.elements = importedElements;
        app.layerManager?._reindex();
        if (camera) {
            app._cancelCameraAnimation?.({ save: false });
            app.camera.x = camera.x;
            app.camera.y = camera.y;
            app.camera.zoom = camera.zoom;
        }
        app.history?.clear();
        app.selectionManager.clear();
        app.renderer.markDirty();
        return leftOut;
    }
}
