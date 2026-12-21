import { ToolRegistry } from './ToolRegistry.js';
import { PenTool } from './PenTool.js';
import { EraserTool } from './EraserTool.js';

/** Registry with the built-in pluggable tools. Legacy tools are still handled in app.js. */
export function createToolRegistry() {
    const registry = new ToolRegistry();
    registry.register(new PenTool());
    registry.register(new EraserTool());
    return registry;
}

export { ToolRegistry, PenTool, EraserTool };
