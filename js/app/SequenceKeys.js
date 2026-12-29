/** Keyboard use of a selected stack or queue item: the same keys as in a matrix. */
import { shortcutKey } from '../ui/ShortcutKey.js';
import { isShortcutLetter, startsCellText } from '../ui/Toolbar.js';

const isLetter = text => /^\p{L}$/u.test(text);
const hasLetter = value => /\p{L}/u.test(value ?? '');
const isBlank = value => /^\s*$/.test(value ?? '');

export class SequenceKeysModule {
    /** The stack or queue whose single item is selected, or null. */
    _selectedSequenceItem() {
        const selected = this.selectionManager.selectedElements, element = selected.length === 1 ? selected[0] : null;
        if (!['stack', 'queue'].includes(element?.type) || element.locked || element.selectedIndices.size !== 1) return null;
        const [index] = element.selectedIndices;
        return index < element.items.length ? { element, index } : null;
    }

    /**
     * Whether a typed key belongs to the selected cell or item rather than to the tool shortcuts. Digits and symbols
     * always do. A letter that chooses a tool only does in an empty cell or among other letters: P after a click
     * on an array of numbers still takes the pen.
     */
    _typesIntoCell(event) {
        const { key } = event, matrix = this._selectedMatrixWithCells(), item = matrix ? null : this._selectedSequenceItem();
        if (!matrix && !item) {
            // Several items take no value together, but a digit is not meant for a tool then either.
            const [element, other] = this.selectionManager.selectedElements;
            return !other && element?.selectedIndices?.size > 1 && startsCellText(key);
        }
        if (startsCellText(key)) return true;
        if (!isLetter(key)) return false;
        if (!isShortcutLetter(shortcutKey(event))) return true;
        const values = matrix ? matrix.data.flat() : item.element.items;
        const selected = matrix ? [...matrix.selectedCells].map(at => { const [row, col] = at.split(','); return matrix.data[row]?.[col]; })
            : [values[item.index]];
        return selected.every(isBlank) || values.some(hasLetter);
    }

    /** Arrows and Tab pick the next item; Enter, F2 or a digit edits it. Returns true when the key was used. */
    _onSequenceKey(event) {
        const target = this._selectedSequenceItem();
        if (!target || event.ctrlKey || event.metaKey || event.altKey) return false;
        const { element, index } = target;
        const typed = this._typesIntoCell(event);
        if (typed || event.key === 'Enter' || event.key === 'F2') {
            if (!typed) event.preventDefault();      // a typed key lands in the editor, over the selected old text
            this._editSequenceItem(element, index, { typed });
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
