/**
 * Closing whichever editor is open (Markdown: MarkdownEditor.js; data: DataEditor.js, StructureEditor.js).
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { HitTest } from '../canvas/HitTest.js';
import { getOpenSidePanel } from '../ui/SidePanel.js';
import { readStructureSource } from '../graph/StructureGenerators.js';

/** What an editor changes besides the text: the input of a segment tree, and values changed in place in a tree. */
const sourceKey = ({ source, nodeValueOverrides, edgeWeightOverrides }) => JSON.stringify([readStructureSource(source),
    ...[nodeValueOverrides, edgeWeightOverrides].map(values => Object.entries(values || {}).sort())]);

export class ElementDialogsModule {
    /** Whether a press lands beside the object whose editor is open; with the Pan tool the editor stays open. */
    _isBesideEditor(tool, wx, wy) {
        return tool !== 'pan' && Boolean(getOpenSidePanel()) &&
            HitTest.hitTestAll(this.elements, wx, wy, this.camera) !== this._pendingElementDialogElement;
    }

    _dismissPendingDialogs({ commitMarkdown = false, preservePreview = false } = {}) {
        const panel = this._elementEdit?.panel;
        if (preservePreview) {
            try {
                this._commitElementEdit({ force: true });
            } catch (error) {
                console.warn('[Whiteboard draft] Unable to keep the last preview.', error);
            }
            panel?.close();
        } else panel?.cancel();
        if (commitMarkdown) this._markdownDialogConfirm?.();
        else this._markdownDialogCancel?.();
        this._markdownDialogClose?.();
    }

    /** Finish whatever is being edited and keep it, before another board takes the place of this one. */
    _keepOpenEdits() {
        this._finishInlineEditing();
        this._finishTextEditing();
        this._dismissPendingDialogs({ commitMarkdown: true, preservePreview: true });
    }

    /** The undo and redo buttons. An open editor is confirmed first: undoing below it would edit a lost object. */
    _stepHistory(direction) {
        if (getOpenSidePanel()?.confirm() === false) return;
        this.history[direction]();
        this._refreshUI();
    }

    _clearPendingElementDialog(element) {
        if (this._pendingElementDialogElement === element) {
            this._pendingElementDialogElement = null;
        }
    }

    _cancelInlineEditForElement(element, { byOthers = false } = {}) {
        if (this._inlineEdit?.element !== element) return false;
        const { overlay: { value: typed }, value } = this._inlineEdit;
        this._inlineEdit.cancel();
        if (byOthers) this._onEditTakenAway(typed, value);
        return true;
    }

    _finishInlineEditing() {
        if (!this._inlineEdit) return false;
        this._inlineEdit.finish?.();
        return true;
    }

    _dismissPendingDialogsForElement(element) {
        if (!element || this._pendingElementDialogElement !== element) return false;
        const edit = this._elementEdit;
        if (edit) {
            // A collaborator changed the same data or deleted it.
            if (edit.timer) edit.preview();
            const drafts = !edit.isUnchanged() && edit.element.inputText ? [edit.element, ...edit.extras].map(one => one.serialize()) : [];
            edit.panel.close();
            if (drafts.length) this._keepDraftCopy(...drafts);
        }
        this._markdownDialogClose?.();
        this._clearPendingElementDialog(element);
        return true;
    }

    /** Never throw away what was written: put it on the board beside the collaborator's version. */
    _keepDraftCopy(...drafts) {
        setTimeout(() => {                                      // after the remote update has been applied
            const copies = drafts.map(data => this._createOffsetCopy(data, 24, 24)).filter(Boolean);
            if (!copies.length) return;
            this.elements.push(...copies);
            this.layerManager._reindex();
            this._pushCreation(copies);
            this.selectionManager.select(copies[0]);
            this.selectionManager.selectedElements = [...copies];
            this._refreshUI();
            this._toast('協作者也改了這個物件，你的內容已另存成副本。', 6000);
        });
    }

    /** Returns true when the open editor could take over a remote change that left the edited data alone. */
    _mergeRemoteIntoEditor(element, incoming) {
        const session = this._markdownSession;
        if (session?.element === element) return session.mergeRemote(incoming);
        if (this._textEditing === element) return this._mergeIntoTextEditor(incoming);
        const edit = this._elementEdit;
        if (edit?.element !== element) return this._inlineEdit?.element === element && this._mergeIntoInlineEditor(incoming);
        if (edit.isNew || incoming.inputText !== edit.before.inputText ||
            sourceKey(incoming.serialize()) !== sourceKey(edit.before)) return false;
        if (!edit.moved && !edit.hasError && edit.original === element) {
            // Their marks and places, with what was typed here on top.
            edit.before = JSON.parse(JSON.stringify(incoming.serialize()));
            element.deserialize(incoming.serialize());
            if (!edit.isUnchanged()) edit.preview();
            return true;
        }
        const dx = incoming.x - edit.before.x, dy = incoming.y - edit.before.y;
        edit.before = JSON.parse(JSON.stringify(incoming.serialize()));
        element.x += dx;
        element.y += dy;
        for (const key of ['rotation', 'color', 'fillColor', 'opacity', 'saturation', 'strokeWidth', 'zIndex', 'label', 'labelIsCustom', 'hidden', 'locked']) {
            if (incoming[key] !== undefined) element[key] = incoming[key];
        }
        return true;
    }
}
