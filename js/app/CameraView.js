/**
 * Camera & view: zoom display, animated zoom / fit-to-view, wheel and pinch handling.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */

import { DEFAULT_ZOOM, CAMERA_ANIMATION_MS, ZOOM_STEP_FACTOR, WHEEL_ZOOM_K, WHEEL_ZOOM_MAX_DELTA_PX, WHEEL_LINE_PX, WHEEL_PAGE_PX, CREATE_DRAG_THRESHOLD_PX } from './constants.js';
import { getOpenSidePanel } from '../ui/SidePanel.js';

const PLACING_TOOLS = ['text', 'markdown', 'graph', 'tree'];   // a press is enough: the editor opens right away

export class CameraViewModule {
    // ═════════════════════════════════════════════════════
    // Zoom Display
    // ═════════════════════════════════════════════════════
    _updateZoomDisplay() {
        const el = document.getElementById('zoom-display');
        // 150% 實際縮放展示為 100%
        const percent = this.camera.zoom / DEFAULT_ZOOM * 100;
        if (el) el.textContent = (percent < 1 ? percent.toPrecision(2) : Math.round(percent)) + '%';
    }

    /**
     * Frame `elements` in the free canvas area (animated).
     * reveal: only move the camera when something is off-screen, and never zoom in
     *         (used after editing an element, so the view does not jump around).
     * Full fits ("Fit all") never zoom past 200% so a single small object is not blown up.
     */
    _fitView(elements = this.elements, { reveal = false, animate = true } = {}) {
        this._finishInlineEditing();
        this._finishTextEditing();
        const present = new Set(this.elements);
        const bounds = elements.filter(el => !el.hidden && present.has(el)).map(el => el.getRotatedBounds());
        if (!bounds.length) return false;
        const minX = Math.min(...bounds.map(b => b.x)), minY = Math.min(...bounds.map(b => b.y));
        const maxX = Math.max(...bounds.map(b => b.x + b.w)), maxY = Math.max(...bounds.map(b => b.y + b.h));
        const viewport = this._getCanvasWorkArea();
        const camera = this.camera;
        if (reveal) {
            const a = camera.worldToScreen(minX, minY), b = camera.worldToScreen(maxX, maxY);
            if (a.x >= viewport.x && a.y >= viewport.y &&
                b.x <= viewport.x + viewport.width && b.y <= viewport.y + viewport.height) return false;
            // Partly visible and small enough: pan the shortest way. Anything further away is centred.
            const pan = (from, to, start, size) => from < start ? start - from : Math.min(0, start + size - to);
            const offScreen = b.x < viewport.x || a.x > viewport.x + viewport.width || b.y < viewport.y || a.y > viewport.y + viewport.height;
            if (!offScreen && b.x - a.x <= viewport.width && b.y - a.y <= viewport.height) {
                this._animateCamera({
                    zoom: camera.zoom,
                    x: camera.x - pan(a.x, b.x, viewport.x, viewport.width) / camera.zoom,
                    y: camera.y - pan(a.y, b.y, viewport.y, viewport.height) / camera.zoom
                }, { animate });
                return true;
            }
        }
        const from = { x: camera.x, y: camera.y, zoom: camera.zoom };
        const maxZoom = camera.maxZoom;
        camera.maxZoom = Math.min(maxZoom, reveal ? from.zoom : Math.max(from.zoom, DEFAULT_ZOOM * 2));
        let changed;
        try {
            changed = camera.fitBounds({ x: minX, y: minY, w: maxX - minX, h: maxY - minY }, viewport);
        } finally {
            camera.maxZoom = maxZoom;
        }
        if (!changed) return false;
        const target = { x: camera.x, y: camera.y, zoom: camera.zoom };
        Object.assign(camera, from);
        this._animateCamera(target, { animate });
        return true;
    }

    /** Smoothly move the camera to { x, y, zoom } (instant with prefers-reduced-motion). */
    _animateCamera(target, { animate = true, duration = CAMERA_ANIMATION_MS } = {}) {
        this._cancelCameraAnimation();
        const camera = this.camera;
        const finish = () => {
            this._cameraAnimation = 0;
            this._cameraAnimationTarget = null;
            Object.assign(camera, target);
            this._updateZoomDisplay();
            this.renderer.markDirty();
            if (this._textEditing) this._updateTextEditingOverlay?.();
            this._autosave({ camera: true });
        };
        const raf = globalThis.requestAnimationFrame;
        const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        if (!animate || reduced || typeof raf !== 'function') { finish(); return; }
        // Interpolate the view centre linearly and the zoom geometrically: steady, no drift.
        const w = this.canvas.clientWidth / 2, h = this.canvas.clientHeight / 2;
        const from = { cx: camera.x + w / camera.zoom, cy: camera.y + h / camera.zoom, zoom: camera.zoom };
        const to = { cx: target.x + w / target.zoom, cy: target.y + h / target.zoom, zoom: target.zoom };
        const start = performance.now();
        const step = now => {
            const t = Math.min(1, (now - start) / duration);
            if (t >= 1) { finish(); return; }
            const e = 1 - Math.pow(1 - t, 3);   // ease-out cubic
            const zoom = from.zoom * Math.pow(to.zoom / from.zoom, e);
            camera.zoom = zoom;
            camera.x = from.cx + (to.cx - from.cx) * e - w / zoom;
            camera.y = from.cy + (to.cy - from.cy) * e - h / zoom;
            this._updateZoomDisplay();
            this.renderer.markDirty();
            this._cameraAnimation = raf(step);
        };
        this._cameraAnimation = raf(step);
    }

    _cancelCameraAnimation() {
        this._cameraAnimationTarget = null;
        if (!this._cameraAnimation) return;
        globalThis.cancelAnimationFrame?.(this._cameraAnimation);
        this._cameraAnimation = 0;
        this._autosave({ camera: true });
    }

    /** Zoom in (+1) / out (-1) one step around the canvas centre, or to an absolute zoom. */
    _zoomStep(direction, absoluteZoom = null, { animate = true } = {}) {
        this._finishInlineEditing();
        const camera = this.camera;
        const base = this._cameraAnimationTarget ?? camera.zoom;
        let zoom = absoluteZoom ?? base * Math.pow(ZOOM_STEP_FACTOR, direction);
        zoom = Math.min(camera.maxZoom, Math.max(camera.minZoom, zoom));
        const cx = this.canvas.clientWidth / 2, cy = this.canvas.clientHeight / 2;
        const { x: wx, y: wy } = camera.screenToWorld(cx, cy);
        this._animateCamera({ zoom, x: wx - cx / zoom, y: wy - cy / zoom }, { animate });
        // Quick repeated presses build on the zoom being animated to, not the in-between value.
        this._cameraAnimationTarget = this._cameraAnimation ? zoom : null;
    }

    /** Free canvas area between the visible floating chrome, in canvas pixels. */
    _getCanvasWorkArea() {
        const canvas = this.canvas.getBoundingClientRect();
        const rectOf = target => {
            const element = typeof target === 'string' ? document.getElementById(target) : target;
            const rect = element?.getBoundingClientRect();
            return rect?.width && rect.height ? rect : null;
        };
        const area = { left: canvas.left, top: canvas.top, right: canvas.right, bottom: canvas.bottom };
        const middle = (canvas.top + canvas.bottom) / 2;
        // A column on the side takes width; a bar or sheet across the window takes height.
        const avoid = target => {
            const rect = rectOf(target);
            if (!rect) return;
            const across = rect.width > canvas.width * 0.7 || ['top-bar', 'zoom-bar', 'algorithm-player'].includes(target);
            if (across) {
                if ((rect.top + rect.bottom) / 2 < middle) area.top = Math.max(area.top, rect.bottom);
                else area.bottom = Math.min(area.bottom, rect.top);
            } else if (rect.left < canvas.left + canvas.width / 2) area.left = Math.max(area.left, rect.right);
            else area.right = Math.min(area.right, rect.left);
        };
        const sidePanel = getOpenSidePanel()?.root;
        for (const target of ['toolbar', 'tool-options', 'top-bar', 'zoom-bar', 'algorithm-player']) avoid(target);
        if (sidePanel) avoid(sidePanel);
        else {
            avoid('property-panel');
            // Collapsed, the layer list is a small button in the corner that is not worth avoiding.
            if (this.layerPanel?.isOpen && canvas.width > 640) avoid('layer-panel');
        }
        const left = Math.max(24, area.left - canvas.left + 20);
        const top = Math.max(24, area.top - canvas.top + 20);
        const right = Math.min(canvas.width - 24, area.right - canvas.left - 20);
        const bottom = Math.min(canvas.height - 24, area.bottom - canvas.top - 20);
        return { x: left, y: top, width: Math.max(24, right - left), height: Math.max(24, bottom - top) };
    }

    // ═════════════════════════════════════════════════════
    // Touch: two-finger pinch zoom + pan
    // ═════════════════════════════════════════════════════
    /**
     * The first finger of a pinch must not leave anything behind. What it could not take back (placing a note,
     * colouring a node, closing the open editor) therefore waits until the finger is lifted.
     */
    _holdPress(e) {
        if (e.pointerType !== 'touch') return false;
        const { x, y } = this._worldPos(e), tool = this.toolbar.currentTool;
        const waits = PLACING_TOOLS.includes(tool) || (tool === 'select' && this._markTarget(x, y)) || this._isBesideEditor(tool, x, y);
        if (waits) this._heldPress = e;
        return Boolean(waits);
    }

    /** Beside an open editor, a finger that moves on alone is a gesture of its own. Returns true when it begins. */
    _startHeldGesture(sx, sy) {
        const start = this._pointerDownScreen;
        if (!getOpenSidePanel() || Math.hypot(sx - start.sx, sy - start.sy) < CREATE_DRAG_THRESHOLD_PX) return false;
        this._releaseHeldPress();
        return true;
    }

    _releaseHeldPress() {
        const press = this._heldPress;
        this._heldPress = null;
        if (press) this._press(press);
    }

    _pinchMetrics() {
        const ids = this._pinch.ids;
        const a = this._pointers.get(ids[0]);
        const b = this._pointers.get(ids[1]);
        if (!a || !b) return null;
        return {
            mx: (a.sx + b.sx) / 2,
            my: (a.sy + b.sy) / 2,
            dist: Math.max(1, Math.hypot(a.sx - b.sx, a.sy - b.sy))
        };
    }

    _beginPinch() {
        if (this._pinch) return;
        // Drop whatever the first finger had started (drag, pen stroke, creation…).
        this._cancelPointerInteraction();
        this._finishInlineEditing();             // the cell editors do not follow the camera
        this._finishTextEditing();
        const ids = [...this._pointers.keys()].slice(0, 2);
        // Dropping it also let go of the finger: without the capture, moving over a toolbar would lose it.
        for (const id of ids) try { this.canvas.setPointerCapture(id); } catch { /* finger already lifted */ }
        this._pinch = { ids, mx: 0, my: 0, dist: 1 };
        const m = this._pinchMetrics();
        if (m) Object.assign(this._pinch, m);
    }

    _updatePinch() {
        const m = this._pinchMetrics();
        if (!m) return;
        const p = this._pinch;
        this.camera.pan(m.mx - p.mx, m.my - p.my);
        this._zoomByFactor(m.dist / p.dist, m.mx, m.my);
        Object.assign(p, m);
        this._updateZoomDisplay();
        this.renderer.markDirty();
    }

    _endTouchPointer(pointerId) {
        if (!this._pointers.delete(pointerId)) return;
        if (this._pinch && (this._pinch.ids.includes(pointerId) || this._pointers.size < 2)) {
            this._pinch = null;
            this._autosave({ camera: true });
        }
    }

    /** Multiply the zoom by `factor` keeping the screen point (sx, sy) fixed. */
    _zoomByFactor(factor, sx, sy) {
        if (!Number.isFinite(factor) || factor <= 0) return;
        if (typeof this.camera.zoomByFactor === 'function') this.camera.zoomByFactor(factor, sx, sy);
        else this.camera.zoomTo(this.camera.zoom * factor, sx, sy);
    }

    // ═════════════════════════════════════════════════════
    // Wheel (Pan / Zoom)
    // ═════════════════════════════════════════════════════
    _bindWheel() {
        this.canvas.addEventListener('wheel', e => {
            e.preventDefault();
            if (e.deltaX === 0 && e.deltaY === 0) return;
            this._cancelCameraAnimation();
            // Inline cell editors are absolutely positioned and do not follow the camera,
            // so close them (this is a no-op when nothing is being edited).
            this._finishInlineEditing();
            const { sx, sy } = this._screenPos(e);
            const unit = e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
            let dx = e.deltaX * unit, dy = e.deltaY * unit;
            // Mouse wheel + Shift scrolls sideways (Windows/Linux report it as deltaY).
            if (e.shiftKey && !e.ctrlKey && dx === 0) { dx = dy; dy = 0; }

            if (e.ctrlKey) {
                // Pinch gesture (ctrlKey=true on trackpad pinch) or Ctrl+scroll → exponential ZOOM
                const delta = Math.max(-WHEEL_ZOOM_MAX_DELTA_PX, Math.min(WHEEL_ZOOM_MAX_DELTA_PX, dy));
                this._zoomByFactor(Math.exp(-delta * WHEEL_ZOOM_K), sx, sy);
                this._updateZoomDisplay();
            } else {
                // Regular scroll → PAN (反轉方向：向下滚 = 畫布向上移)
                this.camera.pan(-dx, -dy);
            }

            this.renderer.markDirty();
            this._autosave({ camera: true });

            if (this._textEditing) {
                this._updateTextEditingOverlay();
            }
        }, { passive: false });
    }

    // ═════════════════════════════════════════════════════
    // Focus Camera on Element
    // ═════════════════════════════════════════════════════
    _focusOnElement(el) {
        this._fitView([el], { reveal: true, animate: false });
    }
}
