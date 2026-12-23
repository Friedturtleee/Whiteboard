/**
 * ColorPalette — square swatches with one marked current colour, used by the tool options (next object)
 * and the property panel (selection). Presets come from palette.js; the last row holds the custom
 * colour button and the recent custom colours.
 *
 *   new ColorPalette(container, { onPreview(hex), onCommit(hex), onCancel() }).setCurrent(hex | null)
 *
 * A swatch commits at once. The custom popover previews while dragging and commits when it closes; closed
 * without having picked anything, it cancels.
 */
import { isImeKey } from '../core/InputMethod.js';
import { bindModal } from './Modal.js';
import { PALETTE, contrastColor, hexToHsv, hsvToHex, normalizeHex, readRecentColors, rememberColor } from './palette.js';

const palettes = new Set();
let openPopover = null;

function make(tag, className, attributes = {}) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
}

export class ColorPalette {
    constructor(container, handlers) {
        this.container = container;
        this.handlers = handlers;
        this.current = null;
        this._recentKey = null;
        if (!container) return;
        container.classList.add('color-palette');
        for (const { hex, name } of PALETTE) container.append(this._swatch(hex, name));
        this.customButton = make('button', 'color-swatch color-swatch-custom', {
            type: 'button', 'aria-label': '自訂顏色', title: '自訂顏色', 'aria-haspopup': 'dialog', 'aria-pressed': 'false'
        });
        const icon = make('span', 'material-symbols-outlined', { 'aria-hidden': 'true' });
        icon.textContent = 'add';
        this.customButton.append(icon);
        this.customButton.addEventListener('click', () => this._openPopover());
        container.append(this.customButton);
        this._renderRecent();
        palettes.add(this);
    }

    _swatch(hex, label) {
        const button = make('button', 'color-swatch', { type: 'button', 'aria-label': label, title: label, 'aria-pressed': 'false' });
        button.dataset.color = hex;
        button.style.setProperty('--swatch', hex);
        button.style.setProperty('--swatch-mark', contrastColor(hex));
        button.addEventListener('click', () => this._commit(hex));
        return button;
    }

    _commit(hex) {
        rememberColor(hex);
        this.handlers.onCommit(hex);
        this.setCurrent(hex);
        for (const palette of palettes) palette._renderRecent();
    }

    _renderRecent() {
        const recent = readRecentColors();
        const key = recent.join();
        if (key === this._recentKey) return;
        this._recentKey = key;
        this.container.querySelectorAll('[data-recent]').forEach(button => button.remove());
        for (const hex of recent) {
            const button = this._swatch(hex, `顏色 ${hex}`);
            button.dataset.recent = '';
            this.container.append(button);
        }
        this._mark();
    }

    /** Mark `color` as the current one; null marks nothing (several colours are selected). */
    setCurrent(color) {
        const next = normalizeHex(color) || color || null;
        if (next === this.current) return;
        this.current = next;
        this._mark();
    }

    _mark() {
        let listed = false;
        for (const button of this.container.querySelectorAll('.color-swatch[data-color]')) {
            const active = button.dataset.color === this.current;
            listed ||= active;
            button.classList.toggle('selected', active);
            button.setAttribute('aria-pressed', String(active));
        }
        // A colour that is not offered (older boards, pasted objects) is shown on the custom button.
        const custom = Boolean(this.current) && !listed;
        this.customButton.classList.toggle('selected', custom);
        this.customButton.setAttribute('aria-pressed', String(custom));
        this.customButton.style.setProperty('--swatch', custom ? this.current : '');
        this.customButton.style.setProperty('--swatch-mark', custom ? contrastColor(this.current) : '');
    }

    _openPopover() {
        openColorPopover(this.customButton, this.current, {
            onPreview: hex => { this.handlers.onPreview(hex); this.setCurrent(hex); },
            onCommit: hex => this._commit(hex),
            onCancel: () => { this.handlers.onCancel(); }
        });
    }
}

/** Saturation/brightness square, hue slider and hex field. Esc restores the colour from before. */
export function openColorPopover(anchor, initial, { onPreview, onCommit, onCancel }) {
    openPopover?.(false);
    const start = normalizeHex(initial) || PALETTE[0].hex;
    let hsv = hexToHsv(start);
    let color = start, picked = false;
    const pick = hex => { picked = true; onPreview(hex); };

    const popup = make('div', 'color-popover', { 'aria-label': '自訂顏色' });
    const area = make('div', 'color-area', { role: 'slider', tabindex: '0', 'aria-label': '彩度與亮度' });
    const thumb = make('span', 'color-area-thumb');
    area.append(thumb);
    const hue = make('input', 'color-hue', { type: 'range', min: '0', max: '359', step: '1', 'aria-label': '色相' });
    const row = make('div', 'color-hex-row');
    const preview = make('span', 'color-preview', { 'aria-hidden': 'true' });
    const field = make('input', 'color-hex', {
        type: 'text', maxlength: '7', spellcheck: 'false', autocomplete: 'off', placeholder: '#e0e0e0', 'aria-label': '十六進位色碼'
    });
    const done = make('button', 'color-done', { type: 'button' });
    done.textContent = '套用';
    row.append(preview, field, done);
    popup.append(area, hue, row);
    document.body.append(popup);

    const paint = () => {
        area.style.setProperty('--hue', String(Math.round(hsv.h)));
        thumb.style.left = `${hsv.s * 100}%`;
        thumb.style.top = `${(1 - hsv.v) * 100}%`;
        thumb.style.background = preview.style.background = color;
        area.setAttribute('aria-valuenow', String(Math.round(hsv.v * 100)));
        area.setAttribute('aria-valuetext', color);
        if (Number(hue.value) !== Math.round(hsv.h)) hue.value = String(Math.round(hsv.h));
    };
    const change = () => {
        color = hsvToHex(hsv);
        field.value = color;
        field.setAttribute('aria-invalid', 'false');
        done.disabled = false;
        paint();
        pick(color);
    };
    area.addEventListener('pointerdown', event => {
        event.preventDefault();
        area.focus({ preventScroll: true });
        area.setPointerCapture(event.pointerId);
        const move = moveEvent => {
            const box = area.getBoundingClientRect();
            hsv.s = Math.min(1, Math.max(0, (moveEvent.clientX - box.left) / box.width));
            hsv.v = 1 - Math.min(1, Math.max(0, (moveEvent.clientY - box.top) / box.height));
            change();
        };
        move(event);
        area.addEventListener('pointermove', move);
        area.addEventListener('lostpointercapture', () => area.removeEventListener('pointermove', move), { once: true });
    });
    area.addEventListener('keydown', event => {
        const step = event.shiftKey ? 0.1 : 0.02;
        const [ds, dv] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key] || [];
        if (ds === undefined) return;
        event.preventDefault();
        hsv.s = Math.min(1, Math.max(0, hsv.s + ds));
        hsv.v = Math.min(1, Math.max(0, hsv.v + dv));
        change();
    });
    hue.addEventListener('input', () => { hsv.h = Number(hue.value); change(); });
    field.addEventListener('input', () => {
        const hex = normalizeHex(field.value);
        field.setAttribute('aria-invalid', String(!hex));
        done.disabled = !hex;
        if (!hex) return;
        color = hex;
        hsv = hexToHsv(hex);
        paint();
        pick(color);
    });
    field.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !isImeKey(event) && !done.disabled) { event.preventDefault(); close(true); }
    });
    done.addEventListener('click', () => close(true));

    const position = () => {
        const rect = anchor.getBoundingClientRect(), box = popup.getBoundingClientRect();
        const right = rect.left < innerWidth / 2;
        popup.style.left = `${Math.max(8, Math.min(innerWidth - box.width - 8, right ? rect.right + 20 : rect.left - box.width - 20))}px`;
        popup.style.top = `${Math.max(8, Math.min(innerHeight - box.height - 8, rect.top - 12))}px`;
    };
    const outside = event => { if (!popup.contains(event.target)) close(picked); };
    let release = null;
    const close = commit => {
        if (openPopover !== close) return;
        openPopover = null;
        document.removeEventListener('pointerdown', outside, true);
        window.removeEventListener('resize', position);
        release?.();
        popup.remove();
        if (commit) onCommit(color);
        else onCancel();
        if (anchor.isConnected) anchor.focus({ preventScroll: true });
    };
    openPopover = close;
    field.value = color;
    paint();
    position();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', position);
    // Esc-to-close, a Tab focus trap and focus restoration.
    release = bindModal(popup, { onCancel: () => close(false), onConfirm: () => close(true), initialFocus: field });
    field.select();
}
