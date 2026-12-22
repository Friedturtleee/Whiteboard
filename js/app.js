/**
 * app.js — Main application entry point.
 * Initialises all subsystems and owns pointer / keyboard dispatch. Feature areas live in
 * js/app/*.js (camera, dialogs, inline editors, matrix cells, settings, autosave) and are
 * installed onto App.prototype; canvas tools live in js/tools/ (ToolRegistry).
 */

// ── Canvas & Rendering ─────────────────────────────────
import { Camera } from './canvas/Camera.js';
import { Grid } from './canvas/Grid.js';
import { Renderer } from './canvas/Renderer.js';
import { HitTest } from './canvas/HitTest.js';
import { clearCanvasTextCaches } from './core/CanvasTextFit.js';

// ── Core ────────────────────────────────────────────────
import { SelectionManager } from './core/SelectionManager.js';
import { LayerManager } from './core/LayerManager.js';
import { Transform } from './core/Transform.js';
import { History } from './core/History.js';
import { Serializer } from './core/Serializer.js';

import { AutosaveStore } from './core/AutosaveStore.js';
import { LocalBoardIndex } from './core/LocalBoardIndex.js';

// ── Elements ────────────────────────────────────────────
import { ShapeElement } from './elements/ShapeElement.js';

import { MatrixElement } from './elements/MatrixElement.js';
import { StackElement } from './elements/StackElement.js';
import { QueueElement } from './elements/QueueElement.js';

import { createToolRegistry } from './tools/index.js';


// ── UI ──────────────────────────────────────────────────
import { Toolbar } from './ui/Toolbar.js';
import { PropertyPanel } from './ui/PropertyPanel.js';
import { ToolOptions } from './ui/ToolOptions.js';
import { AlgorithmPlayer } from './ui/AlgorithmPlayer.js';
import { CommandPalette } from './ui/CommandPalette.js';
import { LayerPanel } from './ui/LayerPanel.js';
import { getOpenSidePanel } from './ui/SidePanel.js';
import { initInterface } from './ui/Interface.js';
import { BrushCursor } from './ui/BrushCursor.js';
import { bindModal } from './ui/Modal.js';
import { CloudBoards } from './network/CloudBoards.js';
import { i18n } from './ui/I18n.js';
import { installImport } from './import/index.js';

import { startsCellText } from './ui/Toolbar.js';
import { CREATE_DRAG_THRESHOLD_PX, RUBBER_BAND_CLICK_THRESHOLD_PX, DRAG_START_THRESHOLD_PX, DEFAULT_ZOOM, PASTE_OFFSET, TOAST_DURATION_MS, TOAST_ERROR_MIN_DURATION_MS, DOUBLE_CLICK_CLEANUP_MS, NUDGE_MERGE_MS, ELEMENT_TYPE_MAP } from './app/constants.js';
import { installAppModules } from './app/index.js';

// ═════════════════════════════════════════════════════════
// Application Singleton
// ═════════════════════════════════════════════════════════
export class App {
    constructor() {
        // ── State ───────────────────────────────────────
        this.elements = [];
        this.currentColor = '#e0e0e0';
        this._edgePreview = null;      // { x1,y1,x2,y2 } for live graph-edge feedback
        this._isPanning = false;
        this._activePointerId = null;
        this._isCreating = false;      // drawing a new shape
        this._createStart = null;      // { wx, wy }
        this._creatingElement = null;
        this._lastPanScreen = null;    // { sx, sy }
        this._textEditing = null;      // element being text-edited
        this._inlineEdit = null;
        this._matrixCellSelection = null;
        this._markdownDialogCancel = null;
        this._markdownDialogConfirm = null;
        this._markdownDialogClose = null;
        this._markdownSession = null;  // open Markdown editor (js/app/MarkdownEditor.js)
        this._pendingElementDialogElement = null;
        this._elementEdit = null;      // the open data editor (js/app/DataEditor.js)
        this._nodeDrag = null;         // graph node being dragged (js/app/StructureEditor.js)
        this.tools = createToolRegistry();   // pluggable tools: pen, eraser, plugins (js/tools/)
        this._snapPreview = null;      // connection-port snap while dragging a line endpoint
        this._creatingTool = null;     // tool of the shape currently being drag-created
        this._tempRightClickTool = null; // tool to restore after a right-button pan / select
        this._spaceHeld = false;       // Space held down = temporary pan tool
        this._prevTool = null;         // tool to restore when Space is released
        this._releaseSettingsModal = null;
        this._clipboard = null;        // copied element data for Ctrl+V
        this._ctxTarget = null;        // element under the open context menu
        this._pointerDownScreen = null; // { sx, sy } of the active pointer's pointerdown
        this._pointers = new Map();    // active touch pointers: id -> { sx, sy }
        this._pinch = null;            // two-finger pinch/pan gesture state
        this._ignoreLostCapture = new Set(); // pointer ids whose capture we released ourselves
        this._uiRefreshFrame = 0;      // pending rAF handle for throttled UI refresh
        this._recentCreations = [];    // { command, time } of tool-created elements (double-click cleanup)
        this._cameraCloudTimer = null;

        // ── Canvas Setup ────────────────────────────────
        this.canvas = document.getElementById('main-canvas');
        this.ctx = this.canvas.getContext('2d');
        this._resizeCanvas();

        // ── Subsystems ──────────────────────────────────
        this.camera = new Camera();
        this.grid = new Grid();
        this.selectionManager = new SelectionManager(this);
        this.layerManager = new LayerManager(this);
        this.transform = new Transform(this);
        
        // Restore the local board before the cloud-board controller is attached.
        
        this.history = new History(this);
        this.renderer = new Renderer(this.canvas, this.ctx, this.camera, this.grid, this);

        // ── UI Components ───────────────────────────────
        this.toolbar = new Toolbar(this);
        this.propertyPanel = new PropertyPanel(this);
        this.toolOptions = new ToolOptions(this);
        this.algorithmPlayer = new AlgorithmPlayer(this);
        this.commandPalette = new CommandPalette(this);
        this.layerPanel = new LayerPanel(this);
        initInterface(this);
        this._bindEmptyHint();

        // ── Bind Events ─────────────────────────────────
        // ── Settings ────────────────────────────────────
        this.settings = {
            showGrid: true,
            snapGuides: true,
            gridSpacing: 40,
            defaultPenSize: 2,
            defaultPenSmoothing: 3,
            defaultStrokeWidth: 2,
            defaultPenOpacity: 1,
            defaultEraserSize: 16
        };
        this._loadSettings();

        this._initCamera();
        
        window.appInstance = this;
        this._bindMouse();
        this.brushCursor = new BrushCursor(this);
        this._bindWheel();
        this._bindKeyboard();
        this._bindMatrixClipboard();
        
        // Ensure web fonts are fully loaded before rendering
        if (document.fonts?.ready) {
            const refreshFonts = () => {
                clearCanvasTextCaches();
                const resized = [];
                for (const el of this.elements) if (el.type === 'text') {
                    el.autoSize(this.ctx);
                    resized.push(el.id);
                }
                if (resized.length) this._updateConnectedLines(resized);
                if (this._textEditing) this._updateTextEditingOverlay();
                this.renderer.markDirty();
            };
            document.fonts.ready.then(refreshFonts);
            document.fonts.addEventListener('loadingdone', refreshFonts);
        }
        this._bindTopBar();
        this._bindContextMenu();
        this._bindCopyAsInput();
        this._bindResize();
        this._bindSettings();

        // ── Start Render Loop ───────────────────────────
        this.renderer.start();
        this._updateZoomDisplay();

        // ── Autosave ─────────────────────────────────────
        this._autosaveTimer = null;
        this._skipAutosave = false;
        this._autosaveFailed = false;
        this.autosaveStore = new AutosaveStore();
        this.localBoards = new LocalBoardIndex();
        this.autosaveKey = this.localBoards.keyOf(this.localBoards.currentId);
        this._tryLoadAutosave();
        this._updateHistoryButtons();
        this.cloudBoards = new CloudBoards(this);
        this._bindLocalBoards();
        this._initBackup();
        // Paste / drag & drop / "匯入" dialog / window.CPWhiteboard (js/import/).
        Promise.resolve(this.restoring).then(() => installImport(this))
            .catch(error => console.error('[import] setup failed', error));

        this._fetchGitHubVersion();
    }

    // ═════════════════════════════════════════════════════
    // GitHub Version Tracking
    // ═════════════════════════════════════════════════════
    async _fetchGitHubVersion() {
        const display = document.getElementById('settings-version-display');
        if (!display) return;
        try {
            const response = await fetch('https://api.github.com/repos/Friedturtleee/Whiteboard/tags');
            if (response.ok) {
                const data = await response.json();
                if (data.length > 0) {
                    const latestTag = data[0].name;
                    display.textContent = `CP WhiteBoard ${latestTag}`;
                    
                    // Keep the GitHub URL for clicking
                    display.style.cursor = 'pointer';
                    display.style.textDecoration = 'underline';
                    display.addEventListener('click', () => {
                        window.open(`https://github.com/Friedturtleee/Whiteboard/releases/tag/${latestTag}`, '_blank', 'noopener,noreferrer');
                    });
                } else {
                    display.textContent = 'CP WhiteBoard (Local)';
                }
            } else {
                display.textContent = 'CP WhiteBoard (Local)';
            }
        } catch (e) {
            display.textContent = 'CP WhiteBoard (Local)';
        }
    }

    // ═════════════════════════════════════════════════════
    // Canvas Sizing (HiDPI)
    // ═════════════════════════════════════════════════════
    _resizeCanvas() {
        const dpr = window.devicePixelRatio || 1;
        const w = this.canvas.clientWidth;
        const h = this.canvas.clientHeight;
        if (w > 0 && h > 0) {
            this.canvas.width = w * dpr;
            this.canvas.height = h * dpr;
        }
    }

    _initCamera() {
        const hw = this.canvas.clientWidth / (2 * this.camera.zoom);
        const hh = this.canvas.clientHeight / (2 * this.camera.zoom);
        this.camera.x = -hw;
        this.camera.y = -hh;
    }

    _bindResize() {
        window.addEventListener('resize', () => {
            this._finishInlineEditing();
            this._resizeCanvas();
            if (this._textEditing) this._updateTextEditingOverlay();
            this.renderer.markDirty();
        });
    }

    // ═════════════════════════════════════════════════════
    // Helper – toast notification
    // ═════════════════════════════════════════════════════
    /**
     * Show a toast. Compatible call shapes:
     *   _toast(msg)  _toast(msg, durationMs)  _toast(msg, 'error')  _toast(msg, 'error', durationMs)
     * Errors use role="alert", stay at least TOAST_ERROR_MIN_DURATION_MS and get a close button.
     * durationMs = Infinity keeps the toast until it is dismissed. Returns the toast element.
     */
    _toast(msg, durationOrType = TOAST_DURATION_MS, typeOrDuration) {
        let type = 'info';
        let duration = TOAST_DURATION_MS;
        for (const arg of [durationOrType, typeOrDuration]) {
            if (typeof arg === 'string') type = arg;
            else if (typeof arg === 'number' && !Number.isNaN(arg)) duration = arg;
        }
        const isError = type === 'error';
        if (isError) duration = Math.max(duration, TOAST_ERROR_MIN_DURATION_MS);
        const persistent = !Number.isFinite(duration);

        let region = document.getElementById('toast-region');
        if (!region) {
            region = document.createElement('div');
            region.id = 'toast-region';
            region.setAttribute('role', 'status');
            region.setAttribute('aria-live', 'polite');
            document.body.appendChild(region);
        }
        const t = document.createElement('div');
        t.className = isError ? 'toast toast-error' : 'toast';
        if (isError) t.setAttribute('role', 'alert');
        t.style.pointerEvents = 'auto';   // the region itself ignores the pointer
        t.style.cursor = 'pointer';
        const text = document.createElement('span');
        text.textContent = msg;
        t.appendChild(text);
        if (isError) {
            t.style.borderColor = '#e57373';
            const close = document.createElement('button');
            close.type = 'button';
            close.textContent = '×';
            close.setAttribute('aria-label', '關閉通知');
            close.style.cssText = 'margin-left:10px;background:none;border:0;color:inherit;cursor:pointer;font-size:14px;line-height:1;padding:0 2px;';
            t.appendChild(close);
        }
        let timer = null;
        const dismiss = () => { clearTimeout(timer); t.remove(); };
        t.addEventListener('click', dismiss);
        if (persistent) t.style.animation = 'toastSlideIn 0.2s ease';
        else t.style.setProperty('--toast-duration', `${duration}ms`);
        region.appendChild(t);
        while (region.children.length > 3) region.firstElementChild.remove();
        if (!persistent) timer = setTimeout(dismiss, duration + 300);
        return t;
    }

    // ═════════════════════════════════════════════════════
    // Top Bar Buttons
    // ═════════════════════════════════════════════════════
    _bindTopBar() {
        const $ = id => document.getElementById(id);

        $('btn-undo')?.addEventListener('click', () => { this.history.undo(); this._refreshUI(); });
        $('btn-redo')?.addEventListener('click', () => { this.history.redo(); this._refreshUI(); });
        $('btn-fit-view')?.addEventListener('click', () => this._fitView());

        $('btn-zoom-in')?.addEventListener('click', () => this._zoomStep(1));
        $('btn-zoom-out')?.addEventListener('click', () => this._zoomStep(-1));
        // Reset is a snap back (instant), unlike the stepped zoom buttons.
        $('zoom-display')?.addEventListener('click', () => this._zoomStep(0, DEFAULT_ZOOM, { animate: false }));

        $('btn-export-json')?.addEventListener('click', () => Serializer.exportJSON(this));
        this._bindImageExport();
        this._bindArrange();
        $('btn-cloud-boards')?.addEventListener('click', () => this.cloudBoards?.openPanel());
        $('btn-import-json')?.addEventListener('click', () => $('json-file-input').click());
        $('btn-settings')?.addEventListener('click', () => {
            const modal = document.getElementById('settings-modal');
            if (!modal) return;
            if (modal.classList.contains('open')) this._closeSettings();
            else {
                this._syncSettingsUI();
                modal.classList.add('open');
                this._releaseSettingsModal = bindModal(document.getElementById('settings-panel'), {
                    onCancel: () => this._closeSettings(),
                    initialFocus: document.getElementById('settings-close')
                });
            }
        });
        $('json-file-input')?.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;
            if (this.cloudBoards?.isCloudBoard) {
                this._toast('請先返回本機白板，再匯入 JSON，以免覆蓋尚未同步的內容。');
                e.target.value = '';
                return;
            }
            // A backup of several boards adds them; it never replaces anything.
            if (await this._restoreIfBackup(file)) { e.target.value = ''; return; }
            // Import replaces the whole board (and clears undo history).
            if (this.elements.length > 0 &&
                !confirm('匯入 JSON 會取代目前白板的所有內容，且無法復原。要繼續嗎？')) {
                e.target.value = '';
                return;
            }
            try {
                this._skipAutosave = true;  // prevent immediate re-save during import
                // loadJSONData validates off-canvas first, so a failure keeps the current board.
                await Serializer.importJSON(this, file);
            } catch (err) {
                this._skipAutosave = false;
                this._toast('匯入失敗：' + err.message, 'error');
                e.target.value = '';
                return;
            }
            this._skipAutosave = false;
            // Importing is an explicit user action: it may replace a locked (corrupt) autosave.
            this.autosaveStore.unlock(this.autosaveKey);
            this._refreshUI();
            // Overwrite the key in place (no removeItem first) so a failed write
            // leaves the previous autosave intact.
            const saved = this._flushAutosave();
            if (saved) this._toast('已匯入');
            else this._toast('匯入完成，但自動儲存失敗。請立即匯出 JSON。', 'error');
            e.target.value = '';
        });
    }

    // ═════════════════════════════════════════════════════
    // Refresh UI panels after state change
    // ═════════════════════════════════════════════════════
    _refreshUI() {
        if (this._uiRefreshFrame) {
            (globalThis.cancelAnimationFrame || clearTimeout)(this._uiRefreshFrame);
            this._uiRefreshFrame = 0;
        }
        this._updatePanels();
        this._autosave();
    }

    /** Refresh panels / zoom label / canvas without scheduling a save. */
    _updatePanels() {
        this.propertyPanel.update();
        this._updateMarkControls();
        this.propertyPanel.place();
        this.layerPanel.update();
        this._updateEmptyHint();
        this._updateZoomDisplay();
        this._updateHistoryButtons();
        this.renderer.markDirty();
    }

    // Empty-board welcome: shown while the board has no elements and Select is the active tool.
    _bindEmptyHint() {
        document.getElementById('btn-example')?.addEventListener('click', () => this._addExample());
        document.querySelectorAll('#empty-hint [data-create]').forEach(button => {
            button.addEventListener('click', () => {
                if (this.cloudBoards?.isReadOnly) return;
                const { x, y } = this.camera.screenToWorld(this.canvas.clientWidth / 2, this.canvas.clientHeight / 2);
                const type = button.dataset.create;
                if (type === 'tree' || type === 'graph') this._createGraph(x, y);
                else this._createDataStructure(type, x - 60, y - 60);
            });
        });
        this._updateEmptyHint();
    }

    _updateEmptyHint() {
        const hint = document.getElementById('empty-hint');
        if (!hint) return;
        const show = this.elements.length === 0 && this.toolbar?.currentTool === 'select' &&
            !this.cloudBoards?.isReadOnly;
        if (hint.hidden === show) hint.hidden = !show;
    }

    /** rAF-throttled panel refresh for pointermove (drag / resize / rotate). Never saves. */
    _scheduleUIRefresh() {
        if (this._uiRefreshFrame) return;
        const raf = globalThis.requestAnimationFrame || (fn => setTimeout(fn, 16));
        this._uiRefreshFrame = raf(() => {
            this._uiRefreshFrame = 0;
            this._updatePanels();
        });
    }

    _updateHistoryButtons() {
        // Cloud boards drive these buttons from the shared undo manager.
        if (this.cloudBoards?.isCloudBoard || !this.history) return;
        const readOnly = Boolean(this.cloudBoards?.isReadOnly);
        const undo = document.getElementById('btn-undo');
        const redo = document.getElementById('btn-redo');
        if (undo) undo.disabled = readOnly || this.history.undoStack.length === 0;
        if (redo) redo.disabled = readOnly || this.history.redoStack.length === 0;
    }

    // ═════════════════════════════════════════════════════
    // Screen ↔ World helpers
    // ═════════════════════════════════════════════════════
    _screenPos(e) {
        const r = this.canvas.getBoundingClientRect();
        return { sx: e.clientX - r.left, sy: e.clientY - r.top };
    }

    _worldPos(e) {
        const { sx, sy } = this._screenPos(e);
        return this.camera.screenToWorld(sx, sy);
    }

    // ═════════════════════════════════════════════════════
    // Mouse Events
    // ═════════════════════════════════════════════════════
    _bindMouse() {
        // Grabbing the canvas stops a running zoom/fit animation where it is.
        this.canvas.addEventListener('pointerdown', () => this._cancelCameraAnimation(), true);
        // Runs before _onDoubleClick: a double-click whose first click just dropped a default-size
        // shape (and returned to Select) removes that shape, then edits whatever is underneath.
        this.canvas.addEventListener('dblclick', () => this._discardClickCreatedShape(), true);
        // When this press opened the inline text editor (Text tool), the browser's default mousedown
        // would focus the canvas, blur the editor and commit "Text" before the user can type.
        this.canvas.addEventListener('mousedown', e => {
            const overlay = document.getElementById('text-edit-overlay');
            if (this._textEditing && overlay && document.activeElement === overlay) e.preventDefault();
            // Likewise keep typing in an open editor panel after panning or clicking the board.
            if (getOpenSidePanel()?.root.contains(document.activeElement)) e.preventDefault();
        });
        // Linux pastes the selection on a middle click; panning must not paste into an open editor.
        for (const type of ['mouseup', 'auxclick']) {
            this.canvas.addEventListener(type, e => { if (e.button === 1) e.preventDefault(); });
        }
        this.canvas.addEventListener('pointerdown', e => this._onPointerDown(e));
        this.canvas.addEventListener('pointermove', e => this._onPointerMove(e));
        this.canvas.addEventListener('pointerup',   e => this._onPointerUp(e));
        this.canvas.addEventListener('pointercancel', e => {
            this._endTouchPointer(e.pointerId);
            this._cancelPointerInteraction(e.pointerId);
        });
        this.canvas.addEventListener('lostpointercapture', e => {
            // Capture we released ourselves on pointerup/cancel is not a lost drag.
            if (this._ignoreLostCapture.delete(e.pointerId)) return;
            this._cancelPointerInteraction(e.pointerId);
        });
        this.canvas.addEventListener('dblclick',     e => this._onDoubleClick(e));

        // Custom context menu (replaces browser default)
        this.canvas.addEventListener('contextmenu', e => this._showContextMenu(e));
    }

    // ────────── Pointer Down ────────────────────────────
    _onPointerDown(e) {
        // Two touch pointers = pinch zoom + pan (allowed on read-only boards too).
        if (e.pointerType === 'touch') {
            const { sx, sy } = this._screenPos(e);
            this._pointers.set(e.pointerId, { sx, sy });
            if (this._pointers.size >= 2) {
                this._beginPinch();
                return;
            }
        }
        if (this._pinch) return;
        if (this.cloudBoards?.isReadOnly && this.toolbar.currentTool !== 'pan' && e.button !== 1) return;
        if (this._activePointerId !== null) return;
        this._activePointerId = e.pointerId;
        try { this.canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
        const { sx, sy } = this._screenPos(e);
        this._pointerDownScreen = { sx, sy };
        const { x: wx, y: wy } = this._worldPos(e);
        const tool = this.toolbar.currentTool;

        // ── Finish any text editing ────────────────
        this._finishTextEditing();

        // ── An open editor panel: a click beside its element keeps the result and closes it ──
        if (e.button === 0 && tool !== 'pan' && getOpenSidePanel() &&
            HitTest.hitTestAll(this.elements, wx, wy, this.camera) !== this._pendingElementDialogElement) {
            const justOpened = this._panelOpenedAt && Date.now() - this._panelOpenedAt < DOUBLE_CLICK_CLEANUP_MS;
            if (justOpened || !getOpenSidePanel().confirm()) return;
        }

        // ── Pan tool or middle button ──────────────
        if (tool === 'pan' || e.button === 1) {
            this._isPanning = true;
            this._lastPanScreen = { sx, sy };
            this.canvas.style.cursor = 'grabbing';
            return;
        }

        // ── Right click context ────────────────────
        if (e.button === 2) {
            const hit = HitTest.hitTestAll(this.elements, wx, wy, this.camera);
            if (!hit) {
                // Right click on empty canvas: temporarily toggle between Select and Pan
                this._tempRightClickTool = tool;
                if (tool === 'select') {
                    this.toolbar.setTool('pan');
                    this._isPanning = true;
                    this._lastPanScreen = { sx, sy };
                    this.canvas.style.cursor = 'grabbing';
                } else if (tool === 'pan') {
                    this.toolbar.setTool('select');
                    // Immediately start rubber band for selection
                    this.selectionManager.clear();
                    this.selectionManager.startRubberBand(wx, wy);
                    this._refreshUI();
                }
                return;
            }
            // On an object the contextmenu event does the work. Let go of the pointer: WebKit may never send the
            // pointerup, and with the capture still held the menu could not be clicked.
            this._releaseCapture(e.pointerId);
            this._activePointerId = null;
            return;
        }

        // ── Marking nodes / edges of the selected graph ─
        if (tool === 'select' && this._markAt(wx, wy)) return;

        // ── Pluggable tools (pen, eraser, plugins) ─
        if (e.button !== 2 && this.tools.pointerDown(this, e, { x: wx, y: wy }, tool)) return;

        // ── Select tool ────────────────────────────
        if (tool === 'select') {
            this._handleSelectDown(wx, wy, e);
            return;
        }

        // ── Drawing tools: shapes / lines / arrows ─
        if (['rectangle', 'circle', 'line', 'arrow'].includes(tool)) {
            this._startCreating(tool, wx, wy, sx, sy);
            return;
        }

        // ── Text tool ──────────────────────────────
        if (tool === 'text') {
            this._createTextAt(wx, wy);
            this.toolbar.finishCreation();
            return;
        }

        // ── Markdown tool ───────────────────────────
        if (tool === 'markdown') {
            this._createMarkdown(wx, wy);
            return;
        }

        // ── Data structures: drag to size ──
        if (['matrix', 'stack', 'queue'].includes(tool)) {
            this._startCreating(tool, wx, wy, sx, sy);
            return;
        }

        // ── Graph / tree: the editor opens right away ──
        if (tool === 'graph' || tool === 'tree') {
            this._createGraph(wx, wy);
            return;
        }

    }

    // ────────── Pointer Move ────────────────────────────
    _onPointerMove(e) {
        if (e.pointerType === 'touch' && this._pointers.has(e.pointerId)) {
            this._pointers.set(e.pointerId, this._screenPos(e));
            if (this._pinch) {
                this._updatePinch();
                return;
            }
        }
        if (this._pinch) return;
        if (this._activePointerId !== null && e.pointerId !== this._activePointerId) return;
        if (this._tempRightClickTool && e.pointerType === 'mouse' && e.buttons === 0) {
            this._endRightDrag(e);             // the release was swallowed (see _onPointerDown)
            this._activePointerId = null;
            return;
        }
        const { sx, sy } = this._screenPos(e);
        const { x: wx, y: wy } = this._worldPos(e);

        // ── Panning (saved once on pointerup, not per move) ──
        if (this._isPanning) {
            const dx = sx - this._lastPanScreen.sx;
            const dy = sy - this._lastPanScreen.sy;
            this.camera.pan(dx, dy);
            this._lastPanScreen = { sx, sy };
            this._updateZoomDisplay();
            this.renderer.markDirty();
            return;
        }

        // ── Pluggable tool gesture (pen, eraser…) ────
        if (this.tools.pointerMove(this, e, { x: wx, y: wy })) return;

        // ── Creating shape ─────────────────────────
        if (this._isCreating && this._creatingElement) {
            this.canvas.style.cursor = 'crosshair';
            this._updateCreating(wx, wy, e.shiftKey);
            return;
        }

        // ── Dragging a graph node ──────────────────
        if (this._nodeDrag) {
            const start = this._pointerDownScreen;
            if (this._nodeDrag.started || Math.hypot(sx - start.sx, sy - start.sy) >= DRAG_START_THRESHOLD_PX) this._moveNodeDrag(wx, wy);
            return;
        }

        // ── Transform (drag / resize / rotate) ─────
        if (this._matrixCellSelection) {
            this._updateMatrixCellSelection(wx, wy);
            return;
        }
        if (this.transform.mode === 'endpoint') {
            this._dragLineEnd(wx, wy, e.shiftKey);
            return;
        }
        if (this.transform.mode) {
            // A click (or the first click of a double-click) with a little hand jitter must not
            // nudge the object and leave a pointless "Move" in the undo history.
            if (this.transform.mode === 'drag' && !this._dragStarted) {
                const start = this._pointerDownScreen;
                if (start && Math.hypot(sx - start.sx, sy - start.sy) < DRAG_START_THRESHOLD_PX) return;
                this._dragStarted = true;
            }
            this.transform.update(wx, wy, e.shiftKey,
                this.settings.snapGuides && !e.altKey && !e.ctrlKey && !e.metaKey);
            this._followTransform();
            // Panels refresh at most once per frame; the save happens on pointerup.
            this._scheduleUIRefresh();
            return;
        }

        // ── Rubber-band selection ──────────────────
        if (this.selectionManager.rubberBand) {
            this.selectionManager.updateRubberBand(wx, wy);
            return;
        }

        // ── Edge preview for graph ─────────────────
        if (this._edgePreview) {
            this._edgePreview.x2 = wx;
            this._edgePreview.y2 = wy;
            this.renderer.markDirty();
            return;
        }

        // ── Cursor hint (hover) ────────────────────
        this._updateCursorHover(wx, wy);
        this._hoverLineSnap(wx, wy);
    }

    // ────────── Pointer Up ──────────────────────────────
    _onPointerUp(e) {
        if (e.pointerType === 'touch') {
            const wasPinching = Boolean(this._pinch);
            this._endTouchPointer(e.pointerId);
            if (wasPinching) return;
        }
        if (this._activePointerId !== null && e.pointerId !== this._activePointerId) return;
        try {
            this._finishPointerUp(e);
        } finally {
            if (this._activePointerId === e.pointerId) this._activePointerId = null;
        }
        this.propertyPanel?.place();        // a dragged object may have ended up behind the panel
    }

    /** Back from the temporary tool of a right-button drag on empty canvas. */
    _endRightDrag(e) {
        this._releaseCapture(e.pointerId);
        this.toolbar.setTool(this._tempRightClickTool);
        this._tempRightClickTool = null;
        if (this._isPanning) {
            this._isPanning = false;
            this._lastPanScreen = null;
            this.canvas.style.cursor = '';
            this._autosave({ camera: true });
        }
        if (this.selectionManager.rubberBand) {
            this._finishRubberBand(e);
            this._refreshUI();
            this.canvas.style.cursor = '';
        }
    }

    _finishPointerUp(e) {
        const { x: wx, y: wy } = this._worldPos(e);
        if (this._matrixCellSelection) {
            this._updateMatrixCellSelection(wx, wy);
            this._matrixCellSelection = null;
            this.canvas.style.cursor = '';
        }
        this._releaseCapture(e.pointerId);

        // ── Revert temporary right-click tool toggle ──
        if (e.button === 2 && this._tempRightClickTool) {
            this._endRightDrag(e);
            return;
        }

        // ── Finish panning ─────────────────────────
        if (this._isPanning) {
            this._isPanning = false;
            this._lastPanScreen = null;
            this.canvas.style.cursor = '';
            this._autosave({ camera: true });
            return;
        }

        // ── Finish a pluggable tool gesture ────────
        if (this.tools.pointerUp(this, e, { x: wx, y: wy })) return;

        // ── Finish creating shape ──────────────────
        if (this._isCreating && this._creatingElement) {
            const { sx, sy } = this._screenPos(e);
            this._finishCreating(wx, wy, e.shiftKey, sx, sy);
            return;
        }

        if (this._nodeDrag) {
            this._finishNodeDrag();
            return;
        }

        // ── Finish transform ───────────────────────
        if (this.transform.mode) {
            const info = this.transform.finish();
            if (info && this._elementEdit) {
                // Moving the element being edited belongs to that edit, not to the history.
                this._elementEdit.moved = true;
                this._updateConnectedLines([this._elementEdit.element.id]);
            } else if (info) {
                if (info.mode === 'endpoint') {
                    const el = info.element;
                    const snap = this._snapPreview;
                    const originalEndpoint = info._worldEndpoints[info.epIndex];
                    if (snap) {
                        // Snap endpoint to connection port
                        const ep = info._ep;
                        if (typeof el.setEndpointWorld === 'function') {
                            el.setEndpointWorld(info.epIndex, snap);
                        } else if (info.epIndex === 0) {
                            el.x = snap.x; el.y = snap.y;
                            el.width  = ep.p2x - snap.x;
                            el.height = ep.p2y - snap.y;
                        } else {
                            el.x = ep.p1x; el.y = ep.p1y;
                            el.width  = snap.x - ep.p1x;
                            el.height = snap.y - ep.p1y;
                        }
                        el.connections[info.epIndex === 0 ? 'p1' : 'p2'] = {
                            elementId: snap.elementId, portId: snap.portId
                        };
                    } else {
                        const currentEndpoint = el.getEndpointWorld?.(info.epIndex) ??
                            (info.epIndex === 0
                                ? { x: el.x, y: el.y }
                                : { x: el.x + el.width, y: el.y + el.height });
                        el.connections[info.epIndex === 0 ? 'p1' : 'p2'] = null;
                        if (Math.hypot(currentEndpoint.x - originalEndpoint.x,
                            currentEndpoint.y - originalEndpoint.y) < 1e-7) {
                            el.connections.p1 = info._connections.p1 ? { ...info._connections.p1 } : null;
                            el.connections.p2 = info._connections.p2 ? { ...info._connections.p2 } : null;
                        }
                    }

                    const fromState = {
                        x: info._ep.p1x,
                        y: info._ep.p1y,
                        width: info._ep.p2x - info._ep.p1x,
                        height: info._ep.p2y - info._ep.p1y,
                        connections: info._connections
                    };
                    const toState = {
                        x: el.x,
                        y: el.y,
                        width: el.width,
                        height: el.height,
                        connections: {
                            p1: el.connections.p1 ? { ...el.connections.p1 } : null,
                            p2: el.connections.p2 ? { ...el.connections.p2 } : null
                        }
                    };
                    const sameConnection = (a, b) => a === b || Boolean(a && b &&
                        a.elementId === b.elementId && a.portId === b.portId);
                    const changed = fromState.x !== toState.x || fromState.y !== toState.y ||
                        fromState.width !== toState.width || fromState.height !== toState.height ||
                        !sameConnection(fromState.connections.p1, toState.connections.p1) ||
                        !sameConnection(fromState.connections.p2, toState.connections.p2);
                    const applyEndpoint = state => {
                        el.x = state.x;
                        el.y = state.y;
                        el.width = state.width;
                        el.height = state.height;
                        el.connections.p1 = state.connections.p1 ? { ...state.connections.p1 } : null;
                        el.connections.p2 = state.connections.p2 ? { ...state.connections.p2 } : null;
                        this._updateConnectedLines([el.id]);
                    };
                    if (changed) {
                        this.history.push({
                            description: 'Move line endpoint',
                            undo: () => applyEndpoint(fromState),
                            redo: () => applyEndpoint(toState)
                        });
                    }
                    this._snapPreview = null;
                    this._updateConnectedLines([el.id]);
                    this.renderer.markDirty();
                }
                if (info.mode === 'drag') {
                    const moves = info.elements.filter(m =>
                        m.fromX !== m.toX || m.fromY !== m.toY
                    );
                    if (!this._dragStarted && !e.shiftKey && info.elements.length === 1) {
                        this._toggleMarkdownTask(info.elements[0].el, wx, wy);
                    }
                    // A click (no drag) inside a multi-selection narrows it to the clicked object.
                    if (!this._dragStarted && !e.shiftKey && !e.ctrlKey && !e.metaKey && info.elements.length > 1) {
                        const clicked = HitTest.hitTestAll(this.elements, wx, wy, this.camera);
                        if (clicked) this.selectionManager.select(clicked);
                    }
                    if (moves.length) {
                        this._pushMove(moves);
                    }
                }
                if (info.mode === 'resize') {
                    this.history.pushResize(
                        info.element,
                        info.fromBounds,
                        info.toBounds,
                        info.fromPoints,
                        info.toPoints,
                        () => this._updateConnectedLines([info.element.id]),
                        info.fromResizeState,
                        info.toResizeState
                    );
                    this._updateConnectedLines([info.element.id]);
                }
                if (info.mode === 'rotate') {
                    this.history.pushRotate(
                        info.element,
                        info.fromRotation,
                        info.toRotation,
                        () => this._updateConnectedLines([info.element.id])
                    );
                    this._updateConnectedLines([info.element.id]);
                }
            }
            this._refreshUI();
            return;
        }

        // ── Finish rubber-band selection ───────────
        if (this.selectionManager.rubberBand) {
            this._finishRubberBand(e);
            this._refreshUI();
            return;
        }

        // ── Finish edge creation ───────────────────
        if (this._edgePreview) {
            this._finishEdgeCreation(wx, wy);
            return;
        }
    }

    // ═════════════════════════════════════════════════════
    // Double Click
    // ═════════════════════════════════════════════════════
    _cancelPointerInteraction(pointerId = null, { preserveCreatedElements = false } = {}) {
        if (pointerId !== null && this._activePointerId !== null &&
            pointerId !== this._activePointerId) return;
        const hasActiveInteraction = this._isPanning || this.tools.active || this._isCreating ||
            this.transform.mode || this.selectionManager.rubberBand || this._edgePreview ||
            this._tempRightClickTool || this._matrixCellSelection || this._nodeDrag;
        if (!hasActiveInteraction) {
            const activePointerId = this._activePointerId;
            this._activePointerId = null;
            this._releaseCapture(activePointerId);
            return;
        }

        if (this._tempRightClickTool) {
            this.toolbar.setTool(this._tempRightClickTool);
            this._tempRightClickTool = null;
        }
        this._isPanning = false;
        this._lastPanScreen = null;
        this.canvas.style.cursor = '';

        if (this.tools.active) {
            // preserveCreatedElements: keep a half-drawn stroke by finishing it instead of dropping it.
            if (preserveCreatedElements && this.tools.active.id === 'pen') {
                this.tools.pointerUp(this, { shiftKey: false }, null);
            } else {
                this.tools.cancel(this);
            }
        }

        if (this._isCreating && this._creatingElement && !preserveCreatedElements) {
            const index = this.elements.indexOf(this._creatingElement);
            if (index >= 0) this.elements.splice(index, 1);
        }
        this._isCreating = false;
        this._creatingElement = null;
        this._createStart = null;
        this._creatingTool = null;

        this._cancelTransform();
        this._finishNodeDrag({ cancel: true });
        if (this.selectionManager.rubberBand) this.selectionManager.rubberBand = null;
        this._edgePreview = null;
        this._matrixCellSelection = null;
        this._snapPreview = null;
        const activePointerId = this._activePointerId;
        this._activePointerId = null;
        this._releaseCapture(activePointerId);
        this.layerManager._reindex();
        this._refreshUI();
    }

    /** Whether the pointer is in the middle of drawing or changing something (not panning or selecting). */
    _gestureActive() {
        return Boolean(this.tools?.active || this._isCreating || this._nodeDrag?.started || this._edgePreview ||
            (this.transform.mode && (this.transform.mode !== 'drag' || this._dragStarted)));
    }

    /** Release pointer capture, remembering it was us so lostpointercapture is not a cancel. */
    _releaseCapture(pointerId) {
        if (pointerId === undefined || pointerId === null) return;
        try {
            const held = this.canvas.hasPointerCapture(pointerId);
            this.canvas.releasePointerCapture(pointerId);
            if (held) this._ignoreLostCapture.add(pointerId);
        } catch { /* pointer already gone */ }
    }

    /** A rubber band shorter than the click threshold is a click: clear selection only. */
    _finishRubberBand(e) {
        const sel = this.selectionManager;
        const start = this._pointerDownScreen;
        const { sx, sy } = this._screenPos(e);
        const moved = start ? Math.hypot(sx - start.sx, sy - start.sy) : Infinity;
        if (moved < RUBBER_BAND_CLICK_THRESHOLD_PX) {
            sel.rubberBand = null;
            if (!e.shiftKey) sel.clear();
            this.renderer.markDirty();
        } else {
            sel.finishRubberBand(e.shiftKey);
        }
    }

    /** Add the freshly pushed "Add" history record to the double-click cleanup list. */
    _pushCreation(el, options) {
        this.history.pushAdd(this, el, options);
        const stack = this.history.undoStack;
        const now = Date.now();
        this._recentCreations = this._recentCreations
            .filter(record => now - record.time < DOUBLE_CLICK_CLEANUP_MS)
            .concat({ command: stack[stack.length - 1], time: now });
    }

    _onDoubleClick(e) {
        if (this.cloudBoards?.isReadOnly) {
            // Visitors cannot edit, but they can step through an algorithm for themselves.
            const { x, y } = this._worldPos(e);
            const graph = HitTest.hitTestAll(this.elements, x, y, this.camera);
            if (['graph', 'matrix'].includes(graph?.type) && !this.algorithmPlayer.isOpen) this.algorithmPlayer.open(graph);
            return;
        }
        if (getOpenSidePanel()) return;
        // Freehand tools: two quick taps are two dots (e.g. a colon), never "leave the tool".
        if (this.toolbar && this.tools.get(this.toolbar.currentTool)?.keepsToolOnDoubleClick) return;
        if (this.toolbar && this.toolbar.currentTool !== 'select') {
            this.toolbar.setTool('select');
            
            // Undo only the creations made by the clicks of this double-click.
            const now = Date.now();
            const recent = new Set(this._recentCreations
                .filter(record => now - record.time < DOUBLE_CLICK_CLEANUP_MS)
                .map(record => record.command));
            this._recentCreations = [];
            const { undoStack, redoStack } = this.history;
            while (undoStack.length > 0) {
                const cmd = undoStack[undoStack.length - 1];
                if (!recent.has(cmd)) break;
                const before = undoStack.length;
                this.history.undo();
                if (undoStack.length === before) break;   // undo was redirected (cloud) or failed
                if (redoStack[redoStack.length - 1] === cmd) redoStack.pop();   // drop it completely
                recent.delete(cmd);
            }

            this._finishTextEditing();

            this.renderer.markDirty();
            this._refreshUI();
            return;
        }

        const { x: wx, y: wy } = this._worldPos(e);
        const hit = HitTest.hitTestAll(this.elements, wx, wy, this.camera);
        if (!hit) return;

        // ── Text element → inline edit ─────────────
        if (hit.type === 'text') {
            this._startTextEditing(hit);
            return;
        }

        // ── Matrix / Stack / Queue → input dialog ──
        if (['matrix', 'stack', 'queue'].includes(hit.type)) {
            // For matrix: check if a specific cell was double-clicked
            if (hit.type === 'matrix' && hit.hitTestCell) {
                const cell = hit.hitTestCell(wx, wy);
                if (cell) {
                    const key = `${cell.row},${cell.col}`;
                    if (hit.selectedCells?.size > 1 && hit.selectedCells.has(key)) {
                        this._editSelectedMatrixCells(hit);
                        return;
                    }
                    this._editMatrixCell(hit, cell.row, cell.col);
                    return;
                }
            }
            // Stack and queue cells can be edited in place without reopening
            // the full data input dialog.
            if ((hit.type === 'stack' || hit.type === 'queue') && hit.hitTestItem) {
                const index = hit.hitTestItem(wx, wy);
                if (index >= 0) {
                    this._editSequenceItem(hit, index);
                    return;
                }
            }
            this._showDataStructureDialog(hit);
            return;
        }

        // ── Tree → check if node hit first for inline edit, else input dialog ────
        if (hit.type === 'tree') {
            if (hit.root) {
                const treeNode = hit.hitTestNode(wx, wy);
                if (treeNode) {
                    this._editTreeNodeValue(hit, treeNode, wx, wy);
                    return;
                }
                const edgeNode = hit.hitTestEdgeNode(wx, wy);
                if (edgeNode) {
                    this._editTreeEdgeWeight(hit, edgeNode);
                    return;
                }
            }
            this._showGraphDialog(hit);
            return;
        }

        // ── Graph → rename a node, set a weight, or open the editor ──
        if (hit.type === 'graph') {
            if (!this._editGraphAt(hit, wx, wy)) this._showGraphDialog(hit);
            return;
        }

        // ── Markdown → side-panel editor ───────────
        if (hit.type === 'markdown') {
            if (hit.hitTestTask(wx, wy) < 0) this._showMarkdownDialog(hit);
            return;
        }
    }

    // ═════════════════════════════════════════════════════
    // Select Tool – mousedown logic
    // ═════════════════════════════════════════════════════
    _handleSelectDown(wx, wy, e) {
        const sel = this.selectionManager;

        // 1) Check handle hit on currently selected single element (hidden while it is being edited)
        if (sel.selectedElements.length === 1 && !this._elementEdit) {
            const el = sel.selectedElements[0];
            const handle = HitTest.hitTestHandles(el, wx, wy, this.camera);
            if (handle) {
                if (handle.type === 'endpoint') {
                    this.transform.startEndpoint(wx, wy, handle.index, el);
                    // Disconnect this endpoint while it is being moved.
                    if (handle.index === 0) el.connections.p1 = null;
                    else                    el.connections.p2 = null;
                    this.canvas.style.cursor = 'crosshair';
                    return;
                }
                if (handle.type === 'resize') {
                    this.transform.startResize(wx, wy, handle.index, el);
                } else if (handle.type === 'rotate') {
                    this.transform.startRotate(wx, wy, el);
                }
                this.canvas.style.cursor = handle.cursor || 'crosshair';
                return;
            }
        }

        // 2) Hit test world elements
        const hit = HitTest.hitTestAll(this.elements, wx, wy, this.camera);

        if (hit) {
            // A cell click should select its matrix and the cell in one step.
            // Otherwise the first click only selects/drags the matrix, which
            // makes Ctrl/Shift multi-cell selection appear broken.
            // Pressing any member of a multi-selection moves all of it, so cells are out of reach then.
            const inGroup = sel.isSelected(hit) && sel.selectedElements.length > 1;
            if (hit.type === 'matrix' && !inGroup && !hit.locked && typeof hit.hitTestCell === 'function') {
                const cell = hit.hitTestCell(wx, wy);
                if (cell) {
                    if (!sel.isSelected(hit)) {
                        if (e.shiftKey || e.ctrlKey || e.metaKey) sel.addToSelection(hit);
                        else {
                            this._clearAllCellSelections();
                            sel.select(hit);
                        }
                    }

                    const key = `${cell.row},${cell.col}`;
                    const initialCells = new Set(hit.selectedCells);
                    const anchor = e.shiftKey && hit._lastCellKey
                        ? hit._lastCellKey.split(',').map(Number) : [cell.row, cell.col];
                    if (e.ctrlKey || e.metaKey) {
                        if (hit.selectedCells.has(key)) hit.selectedCells.delete(key);
                        else hit.selectedCells.add(key);
                    } else if (e.shiftKey && hit._lastCellKey) {
                        const [r0, c0] = hit._lastCellKey.split(',').map(Number);
                        for (let r = Math.min(r0, cell.row); r <= Math.max(r0, cell.row); r++) {
                            for (let c = Math.min(c0, cell.col); c <= Math.max(c0, cell.col); c++) {
                                hit.selectedCells.add(`${r},${c}`);
                            }
                        }
                    } else {
                        // Preserve an existing multi-selection when clicking
                        // inside it, so a double-click can open batch editing.
                        if (!hit.selectedCells.has(key)) hit.selectedCells.clear();
                        hit.selectedCells.add(key);
                    }
                    if (!e.shiftKey || !hit._lastCellKey) hit._lastCellKey = key;
                    hit._activeCellKey = key;
                    this._matrixCellSelection = {
                        element: hit, row: anchor[0], col: anchor[1], endKey: key,
                        baseCells: e.ctrlKey || e.metaKey || e.shiftKey ? initialCells : new Set()
                    };
                    this.canvas.style.cursor = 'cell';
                    this._refreshUI();
                    return;
                }
            }

            // ── Cell / item selection for already-selected data structures ──
            if (sel.isSelected(hit) && !inGroup && ['stack', 'queue'].includes(hit.type)) {
                if ((hit.type === 'stack' || hit.type === 'queue') && typeof hit.hitTestItem === 'function') {
                    const idx = hit.hitTestItem(wx, wy);
                    if (idx >= 0) {
                        if (e.ctrlKey || e.metaKey) {
                            if (hit.selectedIndices.has(idx)) hit.selectedIndices.delete(idx);
                            else hit.selectedIndices.add(idx);
                        } else if (e.shiftKey && hit._lastItemIdx >= 0) {
                            for (let i = Math.min(hit._lastItemIdx, idx); i <= Math.max(hit._lastItemIdx, idx); i++) {
                                hit.selectedIndices.add(i);
                            }
                        } else {
                            hit.selectedIndices.clear();
                            hit.selectedIndices.add(idx);
                        }
                        hit._lastItemIdx = idx;
                        this.renderer.markDirty();
                        if (e.shiftKey || e.ctrlKey || e.metaKey) return;
                        // A plain press goes on to start a drag: a click picks the item, dragging moves the whole.
                    }
                }
            }

            // ── Graph node drag or edge creation ───
            if (hit.type === 'graph' && hit.hitTestNode) {
                const node = hit.hitTestNode(wx, wy);
                if (node) {
                    if (e.altKey) {
                        // Start edge creation
                        const source = hit.toWorldPoint(
                            hit.x + 20 + node.x,
                            hit.y + 20 + node.y
                        );
                        this._edgePreview = {
                            graphElement: hit,
                            sourceNode: node,
                            x1: source.x,
                            y1: source.y,
                            x2: wx, y2: wy
                        };
                        return;
                    }
                    // The first press selects the graph; after that its nodes can be dragged.
                    if (sel.isSelected(hit) && sel.selectedElements.length === 1 && !hit.locked && !e.shiftKey &&
                        this._startNodeDrag(hit, wx, wy)) return;
                }
            }

            // ── Tree node click → toggle selection state ─
            if (hit.type === 'tree' && hit.root) {
                const treeNode = hit.hitTestNode(wx, wy);
                if (treeNode) {
                    if (!treeNode.meta) treeNode.meta = {};
                    treeNode.meta.selected = !treeNode.meta.selected;
                    this.renderer.markDirty();
                }
            }

            // Clear cell selections when switching to a different element
            if (!sel.isSelected(hit) && !e.shiftKey) {
                this._clearAllCellSelections();
            }

            // Shift = add to selection; otherwise replace
            if (e.shiftKey) {
                sel.toggleSelect(hit);
            } else if (!sel.isSelected(hit)) {
                sel.select(hit);
            }

            // Start drag (it only moves once the pointer leaves a small dead zone; see pointermove)
            this._dragStarted = false;
            this.transform.startDrag(wx, wy);
            this.canvas.style.cursor = 'move';
        } else {
            // Click on empty space → clear cell selections and start rubber-band
            this._clearAllCellSelections();
            if (!e.shiftKey) sel.clear();
            sel.startRubberBand(wx, wy);
        }

        this._refreshUI();
    }

    // ═════════════════════════════════════════════════════
    // Cursor hover hint
    // ═════════════════════════════════════════════════════
    _updateCursorHover(wx, wy) {
        if (this.toolbar.currentTool !== 'select') return;

        // Handle hover
        if (this.selectionManager.selectedElements.length === 1) {
            const el = this.selectionManager.selectedElements[0];
            const handle = HitTest.hitTestHandles(el, wx, wy, this.camera);
            if (handle) {
                this.canvas.style.cursor = handle.cursor || 'crosshair';
                return;
            }
        }

        const hit = HitTest.hitTestAll(this.elements, wx, wy, this.camera);
        this.canvas.style.cursor = !hit ? 'default'
            : hit.type === 'markdown' && hit.hitTestTask(wx, wy) >= 0 ? 'pointer' : 'move';
    }

    // ═════════════════════════════════════════════════════
    // Shape Creation (rectangle / circle / line / arrow / matrix / stack / queue)
    // ═════════════════════════════════════════════════════
    _startCreating(tool, wx, wy, screenX = null, screenY = null) {
        this._isCreating = true;
        const screenStart = Number.isFinite(screenX) && Number.isFinite(screenY)
            ? { x: screenX, y: screenY }
            : this.camera.worldToScreen(wx, wy);
        this._createStart = { wx, wy, sx: screenStart.x, sy: screenStart.y };
        this._creatingTool = tool;

        // Build a preview ghost element
        let el;
        if (tool === 'matrix') {
            el = new MatrixElement(wx, wy);
            el.rows = 1; el.cols = 1;
            el._initData(); // resets data and calls _updateSize
        } else if (tool === 'stack') {
            el = new StackElement(wx, wy);
        } else if (tool === 'queue') {
            el = new QueueElement(wx, wy);
        } else {
            el = new ShapeElement(tool, wx, wy, 0, 0);
        }

        this._applyInheritedColor(el);
        if (el.type !== 'text' && el.type !== 'markdown') {
            el.strokeWidth = this.settings.defaultStrokeWidth || 2;
        }
        if (tool === 'line' || tool === 'arrow') this._startLine(el, wx, wy);
        this._creatingElement = el;
        this.elements.push(el);
        this.renderer.markDirty();
    }

    _updateCreating(wx, wy, shiftKey = false) {
        const el = this._creatingElement;
        const start = this._createStart;
        const tool = this._creatingTool;

        let rawW = wx - start.wx;
        let rawH = wy - start.wy;

        if (tool === 'line' || tool === 'arrow') {
            this._drawLineTo(el, wx, wy, shiftKey);
            return;
        }

        // For all other tools: compute bounding rect
        let w = Math.abs(rawW);
        let h = Math.abs(rawH);

        // Shift → force square (or for matrix: snap to equal aspect)
        // The circle tool always keeps a 1:1 box so it stays a true circle while dragging.
        if ((shiftKey || tool === 'circle') && tool !== 'matrix') {
            const side = Math.max(w, h);
            w = side; h = side;
        }

        // Minimum viable size
        const minSize = 20;
        w = Math.max(minSize, w);
        h = Math.max(minSize, h);

        el.x = rawW >= 0 ? start.wx : start.wx - w;
        el.y = rawH >= 0 ? start.wy : start.wy - h;

        if (tool === 'matrix') {
            // Determine rows/cols from drag size, cell size ~40px
            const cellMin = 28, cellMax = 80, cellIdeal = 40;
            el.cols = Math.max(1, Math.round(w / cellIdeal));
            el.rows = Math.max(1, Math.round(h / cellIdeal));
            if (shiftKey) {
                const side = Math.max(el.rows, el.cols);
                el.rows = side; el.cols = side;
            }
            el.cellSize = Math.max(cellMin, Math.min(cellMax,
                Math.min(Math.floor(w / el.cols), Math.floor(h / el.rows))
            ));
            el._initData(); // resizes data array and calls _updateSize
            // Move the element so top-left stays anchored
            el.x = rawW >= 0 ? start.wx : start.wx - el.width;
            el.y = rawH >= 0 ? start.wy : start.wy - el.height;
        } else if (tool === 'stack') {
            el.width = w;
            el.cellHeight = Math.max(24, w - 8);
            el.height = h;
        } else if (tool === 'queue') {
            el.height = h;
            el.cellWidth = Math.max(24, h - 16);
            el.width = w;
        } else {
            // Shape (rectangle, circle, ellipse)
            el.width = w;
            el.height = h;
        }

        this.renderer.markDirty();
    }

    _finishCreating(endWx, endWy, shiftKey = false, screenX = null, screenY = null) {
        const el = this._creatingElement;
        const tool = this._creatingTool;
        const startWx = this._createStart.wx;
        const startWy = this._createStart.wy;

        // Preview elements have minimum/default dimensions before the pointer
        // moves, so their bounds cannot distinguish a click from a drag.
        const screenEnd = Number.isFinite(screenX) && Number.isFinite(screenY)
            ? { x: screenX, y: screenY }
            : this.camera.worldToScreen(endWx, endWy);
        const isDrag = Math.hypot(
            screenEnd.x - this._createStart.sx,
            screenEnd.y - this._createStart.sy
        ) > CREATE_DRAG_THRESHOLD_PX;

        if (!isDrag) {
            // Point click: use default sizes
            if (tool === 'line' || tool === 'arrow') {
                el.width = 150; el.height = 0;
                el.connections.p2 = null;
            } else if (tool === 'matrix') {
                el.x = startWx; el.y = startWy;
                el.rows = 3; el.cols = 3; el.cellSize = 42;
                el._initData(); // resets data and calls _updateSize
            } else if (tool === 'stack') {
                el.x = startWx; el.y = startWy;
                el.width = 80; el.height = 200; el.cellHeight = 72;
            } else if (tool === 'queue') {
                el.x = startWx; el.y = startWy;
                el.width = 300; el.height = 60; el.cellWidth = 44;
            } else if (tool === 'circle') {
                // A plain click must give a true circle, not the 120x80 default used by rectangles.
                el.x = startWx; el.y = startWy;
                el.width = 100; el.height = 100;
            } else {
                el.x = startWx; el.y = startWy;
                el.width = 120; el.height = 80;
            }
        }

        this.layerManager._reindex();
        this._snapPreview = null;
        this._isCreating = false;
        this._creatingElement = null;
        this._createStart = null;
        this._creatingTool = null;

        if (['matrix', 'stack', 'queue'].includes(tool)) {
            this._showDataStructureDialog(el, true);     // recorded in the history when the editor is confirmed
        } else {
            this._pushCreation(el);
            // The new element is selected so it can be adjusted right away (handles, property panel),
            // and the tool returns to Select. With the tool lock on (Q) the tool stays and nothing is
            // selected, so handles never get in the way of the next shape.
            if (this.toolbar.toolLocked) this.selectionManager.clear();
            else this.selectionManager.select(el);
            this._lastClickCreation = !isDrag && !this.toolbar.toolLocked
                ? { command: this.history.undoStack[this.history.undoStack.length - 1], time: Date.now() }
                : null;
            this.toolbar.finishCreation();
        }
        this._refreshUI();
    }

    _deleteElement(el) {
        const idx = this.elements.indexOf(el);
        if (idx >= 0) this.elements.splice(idx, 1);
        this.selectionManager.selectedElements = this.selectionManager.selectedElements.filter(e => e !== el);
        this.layerManager._reindex();
    }

    _discardClickCreatedShape() {
        const record = this._lastClickCreation;
        this._lastClickCreation = null;
        if (!record || Date.now() - record.time > DOUBLE_CLICK_CLEANUP_MS) return false;
        const { undoStack, redoStack } = this.history;
        if (undoStack[undoStack.length - 1] !== record.command) return false;
        this.history.undo();
        if (redoStack[redoStack.length - 1] === record.command) redoStack.pop();
        this._recentCreations = this._recentCreations.filter(item => item.command !== record.command);
        this._refreshUI();
        return true;
    }

    _restoreElementSnapshot(el, snapshot, index) {
        if (!this.elements.includes(el)) {
            this.elements.splice(Math.max(0, Math.min(index, this.elements.length)), 0, el);
        }
        el.deserialize(JSON.parse(JSON.stringify(snapshot)));
        this.layerManager._reindex();
        this._updateConnectedLines([el.id]);
    }

    // ═════════════════════════════════════════════════════
    // Data Structure Cell Selection Helpers
    // ═════════════════════════════════════════════════════

    _getInheritedColor() {
        const selected = this.selectionManager?.selectedElements || [];
        for (let index = selected.length - 1; index >= 0; index--) {
            const color = selected[index]?.color;
            if (typeof color === 'string' && color) return color;
        }
        return this.currentColor || '#e0e0e0';
    }

    _applyInheritedColor(element) {
        if (!element) return;
        element.color = this._getInheritedColor();
        this.currentColor = element.color;
    }

    // ═════════════════════════════════════════════════════
    // Edge Creation (graph — Alt+click node, drag to another)
    // ═════════════════════════════════════════════════════
    _finishEdgeCreation(wx, wy) {
        const ep = this._edgePreview;
        if (!ep) return;
        this._edgePreview = null;

        const graph = ep.graphElement;
        const tgtNode = graph.hitTestNode(wx, wy);
        if (tgtNode && tgtNode !== ep.sourceNode) {
            this._changeGraph(graph, 'Add edge', () => {
                graph.edges.push({ u: ep.sourceNode.id, v: tgtNode.id, w: null, directed: graph.directed });
                graph.syncText();
            });
        }
        this.renderer.markDirty();
    }

    /** Move the selection by (dx, dy) world units; quick repeats merge into one undo step. */
    _nudgeSelection(dx, dy) {
        const movable = this.selectionManager.selectedElements.filter(el => !el.locked && !el.hidden);
        if (!movable.length || this.transform.mode) return false;
        this.transform.startDrag(0, 0);
        if (this.transform.mode !== 'drag') return false;
        this.transform.update(dx, dy);
        const moves = this.transform.finish()?.elements || [];
        const ids = moves.map(move => move.el.id);
        const now = Date.now();
        const session = this._nudgeSession;
        const top = this.history.undoStack[this.history.undoStack.length - 1];
        const sameElements = session && session.moves.length === moves.length &&
            moves.every((move, index) => session.moves[index].el === move.el);
        if (session && top === session.command && sameElements && now - session.time < NUDGE_MERGE_MS &&
            this.history.redoStack.length === 0) {
            moves.forEach((move, index) => Object.assign(session.moves[index], {
                toX: move.toX, toY: move.toY, toPoints: move.toPoints
            }));
            session.time = now;
        } else {
            this._pushMove(moves);
            this._nudgeSession = { command: this.history.undoStack[this.history.undoStack.length - 1], moves, time: now };
        }
        this._updateConnectedLines(ids);
        this._refreshUI();
        return true;
    }

    // ═════════════════════════════════════════════════════
    // Keyboard Shortcuts
    // ═════════════════════════════════════════════════════
    _bindKeyboard() {
        document.addEventListener('keydown', e => {
            if (e.defaultPrevented || e.isComposing || e.target.closest?.('[role="dialog"]')) return;
            // Ignore when typing in inputs
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' ||
                e.target.tagName === 'SELECT' || e.target.isContentEditable) return;
            if ((e.key === 'Delete' || e.key === 'Backspace') &&
                e.target.closest?.('button, [role="button"], a')) return;
            const panel = getOpenSidePanel();
            if (panel && e.key === 'Escape') { e.preventDefault(); panel.cancel(); return; }
            if (panel && (e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); panel.confirm(); return; }
            // While editing, only holding Space to pan keeps working on the board.
            if ((panel || this._pendingElementDialogElement) && e.key !== ' ') return;
            if (this.cloudBoards?.isReadOnly && e.key !== 'Escape') return;

            const ctrl = e.ctrlKey || e.metaKey;
            const key = e.key.toLowerCase();   // Caps Lock must not switch shortcuts off

            if (!ctrl && !e.altKey && e.shiftKey && (e.code === 'Digit1' || e.code === 'Digit2')) {
                e.preventDefault();
                this._fitView(e.code === 'Digit2' ? this.selectionManager.selectedElements : this.elements);
                return;
            }

            const boardKey = e.target === this.canvas || e.target === document || e.target === document.body || e.target === document.documentElement;
            const matrix = boardKey ? this._selectedMatrixWithCells() : null;
            if (boardKey && !this._gestureActive() && this._onSequenceKey(e)) return;
            if (matrix && !this._matrixCellSelection && !e.altKey && this._navigateMatrixCells(matrix, e)) return;
            // Digits and symbols start typing in the selected cells, like a spreadsheet; letters stay tool
            // shortcuts. The key itself lands in the editor, which opens with its old text selected.
            const typesInCell = matrix && startsCellText(e.key);
            if (boardKey && !ctrl && !e.altKey && (e.key === 'Enter' || e.key === 'F2' || typesInCell)) {
                if (matrix) {
                    if (!typesInCell) e.preventDefault();
                    this._cancelPointerInteraction();
                    if (matrix.selectedCells.size > 1) this._editSelectedMatrixCells(matrix);
                    else {
                        const [row, col] = [...matrix.selectedCells][0].split(',').map(Number);
                        this._editMatrixCell(matrix, row, col);
                    }
                    return;
                }
            }

            // An edit in the middle of a gesture would work on half-moved objects: undo gives the gesture up.
            if (this._gestureActive() && (ctrl || e.key === 'Delete' || e.key === 'Backspace')) {
                e.preventDefault();
                if (ctrl && key === 'z') this._cancelPointerInteraction();
                return;
            }

            // ── Delete ─────────────────────────────
            if (e.key === 'Delete' || e.key === 'Backspace') {
                // First check if any data structure has selected cells/items
                const dsEl = this.selectionManager.selectedElements.find(el =>
                    !el.locked && (
                        (el.type === 'matrix' && el.selectedCells && el.selectedCells.size > 0) ||
                        ((el.type === 'stack' || el.type === 'queue') &&
                            el.selectedIndices && el.selectedIndices.size > 0)
                    )
                );
                if (dsEl) {
                    if (dsEl.type === 'matrix') this._deleteSelectedMatrixCells(dsEl);
                    else this._deleteSelectedItems(dsEl);
                    return;
                }
                // Otherwise delete entire selected elements
                const toRemove = this.selectionManager.selectedElements.filter(el => !el.locked);
                if (toRemove.length) {
                    this.history.pushDelete(this, toRemove);
                    this.selectionManager.deleteSelected();
                    this._refreshUI();
                }
                return;
            }

            // ── Ctrl+Z  Undo ──────────────────────
            if (ctrl && !e.shiftKey && key === 'z') {
                e.preventDefault();
                this.history.undo();
                this._refreshUI();
                return;
            }

            // ── Ctrl+Shift+Z  Redo ────────────────
            if (ctrl && e.shiftKey && key === 'z') {
                e.preventDefault();
                this.history.redo();
                this._refreshUI();
                return;
            }

            // ── Ctrl+Y  Redo (alternative) ────────
            if (ctrl && key === 'y') {
                e.preventDefault();
                this.history.redo();
                this._refreshUI();
                return;
            }

            // ── Ctrl+A  Select All ────────────────
            if (ctrl && key === 'a') {
                e.preventDefault();
                this.selectionManager.selectAll();
                this._refreshUI();
                return;
            }

            const isCopy  = (e.code === 'KeyC' || e.key.toLowerCase() === 'c');
            const isCut   = (e.code === 'KeyX' || e.key.toLowerCase() === 'x');
            const isPaste = (e.code === 'KeyV' || e.key.toLowerCase() === 'v');
            const isSave  = (e.code === 'KeyS' || e.key.toLowerCase() === 's');
            const isDup   = (e.code === 'KeyD' || e.key.toLowerCase() === 'd');

            // ── Ctrl+C  Copy ──────────────────────
            if (ctrl && isCopy) {
                if (this._selectedMatrixWithCells()) return;
                e.preventDefault();
                this._copyToClipboard();
                return;
            }

            // ── Ctrl+X  Cut ───────────────────────
            if (ctrl && isCut) {
                if (this._selectedMatrixWithCells()) return;
                e.preventDefault();
                this._copyToClipboard();
                const toRemove = this.selectionManager.selectedElements.filter(el => !el.locked);
                if (toRemove.length) {
                    this.history.pushDelete(this, toRemove);
                    this.selectionManager.deleteSelected();
                    this._refreshUI();
                }
                return;
            }

            // ── Ctrl+V  Paste ─────────────────────
            if (ctrl && isPaste) {
                if (this._selectedMatrixWithCells()) return;
                // Let the native paste event import system-clipboard text/images (js/import/PasteDrop.js).
                if (this.importer?.handlePasteShortcut(e)) return;
                e.preventDefault();
                this._pasteFromClipboard();
                return;
            }

            // ── Ctrl+S  Export JSON ───────────────
            if (ctrl && isSave) {
                e.preventDefault();
                Serializer.exportJSON(this);
                this._toast('已匯出 JSON');
                return;
            }

            // ── Ctrl+D  Duplicate ────────────────
            if (ctrl && isDup) {
                e.preventDefault();
                this._duplicateSelected();
                return;
            }

            // ── Ctrl+=  Zoom In / Ctrl+-  Zoom Out / Ctrl+0  100% ─
            if (ctrl && !e.altKey && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0')) {
                e.preventDefault();
                if (e.key === '0') this._zoomStep(0, DEFAULT_ZOOM);
                else this._zoomStep(e.key === '-' ? -1 : 1);
                return;
            }

            // ── Arrow keys  Nudge selection (Shift = 10) ─
            if (boardKey && !ctrl && !e.altKey && e.key.startsWith('Arrow') && this.toolbar?.currentTool === 'select') {
                const step = e.shiftKey ? 10 : 1;
                const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0],
                    ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key] || [0, 0];
                if ((dx || dy) && this._nudgeSelection(dx, dy)) e.preventDefault();
                return;
            }

            // ── Escape ──────────────────────────
            if (e.key === 'Escape') {
                if (this._gestureActive()) this._cancelPointerInteraction();
                this._hideContextMenu();
                this._closeSettings();
                this._clearAllCellSelections();
                this.selectionManager.clear();
                this._finishTextEditing();
                this._edgePreview = null;
                if (this._isCreating) {
                    // Cancel creation
                    const idx = this.elements.indexOf(this._creatingElement);
                    if (idx >= 0) this.elements.splice(idx, 1);
                    this._isCreating = false;
                    this._creatingElement = null;
                    this._createStart = null;
                    this._creatingTool = null;
                }
                this._cancelTransform();
                if (this.toolbar) this.toolbar.setTool('select');
                this._refreshUI();
                return;
            }

            // ── Space  Toggle pan mode (hold) ──
            if (e.key === ' ' && !e.repeat) {
                // Space must keep activating a focused button / link / field.
                if (e.target.closest?.('button, [role="button"], a, input, select, textarea, [contenteditable]')) return;
                e.preventDefault();
                this._spaceHeld = true;
                this._prevTool = this.toolbar.currentTool;
                this.toolbar.setTool('pan');
            }
        });

        const releaseSpace = () => {
            if (!this._spaceHeld) return;
            this._spaceHeld = false;
            this.toolbar.setTool(this._prevTool || 'select');
        };
        document.addEventListener('keyup', e => { if (e.key === ' ') releaseSpace(); });
        window.addEventListener('blur', releaseSpace);   // the keyup goes to the other window
    }

    // ═════════════════════════════════════════════════════
    // Context Menu (Right-click)
    // ═════════════════════════════════════════════════════
    _showContextMenu(e) {
        e.preventDefault();
        if (this.cloudBoards?.isReadOnly || getOpenSidePanel()) return;
        const { x: wx, y: wy } = this._worldPos(e);
        const hit = HitTest.hitTestAll(this.elements, wx, wy, this.camera);

        if (hit && !this.selectionManager.isSelected(hit)) {
            this.selectionManager.select(hit);
            this._refreshUI();
        }
        this._ctxTarget = hit;

        const menu = document.getElementById('context-menu');
        if (!menu) return;

        // Don't show menu on empty canvas
        if (!hit) { menu.style.display = 'none'; return; }

        // Show all element-specific items
        ['ctx-rename', 'ctx-duplicate', 'ctx-bring-front', 'ctx-send-back',
         'ctx-layer-up', 'ctx-layer-down',
         'ctx-delete', 'ctx-sep2'].forEach(id => {
            const node = document.getElementById(id);
            if (node) node.style.display = '';
        });
        document.querySelectorAll('#context-menu .ctx-separator').forEach(s => {
            s.style.display = '';
        });

        const mPrefix = document.getElementById('ctx-matrix-prefix');
        const mDiff = document.getElementById('ctx-matrix-diff');
        if (mPrefix) mPrefix.style.display = (hit.type === 'matrix') ? '' : 'none';
        if (mDiff) mDiff.style.display = (hit.type === 'matrix') ? '' : 'none';

        this._updateGraphMenu(hit, wx, wy);
        this._updateCopyAsInput(hit);

        // Position (clamp inside viewport)
        menu.style.display = 'block';
        const bounds = menu.getBoundingClientRect();
        menu.style.left = Math.max(4, Math.min(e.clientX, innerWidth - bounds.width - 4)) + 'px';
        menu.style.top = Math.max(4, Math.min(e.clientY, innerHeight - bounds.height - 4)) + 'px';
        [...menu.querySelectorAll('.ctx-item')].find(item => item.getClientRects().length)?.focus({ preventScroll: true });
    }

    _hideContextMenu() {
        const menu = document.getElementById('context-menu');
        if (menu) menu.style.display = 'none';
        this._ctxTarget = null;
    }

    _startRename(el) {
        const inp = document.getElementById('rename-input');
        if (!inp) return;
        inp.maxLength = 1024;
        const b = el.getBounds ? el.getBounds() : { x: el.x, y: el.y, w: el.width || 60, h: el.height || 40 };
        const rect = this.canvas.getBoundingClientRect();
        const sp = this.camera.worldToScreen(b.x + b.w / 2, b.y + b.h / 2);
        inp.value = this.layerPanel.nameOf(el);
        inp.style.left = Math.max(4, rect.left + sp.x - 80) + 'px';
        inp.style.top = Math.max(4, rect.top + sp.y - 16) + 'px';
        inp.style.display = 'block';
        const inputBounds = inp.getBoundingClientRect();
        inp.style.left = Math.max(4, Math.min(parseFloat(inp.style.left), innerWidth - inputBounds.width - 4)) + 'px';
        inp.style.top = Math.max(4, Math.min(parseFloat(inp.style.top), innerHeight - inputBounds.height - 4)) + 'px';
        inp.focus();
        inp.select();

        const finish = commit => {
            inp.style.display = 'none';
            inp.onblur = null; inp.onkeydown = null;
            if (commit) this.layerPanel.rename(el, inp.value);
        };
        inp.onblur = () => finish(true);
        inp.onkeydown = (ev) => {
            if (ev.isComposing) return;
            if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
            if (ev.key === 'Escape') finish(false);
        };
    }

    _bindContextMenu() {
        this._ctxTarget = null;
        document.getElementById('context-menu')?.addEventListener('keydown', event => {
            event.stopPropagation();
            const menu = event.currentTarget;
            const items = [...menu.querySelectorAll('.ctx-item')].filter(item => item.getClientRects().length);
            const index = items.indexOf(document.activeElement);
            let next = null;
            if (event.key === 'ArrowDown') next = items[(index + 1) % items.length];
            if (event.key === 'ArrowUp') next = items[(index - 1 + items.length) % items.length];
            if (event.key === 'Home') next = items[0];
            if (event.key === 'End') next = items.at(-1);
            if (next) { event.preventDefault(); next.focus(); }
            if (event.key === 'Escape' || event.key === 'Tab') {
                event.preventDefault();
                this._hideContextMenu();
                this.canvas.focus({ preventScroll: true });
            }
        });

        // Click outside menu → hide
        document.addEventListener('pointerdown', (e) => {
            const menu = document.getElementById('context-menu');
            if (menu && menu.style.display !== 'none' && !menu.contains(e.target)) {
                this._hideContextMenu();
            }
        }, { capture: true });

        this._bindGraphMenu();
        document.getElementById('ctx-copy-image')?.addEventListener('click', () => {
            const el = this._ctxTarget;
            this._hideContextMenu();
            if (el) this._copyImage(this.selectionManager.isSelected(el) ? this.selectionManager.selectedElements : [el]);
        });
        document.getElementById('ctx-rename')?.addEventListener('click', () => {
            const el = this._ctxTarget;
            this._hideContextMenu();
            if (el) this._startRename(el);
        });
        document.getElementById('ctx-duplicate')?.addEventListener('click', () => {
            this._hideContextMenu();
            this._duplicateSelected();
        });
        document.getElementById('ctx-matrix-prefix')?.addEventListener('click', () => {
            const el = this._ctxTarget;
            this._hideContextMenu();
            if (el && el.type === 'matrix') this._duplicateAndTransformMatrix(el, 'prefix');
        });
        document.getElementById('ctx-matrix-diff')?.addEventListener('click', () => {
            const el = this._ctxTarget;
            this._hideContextMenu();
            if (el && el.type === 'matrix') this._duplicateAndTransformMatrix(el, 'diff');
        });
        document.getElementById('ctx-bring-front')?.addEventListener('click', () => {
            const el = this._ctxTarget;
            this._hideContextMenu();
            if (el) { this.layerManager.bringToFront(el); this._refreshUI(); }
        });
        document.getElementById('ctx-send-back')?.addEventListener('click', () => {
            const el = this._ctxTarget;
            this._hideContextMenu();
            if (el) { this.layerManager.sendToBack(el); this._refreshUI(); }
        });
        document.getElementById('ctx-layer-up')?.addEventListener('click', () => {
            const el = this._ctxTarget;
            this._hideContextMenu();
            if (el) { this.layerManager.moveUp(el); this._refreshUI(); }
        });
        document.getElementById('ctx-layer-down')?.addEventListener('click', () => {
            const el = this._ctxTarget;
            this._hideContextMenu();
            if (el) { this.layerManager.moveDown(el); this._refreshUI(); }
        });
        document.getElementById('ctx-delete')?.addEventListener('click', () => {
            const el = this._ctxTarget;
            this._hideContextMenu();
            if (!el || el.locked) return;
            this.history.pushDelete(this, [el]);
            const idx = this.elements.indexOf(el);
            if (idx >= 0) this.elements.splice(idx, 1);
            this.layerManager._reindex();
            this.selectionManager.clear();
            this._refreshUI();
        });
    }

    // ═════════════════════════════════════════════════════
    // Clipboard (Copy / Paste)
    // ═════════════════════════════════════════════════════
    _copyToClipboard() {
        const sel = this.selectionManager.selectedElements;
        if (!sel.length) return;
        this._clipboard = sel.map(el => JSON.parse(JSON.stringify(el.serialize())));
        this.importer?.onElementsCopied(this._clipboard);
    }

    _remapDuplicatedConnections(elements, idMap) {
        for (const el of elements) {
            if (el.shapeType !== 'line' && el.shapeType !== 'arrow') continue;
            for (const endpoint of ['p1', 'p2']) {
                const connection = el.connections?.[endpoint];
                const duplicateId = connection && idMap.get(connection.elementId);
                if (duplicateId) connection.elementId = duplicateId;
                else if (connection) el.connections[endpoint] = null;   // a copy would snap back onto the original
            }
        }
    }

    /** Offset serialized element data in place (pen strokes keep their geometry in `points`). */
    _shiftSerializedData(data, dx, dy) {
        if (Array.isArray(data.points)) {
            data.points = data.points.map(point => ({ ...point, x: point.x + dx, y: point.y + dy }));
        }
        data.x += dx;
        data.y += dy;
    }

    /** Build a new element (fresh id) from serialized data, moved by (dx, dy). */
    _createOffsetCopy(source, dx, dy) {
        const data = JSON.parse(JSON.stringify(source));
        const Cls = ELEMENT_TYPE_MAP[data.type];
        if (!Cls) return null;
        delete data.id;                     // a new id is generated
        const isPen = data.type === 'pen';  // bounds are recalculated from points on deserialize
        if (!isPen) { data.x += dx; data.y += dy; }
        const element = Cls.fromData ? Cls.fromData(data) : new Cls();
        element.deserialize(data);
        if (isPen) {
            if (typeof element.translate === 'function') element.translate(dx, dy);
            else this._shiftSerializedData(element, dx, dy);   // same shape: points[] + x/y
        }
        return element;
    }

    /** Paste a little beside the original, or in the middle of the view when that would be out of sight. */
    _pasteOffset(items) {
        const boxes = items.map(({ x, y, width = 0, height = 0 }) => ({
            left: Math.min(x, x + width), right: Math.max(x, x + width),
            top: Math.min(y, y + height), bottom: Math.max(y, y + height)
        }));
        const left = Math.min(...boxes.map(box => box.left)), right = Math.max(...boxes.map(box => box.right));
        const top = Math.min(...boxes.map(box => box.top)), bottom = Math.max(...boxes.map(box => box.bottom));
        const { clientWidth, clientHeight } = this.canvas;
        const from = this.camera.screenToWorld(0, 0), to = this.camera.screenToWorld(clientWidth, clientHeight);
        const visible = right + PASTE_OFFSET > from.x && left + PASTE_OFFSET < to.x &&
            bottom + PASTE_OFFSET > from.y && top + PASTE_OFFSET < to.y;
        if (visible || ![left, right, top, bottom].every(Number.isFinite) || !clientWidth) return [PASTE_OFFSET, PASTE_OFFSET];
        return [(from.x + to.x - left - right) / 2, (from.y + to.y - top - bottom) / 2];
    }

    _pasteFromClipboard() {
        if (!this._clipboard || !this._clipboard.length) return;
        const newEls = [];
        const idMap = new Map();
        const [dx, dy] = this._pasteOffset(this._clipboard);
        for (const data of this._clipboard) {
            const newEl = this._createOffsetCopy(data, dx, dy);
            if (!newEl) continue;
            if (data.id) idMap.set(data.id, newEl.id);
            this.elements.push(newEl);
            newEls.push(newEl);

            // Also update the clipboard data so next paste offsets again!
            this._shiftSerializedData(data, dx, dy);
        }
        if (newEls.length) {
            this._remapDuplicatedConnections(newEls, idMap);
            this.history.pushAdd(this, newEls);
            this.selectionManager.clear();
            for (const n of newEls) this.selectionManager.select(n);
            this.layerManager._reindex();
            this._refreshUI();
        }
    }

    // ═════════════════════════════════════════════════════
    // Duplicate
    // ═════════════════════════════════════════════════════
    _duplicateSelected() {
        const sel = this.selectionManager.selectedElements.filter(el => !el.locked);
        if (!sel.length) return;
        const newEls = [];
        const idMap = new Map();
        for (const el of sel) {
            const data = el.serialize();
            const newEl = this._createOffsetCopy(data, PASTE_OFFSET, PASTE_OFFSET);
            if (!newEl) continue;
            if (data.id) idMap.set(data.id, newEl.id);
            this.elements.push(newEl);
            newEls.push(newEl);
        }
        if (newEls.length) {
            this._remapDuplicatedConnections(newEls, idMap);
            this.history.pushAdd(this, newEls);
        }
        this.selectionManager.selectedElements = newEls;
        this.layerManager._reindex();
        this._refreshUI();
    }

    _duplicateAndTransformMatrix(el, transformType) {
        if (!el || el.locked) return;
        const data = JSON.parse(JSON.stringify(el.serialize()));
        delete data.id;
        data.x += 50;
        data.y += 50;
        data.highlights = {};       // the marks belong to the original values
        
        let matrixData = data.data.map(row => row.map(value => {
            if (value == null || String(value).trim() === '') return 0;
            return Number(value);
        }));
        if (matrixData.some(row => row.some(value => !Number.isFinite(value)))) {
            this._toast('前綴和與差分僅支援有限數值；空白格視為 0。');
            return;
        }
        let newMatrixData = [];
        
        if (transformType === 'prefix') {
            const R = matrixData.length;
            const C = (matrixData[0] || []).length;
            
            if (R === 1) {
                // 1D Row Prefix Sum
                const P = new Array(C + 1).fill(0);
                for (let j = 1; j <= C; j++) {
                    P[j] = P[j-1] + matrixData[0][j-1];
                }
                newMatrixData.push(P);
            } else if (C === 1) {
                // 1D Column Prefix Sum
                for (let i = 0; i <= R; i++) {
                    newMatrixData.push([0]);
                }
                for (let i = 1; i <= R; i++) {
                    newMatrixData[i][0] = newMatrixData[i-1][0] + matrixData[i-1][0];
                }
            } else {
                // 2D Prefix Sum: P[i][j] = A[i-1][j-1] + P[i-1][j] + P[i][j-1] - P[i-1][j-1]
                for (let i = 0; i <= R; i++) {
                    newMatrixData.push(new Array(C + 1).fill(0));
                }
                for (let i = 1; i <= R; i++) {
                    for (let j = 1; j <= C; j++) {
                        newMatrixData[i][j] = matrixData[i-1][j-1] 
                                            + newMatrixData[i-1][j] 
                                            + newMatrixData[i][j-1] 
                                            - newMatrixData[i-1][j-1];
                    }
                }
            }
        } else if (transformType === 'diff') {
            const R = matrixData.length;
            const C = (matrixData[0] || []).length;
            
            if (R === 1) {
                // 1D Row Difference Array
                const D = new Array(C).fill(0);
                for (let j = 0; j < C; j++) {
                    const left = j > 0 ? matrixData[0][j-1] : 0;
                    D[j] = matrixData[0][j] - left;
                }
                newMatrixData.push(D);
            } else if (C === 1) {
                // 1D Column Difference Array
                for (let i = 0; i < R; i++) {
                    const top = i > 0 ? matrixData[i-1][0] : 0;
                    newMatrixData.push([matrixData[i][0] - top]);
                }
            } else {
                // 2D Difference Array: D[i][j] = A[i][j] - A[i-1][j] - A[i][j-1] + A[i-1][j-1]
                for (let i = 0; i < R; i++) {
                    newMatrixData.push(new Array(C).fill(0));
                }
                for (let i = 0; i < R; i++) {
                    for (let j = 0; j < C; j++) {
                        const top = i > 0 ? matrixData[i-1][j] : 0;
                        const left = j > 0 ? matrixData[i][j-1] : 0;
                        const topLeft = (i > 0 && j > 0) ? matrixData[i-1][j-1] : 0;
                        newMatrixData[i][j] = matrixData[i][j] - top - left + topLeft;
                    }
                }
            }
        }

        if (newMatrixData.some(row => row.some(value => !Number.isFinite(value)))) {
            this._toast('數值超出範圍，未建立矩陣。');
            return;
        }
        const resultRows = newMatrixData.length;
        const resultCols = (newMatrixData[0] || []).length;
        if (resultRows > 200 || resultCols > 200 || resultRows * resultCols > 10000) {
            this._toast('結果超出矩陣尺寸上限。');
            return;
        }
        
        // Use the editor's format so negative and decimal one-cell rows remain intact.
        data.data = newMatrixData.map(row => row.map(String));
        data.inputText = el.getTextFromData(data.data);
        data.rows = newMatrixData.length;
        data.cols = (newMatrixData[0] || []).length;
        
        const newEl = MatrixElement.fromData(data);
        newEl.deserialize(data);
        
        newEl._updateSize();
        
        this.elements.push(newEl);
        this.history.pushAdd(this, newEl);
        this.selectionManager.clear();
        this.selectionManager.select(newEl);
        this.layerManager._reindex();
        this._refreshUI();
    }

}

installAppModules(App);

// ── Boot ────────────────────────────────────────────────
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    i18n.start();
    const app = new App();

    // Expose for debugging
    window.__whiteboard = app;
}
