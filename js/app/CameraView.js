/**
 * Camera & view: zoom display, animated zoom / fit-to-view, wheel and pinch handling.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */

import {
    DEFAULT_ZOOM, CAMERA_ANIMATION_MS, ZOOM_GLIDE_MS, ZOOM_STEP_FACTOR, WHEEL_ZOOM_K, WHEEL_ZOOM_MAX_DELTA_PX, WHEEL_NOTCH_PX,
    WHEEL_LINE_PX, WHEEL_PAGE_PX, CREATE_DRAG_THRESHOLD_PX
} from './constants.js';
import { HitTest } from '../canvas/HitTest.js';
import { getOpenSidePanel } from '../ui/SidePanel.js';

const wantsNoMotion = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
const LONG_PRESS_MS = 600, TAP_CLICK_MS = 400;
/** What an element knows about its selected cells or items. */
const SELECTION_FIELDS = ['selectedCells', '_activeCellKey', '_lastCellKey', 'selectedIndices', '_lastItemIdx'];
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
        const present = new Set([...this.elements, ...(this._previewElements || [])]);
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
            Object.assign(camera, target);
            this._showCameraMove();
            this._autosave({ camera: true });
        };
        const raf = globalThis.requestAnimationFrame;
        if (!animate || wantsNoMotion() || typeof raf !== 'function') { finish(); return; }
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
            this._showCameraMove();
            this._cameraAnimation = raf(step);
        };
        this._cameraAnimation = raf(step);
    }

    /** The view changed: redraw, and take the open text editor along. */
    _showCameraMove() {
        this._updateZoomDisplay();
        this.renderer.markDirty();
        if (this._textEditing) this._updateTextEditingOverlay?.();
    }

    /**
     * Glide to `zoom` with whatever is under the screen point (sx, sy) staying there. A call during a glide only
     * moves its goal, so wheel notches and key presses that follow each other flow into one movement.
     */
    _glideZoom(zoom, sx, sy) {
        const { camera } = this, raf = globalThis.requestAnimationFrame;
        const goal = Math.min(camera.maxZoom, Math.max(camera.minZoom, zoom));
        if (this._zoomGlide) { Object.assign(this._zoomGlide, { goal, sx, sy }); return; }
        this._cancelCameraAnimation();
        if (wantsNoMotion() || typeof raf !== 'function') {
            camera.zoomTo(goal, sx, sy);
            this._showCameraMove();
            this._autosave({ camera: true });
            return;
        }
        const glide = this._zoomGlide = { goal, sx, sy };
        let last = performance.now() - 16;                       // the first frame already moves
        const step = now => {
            const elapsed = Math.min(50, Math.max(0, now - last));
            last = now;
            // Equal steps in the logarithm of the zoom look equally fast.
            const left = Math.log(glide.goal / camera.zoom), isThere = Math.abs(left) < 0.002;
            camera.zoomTo(isThere ? glide.goal : camera.zoom * Math.exp(left * (1 - Math.exp(-elapsed / ZOOM_GLIDE_MS))), glide.sx, glide.sy);
            this._cameraAnimation = isThere ? 0 : raf(step);
            if (isThere) this._zoomGlide = null;
            this._showCameraMove();
            if (isThere) this._autosave({ camera: true });
        };
        this._cameraAnimation = raf(step);
    }

    /** Stop where the view is now. `save`: false when another view, perhaps of another board, takes its place. */
    _cancelCameraAnimation({ save = true } = {}) {
        this._zoomGlide = null;
        if (!this._cameraAnimation) return;
        globalThis.cancelAnimationFrame?.(this._cameraAnimation);
        this._cameraAnimation = 0;
        if (save) this._autosave({ camera: true });
    }

    /** Zoom in (+1) / out (-1) one step around the canvas centre, or to an absolute zoom. */
    _zoomStep(direction, absoluteZoom = null, { animate = true } = {}) {
        const { camera } = this;
        // Quick repeated presses build on the zoom that is being glided to, not on the value in between.
        const zoom = absoluteZoom ?? (this._zoomGlide?.goal ?? camera.zoom) * Math.pow(ZOOM_STEP_FACTOR, direction);
        const cx = this.canvas.clientWidth / 2, cy = this.canvas.clientHeight / 2;
        if (animate) { this._glideZoom(zoom, cx, cy); return; }
        this._cancelCameraAnimation();
        camera.zoomTo(zoom, cx, cy);
        this._showCameraMove();
        this._autosave({ camera: true });
    }

    /** Ctrl+= / Ctrl+- / Ctrl+0. Returns true when the key was one of them. */
    _zoomByKey(e) {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || !['=', '+', '-', '0'].includes(e.key)) return false;
        e.preventDefault();
        if (e.key === '0') this._zoomStep(0, DEFAULT_ZOOM);
        else this._zoomStep(e.key === '-' ? -1 : 1);
        return true;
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
        // A column on the side takes width; a bar or sheet across the window takes height. The side panel is on the
        // right even where it covers more than half of a tablet or of a window beside the problem statement.
        const avoid = target => {
            const rect = rectOf(target);
            if (!rect) return;
            const across = (rect.width > canvas.width * 0.7 && rect.height < canvas.height * 0.7) || ['top-bar', 'zoom-bar'].includes(target) ||
                // Below the drawing, or beside it where the window is low.
                (target === 'algorithm-player' && Math.abs(rect.left + rect.right - canvas.left - canvas.right) < 40);
            if (across) {
                if ((rect.top + rect.bottom) / 2 < middle) area.top = Math.max(area.top, rect.bottom);
                else area.bottom = Math.min(area.bottom, rect.top);
            } else if (rect.left + rect.right < canvas.left + canvas.right) area.left = Math.max(area.left, rect.right);
            else area.right = Math.min(area.right, rect.left);
        };
        const sidePanel = getOpenSidePanel()?.root;
        // An on-screen keyboard pushes the side panel up for a while: frame things for the time after it.
        const page = document.documentElement?.style, keyboard = page?.getPropertyValue('--keyboard');
        if (keyboard) page.removeProperty('--keyboard');
        for (const target of ['toolbar', 'tool-options', 'top-bar', 'zoom-bar', 'algorithm-player']) avoid(target);
        if (sidePanel) avoid(sidePanel);
        else {
            avoid('property-panel');
            // Collapsed, the layer list is a small button in the corner that is not worth avoiding.
            if (this.layerPanel?.isOpen && canvas.width > 640) avoid('layer-panel');
        }
        if (keyboard) {
            page.setProperty('--keyboard', keyboard);
            if (!sidePanel) area.bottom = Math.min(area.bottom, canvas.bottom - parseFloat(keyboard));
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
        const waits = PLACING_TOOLS.includes(tool) || (tool === 'select' && this._markTarget(x, y)) || this._isBesideEditor(tool, x, y) ||
            Boolean(this._inlineEdit);          // two fingers move the board and take the value along
        if (waits) this._heldPress = e;
        return Boolean(waits);
    }

    /** Before a finger does anything: a second one may follow, and two fingers only move the board. */
    _rememberSelection() {
        this._beforePress = this.selectionManager.selectedElements.map(el => ({ el, fields: SELECTION_FIELDS.filter(name => name in el)
            .map(name => [name, el[name] instanceof Set ? new Set(el[name]) : el[name]]) }));
    }

    _restoreSelection() {
        const before = this._beforePress;
        this._beforePress = null;
        if (!before || this.toolbar.currentTool !== 'select') return;
        this._clearAllCellSelections();
        this.selectionManager.clear();
        for (const { el, fields } of before) {
            if (!this.elements.includes(el)) continue;
            this.selectionManager.addToSelection(el);
            Object.assign(el, Object.fromEntries(fields));
        }
        this._updatePanels();
    }

    /** iPhones and iPads never send "contextmenu", so a finger that rests opens the menu here. */
    _startLongPress(e) {
        this._endLongPress();
        if (this.toolbar.currentTool !== 'select' || this._inlineEdit || getOpenSidePanel()) return;
        this._longPress = setTimeout(() => {
            this._longPress = 0;
            const { x, y } = this._worldPos(e);
            const isResizing = this.transform.mode && this.transform.mode !== 'drag';       // a finger that rests on a handle
            if (isResizing || this._activePointerId !== e.pointerId || !HitTest.hitTestAll(this.elements, x, y, this.camera)) return;
            this._cancelPointerInteraction(e.pointerId);
            this._showContextMenu(e);
            this._ignoresTap = true;
        }, LONG_PRESS_MS);
    }

    /** What came up under the finger, a menu or an editor panel, must not get the click of the same tap. */
    _onTouchEnd(event) {
        const opened = this._ignoresTap || Date.now() - (getOpenSidePanel()?.openedAt || 0) < TAP_CLICK_MS;
        this._ignoresTap = false;
        if (opened && event.cancelable) event.preventDefault();
    }

    _endLongPress() {
        clearTimeout(this._longPress);
        this._longPress = 0;
    }

    /** Beside an open editor, a finger that moves on alone is a gesture of its own. Returns true when it begins. */
    _startHeldGesture(sx, sy) {
        const start = this._pointerDownScreen;
        if ((!getOpenSidePanel() && !this._inlineEdit) || Math.hypot(sx - start.sx, sy - start.sy) < CREATE_DRAG_THRESHOLD_PX) return false;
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
        this._endLongPress();
        this._cancelPointerInteraction();
        this._restoreSelection();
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
        this._endLongPress();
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
        const onWheel = e => {
            e.preventDefault();
            if (e.deltaX === 0 && e.deltaY === 0) return;
            const { sx, sy } = this._screenPos(e);
            const unit = e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
            let dx = e.deltaX * unit, dy = e.deltaY * unit;
            // Mouse wheel + Shift scrolls sideways (Windows/Linux report it as deltaY).
            if (e.shiftKey && !e.ctrlKey && dx === 0) { dx = dy; dy = 0; }

            if (e.ctrlKey) {
                // Pinch gesture (ctrlKey=true on trackpad pinch) or Ctrl+scroll → exponential ZOOM
                const delta = Math.max(-WHEEL_ZOOM_MAX_DELTA_PX, Math.min(WHEEL_ZOOM_MAX_DELTA_PX, dy));
                const factor = Math.exp(-delta * WHEEL_ZOOM_K);
                // A mouse wheel jumps from notch to notch, so glide. Fingers on a trackpad already move smoothly.
                if (this._zoomGlide || e.deltaMode || Math.abs(dy) >= WHEEL_NOTCH_PX) {
                    this._glideZoom((this._zoomGlide?.goal ?? this.camera.zoom) * factor, sx, sy);
                    return;
                }
                this._cancelCameraAnimation();
                this._zoomByFactor(factor, sx, sy);
            } else {
                // Regular scroll → PAN (反轉方向：向下滚 = 畫布向上移)
                this._cancelCameraAnimation();
                this.camera.pan(-dx, -dy);
            }

            this._showCameraMove();
            this._autosave({ camera: true });
        };
        this.canvas.addEventListener('wheel', onWheel, { passive: false });
        // The pointer is often right above the value being edited. Only a long text scrolls by itself there.
        const editor = document.getElementById('text-edit-overlay');
        editor?.addEventListener('wheel', e => {
            if (e.ctrlKey || this._inlineEdit || editor.scrollHeight <= editor.clientHeight + 1) onWheel(e);
        }, { passive: false });
    }

    // ═════════════════════════════════════════════════════
    // Focus Camera on Element
    // ═════════════════════════════════════════════════════
    _focusOnElement(el) {
        this._fitView([el], { reveal: true, animate: false });
    }
}
