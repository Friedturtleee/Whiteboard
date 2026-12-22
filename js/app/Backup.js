/**
 * Boards live in the browser's storage, which "clear browsing data" empties. This keeps copies outside of it:
 * automatically as JSON files in a folder of the user's choice (Chrome, Edge), or as one downloaded file.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { isLargeBoardNote } from '../core/AutosaveStore.js';
import { withStore } from '../core/BrowserDatabase.js';
import { MAX_BACKUP_BYTES, backupFileName, createBackup, isBackupText, readBackup, textKey } from '../core/BackupFile.js';
import { Serializer } from '../core/Serializer.js';
import { i18n } from '../ui/I18n.js';
import { bindModal } from '../ui/Modal.js';

const SETTINGS_KEY = 'backup-folder';
const IS_SAFARI = typeof navigator !== 'undefined' && /^((?!chrome|chromium|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent ?? '');
const BACKUP_DELAY_MS = 4000, BACKUP_INTERVAL_MS = 15_000;
const LAST_DOWNLOAD_KEY = 'wb_last_backup';

const canPickFolder = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
};

export class BackupModule {
    /** Continue the automatic backup of earlier visits. */
    async _initBackup() {
        this._backup = null;               // { handle, files: { boardId: { name, key } }, savedAt }
        this._backupState = 'off';         // 'off' | 'on' | 'paused' (needs the user's permission again) | 'failed'
        if (!canPickFolder()) return;
        try {
            this._backup = (await withStore('settings', 'readonly', store => store.get(SETTINGS_KEY))) || null;
            if (!this._backup) return;
            this._backupState = await this._backup.handle.queryPermission({ mode: 'readwrite' }) === 'granted' ? 'on' : 'paused';
        } catch (error) {
            console.warn('[Backup]', error);
            this._backupState = this._backup ? 'failed' : 'off';
        }
        if (this._backupState === 'on') this._scheduleBackup();
        else this._toast('自動備份已暫停。請點左上角的白板名稱，開啟「備份與還原」繼續。', 7000);
        this._updateBoardName();
    }

    /** Ask the browser not to evict the boards when the disk runs full. Firefox would show a question, so not there. */
    _requestPersistentStorage() {
        if (this._askedPersistence || /firefox/i.test(navigator.userAgent)) return;
        this._askedPersistence = true;
        navigator.storage?.persist?.().catch(() => {});
    }

    // ── Reading and adding boards ────────────────────────────────────────

    /** The stored JSON of a local board, or null when it is empty. */
    async _localBoardText(id) {
        const onScreen = id === this.localBoards.currentId && !this.cloudBoards?.isCloudBoard && !this.restoring;
        if (onScreen && !this.autosaveStore.isLocked(this.autosaveKey)) return JSON.stringify(this._buildSnapshot());
        const key = this.localBoards.keyOf(id), text = localStorage.getItem(key);
        if (!text) return null;
        let data;
        try { data = JSON.parse(text); } catch { return null; }
        if (isLargeBoardNote(data)) return (await withStore('snapshots', 'readonly', store => store.get(key)))?.text ?? null;
        return Array.isArray(data?.elements) ? text : null;
    }

    async _allLocalBoards() {
        const boards = [];
        for (const board of this.localBoards.list()) {
            const text = await this._localBoardText(board.id);
            if (text) boards.push({ id: board.id, title: this._boardTitle(board), text });
        }
        return boards;
    }

    async _storeNewBoard(title, data) {
        const text = JSON.stringify(data);
        const board = this.localBoards.add(title);
        if (!board) throw new Error('瀏覽器儲存空間不足，無法新增白板。');
        const key = this.localBoards.keyOf(board.id), result = this.autosaveStore.save(key, text);
        if (result.ok) return board;
        try {
            if (result.reason !== 'quota') throw result.error;
            await withStore('snapshots', 'readwrite', store => store.put({ key, text, savedAt: Date.now() }));
            if (!this.autosaveStore.markLarge(key)) throw new Error('瀏覽器儲存空間不足，無法新增白板。');
            return board;
        } catch (error) {
            this.localBoards.remove(board.id);
            throw error;
        }
    }

    // ── One file with everything ─────────────────────────────────────────

    async _downloadBackup() {
        const boards = await this._allLocalBoards();
        const blob = new Blob([createBackup(boards)], { type: 'application/json' });
        const link = document.createElement('a'), now = new Date();
        const two = value => String(value).padStart(2, '0');
        link.href = URL.createObjectURL(blob);
        link.download = `CP Whiteboard ${i18n.t('備份')} ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
        try { localStorage.setItem(LAST_DOWNLOAD_KEY, String(Date.now())); } catch { /* only a reminder */ }
        this._toast(`已下載 ${boards.length} 張白板。`, 3000);
    }

    /** Add the boards of the given files. Existing boards are never replaced. */
    async _restoreBackup(files) {
        let restored = 0, last = null;
        const problems = [];
        for (const file of files) {
            try {
                if (file.size > MAX_BACKUP_BYTES) throw new TypeError('檔案超過 200 MB。');
                for (const { title, data } of readBackup(await file.text(), file.name.replace(/\.json$/i, ''))) {
                    // Build it off-canvas first: a board that cannot be opened must not be added.
                    Serializer.loadJSONData({
                        elements: [], camera: { x: 0, y: 0, zoom: 1 }, history: { clear() {} }, selectionManager: { clear() {} }, renderer: { markDirty() {} }
                    }, data);
                    last = await this._storeNewBoard(this._freeBoardTitle(title), data);
                    restored++;
                }
            } catch (error) { problems.push(`${file.name}: ${i18n.t(error.message)}`); }
        }
        if (problems.length) this._toast(problems.slice(0, 3).join('\n'), 'error', 8000);
        if (!restored) return 0;
        this._toast(`已還原 ${restored} 張白板，可從左上角切換。`, 4000);
        this._updateBoardName();
        if (!this.elements.length && !this.cloudBoards?.isCloudBoard) await this._switchLocalBoard(last.id);
        this._scheduleBackup();
        return restored;
    }

    /** Used by 匯入 JSON: a backup adds boards instead of replacing the one on screen. */
    async _restoreIfBackup(file) {
        if (!isBackupText(await file.slice(0, 200).text())) return false;
        await this._restoreBackup([file]);
        return true;
    }

    // ── Folder ───────────────────────────────────────────────────────────

    async _chooseBackupFolder() {
        let handle;
        try { handle = await window.showDirectoryPicker({ id: 'cp-whiteboard', mode: 'readwrite', startIn: 'documents' }); }
        catch (error) {
            if (error.name !== 'AbortError') this._toast('無法使用這個資料夾，請換一個。', 'error', 5000);
            return;
        }
        this._backup = { handle, files: {}, savedAt: 0 };
        this._backupState = 'on';
        await this._runBackup({ all: true });
    }

    async _resumeBackup() {
        try {
            if (await this._backup.handle.requestPermission({ mode: 'readwrite' }) !== 'granted') return;
            this._backupState = 'on';
            await this._runBackup({ all: true });
        } catch (error) { this._backupFailed(error); }
    }

    async _stopBackup() {
        this._backup = null;
        this._backupState = 'off';
        await withStore('settings', 'readwrite', store => store.delete(SETTINGS_KEY)).catch(() => {});
        this._updateBoardName();
    }

    /** Called after every save of a local board. */
    _scheduleBackup() {
        if (this._backupState !== 'on' || this._backupTimer) return;
        const wait = Math.max(BACKUP_DELAY_MS, (this._backupRanAt || 0) + BACKUP_INTERVAL_MS - Date.now());
        this._backupTimer = setTimeout(() => {
            this._backupTimer = null;
            this._runBackup();
        }, wait);
    }

    /** Write every board that changed since the last time. One run at a time. */
    async _runBackup({ all = false } = {}) {
        if (this._backupState !== 'on' || this._backupRunning) return;
        this._backupRunning = true;
        this._backupRanAt = Date.now();
        const { handle, files } = this._backup, backup = this._backup;
        try {
            for (const { id, title, text } of await this._allLocalBoards()) {
                if (backup !== this._backup) return;                // stopped or changed meanwhile
                const known = files[id], key = textKey(`${title}\n${text}`);
                if (known?.key === key && !all) continue;
                const name = await this._backupNameFor(handle, title, known?.name, files);
                const writable = await (await handle.getFileHandle(name, { create: true })).createWritable();
                await writable.write(text);
                await writable.close();                             // replaces the old file only now
                // A renamed board leaves its former file behind; only files written by this backup are removed.
                if (known && known.name !== name) await handle.removeEntry(known.name).catch(() => {});
                files[id] = { name, key };
            }
            backup.savedAt = Date.now();
            await withStore('settings', 'readwrite', store => store.put({ ...backup, key: SETTINGS_KEY }));
        } catch (error) {
            this._backupFailed(error);
        } finally {
            this._backupRunning = false;
            this._updateBoardName();
            this._refreshBackupDialog?.();
        }
    }

    async _backupNameFor(handle, title, current, files) {
        const own = Object.values(files).map(file => file.name.toLowerCase());
        if (current && backupFileName(title).replace(/\.json$/, '') === current.replace(/( \(\d+\))?\.json$/, '')) return current;
        const taken = new Set(own);
        for (;;) {
            const name = backupFileName(title, taken);
            // Never write over a file that this backup did not create.
            try { await handle.getFileHandle(name); taken.add(name.toLowerCase()); }
            catch (error) {
                if (error.name === 'NotFoundError') return name;
                if (error.name !== 'TypeMismatchError') throw error;
                taken.add(name.toLowerCase());
            }
        }
    }

    _backupFailed(error) {
        console.warn('[Backup]', error);
        const paused = error?.name === 'NotAllowedError';
        if (this._backupState === 'on') {
            this._toast(paused ? '自動備份已暫停。請點左上角的白板名稱，開啟「備份與還原」繼續。'
                : '自動備份失敗，請確認資料夾還在，並重新選擇。', 'error', 8000);
        }
        this._backupState = paused ? 'paused' : 'failed';
        this._updateBoardName();
    }

    // ── Dialog ───────────────────────────────────────────────────────────

    _backupSummary() {
        const time = value => new Date(value).toLocaleString(i18n.locale, { dateStyle: 'short', timeStyle: 'short' });
        if (this._backupState === 'on') return this._backup.savedAt ? `${i18n.t('上次備份')} ${time(this._backup.savedAt)}` : i18n.t('自動備份中');
        if (this._backupState === 'paused') return i18n.t('自動備份已暫停');
        if (this._backupState === 'failed') return i18n.t('自動備份失敗');
        let last = 0;
        try { last = Number(localStorage.getItem(LAST_DOWNLOAD_KEY)) || 0; } catch { /* private mode */ }
        return last ? `${i18n.t('上次備份')} ${time(last)}` : i18n.t('尚未備份');
    }

    _openBackupDialog() {
        const overlay = make('div', 'modal-overlay'), dialog = make('div', 'modal-dialog backup-dialog');
        const title = make('h3', '', '備份與還原');
        title.id = 'backup-dialog-title';
        dialog.setAttribute('aria-labelledby', title.id);
        const content = make('div', 'backup-content');
        const actions = make('div', 'modal-actions'), close = make('button', 'btn-primary', '關閉');
        close.type = 'button';
        actions.append(close);
        dialog.append(title, content, actions);
        overlay.append(dialog);
        const button = (label, run, className = 'btn-secondary') => {
            const element = make('button', className, label);
            element.type = 'button';
            element.addEventListener('click', async () => {
                element.disabled = true;
                try { await run(); } catch (error) { this._toast(error.message, 'error', 6000); }
                if (this._refreshBackupDialog) this._refreshBackupDialog();
            });
            return element;
        };
        const section = (heading, text, ...controls) => {
            const element = make('section', 'backup-section'), info = make('div', 'backup-info');
            info.append(make('h4', '', heading), text);
            element.append(info, ...controls);
            return element;
        };
        const picker = make('input');
        picker.type = 'file';
        picker.accept = '.json,application/json';
        picker.multiple = true;
        picker.hidden = true;
        picker.addEventListener('change', async () => {
            const files = [...picker.files];
            dismiss();
            if (files.length) await this._restoreBackup(files);
        });
        this._refreshBackupDialog = () => {
            const state = this._backupState, status = make('p', 'backup-status');
            let folder;
            if (!canPickFolder()) {
                status.textContent = '這個瀏覽器不支援，請改用下面的下載（Chrome 和 Edge 可以自動備份）。';
                folder = section('自動備份到資料夾', status);
            } else if (state === 'off') {
                status.textContent = '選一個資料夾，之後每次修改都會自動存成 JSON 檔。';
                folder = section('自動備份到資料夾', status, button('選擇資料夾…', () => this._chooseBackupFolder()));
            } else {
                const name = make('strong', 'whiteboard-user-content', this._backup.handle.name), detail = make('span', '', this._backupSummary());
                detail.dataset.noI18n = '';
                status.append(name, ' · ', detail);
                status.dataset.state = state;
                const again = state === 'paused' ? button('繼續備份', () => this._resumeBackup(), 'btn-primary')
                    : state === 'failed' ? button('選擇資料夾…', () => this._chooseBackupFolder(), 'btn-primary') : null;
                folder = section('自動備份到資料夾', status, ...(again ? [again] : []), button('停止', () => this._stopBackup()));
            }
            content.replaceChildren(
                make('p', 'backup-note', '白板只存在這個瀏覽器裡。清除瀏覽資料，或換一台電腦，就看不到了。'),
                ...(IS_SAFARI ? [make('p', 'backup-note', 'Safari 會刪除七天沒有使用的網站資料，請記得下載備份。')] : []), folder,
                section('下載全部白板', make('p', '', '存成一個檔案，可以放到雲端硬碟或帶到別台電腦。'), button('下載', () => this._downloadBackup())),
                section('還原', make('p', '', '選擇備份檔或匯出的 JSON。會新增白板，不會蓋掉現有的。'), button('選擇檔案…', () => picker.click())), picker);
        };
        this._refreshBackupDialog();
        const dismiss = () => {
            this._refreshBackupDialog = null;
            release();
            overlay.remove();
        };
        close.addEventListener('click', dismiss);
        overlay.addEventListener('pointerdown', event => { if (event.target === overlay) dismiss(); });
        document.body.append(overlay);
        const release = bindModal(dialog, { onCancel: dismiss, initialFocus: close });
    }
}
