import { PenElement } from '../elements/PenElement.js';

/**
 * Freehand pen. Every coalesced pointer sample is used (fast strokes stay smooth), samples are
 * smoothed with a light exponential filter, stylus pressure is kept per point, Shift draws a
 * straight segment, and a tap leaves a dot. While drawing, the renderer only repaints the live
 * stroke over a cached bitmap of the rest of the board.
 */
export class PenTool {
    id = 'pen';
    keepsToolOnDoubleClick = true;

    constructor() {
        this.element = null;
        this._last = null;   // last smoothed point (world)
        this._raw = null;    // last raw pointer position (world)
    }

    static pressure(e) {
        return e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : undefined;
    }

    /** Input smoothing 0..0.7 from the "pen smoothing" setting (1..10). */
    static streamline(app) {
        const level = Math.max(1, Math.min(10, Number(app.settings?.defaultPenSmoothing) || 3));
        return Math.min(0.7, 0.07 * level);
    }

    isBusy() { return Boolean(this.element); }

    pointerDown(app, e, { x, y }) {
        if (e.button !== 0 && e.pointerType !== 'touch') return false;
        const el = new PenElement(x, y);
        app._applyInheritedColor(el);
        el.strokeWidth = app.settings.defaultPenSize || 2;
        const opacity = Number(app.settings.defaultPenOpacity);
        if (Number.isFinite(opacity) && opacity > 0 && opacity <= 1) el.opacity = opacity;
        el._live = true;
        el.addPoint(x, y, PenTool.pressure(e));
        app.elements.push(el);
        app.selectionManager.clear();
        this.element = el;
        this._last = { x, y };
        this._raw = { x, y };
        app.renderer.beginLiveLayer?.([el]);
        return true;
    }

    pointerMove(app, e) {
        const el = this.element;
        if (!el) return;
        if (e.shiftKey) {
            // Straight segment from the first point to the pointer.
            const { x, y } = app._worldPos(e);
            const first = el.points[0];
            el.points = [first];
            el._recalcBounds();
            el.addPoint(x, y, PenTool.pressure(e) ?? first.p);
            this._last = this._raw = { x, y };
            app.renderer.markDirty();
            return;
        }
        const samples = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        const minDist = 0.6 / app.camera.zoom;
        const k = PenTool.streamline(app);
        let changed = false;
        for (const sample of (samples.length ? samples : [e])) {
            const { x: rx, y: ry } = app._worldPos(sample);
            if (!Number.isFinite(rx) || !Number.isFinite(ry)) continue;
            this._raw = { x: rx, y: ry };
            const sx = this._last.x + (rx - this._last.x) * (1 - k);
            const sy = this._last.y + (ry - this._last.y) * (1 - k);
            if (Math.hypot(sx - this._last.x, sy - this._last.y) < minDist) continue;
            if (el.addPoint(sx, sy, PenTool.pressure(sample))) {
                this._last = { x: sx, y: sy };
                changed = true;
            }
        }
        if (changed) app.renderer.markDirty();
    }

    pointerUp(app, e) {
        const el = this.element;
        if (!el) return;
        // Catch up with the lagging smoothed point so the line ends where the pen lifted.
        const raw = this._raw, last = this._last;
        if (raw && last && !e.shiftKey && Math.hypot(raw.x - last.x, raw.y - last.y) >= 0.5 / app.camera.zoom) {
            el.addPoint(raw.x, raw.y, el.points[el.points.length - 1]?.p);
        }
        el._live = false;
        app.renderer.endLiveLayer?.();
        if (el.points.length > 2) el.optimize(0.35 / app.camera.zoom);
        app.layerManager._reindex();
        app._pushCreation(el);
        app.selectionManager.clear();   // finished strokes stay unselected
        this._reset();
        app._refreshUI();
    }

    cancel(app) {
        const el = this.element;
        if (el) {
            const index = app.elements.indexOf(el);
            if (index >= 0) app.elements.splice(index, 1);
            app.renderer.endLiveLayer?.();
        }
        this._reset();
    }

    _reset() {
        this.element = null;
        this._last = null;
        this._raw = null;
    }
}
