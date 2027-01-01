/**
 * PNG and SVG export and "copy as image / SVG", for the selected objects or the whole board.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { downloadBlob, exportName } from '../core/Serializer.js';
import { renderElements, renderElementsAsSvg, canvasToPNG } from '../core/BoardImage.js';
import { fontCss } from '../core/SvgFonts.js';
import { i18n } from '../ui/I18n.js';

const BOARD_PADDING = 40, SELECTION_PADDING = 24;
const SVG_TYPE = 'image/svg+xml';
const toSvgBlob = text => new Blob([text], { type: SVG_TYPE });

export class ImageExportModule {
    _bindImageExport() {
        const $ = id => document.getElementById(id);
        $('btn-export-png')?.addEventListener('click', () => this._exportPNG());
        $('btn-export-svg')?.addEventListener('click', () => this._exportSVG());
        $('btn-copy-image')?.addEventListener('click', () => this._copyImage());
        $('btn-copy-svg')?.addEventListener('click', () => this._copySVG());
        // Before the menu opens, so that it is measured with the final labels.
        $('btn-file')?.addEventListener('click', () => this._updateImageMenu(), { capture: true });
        for (const [id, copy] of [['ctx-copy-image', '_copyImage'], ['ctx-copy-svg', '_copySVG']]) {
            $(id)?.addEventListener('click', () => {
                const el = this._ctxTarget;
                this._hideContextMenu();
                if (el) this[copy](this.selectionManager.isSelected(el) ? this.selectionManager.selectedElements : [el]);
            });
        }
    }

    /** The items act on the selection when there is one, and say so. */
    _updateImageMenu() {
        const selected = this._imageSelection().length > 0;
        for (const [id, board, selection] of [
            ['btn-export-png', '匯出 PNG', '匯出 PNG（選取的物件）'],
            ['btn-export-svg', '匯出 SVG', '匯出 SVG（選取的物件）'],
            ['btn-copy-image', '複製白板為圖片', '複製選取的物件為圖片'],
            ['btn-copy-svg', '複製白板為 SVG', '複製選取的物件為 SVG']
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

    /** The given objects (default: the selection, else the board) drawn by `render`, or null after a message. */
    _renderImage(elements = this._imageSelection(), render = renderElements) {
        const whole = !elements.length;
        const shown = (whole ? this.elements : elements).filter(el => !el.hidden);
        if (!shown.length) { this._toast(i18n.t('白板上沒有可匯出的物件。')); return null; }
        const image = render(shown, { padding: whole ? BOARD_PADDING : SELECTION_PADDING, paper: this.settings.imagePaper });
        if (!image) this._toast(i18n.t('無法產生圖片。'), 'error');
        return image;
    }

    async _exportPNG(elements) {
        const canvas = this._renderImage(elements);
        if (!canvas) return false;
        return this._download(canvasToPNG(canvas), 'png');
    }

    async _exportSVG(elements) {
        const image = this._renderImage(elements, renderElementsAsSvg);
        if (!image) return false;
        return this._download(fontCss(image.texts).then(css => toSvgBlob(image.toText(css))), 'svg');
    }

    async _download(blob, extension) {
        try { return downloadBlob(await blob, `${exportName(this)}.${extension}`); }
        catch (error) {
            console.error('[Image export]', error);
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
        if (await this._download(png, 'png')) this._toast(i18n.t('瀏覽器不允許複製圖片，已改為下載 PNG。'), 5000);
        return false;
    }

    /**
     * As text, for editors and web pages, and as a picture, for programs that take one. Without the fonts: they can be
     * megabytes, and no program that takes an SVG from the clipboard uses them.
     */
    async _copySVG(elements) {
        const image = this._renderImage(elements, renderElementsAsSvg);
        if (!image) return false;
        const text = image.toText();
        for (const type of [SVG_TYPE, null]) {
            if (type && !globalThis.ClipboardItem?.supports?.(type)) continue;
            try {
                const plain = new Blob([text], { type: 'text/plain' });
                if (type) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': plain, [type]: toSvgBlob(text) })]);
                else await navigator.clipboard.writeText(text);
                this._toast(i18n.t('已複製 SVG，可貼到文件、設計軟體或網頁原始碼。'), 3000);
                return true;
            } catch (error) {
                console.warn('[Copy SVG]', error);
            }
        }
        if (await this._download(toSvgBlob(text), 'svg')) this._toast(i18n.t('瀏覽器不允許複製，已改為下載 SVG。'), 5000);
        return false;
    }
}
