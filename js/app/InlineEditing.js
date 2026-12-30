/**
 * In-place editors drawn over the canvas: text, matrix cells, stack/queue items, tree values and weights.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { layoutCanvasCellText, getNodeTextBounds } from '../core/CanvasTextFit.js';
import { isImeKey } from '../core/InputMethod.js';
import { TextElement } from '../elements/TextElement.js';
import { MAX_DATA_STRUCTURE_INPUT_LENGTH, TYPING_PAUSE_MS, inlineDataInputLength } from './constants.js';

const MIN_EDITOR_FONT_PX = 9;
const isPlainArrow = event => event.key.startsWith('Arrow') && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;

/** Where item `index` of a list is after somebody else changed the list, or -1 when that cannot be told. */
export function movedIndex(before, after, index) {
    const most = Math.min(before.length, after.length);
    let start = 0, end = 0;                 // equal items at both ends
    while (start < most && before[start] === after[start]) start++;
    while (end < most - start && before.at(-1 - end) === after.at(-1 - end)) end++;
    if (index < start) return index;
    if (index >= before.length - end) return index + after.length - before.length;
    return before.length === after.length && start + end === before.length - 1 ? index : -1;
}

/** The next node (or with step -1 the one before), row by row from the root. */
function treeNodeBeside(tree, path, step) {
    const nodes = [tree.root];
    for (let i = 0; i < nodes.length; i++) nodes.push(...(nodes[i].children || []).filter(node => node && node.value !== null));
    return nodes[nodes.indexOf(tree.getNodeAtPath(path)) + step];
}

/** The node at `path` if it has this value, else the only one that has it: a balanced tree turns when it grows. */
function treeNodeWithValue(tree, path, value) {
    const same = node => String(node?.value) === String(value), there = tree.getNodeAtPath(path);
    if (there && same(there)) return there;
    const found = [], open = [tree.root];
    while (open.length) {
        const node = open.pop();
        if (!node) continue;
        if (same(node)) found.push(node);
        open.push(...(node.children || []));
    }
    return found.length === 1 ? found[0] : null;
}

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
        const { value: typed, selectionStart, selectionEnd } = overlay, fillsCells = Boolean(element._editedFill);
        cancel();
        const before = element.serialize();
        element.deserialize(incoming.serialize());
        if (!element.locked) reopen(before);        // where that value is now, if it still exists
        if (!this._inlineEdit) {
            this._onEditTakenAway(typed, value);
        } else if (typed !== value || fillsCells) {
            overlay.value = typed;
            overlay.setSelectionRange(selectionStart, selectionEnd);
            overlay.oninput?.();
        }
        return true;
    }

    /** Someone else has closed the box. The keys that follow are still meant for the text: they must not delete or draw anything. */
    _onEditTakenAway(typed, value) {
        this.selectionManager.clear();
        let endsAt = performance.now() + TYPING_PAUSE_MS;
        const ignore = event => {
            if (performance.now() > endsAt || event.key === 'Escape' || event.target.closest?.('input, textarea, select, [contenteditable]')) {
                document.removeEventListener('keydown', ignore, true);
            } else if (!event.ctrlKey && !event.metaKey) {
                endsAt = performance.now() + TYPING_PAUSE_MS;
                event.preventDefault();
                event.stopPropagation();
            }
        };
        document.addEventListener('keydown', ignore, true);
        if (typed === value) return;
        const text = typed.length > 60 ? `${typed.slice(0, 60)}…` : typed;
        this._toast(`協作者改掉、鎖定或刪除了這個物件，剛輸入的「${text}」沒有存下來。`, 6000);
    }

    // ═════════════════════════════════════════════════════
    // Values edited where they stand (cells, items, nodes, weights)
    // ═════════════════════════════════════════════════════
    /**
     * Let the text box stand in for a value on the board: same place, font, size and colour, so that the value
     * itself seems to be edited. The drawing leaves that value out meanwhile (`_editedValue`). The renderer calls
     * the returned function after every frame, so the box goes along when the board is panned or zoomed.
     * `look(text)` → { x, y, width, height, angle, fontSize, lineHeight, textHeight, color } in world units.
     */
    _standInForValue(overlay, element, look) {
        overlay.style.cssText = '';
        overlay.style.display = 'block';
        overlay.title = 'Enter 完成 · Shift + Enter 換行 · Esc 取消';
        const place = () => {
            const at = look(overlay.value), { zoom } = this.camera;
            const { x, y } = this.camera.worldToScreen(at.x, at.y), canvas = this.canvas.getBoundingClientRect();
            const width = at.width * zoom, height = Math.max(at.height, at.textHeight) * zoom;
            // Too small to read, on a board zoomed far out or with a long text in a small cell: show it enlarged.
            const enlarge = Math.max(1, MIN_EDITOR_FONT_PX / (at.fontSize * zoom));
            overlay.className = enlarge > 1 ? 'value-editor is-enlarged' : 'value-editor';
            Object.assign(overlay.style, {
                left: `${canvas.left + x - width / 2}px`, top: `${canvas.top + y - height / 2}px`,
                width: `${width}px`, height: `${height}px`,
                paddingTop: `${(height - at.textHeight * zoom) / 2}px`,
                fontSize: `${at.fontSize * zoom}px`, lineHeight: `${at.lineHeight * zoom}px`,
                color: at.color, caretColor: at.color, opacity: element.opacity,
                // The frame is enlarged as well. A shadow may be thinner than a pixel, an outline may not.
                boxShadow: enlarge > 1 ? `0 0 0 ${1 / enlarge}px var(--focus-ring)` : 'none', borderRadius: `${4 / enlarge}px`,
                transform: `rotate(${at.angle || 0}rad) scale(${enlarge})`
            });
            overlay.scrollLeft = overlay.scrollTop = 0;
        };
        return place;
    }

    /** The same for a value that is fitted into a cell: `cell()` → { x, y, width, height, angle }, `room(text)` → { width, height }. */
    _standInForCell(overlay, element, cell, room, baseFontSize, color = () => element.getEffectiveColor(element.color)) {
        overlay.setAttribute('aria-label', '編輯儲存格內容');
        return this._standInForValue(overlay, element, text => {
            const { width, height } = room(text);
            this.ctx.save();
            this.ctx.font = `${baseFontSize}px Consolas, monospace`;
            const layout = layoutCanvasCellText(this.ctx, text, baseFontSize, width, height);
            this.ctx.restore();
            return { ...cell(), fontSize: layout.fontSize, lineHeight: layout.lineHeight, textHeight: layout.height, color: color() };
        });
    }

    /** Put the text box away after such an edit. */
    _closeValueEditor(overlay) {
        overlay.onblur = overlay.oninput = overlay.onkeydown = overlay.onpointerdown = null;
        if (document.activeElement === overlay) overlay.blur();
        overlay.className = overlay.title = '';
        overlay.style.cssText = '';
        overlay.style.display = 'none';
    }

    // ═════════════════════════════════════════════════════
    // Matrix Cell Inline Edit
    // ═════════════════════════════════════════════════════
    /** The value about to be typed goes into every selected cell. */
    _typeIntoCells(matrix) {
        // Somebody else may have made the matrix smaller meanwhile.
        const cells = [...matrix.selectedCells].filter(key => matrix.data[key.split(',')[0]]?.[key.split(',')[1]] !== undefined);
        if (!cells.length) return;
        const at = cells.includes(matrix._activeCellKey) ? matrix._activeCellKey : cells[0];
        const [row, col] = at.split(',').map(Number);
        this._editMatrixCell(matrix, row, col, { typed: true, fill: cells.length > 1 ? cells : null });
    }

    /**
     * `typed`: begun by typing a value, not by a double-click: the arrow keys then go on to the next cell instead of
     * moving in the text. `fill`: keys of the cells that all get the value.
     */
    _editMatrixCell(matrixEl, row, col, { typed = false, fill = null } = {}) {
        if (!matrixEl || matrixEl.locked || this.cloudBoards?.isReadOnly ||
            !Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= matrixEl.rows || col >= matrixEl.cols) return;
        if (this._inlineEdit) this._inlineEdit.finish();
        matrixEl.selectedCells = new Set(fill || [`${row},${col}`]);
        matrixEl._activeCellKey = `${row},${col}`;
        if (!fill) matrixEl._lastCellKey = matrixEl._activeCellKey;
        if (this._revealMatrixCell(matrixEl, row, col)) this._autosave();
        this.propertyPanel.update({ selectionOnly: true });
        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;

        // Strip full-width space sentinel when entering edit mode
        const rawVal = String(matrixEl.data[row]?.[col] ?? '');
        overlay.maxLength = MAX_DATA_STRUCTURE_INPUT_LENGTH;
        overlay.value = rawVal === '\u3000' ? '' : rawVal;
        const place = this._standInForCell(overlay, matrixEl, () => ({
            ...matrixEl.toWorldPoint(
                matrixEl.x + 10 + (col + 0.5) * matrixEl.cellSize,
                matrixEl.y + 10 + (row + 0.5) * matrixEl.cellSize
            ),
            width: matrixEl.cellSize, height: matrixEl.cellSize,
            angle: Math.abs(Math.sin(matrixEl.rotation)) > Math.abs(Math.cos(matrixEl.rotation)) ? Math.PI / 2 : 0
        }), () => ({ width: matrixEl.cellSize - 8, height: matrixEl.cellSize - 8 }), matrixEl.fontSize, () => matrixEl.inkAt(row, col));
        matrixEl._editedValue = `${row},${col}`;
        this.renderer.markDirty();
        place();
        overlay.focus({ preventScroll: true });
        overlay.select();

        const oldValue = matrixEl.data[row]?.[col];

        let finished = false;
        const finishEdit = (cancelled = false) => {
            if (finished) return;
            finished = true;
            if (this._inlineEdit?.overlay === overlay) this._inlineEdit = null;
            const editedValue = overlay.value;
            if (fill) {
                const typedValue = matrixEl._editedFill?.text;
                matrixEl._editedValue = matrixEl._editedFill = null;
                this._closeValueEditor(overlay);
                if (!cancelled && typedValue !== undefined) {
                    const error = this._applyMatrixCellValues(matrixEl, fill.map(key => key.split(',').map(Number)), [typedValue]);
                    if (error) this._toast(error, 4000);
                }
                this.renderer.markDirty();
                return;
            }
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
            matrixEl._editedValue = null;
            this._closeValueEditor(overlay);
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
            place,
            value: overlay.value,
            finish: finishEdit,
            cancel: () => finishEdit(true),
            reopen: ({ data }) => {
                const { rows, cols } = matrixEl, text = line => JSON.stringify(line), column = (grid, at) => text(grid.map(line => line[at]));
                const sameRows = data.length === rows, sameCols = (data[0]?.length ?? 0) === cols;
                if (!sameRows && !sameCols) return;
                if (fill) {                                  // which cells are meant is only certain in the same grid
                    if (sameRows && sameCols) this._editMatrixCell(matrixEl, row, col, { typed, fill });
                    return;
                }
                const to = sameRows ? row : movedIndex(data.map(text), matrixEl.data.map(text), row);
                const across = Array.from({ length: Math.max(cols, data[0]?.length ?? 0) }, (_, at) => at);
                const toCol = sameCols ? col : movedIndex(across.slice(0, data[0].length).map(at => column(data, at)),
                    across.slice(0, cols).map(at => column(matrixEl.data, at)), col);
                this._editMatrixCell(matrixEl, to, toCol, { typed });
            }
        };

        const untouched = overlay.value;
        overlay.oninput = event => {
            if (fill) {
                // Seen in the other cells too. Ctrl+Z back to the start is one cell's old value, not one for all of them.
                const isUndone = event?.inputType === 'historyUndo' && overlay.value === untouched;
                matrixEl._editedFill = isUndone ? null : { keys: new Set(fill), text: overlay.value };
                this.renderer.markDirty();
            }
            place();
        };
        overlay.onpointerdown = () => { typed = false; };       // a click into the text: the arrows move in it from now on
        // The browser passes a FocusEvent to onblur; do not let it be treated
        // as the boolean cancellation flag accepted by finishEdit.
        overlay.onblur = () => finishEdit(false);
        overlay.onkeydown = (e) => {
            if (isImeKey(e)) return;
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); overlay.blur(); }
            if (e.key === 'Escape') { e.preventDefault(); finishEdit(true); }
            if (typed && isPlainArrow(e) && !overlay.value.includes('\n')) {
                finishEdit();
                this._navigateMatrixCells(matrixEl, e);
                e.preventDefault();
            }
            // Tab to next cell
            if (e.key === 'Tab') {
                e.preventDefault();
                finishEdit();
                let nextCol = col + (e.shiftKey ? -1 : 1);
                let nextRow = row;
                if (nextCol >= matrixEl.cols) { nextCol = 0; nextRow++; }
                if (nextCol < 0) { nextCol = matrixEl.cols - 1; nextRow--; }
                if (nextRow >= 0 && nextRow < matrixEl.rows) {
                    this._editMatrixCell(matrixEl, nextRow, nextCol, { typed: true });
                }
            }
        };
    }

    // ═════════════════════════════════════════════════════
    // Stack / Queue Item Inline Edit
    // ═════════════════════════════════════════════════════
    _editSequenceItem(element, index, { typed = false } = {}) {
        if (!element || !['stack', 'queue'].includes(element.type) ||
            !Number.isInteger(index) || index < 0 || index >= element.items.length) return;
        if (this._inlineEdit) this._inlineEdit.finish();

        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;

        let cellAt;             // asked for in every frame: the object may be moved meanwhile
        if (element.type === 'stack') {
            const visibleCount = Math.min(element.items.length, element.maxDisplay);
            const firstVisibleIndex = element.items.length - visibleCount;
            const slot = index - firstVisibleIndex;
            if (slot < 0 || slot >= visibleCount) return;
            cellAt = () => ({
                x: element.x + 8,
                y: element.y + element.height - 8 - (slot + 1) * element.cellHeight,
                width: element.width - 16,
                height: element.cellHeight
            });
        } else {
            if (index >= element.maxDisplay) return;
            cellAt = () => ({
                x: element.x + 8 + index * element.cellWidth,
                y: element.y + 8,
                width: element.cellWidth,
                height: element.cellWidth
            });
        }

        const cell = cellAt(), oldValue = element.items[index];
        const oldText = oldValue == null || oldValue === '\u3000' ? '' : String(oldValue);
        overlay.maxLength = MAX_DATA_STRUCTURE_INPUT_LENGTH;
        overlay.value = oldText;
        const innerWidth = cell.width - (element.type === 'queue' ? 6 : 0);
        const innerHeight = cell.height - (element.type === 'stack' ? 6 : 0);
        const baseSize = Math.max(8, Math.min(element.fontSize, innerWidth * 0.6, innerHeight * 0.5, 36));
        const place = this._standInForCell(overlay, element, () => {
            const { x, y, width, height } = cellAt();
            return { ...element.toWorldPoint(x + width / 2, y + height / 2), width, height, angle: element.rotation };
        }, () => ({ width: innerWidth, height: innerHeight }), baseSize);
        element._editedValue = index;
        element.selectedIndices = new Set([index]);      // arrows, Delete and the next digit go on from here
        element._lastItemIdx = index;
        this.renderer.markDirty();
        place();
        overlay.focus({ preventScroll: true });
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
            element._editedValue = null;
            this._closeValueEditor(overlay);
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
            place,
            value: overlay.value,
            finish: finishEdit,
            cancel: () => {
                cancelled = true;
                overlay.value = oldText;
                finishEdit();
            },
            reopen: ({ items }) => this._editSequenceItem(element, items[index] === element.items[index] && items.length === element.items.length
                ? index : movedIndex(items, element.items, index), { typed })
        };
        overlay.oninput = place;
        overlay.onpointerdown = () => { typed = false; };
        overlay.onblur = finishEdit;
        overlay.onkeydown = event => {
            if (isImeKey(event)) return;
            if (typed && isPlainArrow(event) && !overlay.value.includes('\n')) {
                finishEdit();
                this._onSequenceKey(event);
                event.preventDefault();
            } else if (event.key === 'Enter' && !event.shiftKey) {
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
                    this._editSequenceItem(element, nextIndex, { typed: true });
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
        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;

        treeEl.isEditingNode = true;
        treeEl._editingNodeReference = treeNode;
        overlay.maxLength = MAX_DATA_STRUCTURE_INPUT_LENGTH;
        overlay.value = String(treeNode.value);
        const place = this._standInForCell(overlay, treeEl, () => {
            const { x, y } = treeEl.getNodeAtPath(nodePath) || treeNode, { offsetX, offsetY } = treeEl._getCurrentOffsets();
            const side = treeEl.nodeRadius * 2;
            return { ...treeEl.toWorldPoint(x + offsetX, y + offsetY), width: side, height: side, angle: treeEl.rotation };
        }, text => getNodeTextBounds(text, treeEl.nodeRadius), 13);
        place();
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
            place();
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
            this._closeValueEditor(overlay);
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
            }
            this._autosave();               // also after Esc: every key has changed the tree
            this.renderer.markDirty();
        };

        this._inlineEdit = {
            element: treeEl,
            overlay,
            value: overlay.value,
            finish: finishEdit,
            place,
            cancel: () => {
                cancelled = true;
                overlay.value = String(oldValue);
                finishEdit();
            },
            reopen: () => {
                const node = treeNodeWithValue(treeEl, nodePath, oldValue);
                if (node) this._editTreeNodeValue(treeEl, node);
            }
        };

        overlay.oninput = updatePreview;
        overlay.onblur = finishEdit;
        overlay.onkeydown = (e) => {
            if (isImeKey(e)) return;
            if (e.key === 'Tab') {
                e.preventDefault();
                finishEdit();
                const next = treeNodeBeside(treeEl, nodePath, e.shiftKey ? -1 : 1);
                if (next) this._editTreeNodeValue(treeEl, next);
                return;
            }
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

        const fontSize = 11;
        const oldWeight = edgeNode.meta?.edgeWeight == null
            ? null
            : String(edgeNode.meta.edgeWeight);
        const oldHasWeights = treeEl.hasWeights, childValue = edgeNode.value;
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
        overlay.maxLength = 64;
        overlay.value = oldWeight ?? '';
        const isValid = text => text.trim() === '' || Number.isFinite(Number(text));
        const place = this._standInForValue(overlay, treeEl, text => {
            const child = treeEl.getNodeAtPath(nodePath) || edgeNode, { offsetX, offsetY } = treeEl._getCurrentOffsets();
            const parent = child.parent || parentNode;
            return {
                ...treeEl.toWorldPoint((parent.x + child.x) / 2 + offsetX, (parent.y + child.y) / 2 + offsetY),
                width: Math.max(1, text.length) * fontSize * 0.7, height: fontSize * 1.36, angle: treeEl.rotation,
                fontSize, lineHeight: fontSize * 1.3, textHeight: fontSize * 1.3, color: isValid(text) ? 'transparent' : 'var(--text-primary, #fff)'
            };
        });
        const showCaret = () => { place(); overlay.style.caretColor = 'var(--text-primary, #fff)'; };
        showCaret();

        let cancelled = false;
        let finished = false;
        const updatePreview = () => {
            const value = overlay.value.trim();
            if (isValid(value)) applyEdgeWeight(value);
            showCaret();
            this.renderer.markDirty();
        };

        const finishEdit = () => {
            if (finished) return;
            finished = true;
            if (this._inlineEdit?.overlay === overlay) this._inlineEdit = null;
            const value = overlay.value.trim();
            const valid = cancelled || isValid(value);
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
            this._closeValueEditor(overlay);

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
            }
            this._autosave();
            this.renderer.markDirty();
        };

        this._inlineEdit = {
            element: treeEl,
            overlay,
            value: overlay.value,
            finish: finishEdit,
            place: showCaret,
            cancel: () => {
                cancelled = true;
                overlay.value = oldWeight ?? '';
                finishEdit();
            },
            reopen: () => {
                const node = treeNodeWithValue(treeEl, nodePath, childValue);
                if (node?.parent) this._editTreeEdgeWeight(treeEl, node);
            }
        };

        overlay.oninput = updatePreview;
        overlay.onblur = finishEdit;
        overlay.onkeydown = event => {
            if (isImeKey(event)) return;
            if (event.key === 'Tab') {
                event.preventDefault();
                finishEdit();
                const next = treeNodeBeside(treeEl, nodePath, event.shiftKey ? -1 : 1);
                if (next?.parent) this._editTreeEdgeWeight(treeEl, next);
            } else if (event.key === 'Enter') {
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
        overlay.focus({ preventScroll: true });
        if (oldWeight !== null) overlay.select();
    }
}
