/**
 * LayerManager — z-order management for elements.
 */
export class LayerManager {
    constructor(app) {
        this.app = app;
    }

    reindex() { this._reindex(); }

    _reindex() {
        this.app.elements.forEach((el, i) => { el.zIndex = i; });
        this.app.renderer.markDirty();
    }

    _pushHistory(oldArr) {
        const newArr = this.app.elements.slice();
        // Only the order: objects that came, went or were replaced without a history entry (another tab) stay that way.
        const apply = order => {
            const { elements } = this.app, byId = new Map(elements.map(el => [el.id, el]));
            const ordered = new Set(order.map(el => byId.get(el.id)).filter(Boolean));
            elements.splice(0, elements.length, ...ordered, ...elements.filter(el => !ordered.has(el)));
            this._reindex();
            if (this.app.layerPanel) this.app.layerPanel.update();
        };
        this.app.history.push({
            description: 'Reorder layers', undo: () => apply(oldArr), redo: () => apply(newArr)
        });
    }

    /**
     * Move `els` as one block to just in front of `below`, or to the very back when it is null. They keep
     * their order among themselves. Returns false when nothing changes.
     */
    placeInFrontOf(els, below = null) {
        const moving = new Set(els);
        const oldArr = this.app.elements.slice();
        const rest = oldArr.filter(el => !moving.has(el));
        const index = below ? rest.indexOf(below) + 1 : 0;
        if ((below && !index) || rest.length === oldArr.length) return false;
        rest.splice(index, 0, ...oldArr.filter(el => moving.has(el)));
        if (rest.every((el, i) => el === oldArr[i])) return false;
        this.app.elements.splice(0, oldArr.length, ...rest);
        this._reindex();
        this._pushHistory(oldArr);
        return true;
    }

    /** The four steps take one object or several, which move as one block. Each returns false when nothing changes. */
    bringToFront(els) { return this._moveBelow(els, this.app.elements.length); }

    sendToBack(els) { return this._moveBelow(els, 0); }

    moveUp(els) { return this._moveBelow(els, Math.max(...this._indicesOf(els)) + 2); }

    moveDown(els) { return this._moveBelow(els, Math.max(0, Math.min(...this._indicesOf(els)) - 1)); }

    _indicesOf(els) { return [els].flat().map(el => this.app.elements.indexOf(el)); }

    /** In front of the topmost other object among the first `count` of the board. */
    _moveBelow(els, count) {
        const moving = new Set([els].flat());
        const below = this.app.elements.slice(0, count).filter(el => !moving.has(el)).pop() || null;
        return this.placeInFrontOf([...moving], below);
    }
}
