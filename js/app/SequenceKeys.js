/** Keyboard use of a selected stack or queue item: the same keys as in a matrix. */
import { startsCellText } from '../ui/Toolbar.js';

export class SequenceKeysModule {
    /** The stack or queue whose single item is selected, or null. */
    _selectedSequenceItem() {
        const selected = this.selectionManager.selectedElements, element = selected.length === 1 ? selected[0] : null;
        if (!['stack', 'queue'].includes(element?.type) || element.locked || element.selectedIndices.size !== 1) return null;
        const [index] = element.selectedIndices;
        return index < element.items.length ? { element, index } : null;
    }

    /** Whether typed digits belong to a selected cell or item rather than to the tool shortcuts. */
    _typesIntoCell() {
        return Boolean(this._selectedMatrixWithCells() || this._selectedSequenceItem());
    }

    /** Arrows and Tab pick the next item; Enter, F2 or a digit edits it. Returns true when the key was used. */
    _onSequenceKey(event) {
        const target = this._selectedSequenceItem();
        if (!target || event.ctrlKey || event.metaKey || event.altKey) return false;
        const { element, index } = target;
        const typed = startsCellText(event.key);
        if (typed || event.key === 'Enter' || event.key === 'F2') {
            if (!typed) event.preventDefault();      // a typed key lands in the editor, over the selected old text
            this._editSequenceItem(element, index);
            return true;
        }
        // A stack grows upwards, a queue to the right; the other two arrows still nudge the whole object.
        const keys = element.type === 'stack' ? { ArrowUp: 1, ArrowDown: -1 } : { ArrowRight: 1, ArrowLeft: -1 };
        const step = event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : keys[event.key];
        if (!step) return false;
        const shown = Math.min(element.items.length, element.maxDisplay);
        const first = element.type === 'stack' ? element.items.length - shown : 0;
        const next = index + step;
        if (next < first || next >= first + shown) return event.key === 'Tab' ? false : (event.preventDefault(), true);
        event.preventDefault();
        element.selectedIndices = new Set([next]);
        element._lastItemIdx = next;
        this.renderer.markDirty();
        return true;
    }
}
