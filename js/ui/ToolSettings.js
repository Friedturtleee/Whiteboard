/**
 * ToolSettings — per-tool option definitions (size / stroke / opacity) shown in the options panel beside
 * the toolbar (ToolOptions.js) while a drawing tool is active.
 *
 * Values live in `app.settings`, are validated by `App._loadSettings()` and persisted with
 * `App._saveSettings()` (localStorage `wb_settings`).
 */

/** Fallbacks used when `app.settings` lacks a key. */
export const TOOL_SETTING_DEFAULTS = Object.freeze({
    defaultPenSize: 2,
    defaultPenOpacity: 1,
    defaultEraserSize: 16,
    defaultStrokeWidth: 2
});

/** Inclusive integer ranges (opacity is a 0.1–1 fraction, see clampSetting). */
export const TOOL_SETTING_RANGES = Object.freeze({
    defaultPenSize: [1, 40],
    defaultEraserSize: [4, 80],
    defaultStrokeWidth: [1, 10]
});

const SHAPE_STROKE = {
    key: 'defaultStrokeWidth', label: '線寬', group: '線寬預設', min: 1, max: 10,
    presets: [1, 2, 4, 6], preview: 'line', slider: false
};

/**
 * Tool → option config. `size` describes the size control; `opacity` adds the opacity slider;
 * `color: false` hides the colours. Tools without an entry only offer the colour.
 */
export const TOOL_OPTIONS = Object.freeze({
    pen: {
        color: true,
        opacity: true,
        size: {
            key: 'defaultPenSize', label: '粗細', group: '畫筆粗細預設', min: 1, max: 40,
            presets: [2, 4, 8, 16], preview: 'dot', slider: true
        }
    },
    eraser: {
        color: false,
        opacity: false,
        size: {
            key: 'defaultEraserSize', label: '橡皮擦大小', group: '橡皮擦大小預設', min: 4, max: 80,
            presets: [8, 16, 32, 64], preview: 'ring', slider: true
        }
    },
    rectangle: { color: true, opacity: false, size: SHAPE_STROKE },
    circle: { color: true, opacity: false, size: SHAPE_STROKE },
    line: { color: true, opacity: false, size: SHAPE_STROKE },
    arrow: { color: true, opacity: false, size: SHAPE_STROKE }
});

/** What to do on the board with a tool that places an object instead of drawing one. */
export const PLACEMENT_HINT = '點一下白板放置';

export function clampSetting(key, value) {
    const range = TOOL_SETTING_RANGES[key];
    if (key === 'defaultPenOpacity') return Math.min(1, Math.max(0.1, Math.round(Number(value) * 100) / 100));
    if (!range) return value;
    return Math.min(range[1], Math.max(range[0], Math.round(Number(value))));
}
