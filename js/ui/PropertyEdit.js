/**
 * PropertyEdit — one change to a property of several objects, made in the property panel.
 *
 *   const edit = new PropertyEdit(app, elements, 'width');
 *   edit.preview(240);               // as often as needed
 *   edit.commit();  or  edit.cancel();
 *
 * commit() adds one undo step. Undo puts back what was there (pen points, cell sizes, node positions) instead
 * of calculating it again.
 */
import { MAX_ELEMENT_DIMENSION, MAX_WORLD_COORDINATE } from '../core/WhiteboardElementValidation.js';

const POSITION = new Set(['x', 'y']);
const SIDES = new Set(['width', 'height']);
/** Properties that change the size of a text, a note or a matrix. */
const CONTENT_SIZE = new Set(['cellSize', 'fontSize', 'fontFamily', 'isBold', 'isItalic', 'isUnderline']);
const resizes = prop => SIDES.has(prop) || CONTENT_SIZE.has(prop);
const moves = prop => POSITION.has(prop) || resizes(prop);

/** Their cells are square: one side decides and onResize() works out the other. */
const GRID_TYPES = new Set(['matrix', 'stack', 'queue']);
const keepsRatio = el => el.keepAspectRatio || el.type === 'tree';

const copyPoints = points => points.map(point => ({ ...point }));

function capture(el, prop) {
    const fields = resizes(prop) ? [prop, 'x', 'y', 'width', 'height'] : [prop];
    if (resizes(prop) && el.type === 'text') fields.push('_baseWidth', '_baseHeight');
    return {
        values: Object.fromEntries(fields.map(field => [field, el[field]])),
        points: el.points && moves(prop) ? copyPoints(el.points) : null,
        inside: resizes(prop) ? el.captureResizeState?.() ?? null : null
    };
}

function restore(el, { values, points, inside }) {
    Object.assign(el, values);
    if (points) el.points = copyPoints(points);
    if (inside) el.restoreResizeState(inside);
}

/** Move a stroke along with its points: its frame is only derived from them. */
function move(el, axis, value) {
    if (el.type === 'pen') el.translate(axis === 'x' ? value - el.x : 0, axis === 'y' ? value - el.y : 0);
    else el[axis] = value;
}

function scalePoints(el, axis, scale) {
    const start = el[axis];
    for (const point of el.points) point[axis] = start + (point[axis] - start) * scale;
    el._recalcBounds();
}

function resize(el, side, length) {
    if (side === 'height' && el.autoHeight) return;        // follows the content
    const other = side === 'width' ? 'height' : 'width';
    if (el.type === 'pen') {
        // A straight stroke has no width (or height) that could be scaled.
        if (el[side]) scalePoints(el, side === 'width' ? 'x' : 'y', length / el[side]);
        return;
    }
    el.onResizeStart?.();
    const size = { [side]: length, [other]: el[other] };
    if (keepsRatio(el)) size[other] *= length / el[side];
    Object.assign(el, size);
    if (GRID_TYPES.has(el.type)) size[other] = MAX_ELEMENT_DIMENSION;
    el.onResize?.(size.width, size.height);
    el.onResizeEnd?.();
}

/** Whether a board with this object could be opened again. */
const fitsOnBoard = ({ x, y, width, height }) =>
    [x, y, x + width, y + height].every(value => Math.abs(value) <= MAX_WORLD_COORDINATE) &&
    [width, height].every(value => Math.abs(value) <= MAX_ELEMENT_DIMENSION);

export class PropertyEdit {
    constructor(app, elements, prop) {
        this.app = app;
        this.prop = prop;
        this.before = elements.map(el => ({ el, state: capture(el, prop) }));
    }

    /** Show `value` on the objects. Returns false, with everything as it was, when one would not fit on the board. */
    preview(value) {
        const before = this._unlocked(), elements = before.map(({ el }) => el);
        // A size is worked out from the original one: half a number ("2" of "260") must not leave a trace.
        if (SIDES.has(this.prop)) for (const { el, state } of before) restore(el, state);
        for (const el of elements) this._change(el, value);
        if (moves(this.prop) && !elements.every(fitsOnBoard)) {
            this.cancel();
            return false;
        }
        this._refresh(elements);
        return true;
    }

    /** Put everything back. */
    cancel() {
        this._restore(this._unlocked());
    }

    /** Keep the change as one undo step, if there is one. */
    commit() {
        const onBoard = new Set(this.app.elements);
        const before = this._unlocked().filter(({ el }) => onBoard.has(el));
        const isChanged = ({ el, state }) => Object.entries(state.values).some(([field, value]) => !Object.is(el[field], value));
        if (!before.some(isChanged)) {
            this.cancel();
            return;
        }
        let after = [];
        this.app.history.push({
            description: `Change ${this.prop}`,
            undo: () => {
                // Only now: a font that arrived after the change may have corrected the size of a text.
                after = before.map(({ el }) => ({ el, state: capture(el, this.prop) }));
                this._restore(before);
            },
            redo: () => this._restore(after)
        });
    }

    /** Without the objects that a collaborator locked in the meantime. */
    _unlocked() { return this.before.filter(({ el }) => !el.locked); }

    _change(el, value) {
        const { prop } = this;
        if (POSITION.has(prop)) move(el, prop, value);
        else if (SIDES.has(prop)) resize(el, prop, value);
        else el[prop] = value;
        if (!CONTENT_SIZE.has(prop)) return;
        if (el.type === 'text') el.autoSize(this.app.renderer.ctx);
        else if (el.type === 'markdown') el._render();
        else el._updateSize();
    }

    _restore(entries) {
        for (const { el, state } of entries) restore(el, state);
        this._refresh(entries.map(({ el }) => el));
    }

    _refresh(elements) {
        if (moves(this.prop) || this.prop === 'rotation') this.app._updateConnectedLines(elements.map(el => el.id));
        this.app.renderer.markDirty();
    }
}
