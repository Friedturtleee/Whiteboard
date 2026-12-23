/**
 * Lines and arrows as connectors: they attach to objects while they are drawn, follow them live while
 * they move, and let go when the line itself is dragged away.
 */
import { withinReach } from '../core/Transform.js';

const DRAW_SNAP_PX = 14;                 // aimed at a port; drawing merely near an object stays free
const SHIFT_ANGLE_STEP = Math.PI / 12;   // Shift keeps a line on multiples of 15°

const isLine = element => element.shapeType === 'line' || element.shapeType === 'arrow';
const isSamePlace = (a, b) => Boolean(a && b && a.elementId === b.elementId && a.portId === b.portId);
const copyConnections = ({ connections: c }) => ({ p1: c?.p1 ? { ...c.p1 } : null, p2: c?.p2 ? { ...c.p2 } : null });

/** The point nearest to `to` that lies on a multiple of 15° seen from `from`. */
export function straightenLine(from, to) {
    const dx = to.x - from.x, dy = to.y - from.y;
    const angle = Math.round(Math.atan2(dy, dx) / SHIFT_ANGLE_STEP) * SHIFT_ANGLE_STEP;
    const length = dx * Math.cos(angle) + dy * Math.sin(angle);
    return { x: from.x + length * Math.cos(angle), y: from.y + length * Math.sin(angle) };
}

/** Ports of graph and tree nodes are the centres; a line stops at the circle instead of covering the label. */
const portRadius = element => (element.type === 'graph' && element.nodes.size) || (element.type === 'tree' && element.root)
    ? element.nodeRadius : 0;

/** Attached to the middle of an object, a line ends where it meets the outline. */
const outlineOf = (element, portId) => portId === 'center' && !portRadius(element) ? element : null;

function touchOutline(element, port, from) {
    const { w, h } = element.getBounds();
    const centre = element.toLocalPoint(port.x, port.y), aim = element.toLocalPoint(from.x, from.y);
    const dx = (aim.x - centre.x) / (Math.abs(w) / 2 || 1), dy = (aim.y - centre.y) / (Math.abs(h) / 2 || 1);
    const isRound = element.shapeType === 'circle' || element.shapeType === 'ellipse';
    const distance = isRound ? Math.hypot(dx, dy) : Math.max(Math.abs(dx), Math.abs(dy));
    if (!(distance > 1)) return port;                 // it comes from inside the object
    return element.toWorldPoint(centre.x + (aim.x - centre.x) / distance, centre.y + (aim.y - centre.y) / distance);
}

function touchPort(port, from) {
    if (port.outline) return touchOutline(port.outline, port, from);
    const dx = from.x - port.x, dy = from.y - port.y, distance = Math.hypot(dx, dy);
    if (!port.radius || distance <= port.radius) return port;
    return { x: port.x + dx * port.radius / distance, y: port.y + dy * port.radius / distance };
}

export class LineConnectionsModule {
    /** The nearest place to attach within `radiusPx` of a point: { x, y, radius, elementId, portId } or null. */
    _findSnapPort(wx, wy, excludeEl, radiusPx = 24) {
        const reach = radiusPx / this.camera.zoom;
        let best = null, bestDistance = Infinity;
        for (const element of this.elements) {
            if (element === excludeEl || element.hidden || !element.findNearestConnectionPort) continue;
            const radius = portRadius(element);
            const port = element.findNearestConnectionPort(wx, wy, reach + radius);
            const distance = port ? Math.max(0, port.distance - radius) : Infinity;
            if (distance >= bestDistance) continue;
            bestDistance = distance;
            best = { x: port.x, y: port.y, radius, outline: outlineOf(element, port.id), elementId: element.id, portId: port.id };
        }
        return best;
    }

    /** Put the ends of every line attached to one of these elements (or being one of them) back in place. */
    _updateConnectedLines(changedIds) {
        const changed = new Set(changedIds);
        const portCache = new Map();
        let targets = null;
        const getPort = connection => {
            if (!connection) return null;
            const { elementId, portId } = connection;
            if (!portCache.has(elementId)) {
                targets ||= new Map(this.elements.map(element => [element.id, element]));
                const target = targets.get(elementId);
                const radius = target ? portRadius(target) : 0;
                portCache.set(elementId, new Map((target?.getConnectionPorts?.() || [])
                    .map(port => [port.id, { x: port.x, y: port.y, radius, outline: outlineOf(target, port.id) }])));
            }
            return portCache.get(elementId).get(portId) || null;
        };
        for (const line of this.elements) {
            if (!isLine(line)) continue;
            const connections = [line.connections?.p1, line.connections?.p2];
            if (!connections.some(end => end && (changed.has(end.elementId) || changed.has(line.id)))) continue;
            const ports = connections.map(getPort);
            const aims = ports.map((port, index) => port || line.getEndpointWorld(index));
            ports.forEach((port, index) => {
                if (port) line.setEndpointWorld(index, touchPort(port, aims[1 - index]));
            });
        }
        this.renderer.markDirty();
    }

    /** With a line tool active, show where a new line would attach before the button is pressed. */
    _hoverLineSnap(wx, wy) {
        const tool = this.toolbar.currentTool;
        const snap = tool === 'line' || tool === 'arrow' ? this._findSnapPort(wx, wy, null, DRAW_SNAP_PX) : null;
        if (!snap && !this._snapPreview) return;
        this._snapPreview = snap;
        this.renderer.markDirty();
    }

    _startLine(line, wx, wy) {
        const snap = this._findSnapPort(wx, wy, line, DRAW_SNAP_PX);
        this._lineStart = snap || { x: wx, y: wy };
        line.x = this._lineStart.x;
        line.y = this._lineStart.y;
        if (snap) line.connections.p1 = { elementId: snap.elementId, portId: snap.portId };
    }

    _drawLineTo(line, wx, wy, shiftKey) {
        const start = this._lineStart;
        wx = withinReach(start.x, wx);
        wy = withinReach(start.y, wy);
        let snap = shiftKey ? null : this._findSnapPort(wx, wy, line, DRAW_SNAP_PX);
        if (isSamePlace(snap, start)) snap = null;
        const aim = snap || (shiftKey ? straightenLine(start, { x: wx, y: wy }) : { x: wx, y: wy });
        const from = touchPort(start, aim), to = touchPort(aim, start);
        Object.assign(line, { x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y });
        line.connections.p2 = snap ? { elementId: snap.elementId, portId: snap.portId } : null;
        this._snapPreview = snap;
        this.renderer.markDirty();
    }

    /**
     * Drag one end of an existing line: it clicks into place while dragging, and Shift keeps it straight.
     * The place that holds the other end is left out, or the line would shrink to nothing.
     */
    _dragLineEnd(wx, wy, shiftKey) {
        const { targetElement: line, epIndex } = this.transform;
        const other = line.getEndpointWorld(1 - epIndex);
        wx = withinReach(other.x, wx);
        wy = withinReach(other.y, wy);
        let snap = shiftKey ? null : this._findSnapPort(wx, wy, line);
        if (isSamePlace(snap, line.connections[epIndex === 0 ? 'p2' : 'p1'])) snap = null;
        const end = snap ? touchPort(snap, other) : shiftKey ? straightenLine(other, { x: wx, y: wy }) : { x: wx, y: wy };
        this._snapPreview = snap;
        this.transform.update(end.x, end.y);
        this.renderer.markDirty();
        this._scheduleUIRefresh();
    }

    /** Add the lines attached to any of `elements` (a Set), which are redrawn along with them. */
    _withConnectors(elements) {
        const ids = new Set([...elements].map(element => element.id));
        for (const element of this.elements) {
            if (isLine(element) && (ids.has(element.connections?.p1?.elementId) ||
                ids.has(element.connections?.p2?.elementId))) elements.add(element);
        }
        return elements;
    }

    _transformedElements() {
        const { mode, startPositions, targetElement } = this.transform;
        if (mode === 'drag') return startPositions.map(position => position.el);
        return (mode === 'resize' || mode === 'rotate') && targetElement ? [targetElement] : [];
    }

    /** Connected lines follow on every move, not only when the button is released. */
    _followTransform() {
        const ids = this._transformedElements().filter(element => !isLine(element)).map(element => element.id);
        if (ids.length) this._updateConnectedLines(ids);
    }

    _cancelTransform() {
        const ids = this._transformedElements().map(element => element.id);
        this.transform.cancel();
        if (ids.length) this._updateConnectedLines(ids);
    }

    /** One undo step for moved objects, including lines that were pulled off what they were attached to. */
    _pushMove(moves) {
        const ids = new Set(moves.map(move => move.el.id));
        const detached = [];
        for (const { el } of moves) {
            const ends = isLine(el) ? [el.connections?.p1, el.connections?.p2].filter(Boolean) : [];
            if (!ends.length || ends.some(end => ids.has(end.elementId))) continue;
            detached.push({ el, connections: copyConnections(el) });
            el.connections = { p1: null, p2: null };
        }
        const movedIds = [...ids];
        this.history.pushMove(moves, key => {
            for (const { el, connections } of detached) {
                el.connections = key === 'from' ? copyConnections({ connections }) : { p1: null, p2: null };
            }
            this._updateConnectedLines(movedIds);
        });
        this._updateConnectedLines(movedIds);
    }
}
