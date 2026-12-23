/**
 * Transform — handles drag, resize, rotate interactions.
 */
import { unionBox, snapBox, snapEdges, edgeGuides } from './Snapping.js';
import { MAX_ELEMENT_DIMENSION } from './WhiteboardElementValidation.js';

const SNAP_DISTANCE_PX = 6;
const MIN_SIZE = 10;               // a resize handle never makes an object smaller than this
const MAX_REACH = MAX_ELEMENT_DIMENSION * 0.9;      // of one drag; the rest is room for rounding, snapping and Shift
const MIN_TARGET_SIZE_PX = 8;      // smaller objects are specks at this zoom: snapping to them feels random
// Edges that each resize handle moves (order: NW NE SE SW N E S W).
const HANDLE_SIDES = [
    { x: 'start', y: 'start' }, { x: 'end', y: 'start' }, { x: 'end', y: 'end' }, { x: 'start', y: 'end' },
    { x: null, y: 'start' }, { x: 'end', y: null }, { x: null, y: 'end' }, { x: 'start', y: null }
];
const PROPORTIONAL_TYPES = ['text', 'matrix', 'stack', 'queue', 'tree', 'graph'];

/** `to`, but not so far from `from` that a drawn object would be larger than a board can be saved with. */
export const withinReach = (from, to) => Math.max(from - MAX_REACH, Math.min(from + MAX_REACH, to));

const worldBox = el => {
    const box = el.getRotatedBounds ? el.getRotatedBounds() : el.getBounds();
    return [box.x, box.y, box.w, box.h].every(Number.isFinite) ? box : null;
};
/** Those of `candidates` that go where another object goes: lines tied to a place that is still on the board. */
export function connectedLines(candidates, elements) {
    const tied = candidates.filter(el => (el.shapeType === 'line' || el.shapeType === 'arrow') &&
        (el.connections?.p1 || el.connections?.p2));
    if (!tied.length) return new Set();
    const byId = new Map(elements.map(el => [el.id, el])), portIds = new Map();
    const holds = end => {
        const target = end && byId.get(end.elementId);
        if (!target) return false;
        if (!portIds.has(target)) portIds.set(target, new Set(target.getConnectionPorts().map(port => port.id)));
        return portIds.get(target).has(end.portId);
    };
    return new Set(tied.filter(({ connections }) => holds(connections.p1) || holds(connections.p2)));
}
const isHandwriting = el => el.type === 'pen' || el.shapeType === 'pen';

export class Transform {
    constructor(app) {
        this.app = app;
        this.mode = null;          // 'drag' | 'resize' | 'rotate'
        this.handleIndex = -1;      // which resize handle
        this.startX = 0;
        this.startY = 0;
        this.startBounds = null;
        this.startResizeState = null;
        this.startRotation = 0;
        this.startPositions = [];   // for multi-drag
        this.guides = [];           // alignment guides to draw (see Snapping.js)
        this._snap = null;          // what the current drag can snap to
    }

    /**
     * Boxes to line up with, collected once per gesture (again only if the view moves). Handwriting is left
     * out: its many edges would catch everything.
     */
    _snapTargets(moving) {
        const { camera, canvas } = this.app;
        const view = { width: canvas.clientWidth / camera.zoom, height: canvas.clientHeight / camera.zoom };
        const key = `${camera.x}|${camera.y}|${camera.zoom}|${view.width}|${view.height}`;
        if (this._snap?.key === key) return this._snap.targets;
        const skip = new Set(moving), connected = connectedLines(this.app.elements, this.app.elements), targets = [];
        for (const el of this.app.elements) {
            if (el.hidden || skip.has(el) || isHandwriting(el) || connected.has(el)) continue;
            const box = worldBox(el);
            if (!box || Math.max(box.w, box.h) * camera.zoom < MIN_TARGET_SIZE_PX) continue;
            if (box.x > camera.x + view.width || box.x + box.w < camera.x ||
                box.y > camera.y + view.height || box.y + box.h < camera.y) continue;
            targets.push(box);
        }
        this._snap = { ...this._snap, key, targets };
        return targets;
    }

    /** Adjust a drag of (dx, dy) so that the selection lines up with something close. */
    _snapDrag(dx, dy) {
        const moving = this.startPositions.map(position => position.el);
        if (this._snap?.box === undefined) {
            // Measured before the first move, so the box is where the selection started.
            const connected = connectedLines(moving, this.app.elements);
            const solid = moving.filter(el => !connected.has(el));
            const boxes = (solid.length ? solid : moving).map(worldBox).filter(Boolean);
            this._snap = { box: moving.every(isHandwriting) ? null : unionBox(boxes) };
        }
        const { box } = this._snap;
        if (!box) return { dx, dy };
        const snapped = snapBox({ ...box, x: box.x + dx, y: box.y + dy }, this._snapTargets(moving),
            SNAP_DISTANCE_PX / this.app.camera.zoom);
        this.guides = snapped.guides;
        return { dx: dx + snapped.dx, dy: dy + snapped.dy };
    }

    /** Free-form objects snap the dragged edges; a fixed aspect ratio would push one of them off again. */
    _snapResize(dx, dy) {
        const el = this.targetElement, { x, y, w, h } = this.startBounds;
        const handle = HANDLE_SIDES[this.handleIndex];
        this._resizeSides = { x: handle.x, y: el.autoHeight ? null : handle.y };
        const from = { x: handle.x === 'start' ? x + dx : x, y: handle.y === 'start' ? y + dy : y };
        const box = { ...from, w: (handle.x === 'end' ? x + w + dx : x + w) - from.x, h: (handle.y === 'end' ? y + h + dy : y + h) - from.y };
        const snapped = snapEdges(box, this._resizeSides, this._snapTargets([el]), SNAP_DISTANCE_PX / this.app.camera.zoom);
        return { dx: dx + snapped.dx, dy: dy + snapped.dy };
    }

    _isProportional(el, shiftKey) {
        return !el.autoHeight && (PROPORTIONAL_TYPES.includes(el.type) || el.keepAspectRatio === true || shiftKey);
    }

    /** The side or corner opposite the handle stays in place (of a note: the top), whatever size the element settled on. */
    _anchorResized() {
        const el = this.targetElement, { x, y, w, h } = this.startBounds, handle = HANDLE_SIDES[this.handleIndex];
        const shift = (side, before, after) => side === 'start' ? (before - after) / 2 : side === 'end' ? (after - before) / 2 : 0;
        const dx = shift(handle.x, w, el.width);
        const dy = shift(el.autoHeight ? 'end' : handle.y, h, el.height);
        const cos = Math.cos(el.rotation || 0), sin = Math.sin(el.rotation || 0);
        el.x = x + w / 2 + dx * cos - dy * sin - el.width / 2;
        el.y = y + h / 2 + dx * sin + dy * cos - el.height / 2;
    }

    startEndpoint(wx, wy, epIndex, el) {
        if (!el || el.locked) return false;
        this.mode = 'endpoint';
        this.epIndex = epIndex;
        this.targetElement = el;
        // Snapshot both endpoints
        this._ep = {
            p1x: el.x,              p1y: el.y,
            p2x: el.x + el.width,  p2y: el.y + el.height
        };
        this._worldEndpoints = [0, 1].map(index => el.getEndpointWorld?.(index) ??
            el.toWorldPoint(index === 0 ? el.x : el.x + el.width,
                index === 0 ? el.y : el.y + el.height));
        this._connections = {
            p1: el.connections?.p1 ? { ...el.connections.p1 } : null,
            p2: el.connections?.p2 ? { ...el.connections.p2 } : null
        };
    }

    startDrag(wx, wy) {
        const sel = this.app.selectionManager;
        const movable = sel.selectedElements.filter(el => !el.locked);
        if (movable.length === 0) {
            this.mode = null;
            this.startPositions = [];
            return false;
        }
        this.mode = 'drag';
        this.startX = wx;
        this.startY = wy;
        this.startPositions = movable.map(el => ({
            el, x: el.x, y: el.y,
            points: el.points ? el.points.map(p => ({ ...p })) : null
        }));
    }

    startResize(wx, wy, handleIndex, el) {
        if (!el || el.locked) return false;
        this.mode = 'resize';
        this.handleIndex = handleIndex;
        this.startX = wx;
        this.startY = wy;
        this.startBounds = { x: el.x, y: el.y, w: el.width, h: el.height };
        this.startPoints = el.points ? el.points.map(p => ({ ...p })) : null;
        this.targetElement = el;
        // Let element snapshot any internal state it needs for proportional resize
        if (el.onResizeStart) el.onResizeStart({ interactive: true });
        this.startResizeState = el.captureResizeState?.() ?? null;
    }

    startRotate(wx, wy, el) {
        if (!el || el.locked) return false;
        this.mode = 'rotate';
        this.rotCenter = el.getRotationCenter();
        this.startRotation = el.rotation;
        this.startAngle = Math.atan2(wy - this.rotCenter.y, wx - this.rotCenter.x);
        this.targetElement = el;
    }

    /** `snap` lines a dragged or resized object up with others; keyboard moves and Alt / Ctrl leave it off. */
    update(wx, wy, shiftKey = false, snap = false) {
        if (!this.mode) return;
        this.guides = [];

        if (this.mode === 'endpoint') {
            const el = this.targetElement;
            if (typeof el.setEndpointWorld === 'function') {
                el.setEndpointWorld(this.epIndex, { x: wx, y: wy });
            } else {
                const ep = this._ep;
                if (this.epIndex === 0) {
                    el.x = wx; el.y = wy;
                    el.width  = ep.p2x - wx;
                    el.height = ep.p2y - wy;
                } else {
                    el.x = ep.p1x; el.y = ep.p1y;
                    el.width  = wx - ep.p1x;
                    el.height = wy - ep.p1y;
                }
            }
        }

        if (this.mode === 'drag') {
            let dx = wx - this.startX;
            let dy = wy - this.startY;
            if (snap) ({ dx, dy } = this._snapDrag(dx, dy));
            for (const sp of this.startPositions) {
                if ((sp.el.type === 'pen' || sp.el.shapeType === 'pen') && sp.points) {
                    for (let i = 0; i < sp.points.length; i++) {
                        sp.el.points[i].x = sp.points[i].x + dx;
                        sp.el.points[i].y = sp.points[i].y + dy;
                    }
                }
                sp.el.x = sp.x + dx;
                sp.el.y = sp.y + dy;
            }
        }

        if (this.mode === 'resize') {
            const el = this.targetElement;
            const sb = this.startBounds;

            let dx = wx - this.startX;
            let dy = wy - this.startY;
            const snapping = snap && !el.rotation && !isHandwriting(el) && !this._isProportional(el, shiftKey);
            if (snapping) ({ dx, dy } = this._snapResize(dx, dy));

            let localDx = dx;
            let localDy = dy;
            if (el.rotation) {
                const c = Math.cos(-el.rotation);
                const s = Math.sin(-el.rotation);
                localDx = dx * c - dy * s;
                localDy = dx * s + dy * c;
            }

            // Only the size is worked out here: where that puts the element is up to _anchorResized().
            const handle = HANDLE_SIDES[this.handleIndex];
            let w = handle.x ? Math.max(MIN_SIZE, sb.w + (handle.x === 'end' ? localDx : -localDx)) : sb.w;
            let h = handle.y ? Math.max(MIN_SIZE, sb.h + (handle.y === 'end' ? localDy : -localDy)) : sb.h;

            // A side that is (almost) zero, like the width of a vertical stroke, cannot tell how much to scale.
            // Text and images that are merely small can.
            const canDrive = (side, other) => side > 0 && (side >= MIN_SIZE || side >= other || this._isProportional(el, false));
            const widthDrives = canDrive(sb.w, sb.h), heightDrives = canDrive(sb.h, sb.w);
            if (this._isProportional(el, shiftKey) && (widthDrives || heightDrives)) {
                if (!(handle.x && widthDrives) && !(handle.y && heightDrives)) return;
                const byWidth = handle.x && widthDrives && (!handle.y || !heightDrives || w * sb.h > h * sb.w);
                if (byWidth) h = w * sb.h / sb.w;
                else w = h * sb.w / sb.h;
            }

            // Larger than a board can be saved with (or no size at all): stay at the last good one.
            if (!(w <= MAX_ELEMENT_DIMENSION && h <= MAX_ELEMENT_DIMENSION)) return;

            if (el.autoHeight) {                // the content of a note sets its height
                w = Math.max(el.minWidth, w);
                h = el.reflow(w);
            }
            el.width = w;
            el.height = h;
            // The content may allow only certain sizes, like whole cells or a smallest circle.
            if (el.onResize && !el.autoHeight) el.onResize(w, h);
            this._anchorResized();

            if ((el.type === 'pen' || el.shapeType === 'pen') && this.startPoints) {
                const scaleX = sb.w === 0 ? 1 : el.width / sb.w;
                const scaleY = sb.h === 0 ? 1 : el.height / sb.h;
                for (let i = 0; i < this.startPoints.length; i++) {
                    const nx = (this.startPoints[i].x - sb.x) * scaleX + el.x;
                    const ny = (this.startPoints[i].y - sb.y) * scaleY + el.y;
                    el.points[i].x = nx;
                    el.points[i].y = ny;
                }
            }

            if (snapping) this.guides = edgeGuides(worldBox(el), this._resizeSides, this._snap.targets);
        }

        if (this.mode === 'rotate') {
            const angle = Math.atan2(wy - this.rotCenter.y, wx - this.rotCenter.x);
            let newRot = this.startRotation + (angle - this.startAngle);
            // Snap to 15° if shift held
            if (shiftKey) {
                const snap = Math.PI / 12;
                newRot = Math.round(newRot / snap) * snap;
            }
            this.targetElement.rotation = newRot;
        }

        this.app.renderer.markDirty();
    }

    finish() {
        if (!this.mode) return null;
        const info = { mode: this.mode };

        if (this.mode === 'endpoint') {
            info.element = this.targetElement;
            info.epIndex = this.epIndex;
            info._ep = { ...this._ep };
            info._worldEndpoints = this._worldEndpoints.map(point => ({ ...point }));
            info._connections = {
                p1: this._connections.p1 ? { ...this._connections.p1 } : null,
                p2: this._connections.p2 ? { ...this._connections.p2 } : null
            };
        }
        if (this.mode === 'drag') {
            info.elements = this.startPositions.map(sp => ({
                el: sp.el,
                fromX: sp.x, fromY: sp.y,
                toX: sp.el.x, toY: sp.el.y,
                fromPoints: sp.points ? sp.points.map(point => ({ ...point })) : null,
                toPoints: sp.el.points ? sp.el.points.map(point => ({ ...point })) : null
            }));
        }
        if (this.mode === 'resize') {
            const { width, height } = this.targetElement;
            this.targetElement.onResizeEnd?.();
            if (this.targetElement.width !== width || this.targetElement.height !== height) this._anchorResized();
            info.element = this.targetElement;
            info.fromBounds = { ...this.startBounds };
            info.toBounds = { x: this.targetElement.x, y: this.targetElement.y, w: this.targetElement.width, h: this.targetElement.height };
            info.fromPoints = this.startPoints ? this.startPoints.map(point => ({ ...point })) : null;
            info.toPoints = this.targetElement.points
                ? this.targetElement.points.map(point => ({ ...point }))
                : null;
            info.fromResizeState = this.startResizeState;
            info.toResizeState = this.targetElement.captureResizeState?.() ?? null;
        }
        if (this.mode === 'rotate') {
            info.element = this.targetElement;
            info.fromRotation = this.startRotation;
            info.toRotation = this.targetElement.rotation;
        }

        this.mode = null;
        this.guides = [];
        this._snap = null;
        this.handleIndex = -1;
        this.startPositions = [];
        this.startPoints = null;
        this.targetElement = null;
        this.startResizeState = null;
        this._connections = null;
        this._worldEndpoints = null;
        return info;
    }

    cancel() {
        if (this.mode === 'endpoint' && this.targetElement) {
            const el = this.targetElement;
            const ep = this._ep;
            el.x = ep.p1x; el.y = ep.p1y;
            el.width  = ep.p2x - ep.p1x;
            el.height = ep.p2y - ep.p1y;
            if (el.connections) {
                el.connections.p1 = this._connections.p1 ? { ...this._connections.p1 } : null;
                el.connections.p2 = this._connections.p2 ? { ...this._connections.p2 } : null;
            }
        }
        if (this.mode === 'drag') {
            for (const sp of this.startPositions) {
                sp.el.x = sp.x;
                sp.el.y = sp.y;
                if (sp.points && Array.isArray(sp.el.points)) {
                    sp.el.points = sp.points.map(point => ({ ...point }));
                }
            }
        }
        if (this.mode === 'resize' && this.targetElement) {
            const el = this.targetElement;
            Object.assign(el, {
                x: this.startBounds.x, y: this.startBounds.y,
                width: this.startBounds.w, height: this.startBounds.h
            });
            if (this.startPoints && Array.isArray(el.points)) {
                el.points = this.startPoints.map(point => ({ ...point }));
            }
            if (this.startResizeState && typeof el.restoreResizeState === 'function') {
                el.restoreResizeState(this.startResizeState);
            } else if (typeof el.onResize === 'function') {
                el.onResize(this.startBounds.w, this.startBounds.h);
            }
        }
        if (this.mode === 'rotate' && this.targetElement) {
            this.targetElement.rotation = this.startRotation;
        }
        this.mode = null;
        this.guides = [];
        this._snap = null;
        this.handleIndex = -1;
        this.startPositions = [];
        this.startPoints = null;
        this.targetElement = null;
        this.startResizeState = null;
        this._connections = null;
        this._worldEndpoints = null;
        this.app.renderer.markDirty();
    }
}
