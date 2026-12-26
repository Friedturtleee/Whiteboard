/**
 * Clipboard paste and drag & drop onto the canvas.
 *
 * Ctrl/⌘+V: the app's keydown handler asks `handlePasteShortcut()` whether the
 * native `paste` event should run. The paste event then decides:
 *   - our own clipboard envelope (written on Ctrl+C) → the app's element paste;
 *   - images / files / text / HTML from elsewhere → import at the viewport centre.
 * If no paste event arrives (some browsers skip it without a focused editor),
 * the element clipboard is pasted as before.
 */
import { CLIPBOARD_ENVELOPE_TYPE } from './importers/boardImporter.js';

const PASTE_EVENT_GRACE_MS = 150;
const MAX_ENVELOPE_CLIPBOARD_LENGTH = 8_000_000;
const EDITABLE = 'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="dialog"]';

const randomNonce = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`);

/** Parse our clipboard envelope from clipboard text, or null. */
export function parseClipboardEnvelope(text) {
    if (typeof text !== 'string' || text.length > MAX_ENVELOPE_CLIPBOARD_LENGTH || !text.startsWith('{"type":"' + CLIPBOARD_ENVELOPE_TYPE)) return null;
    try {
        const data = JSON.parse(text);
        return data?.type === CLIPBOARD_ENVELOPE_TYPE && Array.isArray(data.elements) ? data : null;
    } catch {
        return null;
    }
}

export class PasteDropController {
    constructor(app, service, ui) {
        this.app = app;
        this.service = service;
        this.ui = ui;
        this._nonce = null;           // nonce of the envelope we last wrote to the system clipboard
        this._clipboardWritten = false;
        this._nativeCopySinceInternal = false;
        this._pasteTimer = null;
        this._dragDepth = 0;
    }

    install(doc = document, win = window) {
        doc.addEventListener('paste', event => this.onPaste(event));
        for (const type of ['copy', 'cut']) {
            doc.addEventListener(type, () => { this._nativeCopySinceInternal = true; });
        }
        win.addEventListener('dragenter', event => this.onDragEnter(event));
        win.addEventListener('dragover', event => this.onDragOver(event));
        win.addEventListener('dragleave', event => this.onDragLeave(event));
        win.addEventListener('drop', event => this.onDrop(event));
    }

    // ── Copy hook ─────────────────────────────────────
    /** Called after Ctrl+C / Ctrl+X copied elements: mirror them to the system clipboard. */
    onElementsCopied(elements) {
        this._nativeCopySinceInternal = false;
        this._clipboardWritten = false;
        if (!Array.isArray(elements) || !elements.length) return;
        const nonce = randomNonce();
        this._nonce = nonce;
        let text;
        try {
            text = JSON.stringify({ type: CLIPBOARD_ENVELOPE_TYPE, version: 1, nonce, elements });
        } catch {
            return;
        }
        if (text.length > MAX_ENVELOPE_CLIPBOARD_LENGTH) {
            // Too large to mirror: keep a tiny marker so paste still knows it is ours.
            text = JSON.stringify({ type: CLIPBOARD_ENVELOPE_TYPE, version: 1, nonce, elements: [] });
        }
        const write = globalThis.navigator?.clipboard?.writeText?.(text);
        if (!write || typeof write.then !== 'function') return;
        write.then(() => {
            if (this._nonce === nonce) this._clipboardWritten = true;
        }, () => { /* permission denied: element clipboard keeps priority */ });
    }

    // ── Paste ─────────────────────────────────────────
    _blocked(target) {
        const app = this.app;
        return this.service.readOnly || Boolean(target?.closest?.(EDITABLE)) ||
            Boolean(app._pendingElementDialogElement || app._textEditing || app._inlineEdit) ||
            Boolean(app._selectedMatrixWithCells?.()) ||
            Boolean(document.querySelector?.('.modal-overlay, #settings-modal.open, .cloud-modal:not([hidden])'));
    }

    /** From the app's Ctrl+V keydown. Returns true when the native paste event will handle it. */
    handlePasteShortcut(event) {
        if (this.service.readOnly || typeof document === 'undefined') return false;
        if (event?.target?.closest?.(EDITABLE)) return false;
        clearTimeout(this._pasteTimer);
        this._pasteTimer = setTimeout(() => {
            this._pasteTimer = null;
            this._pasteElements();
        }, PASTE_EVENT_GRACE_MS);
        return true;
    }

    _pasteElements() {
        if (this.app._clipboard?.length) this.app._pasteFromClipboard?.();
    }

    onPaste(event) {
        const fromShortcut = this._pasteTimer !== null;
        clearTimeout(this._pasteTimer);
        this._pasteTimer = null;
        if (event.defaultPrevented || this._blocked(event.target)) return;
        const data = event.clipboardData;
        if (!data) { if (fromShortcut) this._pasteElements(); return; }
        const files = [...(data.files || [])];
        const text = data.getData('text/plain') || '';
        const html = data.getData('text/html') || '';
        const hasInternal = Boolean(this.app._clipboard?.length);

        const envelope = parseClipboardEnvelope(text);
        if (envelope && envelope.nonce === this._nonce && hasInternal) {
            event.preventDefault();
            this._pasteElements();
            return;
        }
        // Without a mirrored system clipboard we cannot tell which copy is newer:
        // the element clipboard wins unless something was copied natively since.
        if (hasInternal && !this._clipboardWritten && !this._nativeCopySinceInternal) {
            event.preventDefault();
            this._pasteElements();
            return;
        }
        let payload = null;
        if (files.length) payload = files.length === 1 ? files[0] : files.slice(0, 50);
        else if (envelope) payload = { kind: 'json', json: envelope };
        else if (text.trim()) payload = text;
        else if (html.trim()) payload = { kind: 'html', html };
        if (!payload) {
            if (hasInternal) { event.preventDefault(); this._pasteElements(); }
            return;
        }
        event.preventDefault();
        this.ui.run(payload);
    }

    // ── Drag & drop ───────────────────────────────────
    _isImportDrag(event) {
        const types = [...(event.dataTransfer?.types || [])];
        if (event.target?.closest?.(EDITABLE)) return false;
        return types.includes('Files') || types.includes('text/plain') || types.includes('text/html');
    }

    _setDropActive(active) {
        document.body?.classList.toggle('import-drop-active', active);
    }

    onDragEnter(event) {
        if (!this._isImportDrag(event) || this.service.readOnly) return;
        this._dragDepth++;
        this._setDropActive(true);
    }

    onDragOver(event) {
        if (!this._isImportDrag(event)) return;
        // Always stop the browser from navigating to a dropped file (losing the board).
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = this.service.readOnly ? 'none' : 'copy';
    }

    onDragLeave(event) {
        if (!this._isImportDrag(event)) return;
        this._dragDepth = Math.max(0, this._dragDepth - 1);
        if (!this._dragDepth) this._setDropActive(false);
    }

    onDrop(event) {
        if (!this._isImportDrag(event)) return;
        event.preventDefault();
        this._dragDepth = 0;
        this._setDropActive(false);
        if (this.service.readOnly) {
            this.ui.showError(new Error('唯讀白板無法匯入內容。'));
            return;
        }
        const transfer = event.dataTransfer;
        const files = [...(transfer?.files || [])];
        const text = transfer?.getData('text/plain') || '';
        const html = transfer?.getData('text/html') || '';
        let payload = null;
        if (files.length) payload = files.length === 1 ? files[0] : files.slice(0, 50);
        else if (/^\s*<img\b/i.test(html) && !/src\s*=\s*["']?data:image\//i.test(html)) {
            this.ui.showError(new Error('無法匯入網頁上的遠端圖片；請先下載圖片，或複製圖片後貼上。'));
            return;
        } else if (text.trim() && !/^https?:\/\/\S+$/.test(text.trim())) payload = text;
        else if (html.trim()) payload = { kind: 'html', html };
        if (!payload) return;
        const options = {};
        const canvas = this.app.canvas;
        if (canvas && event.target === canvas && this.app.camera) {
            const rect = canvas.getBoundingClientRect();
            options.at = this.app.camera.screenToWorld(event.clientX - rect.left, event.clientY - rect.top);
        }
        this.ui.run(payload, options);
    }
}
