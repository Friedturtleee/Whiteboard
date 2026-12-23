/**
 * In-place editors drawn over the canvas: text, matrix cells, stack/queue items, tree values and weights.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { layoutCanvasCellText, getNodeTextBounds } from '../core/CanvasTextFit.js';
import { isImeKey } from '../core/InputMethod.js';
import { TextElement } from '../elements/TextElement.js';
import { MAX_DATA_STRUCTURE_INPUT_LENGTH, inlineDataInputLength } from './constants.js';

export class InlineEditingModule {
    // ═════════════════════════════════════════════════════
    // Text Element Creation
    // ═════════════════════════════════════════════════════
    _createTextAt(wx, wy) {
        const el = new TextElement(wx, wy);
        el.text = '';                                       // left blank: the text object disappears again
        if (this.cloudBoards?.isCloudBoard) el._live = true;   // not sent before it is finished
        this._applyInheritedColor(el);
        el.autoSize(this.ctx);
        this.elements.push(el);
        this.layerManager._reindex();
        this._pushCreation(el, { discardable: true });
        this.selectionManager.select(el);
        this._startTextEditing(el);
        this._refreshUI();
    }

    // ═════════════════════════════════════════════════════
    // Inline Text Editing
    // ═════════════════════════════════════════════════════
    _updateTextEditingOverlay() {
        if (!this._textEditing) return;
        const el = this._textEditing;
        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;

        const scaleX = (el._baseWidth && el._baseWidth > 0) ? el.width / el._baseWidth : 1;
        const scaleY = (el._baseHeight && el._baseHeight > 0) ? el.height / el._baseHeight : 1;
        const screenTL = this.camera.worldToScreen(el.x, el.y);
        const canvasRect = this.canvas.getBoundingClientRect();
        const zoom = this.camera.zoom;
        const rawLeft = canvasRect.left + screenTL.x;
        const rawTop = canvasRect.top + screenTL.y;
        const baseWidth = el._baseWidth || el.width;
        const baseHeight = el._baseHeight || el.height;
        const sx = scaleX * zoom, sy = scaleY * zoom;
        const cos = Math.cos(el.rotation || 0), sin = Math.sin(el.rotation || 0);
        const a = cos * sx, b = sin * sx, c = -sin * sy, d = cos * sy;
        const cx = el.width * zoom / 2, cy = el.height * zoom / 2;
        const originX = rawLeft + cx - cos * cx + sin * cy;
        const originY = rawTop + cy - sin * cx - cos * cy;
        // Find the visible text coordinates even when the first line is offscreen
        // and the element is rotated. Moving and scrolling by the same local
        // offset keeps native glyphs aligned with the canvas.
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const x of [16, Math.max(16, window.innerWidth - 24)]) {
            for (const y of [16, Math.max(16, window.innerHeight - 24)]) {
                const dx = x - originX, dy = y - originY;
                const localX = (cos * dx + sin * dy) / sx;
                const localY = (-sin * dx + cos * dy) / sy;
                minX = Math.min(minX, localX); maxX = Math.max(maxX, localX);
                minY = Math.min(minY, localY); maxY = Math.max(maxY, localY);
            }
        }
        // Keep native text metrics in the element's unscaled coordinate system.
        // The same transform as the canvas also preserves nonuniform resizing.
        const editorHeight = Math.min(baseHeight + 2, Math.max(el.fontSize * 1.3,
            maxY - Math.max(0, minY)));
        const editorWidth = Math.min(baseWidth + 2, Math.max(el.fontSize * 2,
            maxX - Math.max(0, minX)));
        const cropX = Math.min(Math.max(0, minX), Math.max(0, baseWidth - editorWidth));
        const cropY = Math.min(Math.max(0, minY), Math.max(0, baseHeight - editorHeight));

        overlay.style.left = (originX + a * cropX + c * cropY) + 'px';
        overlay.style.top = (originY + b * cropX + d * cropY) + 'px';
        overlay.style.width = editorWidth + 'px';
        overlay.style.height = editorHeight + 'px';
        overlay.style.fontSize = el.fontSize + 'px';
        overlay.style.lineHeight = '1.3';
        overlay.style.transformOrigin = '0 0';
        overlay.style.transform = `matrix(${a}, ${b}, ${c}, ${d}, 0, 0)`;
        const nextCrop = { x: cropX, y: cropY };
        const previousCrop = this._textEditorViewportOffset || { x: 0, y: 0 };
        overlay.scrollLeft += nextCrop.x - previousCrop.x;
        overlay.scrollTop += nextCrop.y - previousCrop.y;
        this._textEditorViewportOffset = nextCrop;
    }

    _styleTextEditor(overlay, el) {
        overlay.style.fontFamily = el.fontFamily;
        overlay.style.color = el.getEffectiveColor(el.color);
        overlay.style.opacity = el.opacity;
        overlay.style.caretColor = el.color || 'var(--text-primary)';
        overlay.style.fontWeight = el.isBold ? 'bold' : 'normal';
        overlay.style.fontStyle = el.isItalic ? 'italic' : 'normal';
        overlay.style.textDecoration = el.isUnderline ? 'underline' : 'none';
    }

    _startTextEditing(el) {
        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;

        this._textEditing = el;
        this._textEditorViewportOffset = null;
        el.isEditing = true;

        overlay.style.cssText = '';
        overlay.className = 'text-element-editor';
        overlay.style.display = 'block';

        overlay.style.textAlign = 'left';
        overlay.style.whiteSpace = 'pre';
        overlay.style.overflow = 'auto';
        overlay.style.overflowWrap = 'normal';
        overlay.style.wordBreak = 'normal';
        overlay.style.letterSpacing = '0px';
        overlay.style.fontKerning = 'auto';
        this._styleTextEditor(overlay, el);

        overlay.value = el.text;
        overlay.maxLength = MAX_DATA_STRUCTURE_INPUT_LENGTH;
        this._updateTextEditingOverlay();
        overlay.setAttribute('aria-label', '編輯文字');
        const isNew = !el.text;
        overlay.title = isNew ? 'Enter 換行 · Ctrl / ⌘ + Enter 或 Esc 完成' : 'Enter 換行 · Ctrl / ⌘ + Enter 完成 · Esc 取消';
        overlay.focus({ preventScroll: true });
        overlay.select();
        overlay.scrollLeft = this._textEditorViewportOffset.x;
        overlay.scrollTop = this._textEditorViewportOffset.y;
        this.renderer.markDirty();

        // Save old text for undo
        this._textEditOld = el.text;

        this._textInputHandler = () => {
            if (this._textEditing) {
                if (overlay.value.length > MAX_DATA_STRUCTURE_INPUT_LENGTH) {
                    overlay.value = overlay.value.slice(0, MAX_DATA_STRUCTURE_INPUT_LENGTH);
                }
                this._textEditing.text = overlay.value;
                this._textEditing.autoSize(this.ctx);
                this._updateConnectedLines([this._textEditing.id]);

                this._updateTextEditingOverlay();

                this.renderer.markDirty();
            }
        };
        overlay.addEventListener('input', this._textInputHandler);

        overlay.onblur = () => this._finishTextEditing();
        overlay.onkeydown = event => {
            if (isImeKey(event)) return;
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                this._finishTextEditing();
                this.canvas.focus({ preventScroll: true });
                return;
            }
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            this._finishTextEditing(!isNew);                  // a new text has nothing to go back to: keep it
            overlay.blur();
        };
    }

    _finishTextEditing(cancel = false, preserveEmptyElement = false) {
        if (!this._textEditing) return;
        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) {
            this._textEditing.isEditing = false;
            delete this._textEditing._live;
            this._textEditing = null;
            this._textInputHandler = null;
            return;
        }

        overlay.removeEventListener('input', this._textInputHandler);

        const el = this._textEditing;
        const newText = overlay.value.slice(0, MAX_DATA_STRUCTURE_INPUT_LENGTH);
        const oldText = this._textEditOld;
        const discardingNewBlankText = el.type === 'text' && !oldText.trim() && !newText.trim();
        const deletesExistingText = el.type === 'text' && !newText.trim() && oldText !== newText;

        if (!cancel && el.text !== newText) {
            el.text = newText;
            el.autoSize(this.ctx);
        }

        if (cancel) {
            el.text = oldText;
            el.autoSize(this.ctx);
        } else if (el.type === 'text' && !oldText) {
            this._updateConnectedLines([el.id]);             // new: its text is part of the creation step
        } else if (oldText !== newText && !discardingNewBlankText) {
            const applyText = value => {
                el.text = value;
                el.autoSize(this.ctx);
                this._updateConnectedLines([el.id]);
            };
            if (deletesExistingText) {
                const oldIndex = this.elements.indexOf(el);
                this.history.push({
                    description: 'Delete text',
                    undo: () => {
                        if (!this._putBack(el, oldIndex)) return;
                        applyText(oldText);
                        this.selectionManager.select(el);
                    },
                    redo: () => {
                        applyText('');
                        this._deleteElement(el);
                    }
                });
            } else {
                this.history.push({
                    description: 'Edit text',
                    undo: () => applyText(oldText),
                    redo: () => applyText(newText)
                });
            }
        }

        overlay.style.display = 'none';
        overlay.onblur = null;
        overlay.onkeydown = null;
        if (document.activeElement === overlay) overlay.blur();
        el.isEditing = false;
        delete el._live;
        this._textEditing = null;
        this._textInputHandler = null;

        if (!preserveEmptyElement && !el.text.trim() && el.type === 'text') {
            this._deleteElement(el);
            if (!oldText.trim()) this.history.discardAdd?.(el);
        }

        this._updateConnectedLines([el.id]);

        this.propertyPanel?.update();
        this.renderer.markDirty();
        this._autosave();
    }

    /** A collaborator moved or restyled the text object being written in. Returns false when they changed its text. */
    _mergeIntoTextEditor(incoming) {
        if (incoming.text !== this._textEditOld) return false;
        const el = this._textEditing, typed = el.text;
        el.deserialize(incoming.serialize());
        if (typed !== el.text) {
            el.text = typed;
            el.autoSize(this.ctx);
        }
        this._styleTextEditor(document.getElementById('text-edit-overlay'), el);
        this._updateTextEditingOverlay();
        return true;
    }

    /** A collaborator deleted the text object being written in, or changed its text too. */
    _closeTextEditorForRemote() {
        const el = this._textEditing;
        const draft = el.text.trim() && el.text !== this._textEditOld ? el.serialize() : null;
        this._finishTextEditing(true, true);
        if (draft) this._keepDraftCopy(draft);
    }

    /** A collaborator changed the object one cell or node of which is being written: go on writing in the new version. */
    _mergeIntoInlineEditor(incoming) {
        const { element, overlay, value, cancel, reopen } = this._inlineEdit;
        const { value: typed, selectionStart, selectionEnd } = overlay;
        cancel();
        element.deserialize(incoming.serialize());
        reopen();
        if (this._inlineEdit && typed !== value) {
            overlay.value = typed;
            overlay.setSelectionRange(selectionStart, selectionEnd);
            overlay.oninput?.();
        }
        return true;
    }

    // ═════════════════════════════════════════════════════
    // Matrix Cell Inline Edit
    // ═════════════════════════════════════════════════════
    _fitCellEditor(overlay, element, width, height, baseFontSize) {
        overlay.setAttribute('aria-label', '編輯儲存格內容');
        overlay.title = 'Enter 完成 · Shift + Enter 換行 · Esc 取消';
        const fit = () => {
            this.ctx.save();
            this.ctx.font = `${baseFontSize}px Consolas, monospace`;
            const layout = layoutCanvasCellText(this.ctx, overlay.value, baseFontSize,
                typeof width === 'function' ? width() : width, typeof height === 'function' ? height() : height);
            this.ctx.restore();
            const zoom = this.camera.zoom;
            overlay.style.fontSize = `${layout.fontSize * zoom}px`;
            overlay.style.lineHeight = `${layout.lineHeight * zoom}px`;
            const editorHeight = Number.parseFloat(overlay.style.height);
            const borders = (Number.parseFloat(overlay.style.borderTopWidth) || 0) +
                (Number.parseFloat(overlay.style.borderBottomWidth) || 0);
            overlay.style.paddingTop = `${Math.max(0, (editorHeight - borders - layout.height * zoom) / 2)}px`;
            overlay.style.paddingBottom = '0';
            overlay.scrollLeft = overlay.scrollTop = 0;
        };
        overlay.style.whiteSpace = 'pre';
        overlay.style.overflowWrap = 'normal';
        overlay.style.color = element.getEffectiveColor(element.color);
        overlay.style.opacity = element.opacity;
        overlay.oninput = fit;
        fit();
        return fit;
    }

    _editMatrixCell(matrixEl, row, col) {
        if (!matrixEl || matrixEl.locked || this.cloudBoards?.isReadOnly ||
            !Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= matrixEl.rows || col >= matrixEl.cols) return;
        if (this._inlineEdit) this._inlineEdit.finish();
        matrixEl.selectedCells = new Set([`${row},${col}`]);
        matrixEl._lastCellKey = matrixEl._activeCellKey = `${row},${col}`;
        if (this._revealMatrixCell(matrixEl, row, col)) this._autosave();
        this.propertyPanel.update({ selectionOnly: true });
        this.renderer.markDirty();
        const pad = 10;
        const cellCenter = matrixEl.toWorldPoint(
            matrixEl.x + pad + (col + 0.5) * matrixEl.cellSize,
            matrixEl.y + pad + (row + 0.5) * matrixEl.cellSize
        );
        const cellScreen = this.camera.worldToScreen(cellCenter.x, cellCenter.y);
        const cellSizeScreen = matrixEl.cellSize * this.camera.zoom;

        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;

        overlay.style.cssText = '';
        overlay.className = '';

        // Style to match the matrix cell exactly (no visible "floating" box)
        const cellColor = matrixEl.color || '#e0e0e0';
        overlay.style.display = 'block';
        const canvasRect = this.canvas.getBoundingClientRect();
        overlay.style.left = `${canvasRect.left + cellScreen.x - cellSizeScreen / 2}px`;
        overlay.style.top = `${canvasRect.top + cellScreen.y - cellSizeScreen / 2}px`;
        overlay.style.width = cellSizeScreen + 'px';
        overlay.style.height = cellSizeScreen + 'px';
        overlay.style.fontSize = (matrixEl.fontSize * this.camera.zoom) + 'px';
        overlay.style.textAlign = 'center';
        overlay.style.lineHeight = cellSizeScreen + 'px';
        overlay.style.padding = '0';
        overlay.style.background = 'rgba(50,50,50,0.98)';
        overlay.style.color = cellColor;
        overlay.style.fontFamily = 'Consolas, monospace';
        overlay.style.border = `1.5px solid ${cellColor}`;
        overlay.style.boxSizing = 'border-box';
        overlay.style.transformOrigin = 'center center';
        const textAngle = Math.abs(Math.sin(matrixEl.rotation)) > Math.abs(Math.cos(matrixEl.rotation))
            ? Math.PI / 2 : 0;
        overlay.style.transform = `rotate(${textAngle}rad)`;
        overlay.maxLength = MAX_DATA_STRUCTURE_INPUT_LENGTH;
        // Strip full-width space sentinel when entering edit mode
        const rawVal = String(matrixEl.data[row]?.[col] ?? '');
        overlay.value = (rawVal === '' || rawVal === '\u3000') ? '' : rawVal;
        this._fitCellEditor(overlay, matrixEl, matrixEl.cellSize - 8, matrixEl.cellSize - 8, matrixEl.fontSize);
        overlay.focus();
        overlay.select();

        const oldValue = matrixEl.data[row]?.[col];

        const resetOverlayStyle = () => {
            overlay.style.lineHeight = '';
            overlay.style.padding = '';
            overlay.style.background = '';
            overlay.style.color = '';
            overlay.style.fontFamily = '';
            overlay.style.border = '';
            overlay.style.boxSizing = '';
            overlay.style.textAlign = '';
            overlay.style.transformOrigin = '';
            overlay.style.transform = '';
        };

        let finished = false;
        const finishEdit = (cancelled = false) => {
            if (finished) return;
            finished = true;
            if (this._inlineEdit?.overlay === overlay) this._inlineEdit = null;
            const editedValue = overlay.value;
            const originalValue = oldValue == null || oldValue === '\u3000'
                ? ''
                : String(oldValue);
            let newValue = cancelled || originalValue === editedValue ? oldValue : editedValue;
            if (newValue !== oldValue && inlineDataInputLength(
                matrixEl, { row, col }, newValue
            ) > MAX_DATA_STRUCTURE_INPUT_LENGTH) {
                this._toast('輸入資料不得超過 1 MB。已保留原值。', 4000);
                newValue = oldValue;
            }
            if (matrixEl.data[row]) {
                matrixEl.data[row][col] = newValue;
                if (matrixEl.updateTextFromData) matrixEl.updateTextFromData();
            }
            overlay.style.display = 'none';
            resetOverlayStyle();
            overlay.onblur = null;
            overlay.oninput = null;
            overlay.onkeydown = null;
            if (document.activeElement === overlay) overlay.blur();
            if (oldValue !== newValue) {
                const applyValue = value => {
                    if (!matrixEl.data[row]) return;
                    matrixEl.data[row][col] = value;
                    matrixEl.updateTextFromData();
                    matrixEl._updateSize();
                };
                this.history.push({
                    description: 'Edit Matrix Cell',
                    undo: () => { applyValue(oldValue); this.renderer.markDirty(); },
                    redo: () => { applyValue(newValue); this.renderer.markDirty(); }
                });
            }
            this.renderer.markDirty();
        };

        this._inlineEdit = {
            element: matrixEl,
            overlay,
            value: overlay.value,
            finish: finishEdit,
            cancel: () => finishEdit(true),
            reopen: () => this._editMatrixCell(matrixEl, row, col)
        };

        // The browser passes a FocusEvent to onblur; do not let it be treated
        // as the boolean cancellation flag accepted by finishEdit.
        overlay.onblur = () => finishEdit(false);
        overlay.onkeydown = (e) => {
            if (isImeKey(e)) return;
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); overlay.blur(); }
            if (e.key === 'Escape') { e.preventDefault(); finishEdit(true); }
            // Tab to next cell
            if (e.key === 'Tab') {
                e.preventDefault();
                finishEdit();
                let nextCol = col + (e.shiftKey ? -1 : 1);
                let nextRow = row;
                if (nextCol >= matrixEl.cols) { nextCol = 0; nextRow++; }
                if (nextCol < 0) { nextCol = matrixEl.cols - 1; nextRow--; }
                if (nextRow >= 0 && nextRow < matrixEl.rows) {
                    this._editMatrixCell(matrixEl, nextRow, nextCol);
                }
            }
        };
    }

    // ═════════════════════════════════════════════════════
    // Stack / Queue Item Inline Edit
    // ═════════════════════════════════════════════════════
    _editSequenceItem(element, index) {
        if (!element || !['stack', 'queue'].includes(element.type) ||
            !Number.isInteger(index) || index < 0 || index >= element.items.length) return;
        if (this._inlineEdit) this._inlineEdit.finish();

        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;

        let cell;
        if (element.type === 'stack') {
            const visibleCount = Math.min(element.items.length, element.maxDisplay);
            const firstVisibleIndex = element.items.length - visibleCount;
            const slot = index - firstVisibleIndex;
            if (slot < 0 || slot >= visibleCount) return;
            cell = {
                x: element.x + 8,
                y: element.y + element.height - 8 - (slot + 1) * element.cellHeight,
                width: element.width - 16,
                height: element.cellHeight
            };
        } else {
            if (index >= element.maxDisplay) return;
            cell = {
                x: element.x + 8 + index * element.cellWidth,
                y: element.y + 8,
                width: element.cellWidth,
                height: element.cellWidth
            };
        }

        const center = element.toWorldPoint(
            cell.x + cell.width / 2,
            cell.y + cell.height / 2
        );
        const screen = this.camera.worldToScreen(center.x, center.y);
        const canvasRect = this.canvas.getBoundingClientRect();
        const width = cell.width * this.camera.zoom;
        const height = cell.height * this.camera.zoom;
        const oldValue = element.items[index];
        const oldText = oldValue == null || oldValue === '\u3000' ? '' : String(oldValue);

        overlay.style.cssText = '';
        overlay.className = '';
        overlay.style.display = 'block';
        overlay.style.left = `${canvasRect.left + screen.x - width / 2}px`;
        overlay.style.top = `${canvasRect.top + screen.y - height / 2}px`;
        overlay.style.width = `${width}px`;
        overlay.style.height = `${height}px`;
        overlay.style.boxSizing = 'border-box';
        overlay.style.padding = '0 3px';
        overlay.style.textAlign = 'center';
        overlay.style.lineHeight = `${height}px`;
        overlay.style.fontFamily = 'Consolas, monospace';
        overlay.style.fontSize = `${Math.max(8, element.fontSize * this.camera.zoom)}px`;
        overlay.style.background = 'rgba(50,50,50,0.98)';
        overlay.style.color = element.color || '#e0e0e0';
        overlay.style.border = `1.5px solid ${element.color || '#e0e0e0'}`;
        overlay.style.outline = 'none';
        overlay.style.transformOrigin = 'center center';
        overlay.style.transform = element.rotation ? `rotate(${element.rotation}rad)` : 'none';
        overlay.maxLength = MAX_DATA_STRUCTURE_INPUT_LENGTH;
        overlay.value = oldText;
        const innerWidth = cell.width - (element.type === 'queue' ? 6 : 0);
        const innerHeight = cell.height - (element.type === 'stack' ? 6 : 0);
        const baseSize = Math.max(8, Math.min(element.fontSize, innerWidth * 0.6, innerHeight * 0.5, 36));
        this._fitCellEditor(overlay, element, innerWidth, innerHeight, baseSize);
        overlay.focus();
        overlay.select();

        const applyValue = value => {
            if (index >= element.items.length) return;
            element.items[index] = value;
            element.updateTextFromData();
            element._updateSize();
        };
        let cancelled = false;
        let finished = false;
        const finishEdit = () => {
            if (finished) return;
            finished = true;
            if (this._inlineEdit?.overlay === overlay) this._inlineEdit = null;
            const enteredValue = overlay.value;
            let newValue = cancelled || enteredValue === oldText ? oldValue : enteredValue;
            if (newValue !== oldValue && inlineDataInputLength(element, index, newValue) >
                MAX_DATA_STRUCTURE_INPUT_LENGTH) {
                this._toast('輸入資料不得超過 1 MB。已保留原值。', 4000);
                newValue = oldValue;
            }
            applyValue(newValue);
            overlay.style.display = 'none';
            overlay.style.transform = '';
            overlay.onblur = null;
            overlay.oninput = null;
            overlay.onkeydown = null;
            if (document.activeElement === overlay) overlay.blur();
            if (oldValue !== newValue) {
                this.history.push({
                    description: `Edit ${element.type} Item`,
                    undo: () => { applyValue(oldValue); this.renderer.markDirty(); },
                    redo: () => { applyValue(newValue); this.renderer.markDirty(); }
                });
                this._autosave();
            }
            this.renderer.markDirty();
        };

        this._inlineEdit = {
            element,
            overlay,
            value: overlay.value,
            finish: finishEdit,
            cancel: () => {
                cancelled = true;
                overlay.value = oldText;
                finishEdit();
            },
            reopen: () => this._editSequenceItem(element, index)
        };
        overlay.onblur = finishEdit;
        overlay.onkeydown = event => {
            if (isImeKey(event)) return;
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                overlay.blur();
            } else if (event.key === 'Escape') {
                event.preventDefault();
                cancelled = true;
                overlay.value = oldText;
                overlay.blur();
            } else if (event.key === 'Tab') {
                event.preventDefault();
                const nextIndex = index + (event.shiftKey ? -1 : 1);
                finishEdit();
                if (nextIndex >= 0 && nextIndex < element.items.length) {
                    this._editSequenceItem(element, nextIndex);
                }
            }
        };
    }

    // ═════════════════════════════════════════════════════
    // Tree Node Inline Value Edit
    // ═════════════════════════════════════════════════════
    _editTreeNodeValue(treeEl, treeNode, wx, wy) {
        if (this._inlineEdit) this._inlineEdit.finish();
        const nodePath = treeEl.getNodePath(treeNode);
        if (!nodePath) return;
        const { offsetX, offsetY } = treeEl._getCurrentOffsets();
        const nodeWorldPos = treeEl.toWorldPoint(
            treeNode.x + offsetX,
            treeNode.y + offsetY
        );
        const nodeScreenPos = this.camera.worldToScreen(nodeWorldPos.x, nodeWorldPos.y);
        const canvasRect = this.canvas.getBoundingClientRect();
        const r = treeEl.nodeRadius * this.camera.zoom;
        const fontSize = 13 * this.camera.zoom;

        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;

        treeEl.isEditingNode = true;
        treeEl._editingNodeReference = treeNode;
        overlay.style.cssText = '';
        overlay.className = '';

        overlay.style.display = 'block';
        overlay.style.left = (canvasRect.left + nodeScreenPos.x - r) + 'px';
        overlay.style.top = (canvasRect.top + nodeScreenPos.y - r) + 'px';
        overlay.style.width = (r * 2) + 'px';
        overlay.style.height = (r * 2) + 'px';
        overlay.style.boxSizing = 'border-box';
        overlay.style.padding = '0';
        overlay.style.fontFamily = 'Consolas, monospace';
        overlay.style.fontSize = fontSize + 'px';
        overlay.style.lineHeight = '1.3';
        overlay.style.textAlign = 'center';
        overlay.style.background = 'transparent';
        overlay.style.color = 'transparent';
        overlay.style.caretColor = 'var(--text-primary, #fff)';
        overlay.style.border = 'none';
        overlay.style.outline = 'none';
        overlay.style.transformOrigin = 'center center';
        overlay.style.transform = treeEl.rotation ? `rotate(${treeEl.rotation}rad)` : 'none';
        overlay.maxLength = MAX_DATA_STRUCTURE_INPUT_LENGTH;
        overlay.value = String(treeNode.value);
        const fitEditor = this._fitCellEditor(overlay, treeEl,
            () => getNodeTextBounds(overlay.value, treeEl.nodeRadius).width,
            () => getNodeTextBounds(overlay.value, treeEl.nodeRadius).height, 13);
        overlay.focus({ preventScroll: true });
        overlay.select();
        this.renderer.markDirty();

        const oldValue = treeNode.value;
        const oldOverrides = { ...treeEl._nodeValueOverrides };
        let cancelled = false;
        let finished = false;
        const applyNodeValue = value => {
            const currentNode = treeEl.getNodeAtPath(nodePath);
            if (currentNode) treeEl.setNodeValue(currentNode, value);
        };
        const updatePreview = () => {
            if (overlay.value.length > MAX_DATA_STRUCTURE_INPUT_LENGTH) {
                overlay.value = overlay.value.slice(0, MAX_DATA_STRUCTURE_INPUT_LENGTH);
            }
            applyNodeValue(overlay.value);
            fitEditor();
            this.renderer.markDirty();
        };

        const finishEdit = () => {
            if (finished) return;
            finished = true;
            if (this._inlineEdit?.overlay === overlay) this._inlineEdit = null;
            const newValue = cancelled || !overlay.value.trim() || overlay.value === String(oldValue) ? oldValue : overlay.value;
            applyNodeValue(newValue);
            if (oldValue === newValue) treeEl._nodeValueOverrides = { ...oldOverrides };
            const newOverrides = { ...treeEl._nodeValueOverrides };
            treeEl.isEditingNode = false;
            treeEl._editingNodeReference = null;
            overlay.style.display = 'none';
            overlay.onblur = null;
            overlay.oninput = null;
            overlay.onkeydown = null;
            if (document.activeElement === overlay) overlay.blur();
            if (oldValue !== newValue) {
                this.history.push({
                    description: 'Edit Tree Node',
                    undo: () => {
                        applyNodeValue(oldValue); treeEl._nodeValueOverrides = { ...oldOverrides }; this.renderer.markDirty();
                    },
                    redo: () => {
                        applyNodeValue(newValue); treeEl._nodeValueOverrides = { ...newOverrides }; this.renderer.markDirty();
                    }
                });
                this._autosave();
            }
            this.renderer.markDirty();
        };

        this._inlineEdit = {
            element: treeEl,
            overlay,
            value: overlay.value,
            finish: finishEdit,
            cancel: () => {
                cancelled = true;
                overlay.value = String(oldValue);
                finishEdit();
            },
            reopen: () => {
                const node = treeEl.getNodeAtPath(nodePath);
                if (node) this._editTreeNodeValue(treeEl, node);
            }
        };

        overlay.oninput = updatePreview;
        overlay.onblur = finishEdit;
        overlay.onkeydown = (e) => {
            if (isImeKey(e)) return;
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); overlay.blur(); }
            if (e.key === 'Escape') {
                e.preventDefault();
                cancelled = true;
                overlay.value = String(oldValue);
                overlay.blur();
            }
        };
    }

    _editTreeEdgeWeight(treeEl, edgeNode) {
        if (this._inlineEdit) this._inlineEdit.finish();
        const parentNode = edgeNode?.parent;
        if (!parentNode) return;
        const nodePath = treeEl.getNodePath(edgeNode);
        if (!nodePath || nodePath === 'r') return;

        const { offsetX, offsetY } = treeEl._getCurrentOffsets();
        const edgeMidpoint = treeEl.toWorldPoint(
            (parentNode.x + edgeNode.x) / 2 + offsetX,
            (parentNode.y + edgeNode.y) / 2 + offsetY
        );
        const screenPos = this.camera.worldToScreen(edgeMidpoint.x, edgeMidpoint.y);
        const canvasRect = this.canvas.getBoundingClientRect();
        const zoom = this.camera.zoom;
        const fontSize = 11 * zoom;
        const oldWeight = edgeNode.meta?.edgeWeight == null
            ? null
            : String(edgeNode.meta.edgeWeight);
        const oldHasWeights = treeEl.hasWeights;
        const oldWeightOverrides = { ...treeEl._edgeWeightOverrides };
        const applyEdgeWeight = value => {
            const currentNode = treeEl.getNodeAtPath(nodePath);
            if (currentNode) treeEl.setEdgeWeight(currentNode, value ?? '');
            this._updateConnectedLines([treeEl.id]);
        };
        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;

        treeEl.isEditingEdge = true;
        treeEl.hasWeights = true;
        const getEditorWidth = value => Math.max(fontSize * 0.7, (value.length || 1) * fontSize * 0.7);
        const sizeEditor = value => {
            const width = getEditorWidth(value);
            overlay.style.left = `${canvasRect.left + screenPos.x - width / 2}px`;
            overlay.style.width = `${width}px`;
        };
        overlay.style.cssText = '';
        overlay.className = 'transparent-selection';
        overlay.style.display = 'block';
        overlay.style.top = `${canvasRect.top + screenPos.y - fontSize * 0.68}px`;
        overlay.style.height = `${fontSize * 1.36}px`;
        overlay.style.boxSizing = 'border-box';
        overlay.style.padding = '0';
        overlay.style.fontFamily = 'Consolas, monospace';
        overlay.style.fontSize = `${fontSize}px`;
        overlay.style.lineHeight = '1.3';
        overlay.style.textAlign = 'center';
        overlay.style.background = 'transparent';
        overlay.style.color = 'transparent';
        overlay.style.caretColor = 'var(--text-primary, #fff)';
        overlay.style.border = 'none';
        overlay.style.outline = 'none';
        overlay.style.transformOrigin = 'center center';
        overlay.style.transform = treeEl.rotation ? `rotate(${treeEl.rotation}rad)` : 'none';
        overlay.maxLength = 64;
        overlay.value = oldWeight ?? '';
        sizeEditor(overlay.value);

        let cancelled = false;
        let finished = false;
        const updatePreview = () => {
            const value = overlay.value.trim();
            const valid = value === '' || Number.isFinite(Number(value));
            sizeEditor(overlay.value);
            overlay.style.color = valid ? 'transparent' : 'var(--text-primary, #fff)';
            if (valid) applyEdgeWeight(value);
            this.renderer.markDirty();
        };

        const finishEdit = () => {
            if (finished) return;
            finished = true;
            if (this._inlineEdit?.overlay === overlay) this._inlineEdit = null;
            const value = overlay.value.trim();
            const valid = cancelled || value === '' || Number.isFinite(Number(value));
            const newWeight = cancelled ? oldWeight : (value === '' ? null : value);
            if (cancelled || !valid || oldWeight === newWeight) {
                edgeNode.meta ||= {};
                if (oldWeight === null) delete edgeNode.meta.edgeWeight;
                else edgeNode.meta.edgeWeight = oldWeight;
                treeEl._edgeWeightOverrides = { ...oldWeightOverrides };
                treeEl.hasWeights = oldHasWeights;
            } else {
                applyEdgeWeight(newWeight);
                treeEl.hasWeights = true;
            }
            const newWeightOverrides = { ...treeEl._edgeWeightOverrides };
            treeEl.isEditingEdge = false;
            treeEl._layoutTree();
            this._updateConnectedLines([treeEl.id]);
            overlay.style.display = 'none';
            overlay.onblur = null;
            overlay.oninput = null;
            overlay.onkeydown = null;
            if (document.activeElement === overlay) overlay.blur();

            if (!cancelled && !valid) this._toast('邊權重必須是有限數值。');
            if (oldWeight !== newWeight && valid) {
                this.history.push({
                    description: 'Edit Tree Edge Weight',
                    undo: () => {
                        applyEdgeWeight(oldWeight);
                        treeEl._edgeWeightOverrides = { ...oldWeightOverrides };
                        treeEl.hasWeights = oldHasWeights;
                        this.renderer.markDirty();
                    },
                    redo: () => {
                        applyEdgeWeight(newWeight);
                        treeEl._edgeWeightOverrides = { ...newWeightOverrides };
                        treeEl.hasWeights = true;
                        this.renderer.markDirty();
                    }
                });
                this._autosave();
            }
            this.renderer.markDirty();
        };

        this._inlineEdit = {
            element: treeEl,
            overlay,
            value: overlay.value,
            finish: finishEdit,
            cancel: () => {
                cancelled = true;
                overlay.value = oldWeight ?? '';
                finishEdit();
            },
            reopen: () => {
                const node = treeEl.getNodeAtPath(nodePath);
                if (node) this._editTreeEdgeWeight(treeEl, node);
            }
        };

        overlay.oninput = updatePreview;
        overlay.onblur = finishEdit;
        overlay.onkeydown = event => {
            if (isImeKey(event)) return;
            if (event.key === 'Enter') {
                event.preventDefault();
                overlay.blur();
            } else if (event.key === 'Escape') {
                event.preventDefault();
                cancelled = true;
                overlay.value = oldWeight ?? '';
                overlay.blur();
            }
        };

        this.renderer.markDirty();
        overlay.focus();
        if (oldWeight !== null) overlay.select();
    }
}
