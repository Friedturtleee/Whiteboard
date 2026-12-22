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
        this.app.history.push({
            description: 'Reorder layers',
            undo: () => {
                this.app.elements.splice(0, this.app.elements.length, ...oldArr);
                this._reindex();
                if (this.app.layerPanel) this.app.layerPanel.update();
            },
            redo: () => {
                this.app.elements.splice(0, this.app.elements.length, ...newArr);
                this._reindex();
                if (this.app.layerPanel) this.app.layerPanel.update();
            }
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

    bringToFront(el) {
        const idx = this.app.elements.indexOf(el);
        if (idx < 0 || idx === this.app.elements.length - 1) return;
        const oldArr = this.app.elements.slice();
        this.app.elements.splice(idx, 1);
        this.app.elements.push(el);
        this._reindex();
        this._pushHistory(oldArr);
    }

    sendToBack(el) {
        const idx = this.app.elements.indexOf(el);
        if (idx <= 0) return;
        const oldArr = this.app.elements.slice();
        this.app.elements.splice(idx, 1);
        this.app.elements.unshift(el);
        this._reindex();
        this._pushHistory(oldArr);
    }

    moveUp(el) {
        const idx = this.app.elements.indexOf(el);
        if (idx < 0 || idx >= this.app.elements.length - 1) return;
        const oldArr = this.app.elements.slice();
        [this.app.elements[idx], this.app.elements[idx + 1]] =
            [this.app.elements[idx + 1], this.app.elements[idx]];
        this._reindex();
        this._pushHistory(oldArr);
    }

    moveDown(el) {
        const idx = this.app.elements.indexOf(el);
        if (idx <= 0) return;
        const oldArr = this.app.elements.slice();
        [this.app.elements[idx], this.app.elements[idx - 1]] =
            [this.app.elements[idx - 1], this.app.elements[idx]];
        this._reindex();
        this._pushHistory(oldArr);
    }
}
