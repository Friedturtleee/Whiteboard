/**
 * Closing whichever editor is open (Markdown: MarkdownEditor.js; data: DataEditor.js, StructureEditor.js).
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
export class ElementDialogsModule {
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

    _clearPendingElementDialog(element) {
        if (this._pendingElementDialogElement === element) {
            this._pendingElementDialogElement = null;
        }
    }

    _cancelInlineEditForElement(element) {
        if (this._inlineEdit?.element !== element) return false;
        this._inlineEdit.cancel();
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
            const draft = !edit.isUnchanged() && edit.element.inputText ? edit.element.serialize() : null;
            edit.panel.close();
            if (draft) this._keepDraftCopy(draft);
        }
        this._markdownDialogClose?.();
        this._clearPendingElementDialog(element);
        return true;
    }

    /** Never throw away what was written: put it on the board beside the collaborator's version. */
    _keepDraftCopy(data) {
        setTimeout(() => {                                      // after the remote update has been applied
            const copy = this._createOffsetCopy(data, 24, 24);
            if (!copy) return;
            this.elements.push(copy);
            this.layerManager._reindex();
            this._pushCreation(copy);
            this.selectionManager.select(copy);
            this._refreshUI();
            this._toast('協作者也改了這個物件，你的內容已另存成副本。', 6000);
        });
    }

    /** Returns true when the open editor could take over a remote change that left the edited data alone. */
    _mergeRemoteIntoEditor(element, incoming) {
        const session = this._markdownSession;
        if (session?.element === element) return session.mergeRemote(incoming);
        const edit = this._elementEdit;
        if (!edit || edit.element !== element || edit.isNew || incoming.inputText !== edit.before.inputText) return false;
        const dx = incoming.x - edit.before.x, dy = incoming.y - edit.before.y;
        edit.before = JSON.parse(JSON.stringify(incoming.serialize()));
        element.x += dx;
        element.y += dy;
        for (const key of ['rotation', 'color', 'fillColor', 'opacity', 'saturation', 'strokeWidth', 'zIndex', 'label', 'hidden', 'locked']) {
            if (incoming[key] !== undefined) element[key] = incoming[key];
        }
        return true;
    }
}
