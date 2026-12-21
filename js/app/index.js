/**
 * App feature modules. Each module is a class whose methods are copied onto App.prototype,
 * so `this` is the App instance and existing call sites (this._fitView(), …) keep working.
 * New features should live in their own module here instead of growing app.js.
 */
import { CameraViewModule } from './CameraView.js';
import { MatrixCellsModule } from './MatrixCells.js';
import { InlineEditingModule } from './InlineEditing.js';
import { ElementDialogsModule } from './ElementDialogs.js';
import { SettingsModule } from './Settings.js';
import { AutosaveModule } from './Autosave.js';

export const APP_MODULES = [CameraViewModule, MatrixCellsModule, InlineEditingModule, ElementDialogsModule, SettingsModule, AutosaveModule];

export function installAppModules(AppClass, modules = APP_MODULES) {
    for (const Module of modules) {
        for (const name of Object.getOwnPropertyNames(Module.prototype)) {
            if (name === 'constructor') continue;
            if (Object.prototype.hasOwnProperty.call(AppClass.prototype, name)) {
                throw new Error(`App method ${name} is defined twice (${Module.name}).`);
            }
            Object.defineProperty(AppClass.prototype, name,
                Object.getOwnPropertyDescriptor(Module.prototype, name));
        }
    }
}
