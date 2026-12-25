/**
 * "複製成輸入資料": the selected graph, matrix, stack or queue as text to paste into a program. Several selected
 * objects of the same type become the test cases of one input, from left to right and top to bottom.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { toInputText, toTestCases } from '../core/InputText.js';

/** Row by row: an object belongs to a row when it begins above the middle of the first one there. */
export function inReadingOrder(elements) {
    const rows = [];
    for (const element of [...elements].sort((a, b) => a.y - b.y)) {
        const row = rows.at(-1);
        if (row && element.y < row[0].y + row[0].height / 2) row.push(element);
        else rows.push([element]);
    }
    return rows.flatMap(row => row.sort((a, b) => a.x - b.x));
}

export class CopyAsInputModule {
    _bindCopyAsInput() {
        document.getElementById('ctx-copy-input')?.addEventListener('click', () => {
            const target = this._ctxTarget;
            this._hideContextMenu();
            this._copyAsInput(target);
        });
    }

    /** The first selected object that holds data. */
    _inputTarget() {
        return this.selectionManager.selectedElements.find(toInputText) || null;
    }

    async _copyAsInput(target) {
        const { selectedElements } = this.selectionManager;
        const cases = selectedElements.includes(target)
            ? inReadingOrder(selectedElements.filter(element => element.type === target.type && toInputText(element))) : [target];
        const text = toTestCases(cases);
        if (!text) return;
        try {
            await navigator.clipboard.writeText(`${text}\n`);
            this._toast(cases.length > 1 ? `已複製 ${cases.length} 筆測資，可直接貼給程式當輸入。` : '已複製，可直接貼給程式當輸入。', 2500);
        } catch {
            this._toast('瀏覽器不允許寫入剪貼簿。', 'error', 4000);
        }
    }

    _updateCopyAsInput(hit) {
        const item = document.getElementById('ctx-copy-input');
        if (item) item.style.display = toInputText(hit) ? '' : 'none';
    }
}
