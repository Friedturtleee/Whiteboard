/**
 * Import system entry point.
 *
 *   installImport(app) → app.importer
 *
 * Wires the registry with the built-in importers, the import service, the
 * import dialog/button, clipboard paste, drag & drop and the external API
 * (window.CPWhiteboard + postMessage bridge). See Docs/import-api.md.
 */
import { ImportRegistry } from './ImportRegistry.js';
import { ImportService } from './ImportService.js';
import { boardImporter } from './importers/boardImporter.js';
import { graphImporter } from './importers/graphImporter.js';
import { treeImporter } from './importers/treeImporter.js';
import { matrixImporter, stackImporter, queueImporter } from './importers/matrixImporter.js';
import { imageImporter, svgImporter, markdownImporter, textImporter, htmlImporter } from './importers/contentImporters.js';
import { readFileAsText, readFileAsDataURL, prepareRasterImage } from './mediaUtils.js';

export { ImportRegistry } from './ImportRegistry.js';
export { ImportService } from './ImportService.js';
export { normalizeImportInput, IMPORT_LIMITS } from './ImportInput.js';

export const BUILTIN_IMPORTERS = Object.freeze([
    boardImporter, graphImporter, treeImporter, matrixImporter, stackImporter, queueImporter,
    imageImporter, svgImporter, markdownImporter, htmlImporter, textImporter
]);

/** A registry with every built-in importer. */
export function createDefaultRegistry() {
    const registry = new ImportRegistry();
    for (const importer of BUILTIN_IMPORTERS) registry.register(importer);
    return registry;
}

/** Browser hooks used by the service (files, image decoding, text measuring, confirm). */
export function createBrowserEnv(app) {
    return {
        readText: readFileAsText,
        readDataURL: readFileAsDataURL,
        prepareImage: prepareRasterImage,
        measureText: el => { if (app.ctx && typeof el.autoSize === 'function') el.autoSize(app.ctx); },
        confirm: message => Promise.resolve(typeof window !== 'undefined' && typeof window.confirm === 'function' && window.confirm(message))
    };
}

/**
 * Install the import system on a running App. Safe to call once; returns the
 * controller object also stored as `app.importer`:
 *   { registry, service, ui, import(payload, options), handlePasteShortcut(e), onElementsCopied(data) }
 */
export async function installImport(app) {
    if (app.importer) return app.importer;
    const registry = createDefaultRegistry();
    const service = new ImportService(app, registry, createBrowserEnv(app));
    const importer = {
        registry,
        service,
        ui: null,
        import: (payload, options) => service.import(payload, options),
        openDialog: () => importer.ui?.openDialog(),
        handlePasteShortcut: () => false,
        onElementsCopied: () => {}
    };
    app.importer = importer;
    if (typeof window === 'undefined' || typeof document === 'undefined') return importer;

    // UI pieces load lazily so a failure there never blocks the board.
    const [{ ImportUI }, { PasteDropController }, { installExternalBridge }] = await Promise.all([
        import('./ImportUI.js'), import('./PasteDrop.js'), import('./ExternalBridge.js')
    ]);
    const ui = new ImportUI(app, service);
    ui.installButton();
    const pasteDrop = new PasteDropController(app, service, ui);
    pasteDrop.install(document, window);
    importer.ui = ui;
    importer.handlePasteShortcut = event => pasteDrop.handlePasteShortcut(event);
    importer.onElementsCopied = data => pasteDrop.onElementsCopied(data);
    installExternalBridge(window, service, {
        onResult: result => ui.showResult(result),
        onError: error => ui.showError(error)
    });
    return importer;
}
