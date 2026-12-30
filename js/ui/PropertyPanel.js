import { ColorPalette } from './ColorPalette.js';
import { primaryFont } from '../core/WebFonts.js';
import { isImeKey } from '../core/InputMethod.js';
import { MAX_ELEMENT_DIMENSION } from '../core/WhiteboardElementValidation.js';
import { i18n } from './I18n.js';
import { PropertyEdit } from './PropertyEdit.js';

/**
 * PropertyPanel — right-hand panel for the selected objects. It is hidden while nothing is selected;
 * the options of a drawing tool live beside the toolbar (ToolOptions.js).
 */
const EMPTY_CELL = '\u3000';
const isBlankCell = value => value == null || String(value).trim() === '' || value === EMPTY_CELL;
const fmt = n => n.toLocaleString('en-US');
const editableSelection = selectionManager => selectionManager.selectedElements.filter(el => !el.locked);

/** Which elements a control applies to. A row is shown when at least one selected element uses it. */
const usesColor = el => !['image', 'mermaid'].includes(el.type);
const usesStroke = el => el.shapeType !== undefined || el.type === 'pen' || el.type === 'graph';
const usesDash = el => el.shapeType !== undefined && el.drawStyle !== undefined;
const usesCellSize = el => el.cellSize !== undefined;
const usesFontSize = el => el.type === 'text' || el.type === 'markdown';
const usesFont = el => el.type === 'text';
const isLine = el => el.shapeType === 'line' || el.shapeType === 'arrow';
const GEOMETRY_KEY = 'wb_geometry_open';
const NUMBER_FIELDS = {
    'prop-x': { name: 'X', note: '（含物件寬度）' }, 'prop-y': { name: 'Y', note: '（含物件高度）' },
    'prop-w': { name: '寬度' }, 'prop-h': { name: '高度' }, 'prop-rot': { name: '旋轉角度', note: ' 度' }
};

/** What a number field accepts: its tooltip, and the hint while the input is out of range. */
function rangeOf(input) {
    const { name, note = '' } = NUMBER_FIELDS[input.id];
    const min = Number(input.min), max = fmt(Number(input.max));
    return min === -MAX_ELEMENT_DIMENSION ? `${name} 絕對值不可超過 ${max}` : `${name} 需介於 ${fmt(min)} ～ ${max}${note}`;
}

export class PropertyPanel {
    constructor(app) {
        this.app = app;
        this._panel = document.getElementById('property-panel');
        this._title = document.getElementById('property-panel-title');
        this._hint = document.getElementById('prop-range-hint');
        this._edit = null;      // the field being changed: { input, selected, change, valid }
        this._bindFields();
        this._bindChoices();
        this._bindColor();
        this._bindGeometryToggle();
        this._bindSelectionActions();
    }

    /** Position, size and rotation are rarely needed as numbers: folded away until opened once. */
    _bindGeometryToggle() {
        const toggle = document.getElementById('toggle-geometry');
        const fields = document.getElementById('geometry-fields');
        if (!toggle || !fields) return;
        const setOpen = open => {
            fields.hidden = !open;
            toggle.setAttribute('aria-expanded', String(open));
        };
        let open = false;
        try { open = localStorage.getItem(GEOMETRY_KEY) === '1'; } catch { /* private mode */ }
        setOpen(open);
        toggle.addEventListener('click', () => {
            setOpen(fields.hidden);
            try { localStorage.setItem(GEOMETRY_KEY, fields.hidden ? '0' : '1'); } catch { /* private mode */ }
        });
    }

    /** Picking a colour recolours the selection (one undo step) and is kept for the next object. */
    _bindColor() {
        let change = null;   // while the custom colour popover previews
        const preview = hex => {
            change ??= this._startChange('color', usesColor);
            change.preview(hex);
        };
        this._palette = new ColorPalette(document.getElementById('color-grid'), {
            onPreview: preview,
            onCancel: () => { change?.cancel(); change = null; this.update(); },
            onCommit: hex => {
                preview(hex);
                change.commit();
                change = null;
                this.app.currentColor = hex;
                this.app.layerPanel?.update();
            }
        });
    }

    _startChange(prop, uses) {
        return new PropertyEdit(this.app, editableSelection(this.app.selectionManager).filter(uses), prop);
    }

    /** Show or hide a property row (rows use the `hidden` attribute, not inline styles). */
    _showRow(id, visible) {
        const row = document.getElementById(id);
        if (row) row.hidden = !visible;
    }

    _bindSelectionActions() {
        const getElement = () => {
            const selected = editableSelection(this.app.selectionManager);
            return selected.length === 1 && !this.app.cloudBoards?.isReadOnly ? selected[0] : null;
        };
        document.getElementById('edit-element-data')?.addEventListener('click', () => {
            const el = getElement();
            if (el) this.app._editElementData(el);
        });
        document.getElementById('edit-selected-cells')?.addEventListener('click', () => {
            const el = getElement();
            if (el?.type !== 'matrix' || !el.selectedCells.size) return;
            if (el.selectedCells.size > 1) this.app._editSelectedMatrixCells(el);
            else {
                const [row, col] = [...el.selectedCells][0].split(',').map(Number);
                this.app._editMatrixCell(el, row, col);
            }
        });
        document.getElementById('clear-selected-cells')?.addEventListener('click', () => {
            const el = getElement();
            if (el?.type !== 'matrix') return;
            // Clearing is undoable, but wiping filled cells by a stray tap deserves a confirmation.
            const filled = [...(el.selectedCells || [])].filter(key => {
                const [row, col] = String(key).split(',').map(Number);
                return !isBlankCell(el.data?.[row]?.[col]);
            }).length;
            if (filled > 0 && !confirm(`清空 ${filled} 個有內容的儲存格？（可用 Ctrl+Z 復原）`)) return;
            this.app._deleteSelectedMatrixCells(el);
            this.app._refreshUI();
        });
    }

    _updateSelectionActions(selected) {
        const section = document.getElementById('selection-actions');
        if (!section) return;
        const el = selected[0];
        const editable = selected.length === 1 && ['matrix', 'stack', 'queue', 'tree', 'graph', 'markdown'].includes(el.type);
        section.hidden = !editable;
        this.app._updateDataActions?.(editable ? el : null);
        const cells = document.getElementById('matrix-selection-actions');
        cells.hidden = !editable || el.type !== 'matrix';
        if (cells.hidden) return;
        const count = el.selectedCells?.size || 0;
        document.getElementById('selected-cells-status').textContent = count ? `已選取 ${count} 格` : '在矩陣上拖曳可選取儲存格';
        document.getElementById('selected-cells-buttons').hidden = count === 0;
        this.app._updateMatrixMarkControls?.();
    }

    _bindFields() {
        const everything = () => true;
        const percent = value => value / 100;
        this._bindField('prop-x', 'x', everything);
        this._bindField('prop-y', 'y', everything);
        this._bindField('prop-w', 'width', everything);
        this._bindField('prop-h', 'height', everything);
        this._bindField('prop-rot', 'rotation', everything, { toValue: degrees => degrees * Math.PI / 180 });
        this._bindField('prop-opacity', 'opacity', everything, { toValue: percent, unit: '%' });
        this._bindField('prop-saturation', 'saturation', everything, { toValue: percent, unit: '%' });
        this._bindField('prop-stroke-width', 'strokeWidth', usesStroke);
        this._bindField('prop-cell-size', 'cellSize', usesCellSize);
        this._bindField('prop-font-size', 'fontSize', usesFontSize);
    }

    /**
     * A number field or a slider. Its input is previewed on the selected objects; Enter, leaving the field or
     * letting go of the slider makes that one undo step, and Escape takes it back.
     */
    _bindField(id, prop, uses, { unit = '', toValue = value => value } = {}) {
        const input = document.getElementById(id);
        const shown = document.getElementById(`${id}-val`);
        if (NUMBER_FIELDS[id]) input.title = rangeOf(input);
        input.addEventListener('input', () => {
            if (this._edit?.input !== input) {
                this._finishEdit();
                this._edit = { input, selected: editableSelection(this.app.selectionManager), change: this._startChange(prop, uses) };
            }
            if (shown) shown.textContent = input.value + unit;
            const { rangeUnderflow, rangeOverflow } = input.validity, isEmpty = input.value.trim() === '';
            const { change } = this._edit;
            const valid = !isEmpty && !rangeUnderflow && !rangeOverflow && change.preview(toValue(Number(input.value)));
            if (!valid) change.cancel();
            this._edit.valid = valid;
            if (NUMBER_FIELDS[id]) this._markInvalid(input, valid ? '' : (isEmpty ? `${NUMBER_FIELDS[id].name} 不可留空。` : '') + rangeOf(input));
        });
        input.addEventListener('change', () => {
            if (this._edit?.input !== input) return;
            // The typed number stays until the field is left, or a matrix, which only grows by whole cells, could
            // never be made larger with the arrow keys.
            const { valid } = this._edit;
            this._finishEdit();
            this.update({ keep: valid ? input : null });
        });
        input.addEventListener('blur', () => { this._finishEdit(); this.update(); });
        input.addEventListener('keydown', event => {
            if (isImeKey(event) || (event.key !== 'Enter' && event.key !== 'Escape')) return;
            event.preventDefault();
            if (event.key === 'Escape' && this._edit) this._edit.valid = false;
            input.blur();
        });
    }

    /** Make the change in the active field an undo step, or take it back when its value cannot be used. */
    _finishEdit() {
        if (!this._edit) return;
        const { input, change, valid } = this._edit;
        this._edit = null;
        this._markInvalid(input, '');
        if (valid) change.commit(); else change.cancel();
    }

    /** Show the valid range below a number field while its value cannot be used. */
    _markInvalid(input, message) {
        input.setAttribute('aria-invalid', String(Boolean(message)));
        this._hint.textContent = message;
        this._hint.hidden = !message;
    }

    /** Controls that change the selection in one go. */
    _bindChoices() {
        const apply = (prop, uses, value) => {
            const change = this._startChange(prop, uses);
            change.preview(value);
            change.commit();
            this.update();
        };
        const bindSelect = (id, prop, uses) => {
            const select = document.getElementById(id);
            select.addEventListener('change', () => apply(prop, uses, select.value));
        };
        const bindToggle = (id, prop) => document.getElementById(id).addEventListener('click', () => {
            const first = editableSelection(this.app.selectionManager).find(usesFont);
            if (first) apply(prop, usesFont, !first[prop]);
        });
        bindSelect('prop-draw-style', 'drawStyle', usesDash);
        bindSelect('prop-font-family', 'fontFamily', usesFont);
        bindToggle('prop-bold', 'isBold');
        bindToggle('prop-italic', 'isItalic');
        bindToggle('prop-underline', 'isUnderline');
    }

    /**
     * Keep the panel off the objects it belongs to: it sits on the right, or beside the toolbar when it would
     * cover them there. It stays where it is while something is being dragged.
     */
    place() {
        const { selectionManager, canvas, camera } = this.app, panel = this._panel;
        const selected = selectionManager.selectedElements;
        const key = selected.map(el => el.id).join();
        const isNew = key !== this._placedFor;
        if (!selected.length || window.innerWidth <= 640) {
            this._placedFor = key;
            panel.classList.remove('on-left');
            // On a phone it is a sheet at the bottom: fold it when it would hide what was just made or chosen.
            if (!isNew || !selected.length || panel.classList.contains('collapsed')) return;
            const top = panel.getBoundingClientRect().top - canvas.getBoundingClientRect().top;
            const isBehind = el => { const { x, y } = el.getBounds(); return camera.worldToScreen(x, y).y > top; };
            if (selected.every(isBehind)) panel.dispatchEvent(new Event('fold'));
            return;
        }
        if (!isNew && this.app._activePointerId !== null) return;
        this._placedFor = key;

        const area = canvas.getBoundingClientRect();
        const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
        for (const el of selected) {
            const { x, y, w, h } = el.getBounds();
            const from = camera.worldToScreen(x, y), to = camera.worldToScreen(x + w, y + h);
            box.left = Math.min(box.left, from.x + area.left); box.right = Math.max(box.right, to.x + area.left);
            box.top = Math.min(box.top, from.y + area.top); box.bottom = Math.max(box.bottom, to.y + area.top);
        }
        /** Share of the visible part of the selection that the panel hides on that side. */
        const hidden = onLeft => {
            panel.classList.toggle('on-left', onLeft);
            const rect = panel.getBoundingClientRect();
            const overlap = (from, to, start, end) => Math.max(0, Math.min(to, end) - Math.max(from, start));
            const seen = Math.max(1, overlap(box.left, box.right, area.left, area.right)) *
                Math.max(1, overlap(box.top, box.bottom, area.top, area.bottom));
            return overlap(box.left, box.right, rect.left, rect.right) * overlap(box.top, box.bottom, rect.top, rect.bottom) / seen;
        };
        const wasLeft = panel.classList.contains('on-left');
        const right = hidden(false), left = hidden(true);
        const stay = !isNew && (wasLeft ? left : right) <= 0.15;
        panel.classList.toggle('on-left', stay ? wasLeft : right > 0.15 && left < right);
    }

    /** Show the selection. The field being typed in keeps its text, and so does `keep`. */
    update({ selectionOnly = false, keep = null } = {}) {
        const sel = this.app.selectionManager;
        const selected = editableSelection(sel);
        this._updateSelectionActions(selected);
        this.app._updateArrange?.();
        if (selectionOnly) return;
        const edited = this._edit?.selected;
        // The fields are about to show other objects, after which the browser no longer reports the change.
        if (edited && (edited.length !== selected.length || edited.some((el, index) => el !== selected[index]))) this._finishEdit();
        keep ??= this._edit?.input;
        this.app.toolOptions?.update();
        this.app.brushCursor?.refresh();
        this._panel.classList.toggle('visible', selected.length > 0);
        if (selected.length === 0) return;

        const el = selected[0];
        const title = selected.length === 1
            ? this.app.layerPanel?.nameOf(el) ?? '' : i18n.t(`已選取 ${selected.length} 個物件`);
        if (this._title && this._title.textContent !== title) this._title.textContent = title;

        const setVal = (id, val) => {
            const inp = document.getElementById(id);
            if (inp !== keep) inp.value = val;
        };

        // Lines may run to the left or up, and the height of a note follows its text.
        const sides = [document.getElementById('prop-w'), document.getElementById('prop-h')];
        const smallest = selected.every(isLine) ? -MAX_ELEMENT_DIMENSION : 1;
        for (const input of sides) if (Number(input.min) !== smallest) {
            input.min = smallest;
            input.title = rangeOf(input);
        }
        sides[1].disabled = selected.every(item => item.autoHeight);

        setVal('prop-x', Math.round(el.x));
        setVal('prop-y', Math.round(el.y));
        setVal('prop-w', Math.round(el.width));
        setVal('prop-h', Math.round(el.height));
        setVal('prop-rot', Math.round((el.rotation * 180) / Math.PI));
        setVal('prop-opacity', Math.round(el.opacity * 100));
        setVal('prop-saturation', Math.round(el.saturation * 100));
        // Saturation only stays for older boards that already use it; picking a colour does the same job.
        this._showRow('saturation-row', selected.some(item => item.saturation < 1));
        // Pen strokes go up to the pen tool's maximum size; other elements keep the 1–10 range.
        const strokeInput = document.getElementById('prop-stroke-width');
        if (strokeInput) strokeInput.max = selected.some(item => item.type === 'pen') ? 40 : 10;
        const stroked = selected.find(usesStroke);
        this._showRow('stroke-width-row', Boolean(stroked));
        setVal('prop-stroke-width', (stroked || el).strokeWidth);

        // Update display spans
        const opVal = document.getElementById('prop-opacity-val');
        if (opVal) opVal.textContent = Math.round(el.opacity * 100) + '%';
        const satVal = document.getElementById('prop-saturation-val');
        if (satVal) satVal.textContent = Math.round(el.saturation * 100) + '%';
        const swVal = document.getElementById('prop-stroke-width-val');
        if (swVal) swVal.textContent = (stroked || el).strokeWidth;

        // Fill / dash: a line cannot be filled, so it only offers solid and dashed.
        const styled = selected.find(usesDash);
        const drawStyleSelect = document.getElementById('prop-draw-style');
        this._showRow('draw-style-row', Boolean(styled));
        if (styled && drawStyleSelect) {
            const onlyLines = selected.filter(usesDash).every(isLine);
            const [outline, solid] = drawStyleSelect.options;
            const outlineText = onlyLines ? '實線' : '空心';
            if (outline.dataset.source !== outlineText) outline.textContent = outline.dataset.source = outlineText;
            solid.hidden = solid.disabled = onlyLines;
            drawStyleSelect.value = styled.drawStyle;
        }

        const syncRange = (rowId, inputId, prop, uses) => {
            const owner = selected.find(uses);
            this._showRow(rowId, Boolean(owner));
            if (!owner) return;
            setVal(inputId, owner[prop]);
            const value = document.getElementById(`${inputId}-val`);
            if (value) value.textContent = owner[prop];
        };
        syncRange('cell-size-row', 'prop-cell-size', 'cellSize', usesCellSize);
        syncRange('font-size-row', 'prop-font-size', 'fontSize', usesFontSize);

        // One current colour, or none marked when the selected objects differ.
        const colored = selected.filter(usesColor);
        document.getElementById('color-section').hidden = colored.length === 0;
        // Next to the colours for marking nodes or cells, say what these are for.
        const colorLabel = document.getElementById('color-label');
        colorLabel.hidden = selected.length > 1 || !['graph', 'matrix'].includes(el.type);
        colorLabel.textContent = el.type === 'matrix' ? '整個矩陣的顏色' : '整張圖的顏色';
        this._palette.setCurrent(colored.every(item => item.color === colored[0].color) ? colored[0]?.color : null);

        // Font family & text styles: show only for text elements
        const fontFamilyRow = document.getElementById('font-family-row');
        const fontSelect = document.getElementById('prop-font-family');
        const textStylesRow = document.getElementById('text-styles-row');
        
        if (fontFamilyRow && textStylesRow) {
            const text = selected.find(usesFont);
            fontFamilyRow.hidden = textStylesRow.hidden = !text;
            if (text) {
                if (fontSelect) {
                    const font = primaryFont(text.fontFamily);
                    fontSelect.value = [...fontSelect.options].find(option => primaryFont(option.value) === font)?.value ?? '';
                }
                // Update button states
                const setBtn = (id, prop) => {
                    const btn = document.getElementById(id);
                    if (!btn) return;
                    btn.classList.toggle('active', !!text[prop]);
                    btn.setAttribute('aria-pressed', String(!!text[prop]));
                };
                setBtn('prop-bold', 'isBold');
                setBtn('prop-italic', 'isItalic');
                setBtn('prop-underline', 'isUnderline');
            }
        }
    }
}
