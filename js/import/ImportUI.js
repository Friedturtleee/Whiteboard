/**
 * Import UI: the top-bar "匯入" button, the import dialog, and the result
 * toast with a quick "匯入為：…" switch for ambiguous text.
 */
import { bindModal, dialogHeader } from '../ui/Modal.js';
import { i18n } from '../ui/I18n.js';

const STYLE_ID = 'cp-import-style';
const DIALOG_TYPES = [
    ['', '自動偵測'], ['graph', '圖論'], ['tree', '樹'], ['matrix', '矩陣'], ['stack', '堆疊'],
    ['queue', '佇列'], ['markdown', 'Markdown'], ['svg', 'SVG／Mermaid'], ['text', '文字'], ['board', '白板 JSON']
];
const FILE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg,.json,.txt,.in,.out,.csv,.tsv,.md';
const FEEDBACK_MS = 9000;

const CSS = `
.import-switch { display: inline-flex; align-items: center; gap: 4px; margin-left: 10px; flex-wrap: wrap; }
.import-switch-label { opacity: 0.75; }
.import-switch button {
    background: var(--bg-tertiary, #2b2b2b); color: inherit; border: 1px solid var(--control-border, #555);
    border-radius: 999px; padding: 1px 9px; font: inherit; font-size: 12px; cursor: pointer; line-height: 1.6;
}
.import-switch button:hover, .import-switch button:focus-visible { border-color: var(--accent, #6aa0ff); outline: none; }
.import-dialog { width: 560px; }
.import-dialog .import-dialog-input {
    width: 100%; min-height: 180px; resize: vertical; box-sizing: border-box; padding: 10px 12px;
    background: var(--bg-tertiary, #2b2b2b); color: var(--text-primary, #eee); border: 1px solid var(--control-border, #555);
    border-radius: 6px; font: 13px/1.5 'JetBrains Mono', ui-monospace, Consolas, monospace; outline: none;
}
.import-dialog .import-dialog-input:focus { border-color: var(--focus-ring, #6aa0ff); box-shadow: 0 0 0 2px var(--accent-soft, rgba(106,160,255,.25)); }
.import-dialog.import-drop-over .import-dialog-input { border-style: dashed; border-color: var(--accent, #6aa0ff); }
.import-dialog-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.import-dialog-row select { margin-bottom: 0 !important; flex: 1; }
.import-dialog-detect { min-height: 18px; margin: 6px 0 2px; font-size: 12px; color: var(--text-muted, #999); }
.import-dialog-help { font-size: 12px; color: var(--text-muted, #999); margin-top: 6px; line-height: 1.5; }
body.import-drop-active #main-canvas { outline: 2px dashed var(--accent, #6aa0ff); outline-offset: -6px; }
`;

function injectStyle() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
}

/** "前綴：內容" with each part translated separately (the dictionary matches whole strings). */
const labelled = (prefix, value) => i18n.t(prefix) + (i18n.locale === 'zh-TW' ? '：' : ': ') + i18n.t(value);

const element = (tag, props = {}, children = []) => {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (key === 'class') el.className = value;
        else if (key === 'text') el.textContent = value;
        else if (key.startsWith('aria-') || key.startsWith('data-') || key === 'role' || key === 'for') el.setAttribute(key, value);
        else el[key] = value;
    }
    for (const child of children) if (child) el.appendChild(child);
    return el;
};

export class ImportUI {
    constructor(app, service) {
        this.app = app;
        this.service = service;
        this._closeDialog = null;
        injectStyle();
    }

    /** Add the "匯入" button next to "匯入 JSON" (created here to keep index.html untouched). */
    installButton() {
        if (document.getElementById('btn-import')) return;
        const bar = document.getElementById('top-bar');
        if (!bar) return;
        const button = element('button', {
            type: 'button', class: 'top-bar-btn', id: 'btn-import',
            'aria-label': '匯入', 'data-tooltip': '匯入圖、樹、矩陣或圖片（也可直接貼上或拖放）', 'aria-haspopup': 'dialog'
        }, [element('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'content_paste_go' })]);
        button.addEventListener('click', () => this.openDialog());
        const anchor = document.getElementById('btn-import-json');
        if (anchor?.parentElement === bar) anchor.after(button);
        else bar.appendChild(button);
    }

    _toast(message, type, duration) {
        return this.app._toast?.(message, type, duration) || null;
    }

    /** Toast for a finished import, with "匯入為：…" buttons when other readings exist. */
    showResult(result) {
        if (!result?.ok || result.mode === 'backup') return;     // the restore has shown its own message
        // Only the latest import can be switched; drop older "匯入為" buttons.
        this._switchGroup?.remove();
        this._switchGroup = null;
        if (result.mode === 'replace') {
            this._toast('已匯入並取代白板');
            return;
        }
        const count = result.count > 1 ? ` ×${result.count}` : '';
        // Queries below a graph or an array are left out: say so.
        const unread = Number.isInteger(result.unread) ? ` · ${i18n.t(`已忽略第 ${result.unread} 行起的資料`)}` : '';
        const toast = this._toast(labelled('已匯入', result.label) + count + unread, FEEDBACK_MS);
        const alternatives = (result.alternatives || []).filter(item => this.service.registry.get(item.id));
        if (!toast || !alternatives.length || !this.service.canSwitchLast()) return;
        const group = element('span', { class: 'import-switch', role: 'group', 'aria-label': '改為其他匯入類型' },
            [element('span', { class: 'import-switch-label', text: '匯入為：' })]);
        for (const alternative of alternatives) {
            const button = element('button', { type: 'button', text: alternative.label });
            button.addEventListener('click', event => {
                event.stopPropagation();
                toast.remove();
                this.service.switchLast(alternative.id)
                    .then(next => this.showResult(next))
                    .catch(error => this.showError(error));
            });
            group.appendChild(button);
        }
        toast.appendChild(group);
        this._switchGroup = group;
    }

    showError(error) {
        const message = String(error?.message || error || '匯入失敗。');
        if (message === '已取消匯入。') return;
        this._toast(labelled('匯入失敗', message), 'error');
    }

    /** Run an import with toast feedback. Resolves to the result or null. */
    run(payload, options) {
        return this.service.import(payload, options).then(result => {
            this.showResult(result);
            return result;
        }, error => {
            this.showError(error);
            return null;
        });
    }

    openDialog({ text = '' } = {}) {
        if (this._closeDialog) return;
        if (this.service.readOnly) {
            this._toast('唯讀白板無法匯入內容。', 'error');
            return;
        }
        const select = element('select', { 'aria-label': '匯入類型' });
        for (const [value, label] of DIALOG_TYPES) {
            if (value && !this.service.registry.get(value)) continue;
            select.appendChild(element('option', { value, text: label }));
        }
        for (const { id, label, listed } of this.service.registry.list()) {
            if (listed && !DIALOG_TYPES.some(([value]) => value === id)) select.appendChild(element('option', { value: id, text: label }));
        }
        const fileInput = element('input', { type: 'file', accept: FILE_ACCEPT, hidden: true, multiple: true, 'aria-label': '選擇要匯入的檔案' });
        const fileButton = element('button', { type: 'button', class: 'dialog-link-btn', text: '選擇檔案…' });
        const textarea = element('textarea', {
            class: 'import-dialog-input', spellcheck: false, value: text, 'aria-label': '匯入內容',
            placeholder: '貼上題目中的輸入資料，例如：\n4 3\n1 2\n2 3\n3 4\n\n也可以貼上圖片、白板 JSON，或把檔案拖到這裡。'
        });
        const detect = element('div', { class: 'import-dialog-detect', 'aria-live': 'polite' });
        const errorBox = element('div', { class: 'dialog-error', hidden: true, role: 'alert' });
        const cancel = element('button', { type: 'button', text: '取消' });
        const confirm = element('button', { type: 'button', class: 'btn-primary', text: '匯入' });
        const { header, close: closeButton } = dialogHeader('import-dialog-title', '匯入');
        const dialog = element('div', { class: 'modal-dialog import-dialog', 'aria-labelledby': 'import-dialog-title' }, [
            header,
            element('div', { class: 'import-dialog-row' }, [select, fileButton, fileInput]),
            textarea,
            detect,
            errorBox,
            element('div', { class: 'import-dialog-help', text: '圖：「N M」加 M 行邊或鄰接列表；樹：「N」加 N−1 行邊或父節點陣列；矩陣：空白、逗號或 Tab 分隔的多行資料。' }),
            element('div', { class: 'modal-actions' }, [cancel, confirm]),
            element('div', { class: 'dialog-keyboard-hint', text: 'Ctrl/⌘+Enter 匯入；Esc 取消' })
        ]);
        const overlay = element('div', { class: 'modal-overlay' }, [dialog]);
        document.body.appendChild(overlay);

        let release = null;
        let busy = false;
        const close = () => {
            if (!this._closeDialog) return;
            this._closeDialog = null;
            clearTimeout(detectTimer);
            release?.();
            overlay.remove();
        };
        this._closeDialog = close;
        closeButton.addEventListener('click', () => cancel.click());

        const showError = message => {
            errorBox.textContent = message || '';
            errorBox.hidden = !message;
        };
        const submit = async payload => {
            if (busy) return;
            busy = true;
            confirm.disabled = true;
            showError('');
            try {
                const result = await this.service.import(payload, select.value ? { as: select.value } : {});
                close();
                this.showResult(result);
            } catch (error) {
                if (String(error?.message) !== '已取消匯入。') showError(error?.message || '匯入失敗。');
            } finally {
                busy = false;
                confirm.disabled = false;
            }
        };
        const submitText = () => {
            const value = textarea.value;
            if (!value.trim()) { showError('請輸入或貼上要匯入的內容。'); textarea.focus(); return; }
            submit(value);
        };

        let detectTimer = 0;
        const updateDetect = () => {
            clearTimeout(detectTimer);
            detectTimer = setTimeout(() => {
                const value = textarea.value;
                if (!value.trim() || value.length > 1_000_000) { detect.textContent = ''; return; }
                if (select.value) { detect.textContent = ''; return; }
                try {
                    const best = this.service.registry.rank({ kind: 'text', text: value }, { options: {} })[0];
                    detect.textContent = best ? labelled('偵測結果', best.importer.label) : i18n.t('無法辨識格式');
                } catch {
                    detect.textContent = '';
                }
            }, 150);
        };
        textarea.addEventListener('input', () => { showError(''); updateDetect(); });
        select.addEventListener('change', updateDetect);
        // An image pasted into the dialog is imported straight away.
        textarea.addEventListener('paste', event => {
            const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
            if (!files.length) return;
            event.preventDefault();
            submit(files.length === 1 ? files[0] : files);
        });
        dialog.addEventListener('dragover', event => {
            if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
            event.preventDefault();
            event.stopPropagation();
            dialog.classList.add('import-drop-over');
        });
        dialog.addEventListener('dragleave', () => dialog.classList.remove('import-drop-over'));
        dialog.addEventListener('drop', event => {
            const files = [...(event.dataTransfer?.files || [])];
            dialog.classList.remove('import-drop-over');
            if (!files.length) return;
            event.preventDefault();
            event.stopPropagation();
            submit(files.length === 1 ? files[0] : files);
        });
        fileButton.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', () => {
            const files = [...fileInput.files];
            fileInput.value = '';
            if (files.length) submit(files.length === 1 ? files[0] : files);
        });
        cancel.addEventListener('click', close);
        confirm.addEventListener('click', submitText);
        overlay.addEventListener('pointerdown', event => {
            if (event.target === overlay && !textarea.value.trim()) close();
        });
        release = bindModal(dialog, { onCancel: close, onConfirm: submitText, initialFocus: textarea });
        updateDetect();
    }
}
