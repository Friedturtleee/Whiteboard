/**
 * Line up or evenly space the selected objects (buttons in the property panel).
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { alignMoves, distributeMoves } from '../core/Snapping.js';
import { connectedLines } from '../core/Transform.js';

const MIN_ALIGN = 2, MIN_DISTRIBUTE = 3;

export class ArrangeModule {
    _bindArrange() {
        document.getElementById('arrange-section')?.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (button?.dataset.align) this._arrangeSelection(boxes => alignMoves(boxes, button.dataset.align));
            else if (button?.dataset.distribute) this._arrangeSelection(boxes => distributeMoves(boxes, button.dataset.distribute), MIN_DISTRIBUTE);
        });
    }

    /** Connected lines are left out: they follow the objects they join. */
    _arrangeable() {
        const { selectedElements } = this.selectionManager, connected = connectedLines(selectedElements, this.elements);
        return selectedElements.filter(el => !el.locked && !el.hidden && !connected.has(el));
    }

    _updateArrange() {
        const section = document.getElementById('arrange-section');
        if (!section) return;
        const count = this._arrangeable().length;
        section.hidden = count < MIN_ALIGN;
        for (const button of section.querySelectorAll('[data-distribute]')) button.disabled = count < MIN_DISTRIBUTE;
    }

    /** `plan(boxes)` returns one { dx, dy } per object. One undo step; false when nothing had to move. */
    _arrangeSelection(plan, minimum = MIN_ALIGN) {
        const elements = this._arrangeable();
        if (elements.length < minimum || this.cloudBoards?.isReadOnly || this.transform.mode) return false;
        const copy = points => (points ? points.map(point => ({ ...point })) : null);
        const offsets = plan(elements.map(el => el.getRotatedBounds()));
        const moves = [];
        elements.forEach((el, index) => {
            const { dx, dy } = offsets[index];
            if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;
            const move = { el, fromX: el.x, fromY: el.y, fromPoints: copy(el.points) };
            el.x += dx; el.y += dy;
            if (el.points) el.points = el.points.map(point => ({ ...point, x: point.x + dx, y: point.y + dy }));
            moves.push({ ...move, toX: el.x, toY: el.y, toPoints: copy(el.points) });
        });
        if (!moves.length) return false;
        const ids = moves.map(move => move.el.id);
        this.history.pushMove(moves, () => this._updateConnectedLines(ids));
        this._updateConnectedLines(ids);
        this._refreshUI();
        return true;
    }
}
