/**
 * PenElement — freehand brush / pen stroke.
 * Stores an array of world-space points ({ x, y, p? } where `p` is stylus pressure 0..1)
 * and renders them as a filled, variable-width outline (perfect-freehand). Mouse and touch
 * strokes have no `p` and render with a constant width; stylus strokes thin with pressure.
 * A single point renders as a round dot. Supports colour, opacity and saturation like all elements.
 */
import { Element } from '../core/Element.js';
import { MAX_ELEMENT_DIMENSION } from '../core/WhiteboardElementValidation.js';
import { getStroke } from '../vendor/perfect-freehand.js';

export class PenElement extends Element {
    constructor(x = 0, y = 0) {
        super('pen', x, y, 0, 0);
        this.points = [];          // [{ x, y }, …] in world space
        this.strokeWidth = 2;
        this.label = 'Pen';
    }

    // ── Add a point and recompute bounding box ─────────────────────────────
    addPoint(wx, wy, pressure) {
        if (!Number.isFinite(wx) || !Number.isFinite(wy)) return false;
        if (this.points.length === 0) {
            this.x = wx;
            this.y = wy;
            this.width = 0;
            this.height = 0;
        } else {
            const left = Math.min(this.x, wx), width = Math.max(this.x + this.width, wx) - left;
            const top = Math.min(this.y, wy), height = Math.max(this.y + this.height, wy) - top;
            if (width > MAX_ELEMENT_DIMENSION || height > MAX_ELEMENT_DIMENSION) return false;      // could not be saved
            Object.assign(this, { x: left, y: top, width, height });
        }
        const point = { x: wx, y: wy };
        if (Number.isFinite(pressure) && pressure > 0) point.p = Math.min(1, pressure);
        this.points.push(point);
        return true;
    }

    /** True when the stroke carries real stylus pressure (renders with variable width). */
    hasPressure() {
        for (const point of this.points) if (point.p !== undefined) return true;
        return false;
    }

    /**
     * Move the whole stroke by (dx, dy). The stroke's position IS its points
     * (x/y are derived bounds that _recalcBounds() rewrites from them), so
     * assigning `el.x += 20` after a clone/deserialize is lost. Callers that
     * offset a pasted/duplicated pen must call `pen.translate(dx, dy)` instead.
     */
    translate(dx, dy) {
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
        for (const point of this.points) {
            point.x += dx;
            point.y += dy;
        }
        this.x += dx;
        this.y += dy;
        return true;
    }

    _recalcBounds() {
        if (this.points.length === 0) return;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const point of this.points) {
            if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
            minX = Math.min(minX, point.x);
            minY = Math.min(minY, point.y);
            maxX = Math.max(maxX, point.x);
            maxY = Math.max(maxY, point.y);
        }
        if (minX === Infinity) {
            this.width = 0;
            this.height = 0;
            return;
        }
        this.x      = minX;
        this.y      = minY;
        this.width  = maxX - minX;
        this.height = maxY - minY;
    }

    optimize(epsilon = 1.0) {
        this.points = _douglasPeucker(this.points, epsilon);
        this._recalcBounds();
    }

    // ── Rendering ─────────────────────────────────────────────────────────
    /**
     * Cheap O(n) fingerprint of the geometry. Moves, resizes, undo and remote edits all rewrite
     * `points` in place, so the cached outline is keyed on the content rather than on a flag. It is measured
     * from the first point: a stroke that is only moved keeps its outline (dragging 3000 of them stays smooth).
     */
    _geometryKey() {
        let hash = 0;
        const points = this.points, originX = points[0]?.x, originY = points[0]?.y;
        for (let i = 0; i < points.length; i++) {
            const point = points[i];
            // Rounded, since moving changes the differences in their last bits.
            const x = Math.round((point.x - originX) * 1e4), y = Math.round((point.y - originY) * 1e4);
            hash = (hash + x * (i + 1) * 0.7071 + y * (i + 3) * 1.3183 + (point.p ?? 0) * (i + 5) * 1e4) % 1e12;
        }
        return `${points.length}|${this.strokeWidth}|${this._live ? 1 : 0}|${hash}`;
    }

    /** Filled outline of the stroke as a Path2D measured from its first point, or null without Path2D. */
    getOutlinePath() {
        if (typeof Path2D === 'undefined' || this.points.length === 0) return null;
        const key = this._geometryKey();
        if (this._outlineKey === key && this._outline) return this._outline;
        this._outline = this._traceOutline(new Path2D());
        this._outlineKey = key;
        return this._outline;
    }

    _traceOutline(path) {
        const size = Math.max(0.5, Number(this.strokeWidth) || 2);
        if (this.width < 0.01 && this.height < 0.01) {
            // A tap: a round dot (a touch larger than the line so it reads as a dot).
            const first = this.points[0];
            const radius = (size / 2) * (this.hasPressure() ? 0.5 + (first.p ?? 0.5) : 1) * 1.15;
            path.arc(0, 0, Math.max(0.6, radius), 0, Math.PI * 2);
            return path;
        }
        const pressure = this.hasPressure();
        const { x: originX, y: originY } = this.points[0];
        const input = this.points.map(point => [point.x - originX, point.y - originY, point.p ?? 0.5]);
        const outline = getStroke(input, {
            size,
            thinning: pressure ? 0.6 : 0,
            smoothing: 0.6,
            streamline: 0,               // input is already smoothed while drawing
            simulatePressure: false,
            easing: pressure ? (t => Math.sin((t * Math.PI) / 2)) : (t => t),
            start: { cap: true, taper: 0 },
            end: { cap: true, taper: 0 },
            last: !this._live,
        });
        if (outline.length >= 2) {
            path.moveTo(outline[0][0], outline[0][1]);
            for (let i = 0; i < outline.length; i++) {
                const a = outline[i];
                const b = outline[(i + 1) % outline.length];
                path.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
            }
            path.closePath();
        }
        return path;
    }

    draw(ctx, camera) {
        if (this.points.length === 0) return;
        this.applyStyle(ctx);
        if (this._erasePreview) ctx.globalAlpha *= 0.25;

        ctx.save();
        if (this.rotation) {
            const cx = this.x + this.width / 2;
            const cy = this.y + this.height / 2;
            ctx.translate(cx, cy);
            ctx.rotate(this.rotation);
            ctx.translate(-cx, -cy);
        }
        const color = this.getEffectiveColor(this.color);
        // A Path2D cannot be read back, so an SVG (js/core/SvgContext.js) brings its own kind of path.
        const path = ctx.createPath ? this._traceOutline(ctx.createPath()) : this.getOutlinePath();
        if (path && typeof ctx.fill === 'function') {
            ctx.translate(this.points[0].x, this.points[0].y);
            ctx.fillStyle = color;
            ctx.fill(path, 'nonzero');
        } else {
            this._drawCenterline(ctx, color);
        }
        ctx.restore();
    }

    /** Fallback without Path2D: stroked mid-point quadratic curve (dots as filled circles). */
    _drawCenterline(ctx, color) {
        const points = this.points;
        ctx.beginPath();
        if (points.length === 1 || (points.length === 2 && points[0].x === points[1].x && points[0].y === points[1].y)) {
            ctx.arc(points[0].x, points[0].y, Math.max(0.5, this.strokeWidth / 2), 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
            return;
        }
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length - 1; i++) {
            const mx = (points[i].x + points[i + 1].x) / 2;
            const my = (points[i].y + points[i + 1].y) / 2;
            ctx.quadraticCurveTo(points[i].x, points[i].y, mx, my);
        }
        const last = points[points.length - 1];
        ctx.lineTo(last.x, last.y);
        ctx.strokeStyle = color;
        ctx.lineWidth   = this.strokeWidth;
        ctx.lineCap     = 'round';
        ctx.lineJoin    = 'round';
        ctx.stroke();
    }

    /** Convert a world point into the stroke's unrotated frame. */
    _toLocal(wx, wy) {
        if (!this.rotation) return { x: wx, y: wy };
        const cx = this.x + this.width / 2;
        const cy = this.y + this.height / 2;
        const cos = Math.cos(-this.rotation), sin = Math.sin(-this.rotation);
        const dx = wx - cx, dy = wy - cy;
        return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
    }

    /**
     * Does a round eraser of `radius` (world units) swept from (x1,y1) to (x2,y2) touch the ink?
     */
    hitsSweep(x1, y1, x2, y2, radius) {
        if (this.points.length === 0) return false;
        const a = this._toLocal(x1, y1), b = this._toLocal(x2, y2);
        const reach = radius + Math.max(0.5, this.strokeWidth) / 2;
        const minX = Math.min(this.x, this.x + this.width) - reach;
        const maxX = Math.max(this.x, this.x + this.width) + reach;
        const minY = Math.min(this.y, this.y + this.height) - reach;
        const maxY = Math.max(this.y, this.y + this.height) + reach;
        if (Math.max(a.x, b.x) < minX || Math.min(a.x, b.x) > maxX ||
            Math.max(a.y, b.y) < minY || Math.min(a.y, b.y) > maxY) return false;
        const reachSq = reach * reach;
        const points = this.points;
        if (points.length === 1) return _segSegDistSquared(a.x, a.y, b.x, b.y, points[0].x, points[0].y, points[0].x, points[0].y) <= reachSq;
        for (let i = 0; i < points.length - 1; i++) {
            const p1 = points[i], p2 = points[i + 1];
            if (_segSegDistSquared(a.x, a.y, b.x, b.y, p1.x, p1.y, p2.x, p2.y) <= reachSq) return true;
        }
        return false;
    }

    containsPoint(wx, wy, camera) {
        const tol = this.strokeWidth / 2 + 5 / (camera?.zoom || 1);     // the ink itself and a little beside it
        const tolSquared = tol * tol;
        let lx = wx, ly = wy;
        if (this.rotation) {
            const cx = this.x + this.width / 2;
            const cy = this.y + this.height / 2;
            const cos = Math.cos(-this.rotation), sin = Math.sin(-this.rotation);
            const dx = wx - cx, dy = wy - cy;
            lx = cx + dx * cos - dy * sin;
            ly = cy + dx * sin + dy * cos;
        }
        const minX = Math.min(this.x, this.x + this.width) - tol;
        const maxX = Math.max(this.x, this.x + this.width) + tol;
        const minY = Math.min(this.y, this.y + this.height) - tol;
        const maxY = Math.max(this.y, this.y + this.height) + tol;
        if (lx < minX || lx > maxX || ly < minY || ly > maxY) return false;
        if (this.points.length === 1) {
            const only = this.points[0];
            return (lx - only.x) ** 2 + (ly - only.y) ** 2 < tolSquared;
        }
        for (let i = 0; i < this.points.length - 1; i++) {
            const p1 = this.points[i];
            const p2 = this.points[i + 1];
            if (lx < Math.min(p1.x, p2.x) - tol || lx > Math.max(p1.x, p2.x) + tol ||
                ly < Math.min(p1.y, p2.y) - tol || ly > Math.max(p1.y, p2.y) + tol) {
                continue;
            }
            if (_ptSegDistSquared(lx, ly, p1.x, p1.y, p2.x, p2.y) < tolSquared) return true;
        }
        return false;
    }

    // Lines/pens are connectors-sourced themselves — no connection ports
    getConnectionPorts() { return []; }
    findNearestConnectionPort() { return null; }

    // ── Serialization ─────────────────────────────────────────────────────
    serialize() {
        // Two decimals are far below one screen pixel at any zoom; full doubles would more than double
        // the size of handwritten boards in local storage and on the network.
        const points = this.points.map(point => point.p === undefined
            ? { x: round(point.x, 100), y: round(point.y, 100) }
            : { x: round(point.x, 100), y: round(point.y, 100), p: round(point.p, 1000) || 0.001 });
        return {
            ...super.serialize(),
            ...roundedBounds(points),
            points,
            strokeWidth: this.strokeWidth,
        };
    }

    deserialize(data) {
        super.deserialize(data);
        this.points      = (Array.isArray(data.points) ? data.points : [])
            .filter(point => point && Number.isFinite(point.x) && Number.isFinite(point.y))
            .map(point => Number.isFinite(point.p) && point.p > 0 && point.p <= 1
                ? { x: point.x, y: point.y, p: point.p }
                : { x: point.x, y: point.y });
        this.strokeWidth = data.strokeWidth ?? 2;
        this._recalcBounds();
        return this;
    }

    static fromData(data) {
        return new PenElement(data.x ?? 0, data.y ?? 0);
    }
}

// ── Helpers ─────────────────────────────────────────────────────────────────
function round(value, scale) {
    return Math.round(value * scale) / scale;
}

/** Bounds of the rounded points, so x/y/width/height always agree with what a reader recomputes. */
function roundedBounds(points) {
    if (!points.length) return {};
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const { x, y } of points) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    return { x: minX, y: minY, width: round(maxX - minX, 100), height: round(maxY - minY, 100) };
}

function _ptSegDistSquared(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) {
        const offsetX = px - x1;
        const offsetY = py - y1;
        return offsetX * offsetX + offsetY * offsetY;
    }
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const offsetX = px - (x1 + t * dx);
    const offsetY = py - (y1 + t * dy);
    return offsetX * offsetX + offsetY * offsetY;
}

function _segSegDistSquared(ax, ay, bx, by, cx, cy, dx, dy) {
    // Segments intersect → 0; otherwise the min of the four endpoint-to-segment distances.
    const cross = (ox, oy, px, py, qx, qy) => (px - ox) * (qy - oy) - (py - oy) * (qx - ox);
    const d1 = cross(cx, cy, dx, dy, ax, ay), d2 = cross(cx, cy, dx, dy, bx, by);
    const d3 = cross(ax, ay, bx, by, cx, cy), d4 = cross(ax, ay, bx, by, dx, dy);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
    return Math.min(
        _ptSegDistSquared(ax, ay, cx, cy, dx, dy),
        _ptSegDistSquared(bx, by, cx, cy, dx, dy),
        _ptSegDistSquared(cx, cy, ax, ay, bx, by),
        _ptSegDistSquared(dx, dy, ax, ay, bx, by));
}

function _douglasPeucker(points, epsilon) {
    if (points.length <= 2) return points;
    if (epsilon < 0) return points.slice();
    const epsilonSquared = epsilon * epsilon;
    const keep = new Uint8Array(points.length);
    keep[0] = 1;
    keep[points.length - 1] = 1;
    const ranges = [[0, points.length - 1]];

    while (ranges.length) {
        const [start, end] = ranges.pop();
        const first = points[start];
        const last = points[end];
        const dx = last.x - first.x;
        const dy = last.y - first.y;
        const lengthSquared = dx * dx + dy * dy;
        let maxDistanceSquared = epsilonSquared;
        let index = -1;
        for (let i = start + 1; i < end; i++) {
            const point = points[i];
            let distanceSquared;
            if (lengthSquared === 0) {
                const offsetX = point.x - first.x;
                const offsetY = point.y - first.y;
                distanceSquared = offsetX * offsetX + offsetY * offsetY;
            } else {
                const cross = Math.abs(dy * point.x - dx * point.y + last.x * first.y - last.y * first.x);
                distanceSquared = cross * cross / lengthSquared;
            }
            if (distanceSquared > maxDistanceSquared) {
                maxDistanceSquared = distanceSquared;
                index = i;
            }
        }
        if (index !== -1) {
            keep[index] = 1;
            ranges.push([start, index], [index, end]);
        }
    }

    return points.filter((_, index) => keep[index]);
}
