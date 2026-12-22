/**
 * SceneCache — keeps panning and zooming smooth on boards with thousands of strokes, the way map apps do it.
 *
 * Painting such a board takes longer than one frame. So while only the view changes, the last painting is
 * shown moved and scaled, and a sharp one for the current view is painted into a second bitmap, a slice per
 * frame, and swapped in when it is complete. Small boards never use this and are painted directly.
 *
 * The bitmap holds the objects only (transparent, a little larger than the window); background, grid and
 * selection are cheap and always drawn fresh.
 */
import { elementsInPaintOrder } from '../core/ElementOrder.js';

const HEAVY_WEIGHT = 12_000;            // roughly: stroke points in view that no longer fit into one frame
const MARGIN = 0.15;                    // of the window, on each side
const IDLE_BUILD_DELAY_MS = 350;
const SETTLE_DELAY_MS = 200;
const SLOW_FRAME_MS = 26, FAST_FRAME_MS = 19;
const MIN_SLICE = 1500, MAX_SLICE = 80_000;

/** Rough painting cost of an element, in stroke points. */
export function elementWeight(el) {
    if (el.type === 'pen') return el.points?.length || 1;
    if (el.type === 'graph') return el.nodes.size * 10 + el.edges.length * 8;
    if (el.type === 'matrix') return (el.rows || 1) * (el.cols || 1) * 5;
    return 60;
}

export class SceneCache {
    constructor(renderer) {
        this.renderer = renderer;
        this.isHeavy = false;
        this.front = null;              // the finished painting: { canvas, camera, width, height, dpr, … }
        this.build = null;              // the one being painted
        this.isPreviewing = false;      // the screen shows a moved or scaled painting
        this.contentChanged = false;    // something other than the view changed since the front was painted
        this.slice = 12_000;
        this._spare = null;
        this._idleTimer = null;
        this._lastFrameAt = 0;
    }

    /** Called with the weight of everything visible whenever the board was painted directly. */
    paintedDirectly(weight) {
        this.isPreviewing = false;
        this.isHeavy = weight > HEAVY_WEIGHT;
        clearTimeout(this._idleTimer);
        if (!this.isHeavy) {
            this.front = this.build = this._spare = null;
            return;
        }
        // Prepare the bitmap while nothing happens, so that the next pan or zoom starts without a hitch.
        this._idleTimer = setTimeout(() => {
            if (!this.isHeavy || this.isPreviewing || this.renderer.isLive || (this.front && !this.front.isStale)) return;
            this.contentChanged = false;
            this._begin();
            this.renderer.requestFrame();
        }, IDLE_BUILD_DELAY_MS);
    }

    noteContentChange() {
        this.contentChanged = true;
        if (this.front) this.front.isStale = true;
        if (!this.isPreviewing) this.build = null;
    }

    /** Another slice of a painting that is prepared in the background. Nothing on screen changes. */
    continueInBackground() {
        if (!this.build || this.isPreviewing) return;
        if (!this._paintSlice()) this.renderer.requestFrame();
    }

    /**
     * Show the view from the bitmap. Returns false when the board has to be painted directly instead: it is
     * small, or it changed while the view stayed the same.
     */
    render(ctx, moved) {
        if (!this.isHeavy || (!moved && !this.isPreviewing)) return false;
        if (!this.isPreviewing) {
            // First frame of a gesture: from here on a slightly outdated painting is better than a slow one.
            if (this.build && !this.contentChanged) this._paintSlice(Infinity);
            if (!this.front || this.front.isStale) {
                this._begin();
                this._paintSlice(Infinity);
            }
            clearTimeout(this._idleTimer);
            this.contentChanged = false;
            this.isPreviewing = true;
        }
        if (this._isExact()) {
            this.isPreviewing = false;
            if (this.contentChanged) return false;
            this._settleLater();
        } else {
            if (!this.build) this._begin();
            this._paintSlice();
            this.renderer.requestFrame();
        }
        this._blit(ctx);
        return true;
    }

    /**
     * Browsers place glyphs up to a pixel differently in another bitmap. Paint once directly when the gesture
     * is over, so that text does not appear to jump at the next click.
     */
    _settleLater() {
        clearTimeout(this._idleTimer);
        this._idleTimer = setTimeout(() => {
            if (this.isPreviewing || this.renderer.isLive) return;
            this.renderer.needsRedraw = true;
            this.renderer.requestFrame();
        }, SETTLE_DELAY_MS);
    }

    _isExact() {
        const { front } = this, { camera, width, height, dpr } = this.renderer.viewState();
        return Boolean(front) && front.view.x === camera.x && front.view.y === camera.y && front.view.zoom === camera.zoom &&
            front.width === width && front.height === height && front.dpr === dpr;
    }

    _begin() {
        const { renderer } = this, { camera, width, height, dpr } = renderer.viewState();
        const marginX = Math.round(width * MARGIN), marginY = Math.round(height * MARGIN);
        const canvas = this._spare || document.createElement('canvas');
        this._spare = null;
        const canvasWidth = width + 2 * marginX, canvasHeight = height + 2 * marginY;
        const ctx = canvas.getContext('2d');
        if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) {
            canvas.width = canvasWidth;
            canvas.height = canvasHeight;
        } else {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvasWidth, canvasHeight);
        }
        const scale = camera.zoom * dpr;
        // The same view with its origin at the corner of the larger bitmap.
        const paintCamera = Object.assign(Object.create(Object.getPrototypeOf(camera)), camera,
            { x: camera.x - marginX / scale, y: camera.y - marginY / scale });
        const area = {
            minX: paintCamera.x, minY: paintCamera.y,
            maxX: paintCamera.x + canvasWidth / scale, maxY: paintCamera.y + canvasHeight / scale
        };
        this.build = {
            canvas, ctx, width, height, dpr, camera: paintCamera, view: { x: camera.x, y: camera.y, zoom: camera.zoom },
            items: elementsInPaintOrder(renderer.app.elements).filter(el => !el.hidden && !renderer._isOutsideView(el, area)),
            next: 0, isStale: false
        };
    }

    /** Paint about `budget` worth of objects. Returns true when the painting is finished (and now the front). */
    _paintSlice(budget = this._nextSlice()) {
        const { build, renderer } = this, { ctx, camera, dpr, items } = build;
        const scale = camera.zoom * dpr;
        ctx.setTransform(scale, 0, 0, scale, -camera.x * scale, -camera.y * scale);
        let weight = 0;
        while (build.next < items.length && weight < budget) {
            const el = items[build.next++];
            renderer._drawElement(ctx, el, camera);
            weight += elementWeight(el);
        }
        if (build.next < items.length) return false;
        this._spare = this.front?.canvas || null;
        this.front = build;
        this.build = null;
        build.items = null;
        return true;
    }

    /** As much per frame as this computer manages without dropping below about 50 frames a second. */
    _nextSlice() {
        const now = performance.now(), elapsed = now - this._lastFrameAt;
        this._lastFrameAt = now;
        if (elapsed < 200) {
            if (elapsed > SLOW_FRAME_MS) this.slice *= 0.7;
            else if (elapsed < FAST_FRAME_MS) this.slice *= 1.2;
            this.slice = Math.min(MAX_SLICE, Math.max(MIN_SLICE, this.slice));
        }
        return this.slice;
    }

    _blit(ctx) {
        const { front } = this, { camera, dpr } = this.renderer.viewState();
        const ratio = camera.zoom / front.camera.zoom, scale = camera.zoom * dpr;
        let x = (front.camera.x - camera.x) * scale, y = (front.camera.y - camera.y) * scale;
        if (ratio === 1) {
            // Whole pixels keep the text crisp; the difference is invisible while moving.
            x = Math.round(x);
            y = Math.round(y);
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(front.canvas, x, y, front.canvas.width * ratio, front.canvas.height * ratio);
    }
}
