/**
 * Several boards in this browser: the name at the top left opens the list. Switching saves the current board
 * first and never proceeds when that fails.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { isImeKey } from '../core/InputMethod.js';
import { deleteBoard } from '../core/StoredBoard.js';
import { Flyout } from '../ui/Flyout.js';
import { i18n } from '../ui/I18n.js';
import { isSaveKey } from '../ui/ShortcutKey.js';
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
        window.addEventListener('storage', () => {
            this._leaveDeletedBoard();
            this._updateBoardName();
            this._followOtherTab();                 // js/app/OtherTabs.js
        });
        document.addEventListener('visibilitychange', () => {
            // Phones may end a page in the background without any further event.
            if (document.hidden && this._autosaveTimer && this._activePointerId === null) this._flushAutosave();
            this._followOtherTab();
        });
        this._updateBoardName();
    }

    /** Another tab deleted this board: whatever is drawn here now would be saved where nobody finds it. */
    async _leaveDeletedBoard() {
        const { current, currentId } = this.localBoards;
        if (current.id !== currentId && !this.cloudBoards?.isCloudBoard) await this._switchLocalBoard(current.id, { force: true });
    }

    _boardTitle(board = this.localBoards.current) {
        if (board.title) return board.title;
        return `${i18n.t('白板')} ${this.localBoards.list().findIndex(item => item.id === board.id) + 1}`;
    }

    _updateBoardName() {
        const button = document.getElementById('btn-boards');
        if (!button) return;
        button.hidden = Boolean(this.cloudBoards?.isCloudBoard);       // the cloud button shows the name then
        if (button.hidden) this._boardsFlyout?.close({ restoreFocus: false });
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
        let done = false, pressed = null;
        const notePress = event => { pressed = event.target; };
        document.addEventListener('pointerdown', notePress, true);
        const finish = (keep, stayOpen = false) => {
            if (done) return;
            done = true;
            document.removeEventListener('pointerdown', notePress, true);
            if (keep && input.value.trim()) this.localBoards.update(current.id, { title: input.value });
            this._updateBoardName();
            if (!stayOpen) { this._boardsFlyout.close(); return; }
            row.querySelector('.board-item-title').textContent = this._boardTitle(this.localBoards.current);
            input.replaceWith(row);
        };
        input.addEventListener('keydown', event => {
            if (isSaveKey(event)) return;
            event.stopPropagation();
            if (isImeKey(event)) return;
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.preventDefault();                // or Enter would also press the button that gets the focus back
            finish(event.key === 'Enter');
        });
        // A click on another entry of the menu still has to reach it. Safari does not focus a button that is clicked.
        input.addEventListener('blur', event => finish(true, Boolean((event.relatedTarget || pressed)?.closest?.('#boards-menu'))));
    }

    /**
     * Save the board on screen completely. Returns false (with a message) when that is not possible.
     * `copying`: what is on screen becomes a new board right after this.
     */
    async _settleLocalBoard({ copying = false } = {}) {
        this._keepOpenEdits();
        this.algorithmPlayer?.close();
        if (this.restoring) await this.restoring;
        if (this.cloudBoards?.isCloudBoard) {
            try { if (!await this.cloudBoards.returnToLocal()) return false; }
            catch (error) { this._toast(error.message, 'error', 6000); return false; }
        }
        // A locked (damaged) autosave must not be written over.
        const saved = this.autosaveStore.isLocked(this.autosaveKey) ? copying || await this._keepWorkElsewhere()
            : this._flushAutosave() && await (this._largeBoardSave ?? true);
        if (!saved) this._toast('目前的白板還沒存好，先不切換。請匯出 JSON 後再試。', 'error', 6000);
        return saved;
    }

    /** What was made here since the damaged autosave was loaded becomes a board of its own. */
    async _keepWorkElsewhere() {
        if (!this._changedSinceLoad()) return true;
        try {
            const board = await this._storeNewBoard(this._freeBoardTitle(this._boardTitle()), this._buildSnapshot());
            this._toastSentences(['這張白板的自動存檔損毀，畫面上的內容已另存成新白板。'], board.title);
            return true;
        } catch (error) {
            console.warn('[Whiteboard]', error);
            return false;
        }
    }

    async _switchLocalBoard(id, { force = false } = {}) {
        if (this._switchingBoard || (id === this.localBoards.currentId && !force)) return;
        this.cloudBoards?.cancelOpening?.();
        this._switchingBoard = true;
        try {
            if (!force && !await this._settleLocalBoard()) return;
            await this._showLocalBoard(id);
        } finally { this._switchingBoard = false; }
    }

    async _showLocalBoard(id) {
        clearTimeout(this._autosaveTimer);
        this._autosaveTimer = null;
        this.localBoards.setCurrent(id);
        this.autosaveKey = this.localBoards.keyOf(id);
        this._skipAutosave = true;
        try {
            this.selectionManager.clear();
            this.elements = [];
            this.history.clear();
            this._cancelCameraAnimation?.({ save: false });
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
        this.cloudBoards?.cancelOpening?.();
        this._switchingBoard = true;
        try {
            if (!await this._settleLocalBoard({ copying: copy })) return;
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
        if (this._switchingBoard || this.cloudBoards?.isCloudBoard || !confirm(`${i18n.t('要刪除這張白板嗎？刪除後無法復原。')}\n\n${this._boardTitle(current)}`)) return;
        const key = this.localBoards.keyOf(current.id), next = this.localBoards.remove(current.id);
        if (!next) return;
        await (this._largeBoardSave ?? null);
        await this._switchLocalBoard(next.id, { force: true });
        await deleteBoard(key);
    }
}
