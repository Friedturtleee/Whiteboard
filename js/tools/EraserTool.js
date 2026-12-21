/**
 * Eraser: removes every freehand stroke the round eraser sweeps over (locked and hidden
 * strokes are skipped). Strokes fade while the gesture runs and are deleted on release as
 * one undo step. Size is in screen pixels (settings.defaultEraserSize). The stylus eraser
 * end / eraser button works while the pen is selected.
 */
export class EraserTool {
    id = 'eraser';
    keepsToolOnDoubleClick = true;

    constructor() {
        this._hits = null;
        this._last = null;
    }

    static isStylusEraser(e) {
        return e.pointerType === 'pen' && (e.button === 5 || (e.buttons & 32) === 32);
    }

    canStart(app, e, currentTool) {
        return currentTool === 'pen' && EraserTool.isStylusEraser(e);
    }

    isBusy() { return Boolean(this._hits); }

    _radius(app) {
        const size = Number(app.settings?.defaultEraserSize) || 16;
        return Math.max(2, size) / 2 / app.camera.zoom;
    }

    pointerDown(app, e, { x, y }) {
        if (e.button !== 0 && e.button !== 5 && e.pointerType !== 'touch') return false;
        this._hits = [];
        this._last = { x, y };
        this._sweep(app, x, y, x, y);
        return true;
    }

    pointerMove(app, e) {
        if (!this._hits) return;
        const samples = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        for (const sample of (samples.length ? samples : [e])) {
            const { x, y } = app._worldPos(sample);
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            this._sweep(app, this._last.x, this._last.y, x, y);
            this._last = { x, y };
        }
    }

    _sweep(app, x1, y1, x2, y2) {
        const radius = this._radius(app);
        let changed = false;
        for (const el of app.elements) {
            if (el.type !== 'pen' || el.hidden || el.locked || el._erasePreview) continue;
            if (typeof el.hitsSweep === 'function' && el.hitsSweep(x1, y1, x2, y2, radius)) {
                el._erasePreview = true;
                this._hits.push(el);
                changed = true;
            }
        }
        if (changed) app.renderer.markDirty();
    }

    pointerUp(app) {
        const all = this._hits || [];
        this._hits = null;
        this._last = null;
        for (const el of all) el._erasePreview = false;
        const hits = all.filter(el => app.elements.includes(el));
        if (hits.length) {
            app.history.pushDelete(app, hits);
            const removed = new Set(hits);
            for (let i = app.elements.length - 1; i >= 0; i--) {
                if (removed.has(app.elements[i])) app.elements.splice(i, 1);
            }
            app.selectionManager.selectedElements = app.selectionManager.selectedElements
                .filter(el => !removed.has(el));
            app.layerManager._reindex();
        }
        app.renderer.markDirty();
        app._refreshUI();
    }

    cancel(app) {
        for (const el of this._hits || []) el._erasePreview = false;
        this._hits = null;
        this._last = null;
        app.renderer.markDirty();
    }
}
