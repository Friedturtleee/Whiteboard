import { elementsInPaintOrder } from '../core/ElementOrder.js';
import { SceneCache, elementWeight } from './SceneCache.js';

const GUIDE_COLOR = '#ff6fb1';      // unlike the blue selection frame and the palette's usual ink

/**
 * Renderer — draws on demand: a requestAnimationFrame is only scheduled while
 * the board is dirty, so an idle whiteboard costs no frames at all.
 */
export class Renderer {
    constructor(canvas, ctx, camera, grid, app) {
        this.canvas = canvas;
        this.ctx = ctx;
        this.camera = camera;
        this.grid = grid;
        this.app = app;
        this.needsRedraw = true;
        this._rafId = null;
        this._running = false;
        this._dprQuery = null;
        this._dprListener = null;
        this._loop = this._loop.bind(this);
        this._scene = new SceneCache(this);
        this._markedView = this._paintedView = '';   // the view at the last markDirty() / frame
    }

    start() {
        this._running = true;
        this._watchDevicePixelRatio();
        this._schedule();
    }

    stop() {
        this._running = false;
        if (this._rafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this._rafId);
        }
        this._rafId = null;
        this._unwatchDevicePixelRatio();
    }

    /** Whether something other than the view changed is seen from the view being the same as last time. */
    markDirty() {
        const view = this._viewKey();
        if (view === this._markedView) this._scene.noteContentChange();
        this._markedView = view;
        this.needsRedraw = true;
        if (this._running && this._rafId === null) this._schedule();
    }

    _schedule() {
        if (typeof requestAnimationFrame !== 'function') return;
        this._rafId = requestAnimationFrame(this._loop);
    }

    /** A frame for work in progress (SceneCache), without anything having changed. */
    requestFrame() {
        if (this._running && this._rafId === null) this._schedule();
    }

    _viewKey() {
        const { x, y, zoom } = this.camera;
        return `${x}|${y}|${zoom}`;
    }

    viewState() {
        return {
            camera: this.camera, width: this.canvas.width, height: this.canvas.height,
            dpr: (typeof window !== 'undefined' && window.devicePixelRatio) || 1
        };
    }

    get isLive() { return Boolean(this._liveElements()); }

    _loop() {
        this._rafId = null;
        if (!this._running) return;
        if (!this.needsRedraw && !this._scene.isPreviewing) {
            this._scene.continueInBackground();
            return;
        }
        this.needsRedraw = false;
        this._render();
        this.app?._inlineEdit?.place?.();       // the text box of a value that is edited on the board
        this.onFrame?.();                       // overlays that follow the camera (collaborators' cursors)
    }

    // ── Device pixel ratio ───────────────────────────────────────────────

    /**
     * Resize the backing store to clientSize * devicePixelRatio. Only touches
     * canvas.width/height when they actually differ, because assigning them
     * clears the bitmap.
     */
    syncCanvasSize() {
        const { canvas } = this;
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!(w > 0 && h > 0)) return false;
        const pixelWidth = Math.floor(w * dpr), pixelHeight = Math.floor(h * dpr);
        if (canvas.width === pixelWidth && canvas.height === pixelHeight) return false;
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        return true;
    }

    _watchDevicePixelRatio() {
        this._unwatchDevicePixelRatio();
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        // A resolution media query only matches one exact ratio, so re-arm it after every change.
        const query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
        const listener = () => {
            this.syncCanvasSize();
            this.markDirty();
            if (this._running) this._watchDevicePixelRatio();
        };
        if (typeof query.addEventListener === 'function') query.addEventListener('change', listener);
        else if (typeof query.addListener === 'function') query.addListener(listener);
        this._dprQuery = query;
        this._dprListener = listener;
    }

    _unwatchDevicePixelRatio() {
        const query = this._dprQuery, listener = this._dprListener;
        this._dprQuery = this._dprListener = null;
        if (!query || !listener) return;
        if (typeof query.removeEventListener === 'function') query.removeEventListener('change', listener);
        else if (typeof query.removeListener === 'function') query.removeListener(listener);
    }

    // ── Culling ──────────────────────────────────────────────────────────

    /** Visible world rectangle, or null when the camera state is unusable. */
    _getVisibleWorldRect(canvasWidth, canvasHeight, dpr) {
        const { camera } = this;
        const zoom = camera.zoom;
        if (!(zoom > 0)) return null;
        const minX = camera.x, minY = camera.y;
        const maxX = minX + canvasWidth / (dpr * zoom);
        const maxY = minY + canvasHeight / (dpr * zoom);
        return [minX, minY, maxX, maxY].every(Number.isFinite) ? { minX, minY, maxX, maxY } : null;
    }

    /**
     * True only when the element's (rotated, padded) world bounds lie fully outside the
     * view. Anything whose bounds cannot be computed is reported as visible.
     */
    _isOutsideView(el, view) {
        if (!view) return false;
        let b;
        try {
            b = typeof el.getRotatedBounds === 'function' ? el.getRotatedBounds()
                : (typeof el.getBounds === 'function' ? el.getBounds() : null);
        } catch { return false; }
        if (!b || ![b.x, b.y, b.w, b.h].every(Number.isFinite)) return false;
        const zoom = this.camera.zoom;
        // Stroke, arrow heads, antialiasing, selection handles (~40 screen px) and a
        // proportional allowance for content that spills slightly past its bounds.
        const pad = (Math.max(0, Number(el.strokeWidth) || 0)) * 2 + 24 +
            Math.max(Math.abs(b.w), Math.abs(b.h)) * 0.1 + 40 / zoom;
        const minX = Math.min(b.x, b.x + b.w) - pad, maxX = Math.max(b.x, b.x + b.w) + pad;
        const minY = Math.min(b.y, b.y + b.h) - pad, maxY = Math.max(b.y, b.y + b.h) + pad;
        return maxX < view.minX || minX > view.maxX || maxY < view.minY || minY > view.maxY;
    }

    // ── Live layer ───────────────────────────────────────────────────────
    /**
     * While a freehand stroke is drawn only that stroke changes, so everything else is painted
     * once into an offscreen bitmap and each frame just blits it and draws the live elements.
     * This keeps pen latency flat no matter how large the board is.
     */
    beginLiveLayer(elements) {
        this._liveSet = new Set(elements);
        this._liveCache = null;
        this.markDirty();
    }

    endLiveLayer() {
        this._liveSet = null;
        this._liveCache = null;
        this.markDirty();
    }

    /** Repaint the cached background, e.g. when a collaborator edits it during a local gesture. */
    invalidateLiveCache() {
        this._liveCache = null;
        this._scene.noteContentChange();
    }

    _setCameraTransform(ctx, dpr) {
        const { camera } = this;
        ctx.setTransform(
            camera.zoom * dpr, 0, 0, camera.zoom * dpr,
            -camera.x * camera.zoom * dpr,
            -camera.y * camera.zoom * dpr
        );
    }

    _render() {
        const { canvas, ctx, camera } = this;
        const w = canvas.width;
        const h = canvas.height;
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;

        const live = this._liveElements();
        if (live && typeof document !== 'undefined') {
            let ids = '';
            for (const el of live) ids += el.id + ',';
            const key = `${camera.x}|${camera.y}|${camera.zoom}|${w}|${h}|${dpr}|${ids}`;
            let cache = this._liveCache;
            if (!cache || cache.key !== key) {
                const layer = cache?.canvas || document.createElement('canvas');
                layer.width = w;
                layer.height = h;
                const layerCtx = layer.getContext('2d');
                if (layerCtx) {
                    this._paintScene(layerCtx, w, h, dpr, live);
                    cache = this._liveCache = { key, canvas: layer };
                } else {
                    cache = null;
                }
            }
            if (cache) {
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.drawImage(cache.canvas, 0, 0);
                this._setCameraTransform(ctx, dpr);
                for (const el of elementsInPaintOrder([...live])) {
                    if (!el.hidden && this.app.elements.includes(el)) this._drawElement(ctx, el);
                }
                this._drawSelectionOverlay(ctx, dpr);
                return;
            }
        }

        this._liveCache = null;
        const view = this._viewKey(), moved = view !== this._paintedView;
        this._paintedView = view;
        if (this._scene.isHeavy) this._paintBackground(ctx, w, h, dpr);
        if (!this._scene.render(ctx, moved)) this._scene.paintedDirectly(this._paintScene(ctx, w, h, dpr, null));
        this._setCameraTransform(ctx, dpr);
        this._drawSelectionOverlay(ctx, dpr);
    }

    /** The only elements that change until the current gesture ends (perhaps none), or null when anything may change. */
    _liveElements() {
        const live = this._liveSet || this._transformLiveSet();
        if (live?.size) return live;
        // A small board is painted directly: text may move by a fraction of a pixel in another bitmap (see SceneCache).
        return this._scene.isHeavy ? this._gestureLiveSet() : null;
    }

    /** A selection box, a new edge, an element being drawn or a node being moved. */
    _gestureLiveSet() {
        const { selectionManager, _edgePreview, _creatingElement, _nodeDrag } = this.app, box = selectionManager.rubberBand;
        if (_creatingElement) return new Set([_creatingElement]);
        if (_nodeDrag?.started) return this._withConnectors(new Set([_nodeDrag.graph]));
        return _edgePreview || box?.w || box?.h ? new Set() : null;
    }

    _withConnectors(elements) { return this.app._withConnectors?.(elements) || elements; }

    /** Elements being dragged / resized / rotated: only they change until the gesture ends. */
    _transformLiveSet() {
        const t = this.app?.transform;
        if (!t || !t.mode) return null;
        if (t.mode === 'drag' && Array.isArray(t.startPositions) && t.startPositions.length) {
            return this._withConnectors(new Set(t.startPositions.map(position => position.el)));
        }
        if ((t.mode === 'resize' || t.mode === 'rotate') && t.targetElement) return this._withConnectors(new Set([t.targetElement]));
        return null;
    }

    _paintBackground(ctx, w, h, dpr) {
        const { camera, grid, app } = this;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = '#1e1e1e';
        ctx.fillRect(0, 0, w, h);
        this._setCameraTransform(ctx, dpr);

        if (!app.settings || app.settings.showGrid !== false) {
            grid.draw(ctx, camera, w / dpr, h / dpr);
        }
    }

    /** Background, grid and every visible element (minus `exclude`), in paint order. Returns their total weight. */
    _paintScene(ctx, w, h, dpr, exclude) {
        this._paintBackground(ctx, w, h, dpr);
        let weight = 0;
        const view = this._getVisibleWorldRect(w, h, dpr);
        for (const el of elementsInPaintOrder(this.app.elements)) {
            if (el.hidden || exclude?.has(el)) continue;
            if (this._isOutsideView(el, view)) continue;
            this._drawElement(ctx, el);
            weight += elementWeight(el);
        }
        return weight;
    }

    _drawElement(ctx, el, camera = this.camera) {
        ctx.save();
        try {
            el.draw(ctx, camera);
        } catch (err) {
            // Defensive: if one element fails to draw, don't break the whole canvas
            console.error('[Renderer] draw error for element', el.id, el.type, err);
            ctx.strokeStyle = '#e06c75';
            ctx.lineWidth = 2 / camera.zoom;
            ctx.setLineDash([4 / camera.zoom, 4 / camera.zoom]);
            ctx.strokeRect(el.x, el.y, el.width || 60, el.height || 40);
            ctx.setLineDash([]);
        }
        ctx.restore();
    }

    _drawSelectionOverlay(ctx, dpr) {
        const { app, camera } = this;
        const sel = app.selectionManager;
        // What an open editor is going to add to the board (see StructureEditor.js).
        for (const el of app._previewElements || []) this._drawElement(ctx, el);
        const selected = sel.selectedElements;

        if (selected.length === 1) {
            // Handles are only operable for a single selection (see HitTest / app.js).
            const el = selected[0];
            if (!el.hidden && !el.isEditing && !el.isEditingNode && !el.isEditingEdge) {
                ctx.save();
                this._drawElementHandles(ctx, el);
                ctx.restore();
            }
        } else if (selected.length > 1) {
            ctx.save();
            this._drawGroupBounds(ctx, selected);
            ctx.restore();
        }

        if (app.transform.guides?.length) this._drawGuides(ctx, app.transform.guides, dpr);

        // Draw rubber-band rectangle
        if (sel.rubberBand) {
            const rb = sel.rubberBand;
            ctx.strokeStyle = 'rgba(80,140,200,0.7)';
            ctx.fillStyle = 'rgba(80,140,200,0.15)';
            ctx.lineWidth = 1 / camera.zoom;
            ctx.fillRect(rb.x, rb.y, rb.w, rb.h);
            ctx.strokeRect(rb.x, rb.y, rb.w, rb.h);
        }

        // Draw edge-creation preview line (for graph)
        if (app._edgePreview) {
            const ep = app._edgePreview;
            ctx.strokeStyle = 'rgba(200,200,200,0.5)';
            ctx.lineWidth = 2 / camera.zoom;
            ctx.setLineDash([6 / camera.zoom, 4 / camera.zoom]);
            ctx.beginPath();
            ctx.moveTo(ep.x1, ep.y1);
            ctx.lineTo(ep.x2, ep.y2);
            ctx.stroke();
            ctx.setLineDash([]);
        }

        // Draw connection port hints when dragging a line endpoint
        if (app.transform.mode === 'endpoint') {
            this._drawConnectionPortHints(ctx);
        }
    }

    /** Alignment guides of the current drag: thin lines, and |—| marks for equal gaps (see core/Snapping.js). */
    _drawGuides(ctx, guides, dpr) {
        const { camera } = this;
        const overshoot = 6, tick = 4;
        // In whole screen pixels: a hairline between two pixels would come out faint and blurred.
        const pixel = (value, origin) => Math.round((value - origin) * camera.zoom) + 0.5;
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.strokeStyle = GUIDE_COLOR;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (const { kind, axis, at, from, to } of guides) {
            const line = kind === 'line';
            // An alignment line runs across its axis, a gap along it.
            const horizontal = (axis === 'x') !== line;
            const along = horizontal ? camera.x : camera.y, across = horizontal ? camera.y : camera.x;
            const segment = (a1, c1, a2, c2) => {
                ctx.moveTo(horizontal ? a1 : c1, horizontal ? c1 : a1);
                ctx.lineTo(horizontal ? a2 : c2, horizontal ? c2 : a2);
            };
            const start = pixel(from, along), end = pixel(to, along), side = pixel(at, across);
            if (line) segment(start - overshoot, side, end + overshoot, side);
            else {
                segment(start, side, end, side);
                for (const edge of [start, end]) segment(edge, side - tick, edge, side + tick);
            }
        }
        ctx.stroke();
        ctx.restore();
    }

    /** One dashed box around a multi-selection (no handles: they are not operable). */
    _drawGroupBounds(ctx, elements) {
        const { camera } = this;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const el of elements) {
            if (el.hidden || el.isEditing || el.isEditingNode || el.isEditingEdge) continue;
            const b = el.getRotatedBounds ? el.getRotatedBounds() : el.getBounds();
            if (!b || ![b.x, b.y, b.w, b.h].every(Number.isFinite)) continue;
            minX = Math.min(minX, b.x, b.x + b.w); maxX = Math.max(maxX, b.x, b.x + b.w);
            minY = Math.min(minY, b.y, b.y + b.h); maxY = Math.max(maxY, b.y, b.y + b.h);
        }
        if (minX === Infinity) return;
        ctx.strokeStyle = 'rgba(80,140,200,0.8)';
        ctx.lineWidth = 1.5 / camera.zoom;
        ctx.setLineDash([4 / camera.zoom, 3 / camera.zoom]);
        ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
        ctx.setLineDash([]);
    }

    _drawElementHandles(ctx, el) {
        const bounds = el.getBounds();
        if (!bounds) return;
        const { camera } = this;
        const lw = 1.5 / camera.zoom;
        const hs = 5 / camera.zoom; // handle size (half)

        // ── Line / Arrow: two circular endpoint handles only ──────────────
        if (el.shapeType === 'line' || el.shapeType === 'arrow') {
            // Same world-space endpoints HitTest.hitTestHandles uses (honours rotation).
            const p1 = el.getEndpointWorld?.(0) ?? el.toWorldPoint(el.x, el.y);
            const p2 = el.getEndpointWorld?.(1) ?? el.toWorldPoint(el.x + el.width, el.y + el.height);
            const x1 = p1.x, y1 = p1.y;
            const x2 = p2.x, y2 = p2.y;
            const r  = 5.5 / camera.zoom;

            // Dashed guide line
            ctx.strokeStyle = 'rgba(80,140,200,0.45)';
            ctx.lineWidth = lw;
            ctx.setLineDash([4 / camera.zoom, 3 / camera.zoom]);
            ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
            ctx.setLineDash([]);

            // Draw P1 and P2 handles
            for (let i = 0; i < 2; i++) {
                const px = i === 0 ? x1 : x2;
                const py = i === 0 ? y1 : y2;
                const conn = i === 0 ? el.connections?.p1 : el.connections?.p2;
                ctx.beginPath();
                ctx.arc(px, py, r, 0, Math.PI * 2);
                ctx.fillStyle = conn ? 'transparent' : '#ffffff';
                ctx.fill();
                ctx.strokeStyle = conn ? 'transparent' : 'rgba(80,140,200,0.9)';
                ctx.lineWidth = lw;
                ctx.stroke();
            }
            return; // skip standard bounding-box handles
        }

        // Bounding box
        ctx.save();
        if (el.rotation) {
            const { x: cx, y: cy } = el.getRotationCenter();
            ctx.translate(cx, cy);
            ctx.rotate(el.rotation);
            ctx.translate(-cx, -cy);
        }
        ctx.strokeStyle = 'rgba(80,140,200,0.8)';
        ctx.lineWidth = lw;
        ctx.setLineDash([4 / camera.zoom, 3 / camera.zoom]);
        ctx.strokeRect(bounds.x, bounds.y, bounds.w, bounds.h);
        ctx.setLineDash([]);

        // Resize handles
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = 'rgba(80,140,200,0.8)';
        ctx.lineWidth = lw;
        const corners = [
            [bounds.x, bounds.y],
            [bounds.x + bounds.w, bounds.y],
            [bounds.x + bounds.w, bounds.y + bounds.h],
            [bounds.x, bounds.y + bounds.h],
        ];
        const midpoints = [
            [bounds.x + bounds.w / 2, bounds.y],
            [bounds.x + bounds.w, bounds.y + bounds.h / 2],
            [bounds.x + bounds.w / 2, bounds.y + bounds.h],
            [bounds.x, bounds.y + bounds.h / 2],
        ];
        const sides = el.autoHeight ? midpoints.filter((_, index) => index % 2) : midpoints;
        for (const [px, py] of [...corners, ...sides]) {
            ctx.fillRect(px - hs, py - hs, hs * 2, hs * 2);
            ctx.strokeRect(px - hs, py - hs, hs * 2, hs * 2);
        }

        // Rotation handle
        const rcx = bounds.x + bounds.w / 2;
        const rcy = bounds.y - 25 / camera.zoom;
        ctx.beginPath();
        ctx.moveTo(rcx, bounds.y);
        ctx.lineTo(rcx, rcy);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(rcx, rcy, 4 / camera.zoom, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.stroke();
        ctx.restore();
    }

    /**
     * While dragging a line endpoint: show every connection port of the element
     * currently being snapped to, and highlight the port that will be used.
     * Only the snapped candidate's ports are enumerated, never the whole board.
     */
    _drawConnectionPortHints(ctx) {
        const { camera, app } = this;
        const sp = app._snapPreview;
        if (!sp) return;

        const target = sp.elementId != null && Array.isArray(app.elements)
            ? app.elements.find(element => element.id === sp.elementId) : null;
        if (target && typeof target.getConnectionPorts === 'function') {
            ctx.fillStyle = 'rgba(80, 140, 200, 0.25)';
            ctx.strokeStyle = 'rgba(80, 140, 200, 0.8)';
            ctx.lineWidth = 1.5 / camera.zoom;
            for (const port of target.getConnectionPorts()) {
                if (port.id === sp.portId) continue;
                ctx.beginPath();
                ctx.arc(port.x, port.y, 4.5 / camera.zoom, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
            }
        }

        // Highlight the snapped port
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 9 / camera.zoom, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(80, 140, 200, 0.50)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(80, 140, 200, 1.0)';
        ctx.lineWidth = 2 / camera.zoom;
        ctx.stroke();
    }
}
