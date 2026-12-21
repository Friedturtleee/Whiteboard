/**
 * BrushCursor — a DOM brush preview that replaces the system cursor over the canvas while the
 * pen or eraser tool is active. It never triggers a canvas redraw: it only moves one fixed,
 * pointer-events:none element with translate3d.
 *
 * Pen:    filled circle, diameter = defaultPenSize × camera.zoom (world units → screen px), min 4px.
 * Eraser: hollow ring, diameter = defaultEraserSize (screen px, independent of zoom).
 */
const BRUSH_TOOLS = ['pen', 'eraser'];
const MIN_DIAMETER = 4;
const OPEN_DIALOG_SELECTOR = '.modal-overlay, .markdown-dialog-overlay, #settings-modal.open, dialog[open]';

export class BrushCursor {
    constructor(app) {
        this.app = app;
        this.canvas = app.canvas;
        this.el = document.getElementById('brush-cursor');
        if (!this.el) {
            this.el = document.createElement('div');
            this.el.id = 'brush-cursor';
            this.el.setAttribute('aria-hidden', 'true');
            document.body.appendChild(this.el);
        }
        this._x = 0;
        this._y = 0;
        this._inside = false;
        this._visible = false;
        this._mode = '';
        this._diameter = 0;
        this._color = '';
        this._opacity = '';
        this._raf = 0;
        if (!this.canvas) return;

        const passive = { passive: true };
        const track = e => {
            if (e.pointerType === 'touch') { this._inside = false; this.refresh(); return; }
            this._x = e.clientX;
            this._y = e.clientY;
            this._inside = true;
            this.refresh();
        };
        this.canvas.addEventListener('pointermove', track, passive);
        this.canvas.addEventListener('pointerenter', track, passive);
        this.canvas.addEventListener('pointerdown', track, passive);
        const leave = () => { this._inside = false; this.refresh(); };
        this.canvas.addEventListener('pointerleave', leave, passive);
        this.canvas.addEventListener('pointercancel', leave, passive);
        window.addEventListener('blur', leave);
        // Zoom (wheel / keys) and Space-to-pan change the cursor without moving the pointer.
        const later = () => this._schedule();
        this.canvas.addEventListener('wheel', later, passive);
        window.addEventListener('keydown', later, passive);
        window.addEventListener('keyup', later, passive);
        window.addEventListener('pointerup', later, passive);
    }

    _schedule() {
        if (this._raf) return;
        this._raf = requestAnimationFrame(() => { this._raf = 0; this.refresh(); });
    }

    /** Current brush description, or null when the system cursor should be used. */
    _state() {
        const app = this.app;
        const tool = app.toolbar?.currentTool;
        if (!this._inside || !BRUSH_TOOLS.includes(tool)) return null;
        if (app._isPanning || app._spaceHeld || app._pinch) return null;
        if (document.querySelector(OPEN_DIALOG_SELECTOR)) return null;
        const settings = app.settings || {};
        if (tool === 'eraser') {
            return { mode: 'eraser', diameter: Math.max(MIN_DIAMETER, Number(settings.defaultEraserSize) || 16) };
        }
        const zoom = app.camera?.zoom || 1;
        return {
            mode: 'pen',
            diameter: Math.max(MIN_DIAMETER, (Number(settings.defaultPenSize) || 2) * zoom),
            color: app.currentColor || '#e0e0e0',
            opacity: String(Math.min(1, Math.max(0.1, Number(settings.defaultPenOpacity ?? 1))))
        };
    }

    /** Re-read tool / size / zoom / colour and update the preview. Cheap; safe to call often. */
    refresh() {
        const state = this._state();
        const el = this.el;
        if (!state) {
            if (this._visible) {
                this._visible = false;
                el.classList.remove('visible');
                document.body.classList.remove('brush-cursor-on');
            }
            return;
        }
        if (state.mode !== this._mode) {
            this._mode = state.mode;
            el.dataset.mode = state.mode;
        }
        const d = Math.round(state.diameter * 10) / 10;
        if (d !== this._diameter) {
            this._diameter = d;
            el.style.width = `${d}px`;
            el.style.height = `${d}px`;
        }
        if (state.mode === 'pen') {
            if (state.color !== this._color) {
                this._color = state.color;
                el.style.setProperty('--brush-color', state.color);
            }
            if (state.opacity !== this._opacity) {
                this._opacity = state.opacity;
                el.style.setProperty('--brush-opacity', state.opacity);
            }
        }
        el.style.transform = `translate3d(${this._x - d / 2}px, ${this._y - d / 2}px, 0)`;
        if (!this._visible) {
            this._visible = true;
            el.classList.add('visible');
            document.body.classList.add('brush-cursor-on');
        }
    }
}
