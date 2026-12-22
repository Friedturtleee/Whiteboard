/**
 * Several boards in this browser: the name at the top left opens the list. Switching saves the current board
 * first and never proceeds when that fails.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { isLargeBoardNote } from '../core/AutosaveStore.js';
import { withStore } from '../core/BrowserDatabase.js';
import { Flyout } from '../ui/Flyout.js';
import { i18n } from '../ui/I18n.js';
import { DEFAULT_ZOOM } from './constants.js';

const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
};
const icon = name => { const element = make('span', 'material-symbols-outlined', name); element.setAttribute('aria-hidden', 'true'); return element; };

export class LocalBoardsModule {
    _bindLocalBoards() {
        const button = document.getElementById('btn-boards'), menu = document.getElementById('boards-menu');
        if (!button || !menu) return;
        const flyout = this._boardsFlyout = new Flyout(button, menu);
        button.addEventListener('click', () => {
            if (!flyout.isOpen) this._renderBoardsMenu(menu);
            flyout.toggle();
        });
        // Two tabs on the same board: take over what the other one saved instead of overwriting it.
        window.addEventListener('storage', event => {
            if (event.key === this.autosaveKey && event.newValue && !this.cloudBoards?.isCloudBoard) this._boardSavedElsewhere = event.newValue;
            // The other tab deleted this board: whatever is drawn here now would be saved where nobody finds it.
            if (this.localBoards.current.id !== this.localBoards.currentId && !this.cloudBoards?.isCloudBoard) this._switchLocalBoard(this.localBoards.current.id, { force: true });
            this._updateBoardName();
            this._followOtherTab();
        });
        document.addEventListener('visibilitychange', () => this._followOtherTab());
        this._updateBoardName();
    }

    _boardTitle(board = this.localBoards.current) {
        if (board.title) return board.title;
        return `${i18n.t('白板')} ${this.localBoards.list().findIndex(item => item.id === board.id) + 1}`;
    }

    _updateBoardName() {
        const button = document.getElementById('btn-boards');
        if (!button) return;
        button.hidden = Boolean(this.cloudBoards?.isCloudBoard);       // the cloud button shows the name then
        const label = button.querySelector('.board-name'), title = this._boardTitle();
        if (label.textContent !== title) label.textContent = title;
        button.setAttribute('aria-label', `${i18n.t('我的白板')}: ${title}`);
        button.dataset.backup = this._backupState || 'off';
    }

    _renderBoardsMenu(menu) {
        const { current } = this.localBoards;
        const item = (iconName, label, run, className = '') => {
            const button = make('button', `flyout-item ${className}`);
            button.type = 'button';
            button.setAttribute('role', 'menuitem');
            button.append(icon(iconName), make('span', 'flyout-label', label));
            button.addEventListener('click', run);
            return button;
        };
        const boards = this.localBoards.list().map(board => {
            const button = make('button', 'flyout-item board-item');
            button.type = 'button';
            button.setAttribute('role', 'menuitemradio');
            button.setAttribute('aria-checked', String(board.id === current.id));
            const label = make('span', 'flyout-label');
            label.append(make('span', 'board-item-title whiteboard-user-content', this._boardTitle(board)));
            if (board.updatedAt) {
                const date = make('small', '', new Date(board.updatedAt).toLocaleString(i18n.locale, { dateStyle: 'short', timeStyle: 'short' }));
                date.dataset.noI18n = '';
                label.append(date);
            }
            button.append(icon(board.id === current.id ? 'check' : 'draft'), label);
            button.addEventListener('click', () => this._switchLocalBoard(board.id));
            return button;
        });
        const list = make('div', 'board-list');
        list.append(...boards);
        const separator = make('div', 'flyout-separator');
        separator.setAttribute('role', 'separator');
        const remove = item('delete', '刪除這張白板…', () => this._removeLocalBoard(), 'flyout-danger');
        remove.disabled = boards.length < 2;
        const rename = item('edit', '重新命名', event => {
            event.stopPropagation();               // the menu stays open: the name is typed in place
            this._renameLocalBoard(list.querySelector('[aria-checked="true"]'));
        });
        const backup = item('cloud_upload', '備份與還原…', () => this._openBackupDialog());
        const state = make('small', '', this._backupSummary());
        state.dataset.noI18n = '';
        state.dataset.state = this._backupState;
        backup.lastChild.append(state);
        menu.replaceChildren(list, separator, item('add', '新增白板', () => this._addLocalBoard()), rename,
            item('content_copy', '建立這張白板的副本', () => this._addLocalBoard({ copy: true })), remove, separator.cloneNode(), backup);
    }

    _renameLocalBoard(row) {
        const { current } = this.localBoards;
        const input = make('input', 'board-rename');
        input.type = 'text';
        input.maxLength = 80;
        input.value = this._boardTitle(current);
        input.setAttribute('aria-label', '白板名稱');
        row.replaceWith(input);
        input.focus();
        input.select();
        let done = false;
        const finish = keep => {
            if (done) return;
            done = true;
            if (keep && input.value.trim()) this.localBoards.update(current.id, { title: input.value });
            this._updateBoardName();
            this._boardsFlyout.close();
        };
        input.addEventListener('keydown', event => {
            event.stopPropagation();
            if (event.isComposing) return;
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.preventDefault();                // or Enter would also press the button that gets the focus back
            finish(event.key === 'Enter');
        });
        input.addEventListener('blur', () => finish(true));
    }

    /** Save the board on screen completely. Returns false (with a message) when that is not possible. */
    async _settleLocalBoard() {
        this._finishInlineEditing?.();
        this._finishTextEditing();
        this._dismissPendingDialogs?.({ commitMarkdown: true, preservePreview: true });
        this.algorithmPlayer?.close();
        if (this.restoring) await this.restoring;
        if (this.cloudBoards?.isCloudBoard) {
            try { if (!await this.cloudBoards.returnToLocal()) return false; }
            catch (error) { this._toast(error.message, 'error', 6000); return false; }
        }
        // A locked (damaged) autosave is already backed up and must not be written over.
        if (this.autosaveStore.isLocked(this.autosaveKey)) return true;
        const saved = this._flushAutosave() && await (this._largeBoardSave ?? true);
        if (!saved) this._toast('目前的白板還沒存好，先不切換。請匯出 JSON 後再試。', 'error', 6000);
        return saved;
    }

    async _switchLocalBoard(id, { force = false } = {}) {
        if (this._switchingBoard || (id === this.localBoards.currentId && !force)) return;
        this._switchingBoard = true;
        try {
            if (!force && !await this._settleLocalBoard()) return;
            await this._showLocalBoard(id);
        } finally { this._switchingBoard = false; }
    }

    async _showLocalBoard(id) {
        clearTimeout(this._autosaveTimer);
        this._autosaveTimer = null;
        this._boardSavedElsewhere = null;
        this.localBoards.setCurrent(id);
        this.autosaveKey = this.localBoards.keyOf(id);
        this._skipAutosave = true;
        try {
            this.selectionManager.clear();
            this.elements = [];
            this.history.clear();
            this.camera.zoom = DEFAULT_ZOOM;
            this._initCamera();
            this.layerManager._reindex();
            this._setAutosaveStatus(null);
        } finally { this._skipAutosave = false; }
        this._tryLoadAutosave();
        if (this.restoring) await this.restoring;
        this.toolbar.setTool('select');
        this._updatePanels();
        this._updateBoardName();
    }

    _boardTitles() { return new Set(this.localBoards.list().map(board => this._boardTitle(board))); }

    /** '白板 3': the next number that is not in use. */
    _nextBoardTitle() {
        const names = this._boardTitles();
        let number = names.size + 1;
        while (names.has(`${i18n.t('白板')} ${number}`)) number++;
        return `${i18n.t('白板')} ${number}`;
    }

    /** `title`, or 'title (2)', 'title (3)'… when a board already has that name. */
    _freeBoardTitle(title) {
        const names = this._boardTitles(), wanted = String(title || '').trim() || this._nextBoardTitle();
        if (!names.has(wanted)) return wanted;
        const base = wanted.replace(/ \(\d+\)$/, '');
        let number = 2;
        while (names.has(`${base} (${number})`)) number++;
        return `${base} (${number})`;
    }

    async _addLocalBoard({ copy = false } = {}) {
        if (this._switchingBoard) return;
        this._switchingBoard = true;
        try {
            if (!await this._settleLocalBoard()) return;
            const snapshot = copy ? this._buildSnapshot() : null;
            const title = copy ? this._freeBoardTitle(this._boardTitle()) : this._nextBoardTitle();
            // Keep the names of older, unnamed boards as they are shown now.
            const { current } = this.localBoards;
            if (!current.title) this.localBoards.update(current.id, { title: this._boardTitle(current) });
            const board = this.localBoards.add(title);
            if (!board) { this._toast('瀏覽器儲存空間不足，無法新增白板。', 'error', 6000); return; }
            await this._showLocalBoard(board.id);
            if (snapshot) {
                this._restoreFromData(snapshot);
                this._refreshUI();
            }
            this._flushAutosave();
        } finally { this._switchingBoard = false; }
    }

    async _removeLocalBoard() {
        const { current } = this.localBoards;
        if (this._switchingBoard || !confirm(`${i18n.t('要刪除這張白板嗎？刪除後無法復原。')}\n\n${this._boardTitle(current)}`)) return;
        const key = this.localBoards.keyOf(current.id), next = this.localBoards.remove(current.id);
        if (!next) return;
        await (this._largeBoardSave ?? null);
        await this._switchLocalBoard(next.id, { force: true });
        try { localStorage.removeItem(key); } catch { /* nothing stored */ }
        withStore('snapshots', 'readwrite', store => store.delete(key)).catch(() => {});
    }

    _isBusyWithBoard() {
        return Boolean(this._switchingBoard || this.cloudBoards?.isCloudBoard || this._activePointerId !== null || this._textEditing ||
            this._inlineEdit || this._pendingElementDialogElement || this._autosaveTimer);
    }

    /** Show what another tab saved for this board, once nothing here is in progress. */
    async _followOtherTab() {
        const text = this._boardSavedElsewhere, key = this.autosaveKey;
        if (!text || this._isBusyWithBoard()) return;
        this._boardSavedElsewhere = null;
        let data;
        try {
            data = JSON.parse(text);
            if (isLargeBoardNote(data)) data = JSON.parse((await withStore('snapshots', 'readonly', store => store.get(key))).text);
        } catch { return; }
        // Reading a large board takes a moment; meanwhile the user may have started something here.
        if (this.autosaveKey !== key) return;
        if (this._isBusyWithBoard()) { this._boardSavedElsewhere ??= text; return; }
        const view = { x: this.camera.x, y: this.camera.y, zoom: this.camera.zoom };
        if (!Array.isArray(data?.elements) || JSON.stringify(data.elements) === JSON.stringify(this._buildSnapshot().elements)) return;
        try { this._restoreFromData(data); } catch { return; }
        Object.assign(this.camera, view);
        this._skipAutosave = true;
        try { this._refreshUI(); } finally { this._skipAutosave = false; }
    }
}
