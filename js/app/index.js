/**
 * App feature modules. Each module is a class whose methods are copied onto App.prototype,
 * so `this` is the App instance and existing call sites (this._fitView(), …) keep working.
 * New features should live in their own module here instead of growing app.js.
 */
import { CameraViewModule } from './CameraView.js';
import { MatrixCellsModule } from './MatrixCells.js';
import { InlineEditingModule } from './InlineEditing.js';
import { ElementDialogsModule } from './ElementDialogs.js';
import { MarkdownEditorModule } from './MarkdownEditor.js';
import { DataEditorModule } from './DataEditor.js';
import { StructureEditorModule } from './StructureEditor.js';
import { DataActionsModule } from './DataActions.js';
import { CopyAsInputModule } from './CopyAsInput.js';
import { ExampleBoardModule } from './ExampleBoard.js';
import { LocalBoardsModule } from './LocalBoards.js';
import { OtherTabsModule } from './OtherTabs.js';
import { BackupModule } from './Backup.js';
import { GraphMarksModule } from './GraphMarks.js';
import { ArrangeModule } from './Arrange.js';
import { ImageExportModule } from './ImageExport.js';
import { MatrixMarksModule } from './MatrixMarks.js';
import { LineConnectionsModule } from './LineConnections.js';
import { SequenceKeysModule } from './SequenceKeys.js';
import { ObjectCommandsModule } from './ObjectCommands.js';
import { MatrixSumsModule } from './MatrixSums.js';
import { SettingsModule } from './Settings.js';
import { AutosaveModule } from './Autosave.js';

export const APP_MODULES = [
    CameraViewModule,
    MatrixCellsModule,
    InlineEditingModule,
    ElementDialogsModule,
    MarkdownEditorModule,
    DataEditorModule,
    StructureEditorModule,
    DataActionsModule,
    CopyAsInputModule,
    ExampleBoardModule,
    LocalBoardsModule,
    OtherTabsModule,
    BackupModule,
    GraphMarksModule,
    ArrangeModule,
    ImageExportModule,
    MatrixMarksModule,
    LineConnectionsModule,
    SequenceKeysModule,
    ObjectCommandsModule,
    MatrixSumsModule,
    SettingsModule,
    AutosaveModule
];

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
