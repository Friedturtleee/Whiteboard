/**
 * Commands on whole objects: copy, paste, duplicate and delete.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { PASTE_OFFSET, ELEMENT_TYPE_MAP } from './constants.js';

export class ObjectCommandsModule {
    /** The selection from back to front (`selectedElements` is in the order of the clicks), so that copies stack alike. */
    _selectionInBoardOrder() {
        const selected = new Set(this.selectionManager.selectedElements);
        return this.elements.filter(el => selected.has(el));
    }

    // ── Delete ───────────────────────────────────────────

    /** The Delete key: the selected cells or items of a single object, otherwise the selected objects. */
    _deleteSelection() {
        const [el, other] = this.selectionManager.selectedElements;
        const single = el && !other && !el.locked ? el : null;
        if (single?.selectedCells?.size) this._deleteSelectedMatrixCells(single);
        else if (single?.selectedIndices?.size) this._deleteSelectedItems(single);
        else {
            this._deleteSelectedObjects();
            // Clicking a node and pressing Delete may have been meant for the node: say once how that is done.
            if (single?.type === 'graph' && single.nodes.size > 1 && !this._saidHowToDeleteNodes) {
                this._saidHowToDeleteNodes = true;
                this._toast('已刪除整張圖，Ctrl+Z 可復原。右鍵點節點或邊，可以只刪除它。', 5000);
            }
        }
    }

    /** Enter does the same as a double-click. Returns false when there is nothing to write in the selection. */
    _editSelectedObject() {
        const [el, other] = this.selectionManager.selectedElements;
        if (!el || other || el.locked || el.hidden) return false;
        if (el.type === 'text') this._startTextEditing(el);
        else if (['matrix', 'stack', 'queue', 'graph', 'tree', 'markdown'].includes(el.type)) this._editElementData(el);
        else return false;
        return true;
    }

    _deleteSelectedObjects() {
        const removed = this.selectionManager.selectedElements.filter(el => !el.locked);
        if (!removed.length) return;
        this.history.pushDelete(this, removed);
        this.selectionManager.deleteSelected();
        this._refreshUI();
    }

    // ── Copy and paste ───────────────────────────────────

    _copyToClipboard() {
        const sel = this._selectionInBoardOrder();
        if (!sel.length) return;
        this._clipboard = sel.map(el => JSON.parse(JSON.stringify(el.serialize())));
        this.importer?.onElementsCopied(this._clipboard);
    }

    _remapDuplicatedConnections(elements, idMap) {
        for (const el of elements) {
            if (el.shapeType !== 'line' && el.shapeType !== 'arrow') continue;
            for (const endpoint of ['p1', 'p2']) {
                const connection = el.connections?.[endpoint];
                const duplicateId = connection && idMap.get(connection.elementId);
                if (duplicateId) connection.elementId = duplicateId;
                else if (connection) el.connections[endpoint] = null;   // a copy would snap back onto the original
            }
        }
    }

    /** Offset serialized element data in place (pen strokes keep their geometry in `points`). */
    _shiftSerializedData(data, dx, dy) {
        if (Array.isArray(data.points)) {
            data.points = data.points.map(point => ({ ...point, x: point.x + dx, y: point.y + dy }));
        }
        data.x += dx;
        data.y += dy;
    }

    /** Build a new element (fresh id) from serialized data, moved by (dx, dy). */
    _createOffsetCopy(source, dx, dy) {
        const data = JSON.parse(JSON.stringify(source));
        const Cls = ELEMENT_TYPE_MAP[data.type];
        if (!Cls) return null;
        delete data.id;                     // a new id is generated
        const isPen = data.type === 'pen';  // bounds are recalculated from points on deserialize
        if (!isPen) { data.x += dx; data.y += dy; }
        const element = Cls.fromData ? Cls.fromData(data) : new Cls();
        element.deserialize(data);
        if (isPen) {
            if (typeof element.translate === 'function') element.translate(dx, dy);
            else this._shiftSerializedData(element, dx, dy);   // same shape: points[] + x/y
        }
        return element;
    }

    /** Paste a little beside the original, or in the middle of the view when that would be out of sight. */
    _pasteOffset(items) {
        const boxes = items.map(({ x, y, width = 0, height = 0 }) => ({
            left: Math.min(x, x + width), right: Math.max(x, x + width),
            top: Math.min(y, y + height), bottom: Math.max(y, y + height)
        }));
        const left = Math.min(...boxes.map(box => box.left)), right = Math.max(...boxes.map(box => box.right));
        const top = Math.min(...boxes.map(box => box.top)), bottom = Math.max(...boxes.map(box => box.bottom));
        const { clientWidth, clientHeight } = this.canvas;
        const from = this.camera.screenToWorld(0, 0), to = this.camera.screenToWorld(clientWidth, clientHeight);
        const visible = right + PASTE_OFFSET > from.x && left + PASTE_OFFSET < to.x &&
            bottom + PASTE_OFFSET > from.y && top + PASTE_OFFSET < to.y;
        if (visible || ![left, right, top, bottom].every(Number.isFinite) || !clientWidth) return [PASTE_OFFSET, PASTE_OFFSET];
        return [(from.x + to.x - left - right) / 2, (from.y + to.y - top - bottom) / 2];
    }

    _pasteFromClipboard() {
        if (!this._clipboard?.length) return;
        const [dx, dy] = this._pasteOffset(this._clipboard);
        this._addCopies(this._clipboard, dx, dy);
        // The next paste goes on from here.
        for (const data of this._clipboard) this._shiftSerializedData(data, dx, dy);
    }

    _duplicateSelected() {
        const sel = this._selectionInBoardOrder().filter(el => !el.locked);
        this._addCopies(sel.map(el => el.serialize()), PASTE_OFFSET, PASTE_OFFSET);
    }

    /** Put copies of serialized elements on the board, all of them selected, as one undo step. */
    _addCopies(items, dx, dy) {
        const copies = [], idMap = new Map();
        for (const data of items) {
            const copy = this._createOffsetCopy(data, dx, dy);
            if (!copy) continue;
            if (data.id) idMap.set(data.id, copy.id);
            copies.push(copy);
        }
        if (!copies.length) return;
        this._remapDuplicatedConnections(copies, idMap);
        this.elements.push(...copies);
        this.history.pushAdd(this, copies);
        this.selectionManager.selectedElements = [...copies];     // not the array of the undo step: Shift+click changes it
        this.layerManager._reindex();
        this._refreshUI();
    }
}
