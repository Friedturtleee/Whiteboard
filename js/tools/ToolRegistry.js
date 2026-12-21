/**
 * ToolRegistry — pluggable canvas tools.
 *
 * A tool owns one pointer gesture at a time. App forwards pointer events to the active
 * tool before its built-in handlers, so new tools (and future plugins) never have to edit
 * app.js. Interface (all optional except `id`):
 *
 *   {
 *     id: 'pen',
 *     canStart(app, e) → boolean        // claim a pointerdown even when another tool is selected
 *                                        // (e.g. the stylus eraser end while the pen is active)
 *     pointerDown(app, e, world) → boolean   // true = this tool now owns the gesture
 *     pointerMove(app, e, world)
 *     pointerUp(app, e, world)
 *     cancel(app)                        // pinch, Escape, lost capture…
 *     isBusy(app) → boolean              // a gesture is in progress
 *     keepsToolOnDoubleClick: boolean    // double-click must not switch back to Select
 *   }
 */
export class ToolRegistry {
    constructor() {
        this._tools = new Map();
        this.active = null;            // tool owning the current gesture
    }

    register(tool) {
        if (!tool || typeof tool.id !== 'string' || !tool.id) throw new TypeError('Tool needs a string id.');
        this._tools.set(tool.id, tool);
        return tool;
    }

    get(id) { return this._tools.get(id) || null; }

    has(id) { return this._tools.has(id); }

    list() { return [...this._tools.values()]; }

    /** Offer a pointerdown to the registered tools; returns true when one took the gesture. */
    pointerDown(app, e, world, currentToolId) {
        for (const tool of this._tools.values()) {
            if (tool.id !== currentToolId && tool.canStart?.(app, e, currentToolId) &&
                tool.pointerDown?.(app, e, world)) {
                this.active = tool;
                return true;
            }
        }
        const tool = this._tools.get(currentToolId);
        if (tool?.pointerDown?.(app, e, world)) {
            this.active = tool;
            return true;
        }
        return false;
    }

    pointerMove(app, e, world) {
        if (!this.active) return false;
        this.active.pointerMove?.(app, e, world);
        return true;
    }

    pointerUp(app, e, world) {
        const tool = this.active;
        if (!tool) return false;
        this.active = null;
        tool.pointerUp?.(app, e, world);
        return true;
    }

    cancel(app) {
        const tool = this.active;
        this.active = null;
        tool?.cancel?.(app);
        return Boolean(tool);
    }

    isBusy(app) {
        return Boolean(this.active) || this.list().some(tool => tool.isBusy?.(app));
    }
}
