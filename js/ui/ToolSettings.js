/**
 * ToolSettings — per-tool option definitions (size / stroke / opacity) shown in the property panel
 * while a drawing tool is active, plus loading of the extra settings keys they use.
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
 * `color: false` hides the colour grid.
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

/** Panel title per tool (Traditional Chinese; I18n translates at runtime). */
export const TOOL_TITLES = Object.freeze({
    pen: '畫筆', eraser: '橡皮擦', rectangle: '矩形', circle: '圓形', line: '線段', arrow: '箭頭',
    text: '文字', markdown: 'Markdown', matrix: '矩陣', stack: '堆疊', queue: '佇列', tree: '樹', graph: '圖論'
});

export function clampSetting(key, value) {
    const range = TOOL_SETTING_RANGES[key];
    if (key === 'defaultPenOpacity') return Math.min(1, Math.max(0.1, Math.round(Number(value) * 100) / 100));
    if (!range) return value;
    return Math.min(range[1], Math.max(range[0], Math.round(Number(value))));
}
