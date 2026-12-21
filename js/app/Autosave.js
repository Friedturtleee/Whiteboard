/**
 * Local autosave (AutosaveStore), status indicator and corrupt-snapshot recovery.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { Serializer } from '../core/Serializer.js?v=2';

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

    /** Serialize and store the board under `key`; updates the "unsaved" indicator. */
    _writeAutosave(key) {
        let result;
        try {
            result = this.autosaveStore.save(key, this._buildSnapshot());
        } catch (error) {
            result = { ok: false, reason: 'error', error };
        }
        if (result.ok) {
            this._autosaveFailed = false;
            this._setAutosaveStatus(null);
            return true;
        }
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

    /** Immediate save (pagehide, import). Returns true when the snapshot was stored. */
    _flushAutosave() {
        if (this._autosaveTimer) clearTimeout(this._autosaveTimer);
        this._autosaveTimer = null;
        if (this._skipAutosave || (this.cloudBoards?.isCloudBoard && this.cloudBoards.isReadOnly)) return false;
        return this._writeAutosave(this.autosaveKey);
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

    _onAutosaveStatusClick() {
        const state = this._getAutosaveStatusEl().dataset.state;
        if (state === 'locked') {
            if (confirm('要用目前白板內容覆寫損毀的自動存檔嗎？（損毀的原始資料已另外備份）')) {
                this._resumeAutosave(this.autosaveKey);
            }
        } else if (state === 'failed') {
            Serializer.exportJSON(this);
        }
    }

    /** Explicit user action: allow writing over the (backed-up) corrupt autosave again. */
    _resumeAutosave(key) {
        this.autosaveStore.unlock(key);
        this._setAutosaveStatus(null);
        if (key === this.autosaveKey) this._autosave();
    }

    _tryLoadAutosave() {
        const key = this.autosaveKey;
        const result = this.autosaveStore.load(key, data => this._restoreFromData(data));
        if (result.status === 'ok') {
            const previousSkipAutosave = this._skipAutosave;
            this._skipAutosave = true;   // restoring must not immediately re-save
            try { this._refreshUI(); } finally { this._skipAutosave = previousSkipAutosave; }
        } else if (result.status === 'corrupt') {
            console.error('[Autosave load ERROR]', result.error?.stack || result.error);
            this._handleCorruptAutosave(key, result);
        }
    }

    /** Validate and apply autosave data; throws (leaving the board untouched) when invalid. */
    _restoreFromData(data) {
        const previousSkipAutosave = this._skipAutosave;
        this._skipAutosave = true;
        try {
            Serializer.loadJSONData(this, data);
        } finally {
            this._skipAutosave = previousSkipAutosave;
        }
    }

    _handleCorruptAutosave(key, { backupKey, error }) {
        this._setAutosaveStatus('locked');
        // Translate each sentence separately: the dictionary matches whole lines only.
        const sep = i18n.locale === 'zh-TW' ? '' : ' ';
        this._toast(i18n.t(backupKey
            ? '自動存檔已損毀，原始資料已備份。'
            : '自動存檔已損毀，且無法建立備份（原資料仍保留在瀏覽器中）。') +
            sep + i18n.t('為避免覆蓋，自動儲存已暫停。') +
            (error?.message ? ` (${error.message})` : ''), 'error', 15000);
        // Deferred so the page can paint before the blocking prompt appears.
        setTimeout(() => {
            if (!this.autosaveStore.isLocked(key)) return;
            if (confirm('存檔損毀，已備份。是否從空白白板開始？\n\n「確定」：從空白開始並恢復自動儲存。\n「取消」：維持暫停，原始資料不會被覆寫。')) {
                this._resumeAutosave(key);
            }
        }, 0);
    }
}
