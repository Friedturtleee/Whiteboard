/**
 * PNG export and "copy as image", for the selected objects or the whole board.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { renderElements, canvasToPNG, downloadBlob, exportName } from '../core/Serializer.js?v=2';
import { i18n } from '../ui/I18n.js';

const BOARD_PADDING = 40, SELECTION_PADDING = 24;

export class ImageExportModule {
    _bindImageExport() {
        const $ = id => document.getElementById(id);
        $('btn-export-png')?.addEventListener('click', () => this._exportPNG());
        $('btn-copy-image')?.addEventListener('click', () => this._copyImage());
        // Before the menu opens, so that it is measured with the final labels.
        $('btn-file')?.addEventListener('click', () => this._updateImageMenu(), { capture: true });
    }

    /** Both items act on the selection when there is one, and say so. */
    _updateImageMenu() {
        const selected = this._imageSelection().length > 0;
        for (const [id, board, selection] of [
            ['btn-export-png', '匯出 PNG', '匯出 PNG（選取的物件）'],
            ['btn-copy-image', '複製白板為圖片', '複製選取的物件為圖片']
        ]) {
            const item = document.getElementById(id), label = i18n.t(selected ? selection : board);
            if (!item) continue;
            item.setAttribute('aria-label', label);
            item.querySelector('.flyout-label').textContent = label;
        }
    }

    _imageSelection() {
        return this.selectionManager.selectedElements.filter(el => !el.hidden);
    }

    /** A canvas with the given objects (default: the selection, else the board), or null after a message. */
    _renderImage(elements = this._imageSelection()) {
        const whole = !elements.length;
        const shown = (whole ? this.elements : elements).filter(el => !el.hidden);
        if (!shown.length) { this._toast(i18n.t('白板上沒有可匯出的物件。')); return null; }
        const canvas = renderElements(shown, { padding: whole ? BOARD_PADDING : SELECTION_PADDING });
        if (!canvas) this._toast(i18n.t('無法產生圖片。'), 'error');
        return canvas;
    }

    async _exportPNG(elements) {
        const canvas = this._renderImage(elements);
        if (!canvas) return false;
        try { return downloadBlob(await canvasToPNG(canvas), `${exportName(this)}.png`); }
        catch (error) {
            console.error('[PNG export]', error);
            this._toast(i18n.t('無法產生圖片。'), 'error');
            return false;
        }
    }

    async _copyImage(elements) {
        const canvas = this._renderImage(elements);
        if (!canvas) return false;
        const png = canvasToPNG(canvas);
        try {
            // The promise goes in as it is: Safari only allows the write within the click itself.
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
            this._toast(i18n.t('已複製圖片，可直接貼上。'));
            return true;
        } catch (error) {
            console.warn('[Copy image]', error);
        }
        try {
            downloadBlob(await png, `${exportName(this)}.png`);
            this._toast(i18n.t('瀏覽器不允許複製圖片，已改為下載 PNG。'), 5000);
        } catch (error) {
            console.error('[PNG export]', error);
            this._toast(i18n.t('無法產生圖片。'), 'error');
        }
        return false;
    }
}
