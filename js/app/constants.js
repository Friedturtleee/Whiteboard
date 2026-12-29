/** Shared tunables and helpers for the App modules. */
import { formatDataToken } from '../core/DataTokens.js';
import { ShapeElement } from '../elements/ShapeElement.js';
import { TextElement } from '../elements/TextElement.js';
import { MatrixElement } from '../elements/MatrixElement.js';
import { StackElement } from '../elements/StackElement.js';
import { QueueElement } from '../elements/QueueElement.js';
import { PenElement } from '../elements/PenElement.js';
import { ImageElement } from '../elements/ImageElement.js';
import { MermaidElement } from '../elements/MermaidElement.js';
import { MarkdownElement } from '../elements/MarkdownElement.js';
import { TreeElement } from '../tree/TreeElement.js';
import { GraphElement } from '../graph/GraphElement.js';

// ── Tunables ────────────────────────────────────────────
export const AUTOSAVE_DELAY_MS = 1200;            // debounce before writing the local snapshot
export const CAMERA_CLOUD_SYNC_DELAY_MS = 1500;   // trailing cloud notification for camera-only changes
export const MATRIX_FRAME_PX = 10;                // how far outside its frame a selected matrix can be grabbed
export const CREATE_DRAG_THRESHOLD_PX = 8;        // pointer travel that turns a click into a sized drag
export const RUBBER_BAND_CLICK_THRESHOLD_PX = 4;  // below this a rubber band is just a click
export const DRAG_START_THRESHOLD_PX = 3;         // pointer travel before a press on an object starts moving it
export const DEFAULT_ZOOM = 1.5;                  // camera zoom displayed as "100%"
export const PASTE_OFFSET = 20;                   // world-unit offset for paste / duplicate
export const TOAST_DURATION_MS = 2000;
export const TOAST_ERROR_MIN_DURATION_MS = 6000;
export const DOUBLE_CLICK_CLEANUP_MS = 600;       // creations this recent belong to the double click
export const CAMERA_ANIMATION_MS = 180;           // fit-to-view
export const ZOOM_GLIDE_MS = 55;                  // zooming covers about two thirds of the way left in this time
export const ZOOM_STEP_FACTOR = 1.2;              // one zoom button / Ctrl+= step
export const TYPING_PAUSE_MS = 1000;              // keys go to the board again after it (see _onEditTakenAway())
export const NUDGE_MERGE_MS = 800;                // arrow-key nudges this close together are one undo step
export const WHEEL_ZOOM_K = 0.01;                 // exp(-delta * k) zoom factor (ctrl+wheel / pinch)
export const WHEEL_ZOOM_MAX_DELTA_PX = 25;        // clamp one wheel event so a mouse notch is ~28%
export const WHEEL_NOTCH_PX = 40;                 // from here on it is a notch of a mouse wheel, not a trackpad
export const WHEEL_LINE_PX = 16;
export const WHEEL_PAGE_PX = 200;

// Element type name -> constructor (used by paste and duplicate).
export const ELEMENT_TYPE_MAP = {
    rectangle: ShapeElement, circle: ShapeElement, ellipse: ShapeElement,
    line: ShapeElement, arrow: ShapeElement,
    text: TextElement, matrix: MatrixElement, stack: StackElement,
    queue: QueueElement, mermaid: MermaidElement,
    pen: PenElement, tree: TreeElement, graph: GraphElement,
    markdown: MarkdownElement, image: ImageElement
};

export const isEmptyDataStructureInput = value => {
    const text = String(value ?? '');
    return !text.includes('\u3000') && text.trim() === '';
};
export const MAX_DATA_STRUCTURE_INPUT_LENGTH = 1_000_000;

export function inlineDataInputLength(element, index, value) {
    if (element.type === 'matrix') {
        const data = element.data.map((row, rowIndex) => rowIndex === index.row
            ? row.map((item, colIndex) => colIndex === index.col ? value : item)
            : row);
        return element.getTextFromData(data).length;
    }
    return element.items.map((item, itemIndex) => formatDataToken(
        itemIndex === index ? value : item
    )).join(' ').length;
}
