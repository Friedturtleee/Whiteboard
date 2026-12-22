/**
 * "複製成輸入資料": the selected graph, matrix, stack or queue as text to paste into a program.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { toInputText } from '../core/InputText.js';

export class CopyAsInputModule {
    _bindCopyAsInput() {
        document.getElementById('ctx-copy-input')?.addEventListener('click', async () => {
            const text = toInputText(this._ctxTarget);
            this._hideContextMenu();
            if (!text) return;
            try {
                await navigator.clipboard.writeText(`${text}\n`);
                this._toast('已複製，可直接貼給程式當輸入。', 2500);
            } catch {
                this._toast('瀏覽器不允許寫入剪貼簿。', 'error', 4000);
            }
        });
    }

    _updateCopyAsInput(hit) {
        const item = document.getElementById('ctx-copy-input');
        if (item) item.style.display = toInputText(hit) ? '' : 'none';
    }
}
