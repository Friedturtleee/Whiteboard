/**
 * Creation flows and input dialogs for data structures, trees, graphs and Markdown.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { MatrixElement } from '../elements/MatrixElement.js?v=5';
import { StackElement } from '../elements/StackElement.js';
import { QueueElement } from '../elements/QueueElement.js';
import { MarkdownElement } from '../elements/MarkdownElement.js';
import { TreeElement } from '../tree/TreeElement.js?v=2';
import { GraphElement } from '../graph/GraphElement.js';
import { bindModal } from '../ui/Modal.js';
import { i18n } from '../ui/I18n.js';
import { isEmptyDataStructureInput } from './constants.js';

export class ElementDialogsModule {
    // ═════════════════════════════════════════════════════
    // Data Structure Creation & Dialog
    // ═════════════════════════════════════════════════════
    /** Programmatically create a matrix/stack/queue and open its input dialog (also used by browser tests). */
    _createDataStructure(type, wx, wy) {
        let el;
        if (type === 'matrix') el = new MatrixElement(wx, wy);
        else if (type === 'stack') el = new StackElement(wx, wy);
        else el = new QueueElement(wx, wy);
        this._applyInheritedColor(el);
        el.strokeWidth = this.settings.defaultStrokeWidth || 2;
        this.elements.push(el);
        this.layerManager._reindex();
        this._pushCreation(el, { discardable: true });
        this.selectionManager.select(el);
        this._showDataStructureDialog(el, true);
        this._refreshUI();
    }

    _showDataStructureDialog(el, isNew = false) {
        const typeLabel = { matrix: '矩陣', stack: '堆疊', queue: '佇列' }[el.type] || el.type;
        const placeholder = el.type === 'matrix'
            ? '輸入矩陣資料；單一字元會填滿全部格子。'
            : '數值以空格或換行分隔。\n例：1 2 3 4 5';
        const oldText = el.inputText || '';
        const originalState = JSON.parse(JSON.stringify(el.serialize()));
        const originalIndex = this.elements.indexOf(el);
        const restoreOriginal = () => this._restoreElementSnapshot(el, originalState, originalIndex);
        this.textInputDialog.show({
            element: el,
            title: `編輯${typeLabel}`,
            placeholder,
            defaultText: oldText,
            onInput: (text) => {
                if (isEmptyDataStructureInput(text)) return;
                const error = el.setFromText(text);
                if (!error) this._updateConnectedLines([el.id]);
                return error;
            },
            onCancel: () => {
                if (isNew) {
                    this._discardPendingElementCreation(el);
                } else {
                    restoreOriginal();
                    this.selectionManager.clear();
                }
                this.renderer.markDirty();
                this._refreshUI();
            },
            onConfirm: (text) => {
                if (!isNew && text === oldText) {
                    restoreOriginal();
                    this.toolbar.setTool('select');
                    this.renderer.markDirty();
                    this._refreshUI();
                    this._fitView([el], { reveal: true, animate: false });
                    return;
                }
                const error = el.setFromText(text);
                if (error) {
                    return error;
                }
                if (isEmptyDataStructureInput(text) || (el.width === 0 && el.height === 0)) {
                    if (isNew) {
                        this._discardPendingElementCreation(el);
                    } else {
                        this.history.push({
                            description: `Delete ${el.type}`,
                            undo: restoreOriginal,
                            redo: () => this._deleteElement(el)
                        });
                    }
                    this._deleteElement(el);
                    this.renderer.markDirty();
                    this._refreshUI();
                    return;
                }
                this.toolbar.setTool('select');
                this._updateConnectedLines([el.id]);
                if (oldText !== text) {
                    const newState = JSON.parse(JSON.stringify(el.serialize()));
                    this.history.push({
                        description: `Edit ${el.type}`,
                        undo: restoreOriginal,
                        redo: () => this._restoreElementSnapshot(el, newState, originalIndex)
                    });
                }
                this.renderer.markDirty();
                this._refreshUI();
                this._fitView([el], { reveal: true, animate: false });
            }
        });
    }

    // ═════════════════════════════════════════════════════
    // Tree Creation & Dialog
    // ═════════════════════════════════════════════════════
    _createTree(wx, wy) {
        const el = new TreeElement(wx, wy);
        this._applyInheritedColor(el);
        el.strokeWidth = this.settings.defaultStrokeWidth || 2;
        this.elements.push(el);
        this.layerManager._reindex();
        this._pushCreation(el, { discardable: true });
        this.selectionManager.select(el);
        this._showTreeDialog(el, true);
        this._refreshUI();
    }

    _showTreeDialog(el, isNew = false) {
        const originalText = el.inputText || '';
        const originalType = el.treeType;
        const originalMode = el.inputMode || 'auto';
        const originalZeroBased = el.zeroBased;
        const originalState = JSON.parse(JSON.stringify(el.serialize()));
        const originalIndex = this.elements.indexOf(el);
        const restoreOriginal = () => this._restoreElementSnapshot(el, originalState, originalIndex);
        this.textInputDialog.show({
            element: el,
            title: '編輯樹',
            placeholder: 'N 後接 N−1 行：u v [w]\n編號預設從 1 起始；0 起始請勾選。單節點亦須指定。\n例：\n4\n1 2\n1 3\n3 4',
            getPlaceholder: ({ mode }) => ({
                rooted: 'N 後接 N−1 行：父節點 子節點 [w]\n例：\n4\n1 2\n1 3\n3 4',
                parent: '每行填父節點編號；根填 0。\n例：\n0\n1\n1\n2',
                edge: '每行輸入 u v [w]；不含節點數。\n例：\n1 2\n1 3\n2 4',
                values: '依序輸入數值，以空格或換行分隔。\n例：5 2 8 1 3 7 9'
            })[mode],
            defaultText: originalText,
            showTypeSelect: true,
            showZeroBasedCheckbox: true,
            zeroBasedModes: ['auto'],
            zeroBased: originalZeroBased,
            types: [
                { value: 'tree', label: '一般樹', selected: el.treeType === 'tree' },
                { value: 'binary', label: '二元樹', selected: el.treeType === 'binary' },
                { value: 'bst', label: 'BST', selected: el.treeType === 'bst' },
                { value: 'avl', label: 'AVL', selected: el.treeType === 'avl' },
                { value: 'rb', label: '紅黑樹', selected: el.treeType === 'rb' },
                ...(el.treeType === 'red-black'
                    ? [{ value: 'red-black', label: '紅黑樹（舊版）', selected: true }]
                    : []),
                { value: 'euler', label: 'Euler Tour', selected: el.treeType === 'euler' }
            ],
            showModeSelect: true,
            mode: el.inputMode || 'auto',
            onInput: (text, type, mode, _directed, zeroBased) => {
                if (!text.trim()) return;
                const prevType = el.treeType;
                if (type) el.treeType = type;
                const error = el.buildFromText(text, mode || 'auto', zeroBased);
                if (!type || error) el.treeType = prevType;
                if (!error) this._updateConnectedLines([el.id]);
                this.renderer.markDirty();
                return error;
            },
            onCancel: () => {
                if (isNew) {
                    this._discardPendingElementCreation(el);
                } else {
                    restoreOriginal();
                    this.selectionManager.clear();
                }
                this.renderer.markDirty();
                this._refreshUI();
            },
            onConfirm: (text, type, mode, _directed, zeroBased) => {
                if (!isNew && originalText === text && originalType === (type || originalType) &&
                    originalMode === (mode || 'auto') &&
                    (originalMode !== 'auto' || originalZeroBased === zeroBased)) {
                    restoreOriginal();
                    this.toolbar.setTool('select');
                    this.renderer.markDirty();
                    this._refreshUI();
                    this._fitView([el], { reveal: true, animate: false });
                    return;
                }
                const prevType = el.treeType;
                if (type) el.treeType = type;
                const error = text.trim() ? el.buildFromText(text, mode || 'auto', zeroBased) : null;
                if (error) {
                    el.treeType = prevType;
                    return error;
                }
                if (!text.trim() || (el.width === 0 && el.height === 0)) {
                    if (isNew) {
                        this._discardPendingElementCreation(el);
                    } else {
                        this.history.push({
                            description: 'Delete Tree',
                            undo: restoreOriginal,
                            redo: () => this._deleteElement(el)
                        });
                    }
                    this._deleteElement(el);
                    this.renderer.markDirty();
                    this._refreshUI();
                    return;
                }
                this.toolbar.setTool('select');
                const changed = originalText !== text || originalType !== el.treeType ||
                    originalMode !== el.inputMode || originalZeroBased !== el.zeroBased;
                // Preview parsing rebuilds the tree and clears inline overrides.
                // Confirming the original input must retain those edits.
                if (!isNew && !changed) restoreOriginal();
                this._updateConnectedLines([el.id]);
                if (changed) {
                    const newState = JSON.parse(JSON.stringify(el.serialize()));
                    this.history.push({
                        description: 'Edit Tree',
                        undo: restoreOriginal,
                        redo: () => this._restoreElementSnapshot(el, newState, originalIndex)
                    });
                }
                this.renderer.markDirty();
                this._refreshUI();
                this._fitView([el], { reveal: true, animate: false });
            }
        });
    }

    // ═════════════════════════════════════════════════════
    // Graph Creation & Dialog
    // ═════════════════════════════════════════════════════
    _createGraph(wx, wy) {
        const el = new GraphElement(wx, wy);
        this._applyInheritedColor(el);
        el.strokeWidth = this.settings.defaultStrokeWidth || 2;
        this.elements.push(el);
        this.layerManager._reindex();
        this._pushCreation(el, { discardable: true });
        this.selectionManager.select(el);
        this._showGraphDialog(el, true);
        this._refreshUI();
    }

    _showGraphDialog(el, isNew = false) {
        const originalText = el.inputText || '';
        const originalDirected = el.directed;
        const originalZeroBased = el.zeroBased;
        const originalGraphMode = el.graphMode;
        const originalState = JSON.parse(JSON.stringify(el.serialize()));
        const originalIndex = this.elements.indexOf(el);
        const restoreOriginal = () => this._restoreElementSnapshot(el, originalState, originalIndex);

        this.textInputDialog.show({
            element: el,
            title: '編輯圖',
            placeholder: 'N M 後接 M 行邊：u v [w]\n例：\n4 3\n1 2\n2 3 7\n3 4',
            getPlaceholder: ({ graphMode, zeroBased }) => {
                if (graphMode === 'adj-list') {
                    return 'N 後接 N 行：每行先填 M，再填 M 個鄰點編號。\n例：\n4\n' +
                        (zeroBased ? '2 1 2\n1 0\n2 0 3\n1 2' : '2 2 3\n1 1\n2 1 4\n1 3');
                }
                return 'N M 後接 M 行邊：u v [w]\n例：\n4 3\n' +
                    (zeroBased ? '0 1\n1 2 7\n2 3' : '1 2\n2 3 7\n3 4');
            },
            defaultText: originalText,
            showDirectedCheckbox: true,
            showZeroBasedCheckbox: true,
            showGraphModeSelect: true,
            directed: originalDirected,
            zeroBased: originalZeroBased,
            graphMode: originalGraphMode,
            onInput: (text, _type, _mode, directed, zeroBased, graphMode) => {
                if (!text.trim()) return;
                const error = el.buildFromText(text, directed, zeroBased, graphMode);
                if (!error) this._updateConnectedLines([el.id]);
                this.renderer.markDirty();
                return error;
            },
            onCancel: () => {
                if (isNew) {
                    this._discardPendingElementCreation(el);
                } else {
                    restoreOriginal();
                    this.selectionManager.clear();
                }
                this.renderer.markDirty();
                this._refreshUI();
            },
            onConfirm: (text, _type, _mode, directed, zeroBased, graphMode) => {
                if (!isNew && originalText === text && originalDirected === directed &&
                    originalZeroBased === zeroBased && originalGraphMode === graphMode) {
                    restoreOriginal();
                    this.toolbar.setTool('select');
                    this.renderer.markDirty();
                    this._refreshUI();
                    this._fitView([el], { reveal: true, animate: false });
                    return;
                }
                const error = el.buildFromText(text, directed, zeroBased, graphMode);
                if (error) return error;

                if (!text.trim() || (el.width === 0 && el.height === 0)) {
                    if (isNew) {
                        this._discardPendingElementCreation(el);
                    } else {
                        this.history.push({
                            description: 'Delete Graph',
                            undo: restoreOriginal,
                            redo: () => this._deleteElement(el)
                        });
                    }
                    this._deleteElement(el);
                    this.renderer.markDirty();
                    this._refreshUI();
                    return;
                }
                this.toolbar.setTool('select');

                const changed = originalText !== text ||
                    originalDirected !== directed ||
                    originalZeroBased !== zeroBased ||
                    originalGraphMode !== graphMode;
                if (!isNew && !changed) restoreOriginal();
                this._updateConnectedLines([el.id]);
                if (changed) {
                    const newState = JSON.parse(JSON.stringify(el.serialize()));
                    this.history.push({
                        description: 'Edit Graph',
                        undo: restoreOriginal,
                        redo: () => this._restoreElementSnapshot(el, newState, originalIndex)
                    });
                }
                this.renderer.markDirty();
                this._refreshUI();
                this._fitView([el], { reveal: true, animate: false });
            }
        });
    }

    // ═════════════════════════════════════════════════════
    // Markdown Element
    // ═════════════════════════════════════════════════════
    _createMarkdown(wx, wy) {
        const el = new MarkdownElement(wx, wy, '');
        this._applyInheritedColor(el);
        this._showMarkdownDialog(el, true);
    }

    _dismissPendingDialogs({ commitMarkdown = false, preservePreview = false } = {}) {
        if (preservePreview) {
            try {
                this.textInputDialog?.flushPreview?.();
            } catch (error) {
                console.warn('[Whiteboard draft] Unable to flush the last dialog preview.', error);
            } finally {
                this.textInputDialog?.close?.();
            }
        } else if (!this.textInputDialog?.cancel?.()) {
            this.textInputDialog?.close?.();
        }
        if (commitMarkdown) this._markdownDialogConfirm?.();
        else this._markdownDialogCancel?.();
        this._markdownDialogClose?.();
    }

    _clearPendingElementDialog(element) {
        if (this._pendingElementDialogElement === element) {
            this._pendingElementDialogElement = null;
        }
    }

    _cancelInlineEditForElement(element) {
        if (this._inlineEdit?.element !== element) return false;
        this._inlineEdit.cancel();
        return true;
    }

    _finishInlineEditing() {
        if (!this._inlineEdit) return false;
        this._inlineEdit.finish?.();
        return true;
    }

    _dismissPendingDialogsForElement(element) {
        if (!element || this._pendingElementDialogElement !== element) return false;
        this.textInputDialog?.close?.();
        this._markdownDialogClose?.();
        this._clearPendingElementDialog(element);
        return true;
    }

    /**
     * Show the split-pane Markdown editor dialog.
     * @param {MarkdownElement} el
     * @param {boolean} isNew - if true, element hasn't been added yet
     */
    _showMarkdownDialog(el, isNew = false) {
        this._markdownDialogCancel?.();
        this._pendingElementDialogElement = el;
        const oldText = el.markdownText;
        const originalState = JSON.parse(JSON.stringify(el.serialize()));
        const originalIndex = this.elements.indexOf(el);
        const restoreOriginal = () => this._restoreElementSnapshot(el, originalState, originalIndex);

        // ── Build overlay ───────────────────────────
        const overlay = document.createElement('div');
        overlay.className = 'markdown-dialog-overlay';

        const dialog = document.createElement('div');
        dialog.className = 'markdown-dialog';

        // ── Header ──────────────────────────────────
        const header = document.createElement('div');
        header.className = 'markdown-dialog-header';
        const h3 = document.createElement('h3');
        h3.id = 'markdown-dialog-title';
        const markdownIcon = document.createElement('span');
        markdownIcon.className = 'md-icon';
        markdownIcon.textContent = 'MD';
        const markdownTitle = document.createElement('span');
        markdownTitle.textContent = 'Markdown 編輯器';
        h3.append(markdownIcon, markdownTitle);
        dialog.setAttribute('aria-labelledby', h3.id);
        header.appendChild(h3);
        dialog.appendChild(header);

        // ── Body (split pane) ───────────────────────
        const body = document.createElement('div');
        body.className = 'markdown-dialog-body';

        // Left: editor
        const editorPane = document.createElement('div');
        editorPane.className = 'markdown-editor-pane';
        const editorLabel = document.createElement('div');
        editorLabel.className = 'pane-label';
        editorLabel.textContent = '編輯';
        const textarea = document.createElement('textarea');
        textarea.setAttribute('aria-label', 'Markdown 原始碼');
        textarea.dataset.tabIndent = '';
        textarea.value = el.markdownText || '';
        textarea.maxLength = MarkdownElement.MAX_SOURCE_LENGTH;
        textarea.placeholder = '輸入 Markdown…\n\n# 標題\n\n- 清單項目\n- **粗體**、*斜體*';
        textarea.spellcheck = false;

        // Tab key inserts spaces
        textarea.addEventListener('keydown', (e) => {
            if (e.key === 'Tab' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                const s = textarea.selectionStart, end = textarea.selectionEnd;
                const available = Math.max(0, MarkdownElement.MAX_SOURCE_LENGTH -
                    (textarea.value.length - (end - s)));
                const indent = ' '.repeat(Math.min(4, available));
                textarea.value = textarea.value.substring(0, s) + indent + textarea.value.substring(end);
                textarea.selectionStart = textarea.selectionEnd = s + indent.length;
                textarea.dispatchEvent(new Event('input'));
            }
        });

        editorPane.appendChild(editorLabel);
        editorPane.appendChild(textarea);

        // Right: preview
        const previewPane = document.createElement('div');
        previewPane.className = 'markdown-preview-pane';
        const previewLabel = document.createElement('div');
        previewLabel.className = 'pane-label';
        previewLabel.textContent = '預覽';
        const previewContent = document.createElement('div');
        previewContent.className = 'markdown-preview-content';
        previewContent.setAttribute('aria-label', 'Markdown 預覽');
        previewContent.addEventListener('click', event => {
            // Preview links must not navigate away from an unfinished edit.
            if (event.target.closest('a')) event.preventDefault();
        });
        previewPane.appendChild(previewLabel);
        previewPane.appendChild(previewContent);

        body.appendChild(editorPane);
        body.appendChild(previewPane);
        dialog.appendChild(body);

        // ── Footer ──────────────────────────────────
        const footer = document.createElement('div');
        footer.className = 'markdown-dialog-footer';
        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'md-btn-cancel';
        cancelBtn.textContent = '取消';
        const confirmBtn = document.createElement('button');
        confirmBtn.className = 'md-btn-confirm';
        confirmBtn.textContent = '確認';
        footer.appendChild(cancelBtn);
        footer.appendChild(confirmBtn);
        dialog.appendChild(footer);

        overlay.appendChild(dialog);
        document.body.appendChild(overlay);

        // ── Live preview ────────────────────────────
        const updatePreview = () => {
            const md = textarea.value;
            try {
                const previewHTML = MarkdownElement.renderToHTML(md)
                    .replace('Markdown 預覽資料不得超過 1 MB。', i18n.t('Markdown 預覽資料不得超過 1 MB。'))
                    .replace('Markdown 預覽上限為 2,000 行；請縮短內容。', i18n.t('Markdown 預覽上限為 2,000 行；請縮短內容。'));
                previewContent.innerHTML = previewHTML;
            } catch (_) {
                previewContent.innerHTML = `<pre style="white-space:pre-wrap">${md.replace(/</g, '&lt;')}</pre>`;
            }
        };

        // Initial preview
        updatePreview();

        // Debounced preview updates
        let previewTimer = null;
        let releaseModal = null;
        textarea.addEventListener('input', () => {
            clearTimeout(previewTimer);
            previewTimer = setTimeout(updatePreview, 80);
        });

        // Focus textarea
        requestAnimationFrame(() => {
            if (!textarea.isConnected) return;
            textarea.focus();
            if (textarea.value) textarea.select();
        });

        // ── Close helper ────────────────────────────
        const closeDialog = () => {
            clearTimeout(previewTimer);
            releaseModal?.();
            releaseModal = null;
            this._markdownDialogCancel = null;
            this._markdownDialogConfirm = null;
            this._markdownDialogClose = null;
            this._clearPendingElementDialog(el);
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        };
        this._markdownDialogClose = closeDialog;

        // ── Confirm ─────────────────────────────────
        const confirm = () => {
            const text = textarea.value.trim();
            if (!text) {
                // Empty text: if new, don't create; if existing, delete
                if (!isNew) {
                    if (oldText.trim()) {
                        this.history.push({
                            description: 'Delete Markdown',
                            undo: restoreOriginal,
                            redo: () => this._deleteElement(el)
                        });
                    }
                    this._deleteElement(el);
                    this.selectionManager.clear();
                }
                closeDialog();
                this.toolbar.setTool('select');
                this._refreshUI();
                return;
            }

            el.markdownText = text;
            el._render();
            const newState = JSON.parse(JSON.stringify(el.serialize()));

            if (isNew) {
                this.elements.push(el);
                this.layerManager._reindex();
                this._pushCreation(el);
            } else if (oldText !== text) {
                this.history.push({
                    description: 'Edit Markdown',
                    undo: restoreOriginal,
                    redo: () => this._restoreElementSnapshot(el, newState, originalIndex)
                });
            }

            this.selectionManager.select(el);
            closeDialog();
            this.toolbar.setTool('select');
            this._refreshUI();
        };

        // ── Cancel ──────────────────────────────────
        const cancel = () => {
            if (!isNew) {
                restoreOriginal();
            }
            this.selectionManager.clear();
            closeDialog();
            this.toolbar.setTool('select');
            this._refreshUI();
        };
        this._markdownDialogConfirm = confirm;
        this._markdownDialogCancel = cancel;

        confirmBtn.addEventListener('click', confirm);
        cancelBtn.addEventListener('click', cancel);

        // A backdrop click only cancels an untouched editor; edited text is never discarded silently.
        const initialMarkdown = textarea.value;
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay && textarea.value === initialMarkdown) cancel();
        });
        releaseModal = bindModal(dialog, {
            onCancel: cancel, onConfirm: confirm, initialFocus: textarea
        });
    }
}
