/**
 * The same local board open in several tabs. `_synced` is what this tab last read from or wrote to the browser's
 * storage; `own` is how those objects looked here, when loading them changed them a little. When the storage holds
 * something else, another tab saved in the meantime: its changes are merged with the ones made here
 * (js/core/BoardMerge.js), so neither tab ever writes an old board over newer work.
 * Every save has an id and names the saves it continues, latest first. Two tabs that save at the same moment both
 * continue the same one: the tab whose save was lost is not named by the other, and merges from `_synced.previous`.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { isLargeBoardNote } from '../core/AutosaveStore.js';
import { isSameElement, mergeBoards } from '../core/BoardMerge.js';
import { buildElement } from '../core/Serializer.js';
import { readLargeBoard } from '../core/StoredBoard.js';
import { PASTE_OFFSET } from './constants.js';

/** The elements in a stored board; throws when it is not one, which must never pass for an empty board. */
const elementsOf = text => JSON.parse(text).elements.filter(element => element?.id !== undefined);
const MAX_EARLIER_SAVES = 20;
/** The mark of a stored board, { id, after: [ids] }. It is written last, so a large board need not be parsed for it. */
const saveMarkOf = text => JSON.parse(/"save":(\{[^{}]*\})\}$/.exec(text?.slice(-1000) ?? '')?.[1] ?? '{}');
/** An element as this version would save it, whichever version did. */
const normalize = data => {
    try { return buildElement(JSON.parse(JSON.stringify(data))).serialize(); } catch { return data; }
};

export class OtherTabsModule {
    /** What another tab stored under `key` since this tab last read or wrote it: { stored, text | large } or null. */
    _unseenSave(key) {
        if (this._synced?.key !== key) return null;
        const stored = this.autosaveStore.read(key);
        if (!stored || stored === this._synced.stored) return null;
        try {
            const data = JSON.parse(stored);
            if (isLargeBoardNote(data)) return { stored, large: true };
            return Array.isArray(data?.elements) ? { stored, text: stored } : null;
        } catch { return null; }
    }

    _elementsBeingEdited() {
        return new Set([this._textEditing, this._inlineEdit?.element, this._pendingElementDialogElement, this._elementEdit?.element]
            .filter(Boolean).map(element => element.id));
    }

    /** The mark of the save about to be written; `mergedText`: the other tab's save that is already part of it. */
    _nextSave(mergedText = null) {
        const { id, after = [] } = saveMarkOf(mergedText ?? this._synced?.text);
        return { save: { id: crypto.randomUUID(), after: id ? [id, ...after].slice(0, MAX_EARLIER_SAVES) : [] } };
    }

    /** The board on screen is what is stored: just loaded, before anything was changed. */
    _loaded(key, stored, text) {
        this._synced = { key, stored, text, id: saveMarkOf(text).id, own: this._serializedElements() };
    }

    /** What this tab wrote is now stored. */
    _saved(key, stored, text) {
        const { key: before, text: textBefore, own, id } = this._synced || {};
        this._synced = { key, stored, text, id: saveMarkOf(text).id, previous: before === key ? { text: textBefore, own, id } : null };
    }

    /** The version that `text`, saved by another tab, has in common with this board. */
    _commonVersion(text) {
        const { id: savedAs, after = [] } = saveMarkOf(text), { id, previous } = this._synced;
        if (!savedAs || !previous || after.includes(id)) return this._synced;
        // Without an id the previous version was an empty board or one stored by an earlier version of the app.
        return (previous.id ? after.includes(previous.id) : after.length < MAX_EARLIER_SAVES) ? previous : this._synced;
    }

    _serializedElements() {
        return JSON.parse(JSON.stringify(this._buildSnapshot())).elements;
    }

    _mergeWith(text, busy) {
        const common = this._commonVersion(text), base = common.text ? elementsOf(common.text) : [];
        return mergeBoards(base, this._serializedElements(), elementsOf(text), { ownBase: common.own, busy, normalize });
    }

    /** Run `adjust`, which changes objects although the user did nothing: a merge must not take that for an edit. */
    _adjustBoard(adjust) {
        const synced = this._synced?.key === this.autosaveKey && this._synced.text ? this._synced : null;
        if (!synced) { adjust(); return; }
        const own = new Map((synced.own || elementsOf(synced.text)).map(element => [element.id, element]));
        const untouched = new Set(this._serializedElements()
            .filter(element => own.has(element.id) && isSameElement(own.get(element.id), element, normalize)).map(element => element.id));
        adjust();
        for (const element of this._serializedElements()) if (untouched.has(element.id)) own.set(element.id, element);
        synced.own = [...own.values()];
    }

    /** Whether something was added or changed here, compared with what this tab could read from the storage. */
    _changedSinceLoad() {
        const elements = this._serializedElements(), ids = new Set(elements.map(element => element.id));
        const { own, text } = this._synced || {};
        const loaded = (own || (text ? elementsOf(text) : [])).filter(element => ids.has(element.id));
        return mergeBoards(loaded, elements, loaded, { normalize }).differs;
    }

    /** The board to store when the page closes: both tabs' changes, without touching what is on screen. */
    _mergedSnapshot(text) {
        const elements = [];
        for (const { from, data } of this._mergeWith(text, new Set()).entries) {
            try { elements.push(from === 'copy' ? this._createOffsetCopy(data, PASTE_OFFSET, PASTE_OFFSET).serialize() : data); }
            catch (error) { console.warn('[Whiteboard] Skipping an object that cannot be read.', error); }
        }
        return { ...this._buildSnapshot(), elements };
    }

    /**
     * Bring what the other tab saved onto this board. Returns whether something here still has to be saved,
     * or null when that has to wait for an open editor.
     */
    _takeOver(key, stored, text) {
        const common = this._commonVersion(text);
        const ownBefore = new Map((common.own || (common.text ? elementsOf(common.text) : [])).map(element => [element.id, element]));
        const { entries, conflicts, differs, undecided } = this._mergeWith(text, this._elementsBeingEdited());
        if (undecided) return null;
        const current = new Map(this.elements.map(element => [element.id, element]));
        const elements = [], taken = [], unsaved = new Set();
        let leftOut = 0;
        for (const { from, data, changed } of entries) {
            const existing = current.get(data.id);
            if (from === 'mine') {
                elements.push(existing);
                if (changed) unsaved.add(data.id);
                continue;
            }
            try {
                if (from === 'copy') {
                    const copy = this._createOffsetCopy(data, PASTE_OFFSET, PASTE_OFFSET);
                    this._remapDuplicatedConnections([copy], new Map());
                    unsaved.add(copy.id);
                    elements.push(copy);
                    continue;
                }
                const element = buildElement(data);
                // An open editor and the selection refer to the existing object.
                if (existing?.type === element.type) existing.deserialize(element.serialize());
                elements.push(existing?.type === element.type ? existing : element);
                taken.push(data.id);
            } catch (error) {
                console.warn('[Whiteboard] Skipping an object that cannot be read.', error);
                if (existing && from === 'theirs') elements.push(existing);
                leftOut++;
            }
        }
        this.elements = elements;
        const present = new Set(elements);
        this.selectionManager.selectedElements = this.selectionManager.selectedElements
            .filter(element => present.has(element) && !element.locked);
        this.layerManager._reindex();
        this._updateConnectedLines(taken);
        // Undo steps restore whole objects as they were here, which would take back what the other tab made of them.
        if (taken.some(id => current.has(id)) || [...current.values()].some(element => !present.has(element))) this.history.clear();
        this._synced = { key, stored, text, id: saveMarkOf(text).id, own: this._serializedElements()
            .map(element => unsaved.has(element.id) ? ownBefore.get(element.id) : element).filter(Boolean) };
        if (text !== stored) (this._largeBoardKeys ??= new Set()).add(key);
        const previousSkipAutosave = this._skipAutosave;
        this._skipAutosave = true;
        try { this._refreshUI(); } finally { this._skipAutosave = previousSkipAutosave; }
        if (conflicts) this._toast('另一個分頁也改了同一個物件，兩個版本都已保留。', 6000);
        if (leftOut) this._objectsLeftOut(key, text, { large: text !== stored });
        return differs;
    }

    _isBusyWithBoard() {
        return Boolean(this._switchingBoard || this.restoring || this.cloudBoards?.isCloudBoard || this._activePointerId !== null || this._pinch ||
            this._textEditing || this._inlineEdit || this._pendingElementDialogElement || this._autosaveTimer);
    }

    /** Show what another tab saved for this board, once nothing here is in progress. Otherwise the next save merges it. */
    async _followOtherTab() {
        const key = this.autosaveKey;
        const other = this._isBusyWithBoard() ? null : this._unseenSave(key);
        if (!other) return;
        let { text } = other;
        if (other.large) {
            try { elementsOf(text = await readLargeBoard(key)); } catch { return; }
            // Reading a large board takes a moment; meanwhile the user may have started something here.
            if (this.autosaveKey !== key || this._isBusyWithBoard() || this._unseenSave(key)?.stored !== other.stored) return;
        }
        // The board was damaged when this tab loaded it; the other tab has stored a good one since.
        if (this.autosaveStore.isLocked(key)) {
            this.autosaveStore.unlock(key);
            this._damagedSave = null;
            this._setAutosaveStatus(null);
        }
        if (this._takeOver(key, other.stored, text)) this._autosave();
    }

    /** The other tab's board is in IndexedDB: read and merge it before anything is written. Resolves to true when this board is safe. */
    async _saveAfterReading(key, { stored }) {
        let text, error = null;
        try { elementsOf(text = await readLargeBoard(key)); } catch (reason) { error = reason; }
        if (this.autosaveKey !== key || this.cloudBoards?.isCloudBoard) return false;
        if (error) return this._autosaveRefused({ reason: 'error', error });
        if (this._activePointerId !== null || this._pinch ||
            (this._unseenSave(key)?.stored === stored && this._takeOver(key, stored, text) === null)) {
            this._autosave();
            return false;
        }
        return this._writeAutosave(key) && await (this._largeBoardSave ?? true);
    }
}
