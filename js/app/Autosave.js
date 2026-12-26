/**
 * Local autosave (AutosaveStore), status indicator and corrupt-snapshot recovery.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { Serializer, downloadBlob } from '../core/Serializer.js';

import { deleteLargeBoard, readLargeBoard, writeLargeBoard } from '../core/StoredBoard.js';
import { loadMarkdownLibraries } from '../elements/MarkdownLibraries.js';
import { i18n } from '../ui/I18n.js';
import { AUTOSAVE_DELAY_MS, CAMERA_CLOUD_SYNC_DELAY_MS } from './constants.js';

export class AutosaveModule {
    // ═════════════════════════════════════════════════════
    // localStorage Autosave (see core/AutosaveStore.js)
    // ═════════════════════════════════════════════════════
    _buildSnapshot() {
        return {
            version: 1,
            elements: this.elements.map(el => el.serialize()),
            camera: { x: this.camera.x, y: this.camera.y, zoom: this.camera.zoom }
        };
    }

    /**
     * Schedule a debounced local save (and a cloud-sync notification).
     * { camera: true } marks a view-only change (pan / zoom): it is still saved
     * locally but only notifies the cloud via a long trailing debounce.
     */
    _autosave({ camera = false } = {}) {
        this._updateHistoryButtons();
        this.algorithmPlayer?.refresh();
        if (this._skipAutosave) return;
        if (camera) {
            clearTimeout(this._cameraCloudTimer);
            this._cameraCloudTimer = setTimeout(() => {
                this._cameraCloudTimer = null;
                this.cloudBoards?.onLocalChange();
            }, CAMERA_CLOUD_SYNC_DELAY_MS);
        } else {
            this.cloudBoards?.onLocalChange();
        }
        if (this._autosaveTimer) clearTimeout(this._autosaveTimer);
        const autosaveKey = this.autosaveKey;
        const fire = () => {
            // Serializing a large board takes a few ms: never do it in the middle of a stroke/drag.
            if (this._activePointerId !== null || this._pinch) {
                this._autosaveTimer = setTimeout(fire, 250);
                return;
            }
            this._autosaveTimer = null;
            // Read-only shared views are never restored from local storage;
            // avoid leaving a guest's private board copy on a shared device.
            if (this.cloudBoards?.isCloudBoard && this.cloudBoards.isReadOnly) return;
            // A delayed save must never write one board's snapshot under a
            // different board's key after the user switches boards.
            if (this.autosaveKey !== autosaveKey) return;
            this._writeAutosave(autosaveKey);
        };
        this._autosaveTimer = setTimeout(fire, AUTOSAVE_DELAY_MS);
    }

    /**
     * Serialize and store the board under `key`; updates the "unsaved" indicator. What another tab saved there in
     * the meantime is merged first (js/app/OtherTabs.js); `closing`: into the stored board only, not on screen.
     */
    _writeAutosave(key, { closing = false } = {}) {
        let result, text, other = null;
        const isLocal = !this.cloudBoards?.isCloudBoard, connection = this.cloudBoards?.connection;
        // Until a cloud board has arrived the screen is empty, and the copy from last time may be the only one.
        if (!isLocal && !connection?.everSynced) return false;
        const sequences = this._autosaveSequences ??= new Map();       // per board: switching must not drop a save
        const sequence = (sequences.get(key) || 0) + 1;
        sequences.set(key, sequence);
        this._largeBoardSave = null;
        try {
            if (isLocal && !this.autosaveStore.isLocked(key)) other = this._unseenSave(key);
            if (other?.large) {
                if (closing) return false;       // no time left to read it, and it must not be lost
                this._largeBoardSave = this._saveAfterReading(key, other);
                return true;
            }
            if (other && !closing && this._takeOver(key, other.stored, other.text) === null) {
                this._autosave();                // tries again until the editor is closed or something is typed
                return false;
            }
            text = JSON.stringify({ ...(other && closing ? this._mergedSnapshot(other.text) : this._buildSnapshot()),
                ...(isLocal ? this._nextSave(other?.text) : { records: connection.recordsOnScreen }) });
            result = this.autosaveStore.save(key, text);
            if (result.reason === 'quota') {
                if (!isLocal) {
                    // The board itself is in the cloud (and unsent edits in IndexedDB): only the view is kept here.
                    result = this.autosaveStore.save(key, { ...this._buildSnapshot(), elements: undefined });
                } else if (typeof indexedDB !== 'undefined' && result.text) {
                    this._largeBoardSave = this._saveLargeBoard(key, result, sequence, closing);
                    return true;
                }
            }
        } catch (error) {
            result = { ok: false, reason: 'error', error };
        }
        if (result.ok) {
            // A closing page that comes back (back button) still has to take over what it only merged into the store.
            if (isLocal && !(other && closing)) this._saved(key, text, text);
            this._autosaveSucceeded(key);
            if (this._largeBoardKeys?.delete(key)) deleteLargeBoard(key);
            return true;
        }
        return this._autosaveRefused(result);
    }

    _autosaveSucceeded(key) {
        this._autosaveFailed = false;
        this._setAutosaveStatus(null);
        this._requestPersistentStorage?.();
        if (!this.cloudBoards?.isCloudBoard) this._scheduleBackup?.();
        // The list of boards shows when each was last changed; once in a while is precise enough.
        if (this.localBoards?.keyOf(this.localBoards.currentId) === key && Date.now() - (this._boardStampedAt || 0) > 30_000) {
            this._boardStampedAt = Date.now();
            this.localBoards.update(this.localBoards.currentId, { updatedAt: this._boardStampedAt });
        }
    }

    /** localStorage holds about 5 MB; a larger board goes to IndexedDB and leaves a note under its key. Resolves to true when it is safe. */
    async _saveLargeBoard(key, refusal, sequence, closing) {
        const before = this.autosaveStore.read(key);
        let marked = false;
        try {
            await writeLargeBoard(key, refusal.text, () => {
                // A closing page gets no further than this. The new note tells other tabs; their read waits for this write.
                if (closing) marked = this.autosaveStore.markLarge(key);
            });
        } catch (error) {
            console.warn('[Autosave] IndexedDB', error);
            if (marked && before) this.autosaveStore.save(key, before);      // the note would point to nothing
            if (sequence === this._autosaveSequences.get(key)) this._autosaveRefused(refusal);
            return false;
        }
        if (sequence !== this._autosaveSequences.get(key)) return true;      // a newer save decides what the key holds
        const isOnScreen = this.autosaveKey === key && !this.cloudBoards?.isCloudBoard;
        // Another tab saved while this was being written. If its board was just overwritten, that tab still has it on screen
        // and finds out from the note below.
        if (isOnScreen && this._unseenSave(key) && await readLargeBoard(key) !== refusal.text) {
            return this._writeAutosave(key) && await (this._largeBoardSave ?? true);
        }
        if (!this.autosaveStore.markLarge(key)) { this._autosaveRefused(refusal); return false; }
        if (isOnScreen) this._saved(key, this.autosaveStore.read(key), refusal.text);
        (this._largeBoardKeys ??= new Set()).add(key);
        this._autosaveSucceeded(key);
        return true;
    }

    /** Read back a board stored by _saveLargeBoard(). Nothing is saved until it is on screen. */
    async _loadLargeBoard(key, note) {
        const previousSkipAutosave = this._skipAutosave;
        this._skipAutosave = true;
        let text = null;
        try {
            text = await readLargeBoard(key);
            if (!text) throw new Error('IndexedDB has no saved board.');
            const data = JSON.parse(text);
            if (!Array.isArray(data?.elements)) throw new TypeError('Autosave does not contain an elements array.');
            const leftOut = this._restoreFromData(data);
            this._loaded(key, note, text);
            this._refreshUI();
            (this._largeBoardKeys ??= new Set()).add(key);
            if (leftOut) this._objectsLeftOut(key, text, { large: true });
        } catch (error) {
            console.error('[Autosave load ERROR]', error);
            this.autosaveStore.lock(key);
            this._synced = { key, stored: note, text: null };
            this._handleCorruptAutosave(key, { backupKey: null, error, raw: text });
        } finally {
            this._skipAutosave = previousSkipAutosave;
            this.restoring = null;
        }
    }

    _autosaveRefused(result) {
        if (result.reason === 'locked') {
            this._setAutosaveStatus('locked');
        } else {
            console.warn('[Autosave]', result.reason, result.error);
            const firstFailure = !this._autosaveFailed;
            this._autosaveFailed = true;
            this._setAutosaveStatus('failed');
            if (firstFailure) {
                this._toast(result.reason === 'quota'
                    ? '自動儲存失敗：瀏覽器儲存空間不足，目前內容尚未儲存。請立即匯出 JSON 備份。'
                    : '自動儲存失敗，目前內容尚未儲存。請立即匯出 JSON 備份。', 'error', 12000);
            }
        }
        return false;
    }

    /** Immediate save (import, pagehide: `closing`). Returns true when the snapshot was stored. */
    _flushAutosave({ closing = false } = {}) {
        if (this._autosaveTimer) clearTimeout(this._autosaveTimer);
        this._autosaveTimer = null;
        if (this._skipAutosave || (this.cloudBoards?.isCloudBoard && this.cloudBoards.isReadOnly)) return false;
        return this._writeAutosave(this.autosaveKey, { closing });
    }

    _getAutosaveStatusEl() {
        let el = document.getElementById('autosave-status');
        if (el) return el;
        el = document.createElement('button');
        el.type = 'button';
        el.id = 'autosave-status';
        el.hidden = true;
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        el.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:11000;display:none;' +
            'padding:6px 12px;border-radius:4px;border:1px solid #e57373;background:#3a2222;' +
            'color:#ffb4b4;font-size:12px;cursor:pointer;';
        el.addEventListener('click', () => this._onAutosaveStatusClick());
        document.body.appendChild(el);
        return el;
    }

    /** state: null (hide) | 'failed' | 'locked' */
    _setAutosaveStatus(state) {
        if (!state && !document.getElementById('autosave-status')) return;
        const el = this._getAutosaveStatusEl();
        el.dataset.state = state || '';
        el.hidden = !state;
        el.style.display = state ? '' : 'none';
        if (state === 'locked') {
            el.textContent = '未儲存（自動儲存已暫停）';
            el.title = '自動存檔損毀，已暫停寫入以保護原始資料。點擊可選擇是否覆寫。';
        } else if (state === 'failed') {
            el.textContent = '未儲存';
            el.title = '自動儲存失敗（可能是儲存空間不足）。點擊可匯出 JSON。';
        }
    }

    async _onAutosaveStatusClick() {
        const state = this._getAutosaveStatusEl().dataset.state;
        if (state === 'locked') {
            const key = this.autosaveKey;
            const agreed = this._damagedSave?.key === key ? await this._mayOverwriteDamagedSave()
                : confirm('要用目前白板內容覆寫損毀的自動存檔嗎？（損毀的原始資料已另外備份）');
            if (agreed && this.autosaveStore.isLocked(key)) this._resumeAutosave(key);
        } else if (state === 'failed') {
            Serializer.exportJSON(this);
        }
    }

    /** Before anything replaces the stored board: one that is damaged and has no backup is downloaded first, then the user decides. */
    async _mayOverwriteDamagedSave() {
        const key = this.autosaveKey;
        if (!this._damagedSave || this._damagedSave.key !== key || !this.autosaveStore.isLocked(key)) return true;
        const { raw } = this._damagedSave;
        if (!raw) return confirm('損毀的自動存檔讀不出來，也沒有備份，覆寫後就無法復原。仍要覆寫嗎？');
        downloadBlob(new Blob([raw], { type: 'application/json' }), 'whiteboard-original.json');
        await new Promise(resolve => setTimeout(resolve, 500));      // the question blocks the page: let the download start
        return confirm('自動存檔的原始資料沒有備份，正在下載成檔案 whiteboard-original.json。確認檔案存好後，要覆寫自動存檔嗎？') &&
            this.autosaveKey === key;
    }

    /** Explicit user action: allow writing over the corrupt autosave again. */
    _resumeAutosave(key) {
        this.autosaveStore.unlock(key);
        if (this._damagedSave?.key === key) this._damagedSave = null;
        this._setAutosaveStatus(null);
        if (key === this.autosaveKey) this._autosave();
    }

    _tryLoadAutosave() {
        const key = this.autosaveKey;
        const result = this.autosaveStore.load(key, data => this._restoreFromData(data));
        // Damaged data has nothing to merge with; a large board is only known once it has been read.
        this._synced = ['unavailable', 'large'].includes(result.status) ? null : { key, stored: result.raw, text: null };
        if (result.status === 'ok') this._loaded(key, result.raw, result.raw);
        if (result.status === 'ok') {
            const previousSkipAutosave = this._skipAutosave;
            this._skipAutosave = true;   // restoring must not immediately re-save
            try { this._refreshUI(); } finally { this._skipAutosave = previousSkipAutosave; }
            if (result.leftOut) this._objectsLeftOut(key, result.raw);
        } else if (result.status === 'large') {
            // Asynchronous: the loading screen (index.html) and CloudBoards wait for this promise.
            this.restoring = this._loadLargeBoard(key, result.raw);
        } else if (result.status === 'corrupt') {
            console.error('[Autosave load ERROR]', result.error?.stack || result.error);
            this._handleCorruptAutosave(key, result);
        }
    }

    /**
     * Settles when the board can be shown (index.html removes the loading screen): a large one is read asynchronously,
     * and Markdown notes would first appear as plain text. A slow library is not waited for.
     */
    async firstPicture() {
        await this.restoring;
        if (!this.elements.some(element => element.type === 'markdown')) return;
        await Promise.race([loadMarkdownLibraries(), new Promise(resolve => setTimeout(resolve, 1500))]);
    }

    /** Validate and apply autosave data; throws (leaving the board untouched) when invalid. Returns how many objects were left out. */
    _restoreFromData(data) {
        const previousSkipAutosave = this._skipAutosave;
        this._skipAutosave = true;
        try {
            return Serializer.loadJSONData(this, data, { saved: true });
        } finally {
            this._skipAutosave = previousSkipAutosave;
        }
    }

    /** Translates each sentence separately: the dictionary matches whole lines only. */
    _toastSentences(sentences, details = '') {
        const text = sentences.map(sentence => i18n.t(sentence)).join(i18n.locale === 'zh-TW' ? '' : ' ');
        this._toast(text + (details ? ` (${i18n.t(details)})` : ''), 'error', 15000);
    }

    /** Some objects of the stored board could not be read. The next save will lack them, so keep the original first. */
    _objectsLeftOut(key, raw, { large = false } = {}) {
        // localStorage has no room for a copy of a board that did not fit there itself.
        if (!large && this.autosaveStore.backupCorrupt(key, raw)) {
            this._toastSentences(['有些物件無法讀取，已略過。', '原始存檔已備份。']);
            return;
        }
        this.autosaveStore.lock(key);
        this._damagedSave = { key, raw };
        this._setAutosaveStatus('locked');
        this._toastSentences(['有些物件無法讀取，已略過。', '為避免覆蓋，自動儲存已暫停。', '請點右下角的「未儲存」下載原始資料。']);
    }

    _handleCorruptAutosave(key, { backupKey, error, raw = null }) {
        this._damagedSave = backupKey ? null : { key, raw };
        this._setAutosaveStatus('locked');
        this._toastSentences(backupKey
            ? ['自動存檔已損毀，原始資料已備份。', '為避免覆蓋，自動儲存已暫停。']
            : ['自動存檔已損毀，且無法建立備份（原資料仍保留在瀏覽器中）。', '為避免覆蓋，自動儲存已暫停。',
                ...(raw ? ['請點右下角的「未儲存」下載原始資料。'] : [])], error?.message);
        // Without a backup, starting over would destroy the only copy: that takes a click on the status first.
        if (!backupKey) return;
        // Deferred so the page can paint before the blocking prompt appears.
        setTimeout(() => {
            if (!this.autosaveStore.isLocked(key)) return;
            if (confirm('存檔損毀，已備份。是否從空白白板開始？\n\n「確定」：從空白開始並恢復自動儲存。\n「取消」：維持暫停，原始資料不會被覆寫。')) {
                this._resumeAutosave(key);
            }
        }, 0);
    }
}
