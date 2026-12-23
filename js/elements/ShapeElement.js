/**
 * ShapeElement — rectangle, circle, ellipse, line, arrow.
 */
import { Element } from '../core/Element.js';

export class ShapeElement extends Element {
    constructor(shapeType = 'rectangle', x = 0, y = 0, w = 120, h = 80) {
        super(shapeType, x, y, w, h);
        this.shapeType = shapeType;
        this.label = shapeType;
        this.drawStyle = 'stroke';  // 'stroke' (hollow) | 'fill' (solid) | 'dashed'
        // For line/arrow: x,y = P1 (start); x+width,y+height = P2 (end)
        // connections stores which element/port each endpoint is attached to
        this.connections = { p1: null, p2: null }; // { elementId, portId } | null
    }

    draw(ctx, camera) {
        this.applyStyle(ctx);
        const { x, y, width: w, height: h, rotation, drawStyle } = this;

        ctx.save();
        if (rotation) {
            const cx = x + w / 2, cy = y + h / 2;
            ctx.translate(cx, cy);
            ctx.rotate(rotation);
            ctx.translate(-cx, -cy);
        }

        // Apply dashed style
        if (drawStyle === 'dashed') {
            ctx.setLineDash([8, 4]);
        }

        // Determine fill behavior
        const shouldFill = drawStyle === 'fill';

        switch (this.shapeType) {
            case 'rectangle':
                if (shouldFill) {
                    ctx.fillStyle = this.getEffectiveColor(this.color);
                    ctx.fillRect(x, y, w, h);
                } else if (this.fillColor !== 'transparent') {
                    ctx.fillRect(x, y, w, h);
                }
                ctx.strokeRect(x, y, w, h);
                break;

            case 'circle': {
                const cx = x + w / 2, cy = y + h / 2;
                const rx = w / 2, ry = h / 2;
                ctx.beginPath();
                ctx.ellipse(cx, cy, Math.abs(rx), Math.abs(ry), 0, 0, Math.PI * 2);
                if (shouldFill) {
                    ctx.fillStyle = this.getEffectiveColor(this.color);
                    ctx.fill();
                } else if (this.fillColor !== 'transparent') {
                    ctx.fill();
                }
                ctx.stroke();
                break;
            }

            case 'ellipse': {
                const cx = x + w / 2, cy = y + h / 2;
                ctx.beginPath();
                ctx.ellipse(cx, cy, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
                if (shouldFill) {
                    ctx.fillStyle = this.getEffectiveColor(this.color);
                    ctx.fill();
                } else if (this.fillColor !== 'transparent') {
                    ctx.fill();
                }
                ctx.stroke();
                break;
            }

            case 'line': {
                const x2 = x + w, y2 = y + h;
                ctx.beginPath();
                ctx.moveTo(x, y);
                ctx.lineTo(x2, y2);
                ctx.stroke();
                break;
            }

            case 'arrow': {
                const x2 = x + w, y2 = y + h;
                ctx.beginPath();
                ctx.moveTo(x, y);
                ctx.lineTo(x2, y2);
                ctx.stroke();
                // Arrowhead
                const angle = Math.atan2(h, w);
                const headLen = 14;
                ctx.beginPath();
                ctx.moveTo(x2, y2);
                ctx.lineTo(x2 - headLen * Math.cos(angle - 0.4), y2 - headLen * Math.sin(angle - 0.4));
                ctx.moveTo(x2, y2);
                ctx.lineTo(x2 - headLen * Math.cos(angle + 0.4), y2 - headLen * Math.sin(angle + 0.4));
                ctx.stroke();
                break;
            }
        }
        ctx.setLineDash([]);
        ctx.restore();
    }

    containsPoint(wx, wy, camera) {
        if (this.shapeType === 'line' || this.shapeType === 'arrow') {
            const tol = (Number(this.strokeWidth) || 0) / 2 + 5 / (camera?.zoom || 1);
            const tolSquared = tol * tol;
            let lx = wx, ly = wy;
            if (this.rotation) {
                const cx = this.x + this.width / 2, cy = this.y + this.height / 2;
                const cos = Math.cos(-this.rotation), sin = Math.sin(-this.rotation);
                const dx = wx - cx, dy = wy - cy;
                lx = cx + dx * cos - dy * sin;
                ly = cy + dx * sin + dy * cos;
            }
            const x2 = this.x + this.width;
            const y2 = this.y + this.height;
            if (lx < Math.min(this.x, x2) - tol || lx > Math.max(this.x, x2) + tol ||
                ly < Math.min(this.y, y2) - tol || ly > Math.max(this.y, y2) + tol) {
                return false;
            }
            const distanceSquared = _pointToSegDistSquared(
                lx, ly, this.x, this.y, x2, y2
            );
            return distanceSquared < tolSquared;
        }
        // The outline is drawn half outside the bounds; grabbing it a little beside must still work.
        const b = this.getBounds();
        if (!(b.w > 0 && b.h > 0)) return false;
        const { x, y } = this.toLocalPoint(wx, wy);
        const tol = (Number(this.strokeWidth) || 0) / 2 + 4 / (camera?.zoom || 1);
        if (this.shapeType === 'circle' || this.shapeType === 'ellipse') {
            const rx = b.w / 2 + tol, ry = b.h / 2 + tol;
            return ((x - b.x - b.w / 2) / rx) ** 2 + ((y - b.y - b.h / 2) / ry) ** 2 <= 1;
        }
        return x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol;
    }

    getConnectionPorts() {
        // Lines and arrows are connectors — they don't expose ports
        if (this.shapeType === 'line' || this.shapeType === 'arrow') return [];
        return super.getConnectionPorts();
    }

    findNearestConnectionPort(wx, wy, maxDistance) {
        if (this.shapeType === 'line' || this.shapeType === 'arrow') return null;
        return super.findNearestConnectionPort(wx, wy, maxDistance);
    }

    getEndpointWorld(index) {
        const x = index === 0 ? this.x : this.x + this.width;
        const y = index === 0 ? this.y : this.y + this.height;
        return this.toWorldPoint(x, y);
    }

    setEndpointWorld(index, point) {
        if ((this.shapeType !== 'line' && this.shapeType !== 'arrow') ||
            (index !== 0 && index !== 1) || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) {
            return false;
        }

        const fixedEndpoint = this.getEndpointWorld(index === 0 ? 1 : 0);
        const endpoints = index === 0 ? [point, fixedEndpoint] : [fixedEndpoint, point];
        const cx = (endpoints[0].x + endpoints[1].x) / 2;
        const cy = (endpoints[0].y + endpoints[1].y) / 2;
        const cos = Math.cos(this.rotation || 0);
        const sin = Math.sin(this.rotation || 0);
        const local = endpoints.map(endpoint => {
            const dx = endpoint.x - cx;
            const dy = endpoint.y - cy;
            return { x: cx + dx * cos + dy * sin, y: cy - dx * sin + dy * cos };
        });

        this.x = local[0].x;
        this.y = local[0].y;
        this.width = local[1].x - local[0].x;
        this.height = local[1].y - local[0].y;
        return true;
    }

    getBounds() {
        if (this.shapeType === 'line' || this.shapeType === 'arrow') {
            const x1 = this.x, y1 = this.y;
            const x2 = this.x + this.width, y2 = this.y + this.height;
            const minX = Math.min(x1, x2), minY = Math.min(y1, y2);
            return { x: minX, y: minY, w: Math.abs(this.width), h: Math.abs(this.height) };
        }
        return super.getBounds();
    }

    serialize() {
        return { ...super.serialize(), shapeType: this.shapeType, drawStyle: this.drawStyle,
                 connections: JSON.parse(JSON.stringify(this.connections)) };
    }

    static fromData(data) {
        const el = new ShapeElement(data.shapeType || data.type);
        return el;
    }
}

function _pointToSegDistSquared(px, py, x1, y1, x2, y2) {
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
