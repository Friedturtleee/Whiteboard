/**
 * Settings modal and persisted user preferences (localStorage `wb_settings`).
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { PAPERS } from '../core/BoardImage.js';

export class SettingsModule {
    // ═════════════════════════════════════════════════════
    // Settings
    // ═════════════════════════════════════════════════════
    _bindSettings() {
        // Close on backdrop click
        document.getElementById('settings-modal')?.addEventListener('click', (e) => {
            if (e.target.id === 'settings-modal') {
                this._closeSettings();
            }
        });
        document.getElementById('settings-close')?.addEventListener('click', () => {
            this._closeSettings();
        });

        const $s = id => document.getElementById(id);

        $s('settings-show-grid')?.addEventListener('change', (e) => {
            this.settings.showGrid = e.target.checked;
            this.renderer.markDirty();
            this._saveSettings();
        });
        $s('settings-snap-guides')?.addEventListener('change', (e) => {
            this.settings.snapGuides = e.target.checked;
            this._saveSettings();
        });
        $s('settings-grid-spacing')?.addEventListener('input', (e) => {
            const v = parseInt(e.target.value);
            this.settings.gridSpacing = v;
            const disp = $s('settings-grid-spacing-val');
            if (disp) disp.textContent = v;
            this.grid.baseSpacing = v;
            this.renderer.markDirty();
            this._saveSettings();
        });
        $s('settings-pen-size')?.addEventListener('input', (e) => {
            const v = parseInt(e.target.value);
            this.settings.defaultPenSize = v;
            const disp = $s('settings-pen-size-val');
            if (disp) disp.textContent = v;
            this._saveSettings();
        });
        $s('settings-pen-smoothing')?.addEventListener('input', (e) => {
            const v = parseInt(e.target.value);
            this.settings.defaultPenSmoothing = v;
            const disp = $s('settings-pen-smoothing-val');
            if (disp) disp.textContent = v;
            this._saveSettings();
        });
        $s('settings-image-paper')?.addEventListener('change', (e) => {
            this.settings.imagePaper = e.target.value;
            this._saveSettings();
        });
        $s('settings-stroke-width')?.addEventListener('input', (e) => {
            const v = parseInt(e.target.value);
            this.settings.defaultStrokeWidth = v;
            const disp = $s('settings-stroke-width-val');
            if (disp) disp.textContent = v;
            this._saveSettings();
        });
    }

    _syncSettingsUI() {
        const s = this.settings;
        const $s = id => document.getElementById(id);
        const setCb = (id, val) => { const el = $s(id); if (el) el.checked = !!val; };
        const setRange = (id, val, dispId) => {
            const el = $s(id); if (el) el.value = val;
            const d  = $s(dispId); if (d) d.textContent = val;
        };
        setCb('settings-show-grid', s.showGrid !== false);
        setCb('settings-snap-guides', s.snapGuides !== false);
        setRange('settings-grid-spacing',  s.gridSpacing     || 40, 'settings-grid-spacing-val');
        setRange('settings-pen-size',      s.defaultPenSize  || 2,  'settings-pen-size-val');
        setRange('settings-pen-smoothing', s.defaultPenSmoothing || 3, 'settings-pen-smoothing-val');
        setRange('settings-stroke-width',  s.defaultStrokeWidth ?? 2, 'settings-stroke-width-val');
        setRange('settings-image-paper', s.imagePaper);
    }

    _closeSettings() {
        this._releaseSettingsModal?.();
        this._releaseSettingsModal = null;
        document.getElementById('settings-modal')?.classList.remove('open');
    }

    _saveSettings() {
        try { localStorage.setItem('wb_settings', JSON.stringify(this.settings)); } catch (_) {}
    }

    _loadSettings() {
        try {
            const raw = localStorage.getItem('wb_settings');
            if (raw) {
                const saved = JSON.parse(raw);
                if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
                    if (typeof saved.showGrid === 'boolean') this.settings.showGrid = saved.showGrid;
                    if (typeof saved.snapGuides === 'boolean') this.settings.snapGuides = saved.snapGuides;
                    if (Object.hasOwn(PAPERS, saved.imagePaper)) this.settings.imagePaper = saved.imagePaper;
                    for (const [key, min, max, step] of [
                        ['gridSpacing', 20, 120, 10],
                        ['defaultPenSize', 1, 40, 1],
                        ['defaultPenSmoothing', 1, 10, 1],
                        ['defaultStrokeWidth', 1, 10, 1],
                        ['defaultEraserSize', 4, 80, 1]
                    ]) {
                        const value = saved[key];
                        if (Number.isInteger(value) && value >= min && value <= max &&
                            (value - min) % step === 0) {
                            this.settings[key] = value;
                        }
                    }
                    const opacity = saved.defaultPenOpacity;
                    if (typeof opacity === 'number' && opacity >= 0.1 && opacity <= 1) {
                        this.settings.defaultPenOpacity = opacity;
                    }
                }
            }
        } catch (_) {}
        if (this.grid) this.grid.baseSpacing = this.settings.gridSpacing;
    }
}
