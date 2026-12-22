/**
 * ToolOptions — the small panel beside the toolbar while a drawing tool is active: colour, size and
 * opacity of the next object. It sits next to the tool because that is where the hand already is; the
 * property panel on the right only ever talks about the selection.
 */
import { i18n } from './I18n.js';
import { ColorPalette } from './ColorPalette.js';
import { PLACEMENT_HINT, TOOL_OPTIONS, TOOL_SETTING_DEFAULTS, clampSetting } from './ToolSettings.js';

const COLOR_ONLY = Object.freeze({ color: true, opacity: false, size: null });
const PHONE_QUERY = '(max-width: 640px)';

export class ToolOptions {
    constructor(app) {
        this.app = app;
        const $ = id => document.getElementById(id);
        this._panel = $('tool-options');
        this._colorRow = $('tool-color-row');
        this._sizeRow = $('tool-size-row');
        this._sizeLabel = $('tool-size-label');
        this._sizeVal = $('tool-size-val');
        this._presets = $('tool-size-presets');
        this._sizeRange = $('tool-size-range');
        this._opacityRow = $('tool-opacity-row');
        this._opacityRange = $('tool-opacity-range');
        this._opacityVal = $('tool-opacity-val');
        this._sizeConfig = null;
        this._collapsed = false;
        if (!this._panel) return;
        this._hint = document.createElement('p');
        this._hint.id = 'tool-hint';
        this._panel.append(this._hint);
        this._watchPhoneLayout();

        let before = null;
        const setColor = hex => { this.app.currentColor = hex; this._syncColor(); };
        this._palette = new ColorPalette($('tool-palette'), {
            onPreview: hex => { before ??= this.app.currentColor; setColor(hex); },
            onCommit: hex => { before = null; setColor(hex); },
            onCancel: () => { if (before) setColor(before); before = null; }
        });
        this._sizeRange.addEventListener('input', () => {
            if (this._sizeConfig) this._store(this._sizeConfig.key, Number(this._sizeRange.value));
            this._syncSize();
        });
        this._opacityRange.addEventListener('input', () => {
            this._store('defaultPenOpacity', Number(this._opacityRange.value) / 100);
            this._syncOpacity();
        });
        // The settings dialog edits the same values. App's own listener may run after this one.
        for (const id of ['settings-pen-size', 'settings-stroke-width']) {
            $(id)?.addEventListener('input', () => requestAnimationFrame(() => this._syncSize()));
        }
        window.addEventListener('resize', () => this._place());
    }

    /** Phones: the options cover much of the board, so they fold away while drawing. Tapping the tool shows them. */
    _watchPhoneLayout() {
        const isPhone = () => window.matchMedia?.(PHONE_QUERY).matches;
        this.app.canvas?.addEventListener('pointerdown', () => {
            if (!isPhone() || this._panel.hidden) return;
            this._collapsed = true;
            this.update();
        });
        document.getElementById('toolbar')?.addEventListener('click', event => {
            const button = event.target.closest?.('[data-tool]');
            if (!button) return;
            this._collapsed = isPhone() && !this._panel.hidden && button.dataset.tool === this.app.toolbar?.currentTool;
            this.update();
        }, true);
    }

    _setting(key) { return this.app.settings?.[key] ?? TOOL_SETTING_DEFAULTS[key]; }

    /** Store a tool setting, persist it and keep the settings dialog and brush preview in sync. */
    _store(key, value) {
        if (!this.app.settings) return;
        this.app.settings[key] = clampSetting(key, value);
        this.app._saveSettings?.();
        this.app._syncSettingsUI?.();
        this.app.brushCursor?.refresh();
    }

    /** Show the options of the active drawing tool; nothing for Select / Pan or while objects are selected. */
    update() {
        if (!this._panel) return;
        const tool = this.app.toolbar?.currentTool;
        const visible = !this._collapsed && Boolean(tool) && tool !== 'select' && tool !== 'pan' &&
            this.app.selectionManager.selectedElements.length === 0;
        if (this._panel.hidden === visible) this._panel.hidden = !visible;
        if (!visible) return;
        const options = TOOL_OPTIONS[tool] || COLOR_ONLY;
        this._colorRow.hidden = !options.color;
        this._sizeRow.hidden = !options.size;
        this._opacityRow.hidden = !options.opacity;
        this._hint.hidden = Boolean(TOOL_OPTIONS[tool]);
        const hint = i18n.t(PLACEMENT_HINT);
        if (this._hint.textContent !== hint) this._hint.textContent = hint;
        if (options.size && options.size !== this._sizeConfig) this._buildPresets(options.size);
        this._sizeConfig = options.size;
        this._syncColor();
        this._syncSize();
        if (options.opacity) this._syncOpacity();
        this._place();
    }

    /** Line the panel up with the top of the toolbar (phones: css puts it above the bottom bar). */
    _place() {
        if (this._panel.hidden) return;
        const toolbar = document.getElementById('toolbar').getBoundingClientRect();
        const bar = document.getElementById('top-bar')?.getBoundingClientRect(), panel = this._panel.getBoundingClientRect();
        const highest = bar && panel.right > bar.left && panel.left < bar.right ? bar.bottom + 8 : 8;   // small windows
        const top = Math.max(highest, Math.min(toolbar.top, innerHeight - this._panel.offsetHeight - 8));
        this._panel.style.setProperty('--tool-options-top', `${Math.round(top)}px`);
    }

    _buildPresets(config) {
        this._sizeLabel.textContent = config.label;
        this._sizeRange.hidden = !config.slider;
        this._sizeRange.min = config.min;
        this._sizeRange.max = config.max;
        const group = this._presets;
        group.setAttribute('aria-label', config.group);
        group.dataset.preview = config.preview;
        const steps = Math.max(1, config.presets.length - 1);
        group.replaceChildren(...config.presets.map((size, index) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'size-preset';
            btn.dataset.size = String(size);
            btn.setAttribute('aria-label', `${config.label} ${size}`);
            btn.title = `${config.label} ${size}`;
            const mark = document.createElement('span');
            mark.className = 'size-preset-mark';
            mark.setAttribute('aria-hidden', 'true');
            if (config.preview === 'line') mark.style.height = `${size}px`;
            else {
                // Dots / rings grow with the preset but stay inside the button.
                const d = config.preview === 'ring' ? Math.round(6 + 14 * index / steps) : Math.min(18, size + 1);
                mark.style.width = mark.style.height = `${d}px`;
            }
            btn.appendChild(mark);
            btn.addEventListener('click', () => {
                this._store(config.key, size);
                this._syncSize();
            });
            return btn;
        }));
    }

    _syncColor() {
        this._palette.setCurrent(this.app.currentColor);
        // Size previews and the brush cursor use the colour the next stroke will get.
        this._presets.style.setProperty('--preset-color', this.app.currentColor || '');
        this.app.brushCursor?.refresh();
    }

    _syncSize() {
        const config = this._sizeConfig;
        if (!config) return;
        const value = this._setting(config.key);
        if (Number(this._sizeRange.value) !== value) this._sizeRange.value = value;
        if (this._sizeVal.textContent !== String(value)) this._sizeVal.textContent = String(value);
        this._presets.querySelectorAll('.size-preset').forEach(btn => {
            const active = Number(btn.dataset.size) === value;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
    }

    _syncOpacity() {
        const percent = Math.round(this._setting('defaultPenOpacity') * 100);
        if (Number(this._opacityRange.value) !== percent) this._opacityRange.value = percent;
        this._opacityVal.textContent = `${percent}%`;
    }
}
