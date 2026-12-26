import { loadMarkdownLibraries } from '../elements/MarkdownLibraries.js';
import { i18n } from '../ui/I18n.js';
import { Serializer } from '../core/Serializer.js';
import {
    SYNC_CODES_KEY, createSyncCode, currentSyncCode, displayName, forgetSharedBoard, forgetSyncCode, rememberSharedBoard, sharedBoards,
    syncCodes
} from './CloudIdentity.js';
import { bindModal, isModalOpen } from '../ui/Modal.js';
import { button, make } from './DialogParts.js';
import { SharePanel } from './SharePanel.js';
import { SyncCodePanel } from './SyncCodePanel.js';

const CLOUD_CACHE_PREFIX = 'cp_whiteboard_cloud_v1';
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const LAST_BOARD_KEY = 'cp_whiteboard_cloud_last';
/** Stands for the sync code in the keys of what this browser keeps of boards that were opened with a link. */
const GUEST = 'guest';
const REQUEST_TIMEOUT_MS = 15_000;
const SYNC_DELAY_MS = 180;
const GESTURE_RETRY_MS = 120;
/** For an open editor when another board takes the place of this one: keep what it shows. */
const KEEP_EDITS = { commitMarkdown: true, preservePreview: true };
const CLOUD_ROLE_LABELS = { editor: 'Editor', viewer: 'Viewer' };

export class CloudBoards {
    constructor(app) {
        this.app = app;
        this.config = window.WHITEBOARD_CLOUD_CONFIG || {};
        this.modal = null;
        this.panelRenderRevision = 0;
        this.activeBoard = null;
        this.access = null;                    // how the open board was opened: { userId, code } or { userId: GUEST, shareToken }
        this.connection = null;
        this.boardOpenRevision = 0;
        this.syncTimer = null;
        this.localSnapshot = null;
        this.localAutosaveKey = null;
        this.reconnectTimer = null;
        this.reconnectDelay = 1000;
        this.isCloudBoard = false;
        this.isReadOnly = false;
        this.draftUnsaved = false;             // access ended and the unsynced edits fit nowhere but on screen
        this.statusOverride = '';
        // Visitors of a site without a cloud server should not see a button that cannot work.
        const trigger = document.getElementById('btn-cloud-boards');
        if (trigger && !this._configured() && !LOCAL_HOSTS.includes(location.hostname)) trigger.hidden = true;
        this._renderStatus();
        const openingSharedBoard = this._hasShareParams();
        this._openSharedUrl();
        if (!openingSharedBoard) this._resumeLastBoard();
        // A link pasted into the address bar of an open whiteboard changes only the part after "#".
        window.addEventListener('hashchange', () => this._openSharedUrl());
        window.addEventListener('storage', event => {
            if (event.key === SYNC_CODES_KEY) this._syncCodesChangedElsewhere().catch(error => this._showError(error));
        });
        // Waking from sleep or changing networks often leaves a socket that only looks open.
        window.addEventListener('online', () => this._checkConnectionNow());
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') this._checkConnectionNow();
            else this.connection?.savePending();
        });
        window.addEventListener('beforeunload', event => {
            if (this.isCloudBoard && !this.isReadOnly && this.syncTimer) {
                clearTimeout(this.syncTimer);
                this.syncTimer = null;
                this.connection?.syncLocalState();
            }
            if (!this._hasUnsavedEdits()) return;
            event.preventDefault();
            event.returnValue = '';
        });
        // A drag holds back the next synchronization. What was done before it must not wait: someone else may change it too.
        window.addEventListener('pointerdown', event => {
            if (event.isPrimary && !this.app._isCreating && !this.app.tools?.active) this._flushPendingLocalChange(this.connection);
        });
        // The same between two quick steps on the keyboard, which one undo would take back together otherwise.
        window.addEventListener('keydown', event => {
            if (!event.repeat && this.connection?.startNewUndoStep && !this._isMidGesture()) this._flushPendingLocalChange(this.connection);
        }, true);
        window.addEventListener('pagehide', () => {
            clearTimeout(this.syncTimer);
            this.syncTimer = null;
            if (!this.isReadOnly) {
                this.app._finishInlineEditing?.();
                this.app._finishTextEditing?.();
                this.app._flushAutosave?.({ closing: true });
                this.connection?.syncLocalState();
                this.connection?.savePending();
            }
        });
        window.addEventListener('pageshow', event => {
            if (!event.persisted || !this.isCloudBoard || !this.connection ||
                this.connection.status === 'revoked') return;
            const state = this.connection.socket?.readyState;
            if (state === WebSocket.CLOSED || state === WebSocket.CLOSING) {
                this.reconnectDelay = 1000;
                this.reconnect(this.connection);
            }
        });
    }

    _hasShareParams() {
        const params = [new URLSearchParams(location.search), new URLSearchParams(location.hash.slice(1))];
        return params.some(item => item.has('share'));
    }

    _checkConnectionNow() {
        const connection = this.connection;
        if (!this.isCloudBoard || !connection || connection.status === 'revoked') return;
        if (connection.socket?.readyState === WebSocket.OPEN) {
            connection.checkConnection();
        } else if (this.reconnectTimer) {
            this.reconnectDelay = 1000;
            this.reconnect(connection);
        }
    }

    /** A reloaded tab gets its own board back. A new tab starts with the last own board, never with that of somebody else. */
    _rememberLastBoard({ userId, shareToken }, { id }) {
        const last = JSON.stringify({ userId, shareToken, id });
        try {
            sessionStorage.setItem(LAST_BOARD_KEY, last);
            if (!shareToken) localStorage.setItem(LAST_BOARD_KEY, last);
        } catch {}
    }

    _lastBoard() {
        try {
            const last = JSON.parse(sessionStorage.getItem(LAST_BOARD_KEY) || localStorage.getItem(LAST_BOARD_KEY) || 'null');
            return last?.userId && /^[a-f0-9]{32}$/.test(last.id || '') ? last : null;
        } catch {
            return null;
        }
    }

    /** This tab stays on the local board from now on. Another tab may still have the board that new tabs start with. */
    _forgetLastBoard(userId, boardId) {
        try {
            sessionStorage.setItem(LAST_BOARD_KEY, '{}');
            const last = JSON.parse(localStorage.getItem(LAST_BOARD_KEY) || 'null');
            if (last?.userId === userId && last.id === boardId) localStorage.removeItem(LAST_BOARD_KEY);
        } catch {}
    }

    /** After a reload, return to the cloud board this browser had open. */
    async _resumeLastBoard() {
        const last = this._configured() && this._lastBoard();
        if (!last) return;
        const { shareToken } = last;
        const syncCode = shareToken ? null : syncCodes().find(item => item.id === last.userId);
        if (!shareToken && !syncCode) {
            this._forgetLastBoard(last.userId, last.id);
            return;
        }
        await null;                                   // let App finish constructing
        this.app._toast('正在開啟上次的雲端白板…', 2500);
        try {
            await this.openBoard({ id: last.id }, { syncCode, shareToken });
        } catch (error) {
            if ([403, 404].includes(error.status)) this._forgetLastBoard(last.userId, last.id);
            this.app._toast(`無法開啟上次的雲端白板：${i18n.t(error.message)}`, 5000);
        }
    }

    /** Another local board is wanted: a cloud board that is still being opened must not take its place afterwards. */
    cancelOpening() {
        if (this.isCloudBoard) return;
        this.boardOpenRevision++;
        if (!this.isReadOnly) return;
        this._forgetLastBoard();
        this._restoreAccess();
    }

    _configured() {
        try {
            const api = new URL(this.config.apiBaseUrl);
            return api.protocol === 'https:' || LOCAL_HOSTS.includes(api.hostname);
        } catch {
            return false;
        }
    }

    async openPanel() {
        if (!this._configured()) {
            this.app._toast('雲端功能尚未設定。請執行 setup-cloud.cmd。', 4500);
            return;
        }
        this._ensureModal();
        this._renderStatus();
        this.modal.hidden = false;
        this.modal.setAttribute('aria-hidden', 'false');
        this.releaseModal ??= bindModal(this.modal.firstElementChild, { onCancel: () => this.closePanel() });
        try {
            await this._renderPanel();
        } catch (error) {
            this._showError(error);
        }
    }

    _ensureModal() {
        if (this.modal?.isConnected) return;
        const modal = make('div', 'cloud-modal');
        modal.hidden = true;
        modal.setAttribute('aria-hidden', 'true');
        modal.addEventListener('pointerdown', event => {
            if (event.target === modal) this.closePanel();
        });
        const panel = make('section', 'cloud-panel');
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-modal', 'true');
        panel.setAttribute('aria-label', '雲端白板與分享');
        const header = make('header', 'cloud-panel-header');
        const close = button('cloud-icon-button', '×', () => this.closePanel());
        close.setAttribute('aria-label', '關閉');
        header.append(make('h2', '', '雲端白板與分享'), close);
        const status = make('div', 'cloud-status'); status.id = 'cloud-status';
        const actions = make('div', 'cloud-actions');
        const local = button('cloud-secondary', '返回本機白板', () => this.returnToLocal().catch(error => this._showError(error)));
        local.id = 'cloud-return-local';
        this.saveButton = button('cloud-primary', '將目前白板另存到雲端', () => this.saveCurrentBoard());
        actions.append(
            this.saveButton, local,
            button('cloud-secondary', '重新整理清單', () => this._renderPanel().catch(error => this._showError(error)))
        );
        this.panelActions = actions;
        const list = make('div', 'cloud-board-list'); list.id = 'cloud-board-list';
        const errorBox = make('div', 'cloud-error'); errorBox.id = 'cloud-error'; errorBox.setAttribute('role', 'alert');
        this.syncCodePanel = new SyncCodePanel(this);
        panel.append(header, status, actions, errorBox, list, this.syncCodePanel.root);
        modal.append(panel);
        document.body.append(modal);
        this.modal = modal;
    }

    closePanel() {
        if (!this.modal) return;
        this.sharingBoard = null;
        this.modal.hidden = true;
        this.modal.setAttribute('aria-hidden', 'true');
        this.syncCodePanel.reset();
        this.releaseModal?.();
        this.releaseModal = null;
    }

    /** `code`: whose boards the request is about; null for one that a share link answers. */
    async _api(path, { method = 'GET', body, code = currentSyncCode()?.code } = {}) {
        const headers = new Headers({ Accept: 'application/json' });
        if (body !== undefined) headers.set('Content-Type', 'application/json');
        if (code) headers.set('Authorization', `Bearer ${code}`);
        const unreachable = () => { throw new Error('連不到雲端伺服器，請檢查網路。'); };
        // Nobody can draw while a board is being opened, so a server that never answers must not keep it that way.
        const response = await fetch(`${this.config.apiBaseUrl.replace(/\/+$/, '')}${path}`, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body),
            mode: 'cors', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout?.(REQUEST_TIMEOUT_MS)
        }).catch(unreachable);
        if (response.status === 204) return null;
        const payload = await response.json().catch(() => (response.ok ? unreachable() : {}));
        if (!response.ok) {
            const error = new Error(payload.error || `雲端服務回應 ${response.status}`);
            error.status = response.status;
            error.cleanupPending = payload.cleanup_pending === true;
            throw error;
        }
        return payload;
    }

    _roleLabel(role) {
        return i18n.t(CLOUD_ROLE_LABELS[role] || role);
    }

    _formatDate(value) {
        const locale = i18n.locale === 'zh-TW' ? 'zh-TW' : 'en-US';
        return new Date(value).toLocaleString(locale);
    }

    _refreshLocalizedDates() {
        for (const date of document.querySelectorAll('time.cloud-board-updated[datetime]')) {
            date.textContent = this._formatDate(date.dateTime);
        }
    }

    async _renderPanel() {
        const renderRevision = ++this.panelRenderRevision;
        const { modal } = this;
        const userId = currentSyncCode()?.id || null;
        const isCurrentRender = () => this.panelRenderRevision === renderRevision && this.modal === modal && modal?.isConnected &&
            (currentSyncCode()?.id || null) === userId;
        // Leave an open sharing view alone unless the list has become that of another sync code.
        if (this.sharingBoard) {
            if (this.sharingBoard.userId === userId) return;
            this.sharingBoard = null;
        }
        const list = document.getElementById('cloud-board-list');
        const errorBox = document.getElementById('cloud-error');
        const localButton = document.getElementById('cloud-return-local');
        if (!list || !modal) return;
        this._showBoardList(true);
        errorBox.textContent = '';
        if (localButton) localButton.hidden = !this.isCloudBoard;
        this._showSyncCode(list);
        list.replaceChildren(make('p', 'cloud-muted', '載入白板清單…'));
        const { PendingUpdates } = await import('./PendingUpdates.js');
        this.unsentBoardIds = userId ? await PendingUpdates.boardIds(userId) : new Set();
        const unsentGuestIds = await PendingUpdates.boardIds(GUEST);
        if (!isCurrentRender()) return;
        let response = { boards: [] };
        try {
            if (userId) response = await this._api('/api/boards');
        } catch (error) {
            if (!isCurrentRender()) return;
            list.replaceChildren(...this._sharedRows(unsentGuestIds), ...this._draftRows());
            errorBox.textContent = `無法載入雲端清單：${i18n.t(error.message)}`;
            return;
        }
        const { boards } = response;
        const ownIds = new Set(boards.map(board => board.id));
        if (!response.hasMore) {
            // Deleted on another device while edits were still waiting here.
            const goneIds = [...this.unsentBoardIds].filter(id => !ownIds.has(id) && id !== this.activeBoard?.id);
            for (const id of goneIds) await this._rescueWaitingEdits(userId, { id });
        }
        if (!isCurrentRender()) return;
        const laterRows = [...this._sharedRows(unsentGuestIds, ownIds), ...this._draftRows()];
        if (!boards.length && !laterRows.length) {
            list.replaceChildren(make('p', 'cloud-muted', '還沒有雲端白板。按「將目前白板另存到雲端」就能開始，不用註冊帳號。'));
            return;
        }
        list.replaceChildren(...boards.map(board => this._boardRow(board)), ...laterRows);
        if (response.hasMore) {
            this._appendBoardPageControl(list, laterRows, response.nextOffset, isCurrentRender, ownIds);
        }
    }

    /** Above the list until the user has stored the code, which matters more than the list; below it from then on. */
    _showSyncCode(list) {
        if (!this.syncCodePanel) return;
        this.syncCodePanel.render();
        const { root } = this.syncCodePanel, current = currentSyncCode();
        const isNew = Boolean(current && !current.noted);
        if (isNew !== (root.nextElementSibling === list)) list[isNew ? 'before' : 'after'](root);
    }

    /** The sharing view takes the place of the list and of what belongs to it. */
    _showBoardList(visible) {
        if (this.panelActions) this.panelActions.hidden = !visible;
        if (!this.syncCodePanel) return;
        this.syncCodePanel.root.hidden = !visible;
        if (!visible) this.syncCodePanel.reset();
    }

    _appendBoardPageControl(list, laterRows, nextOffset, isCurrentRender, seenBoardIds) {
        const button = make('button', 'cloud-secondary', '載入更多白板');
        button.type = 'button';
        const laterAnchor = () => laterRows.find(row => row.parentElement === list) || button;
        button.addEventListener('click', async () => {
            button.disabled = true;
            const errorBox = document.getElementById('cloud-error');
            if (errorBox) errorBox.textContent = '';
            try {
                const response = await this._api(`/api/boards?offset=${encodeURIComponent(nextOffset)}`);
                if (!isCurrentRender()) return;
                for (const board of response.boards || []) {
                    if (seenBoardIds.has(board.id)) continue;
                    seenBoardIds.add(board.id);
                    list.insertBefore(this._boardRow(board), laterAnchor());
                }
                button.remove();
                if (response.hasMore && Number.isSafeInteger(response.nextOffset)) {
                    this._appendBoardPageControl(
                        list, laterRows, response.nextOffset, isCurrentRender, seenBoardIds
                    );
                }
            } catch (error) {
                if (!isCurrentRender()) return;
                button.disabled = false;
                this._showError(error);
            }
        });
        const firstLaterRow = laterRows.find(row => row.parentElement === list);
        if (firstLaterRow) list.insertBefore(button, firstLaterRow);
        else list.append(button);
    }

    _boardRow(board) {
        const row = make('article', 'cloud-board-row');
        const info = make('div', 'cloud-board-info');
        const metadata = make('span', 'cloud-muted');
        const updatedAt = new Date(board.updated_at);
        const date = make('time', 'cloud-board-updated', this._formatDate(board.updated_at));
        date.dateTime = Number.isFinite(updatedAt.getTime()) ? updatedAt.toISOString() : '';
        metadata.append(date);
        info.append(make('strong', 'whiteboard-user-content', board.title), metadata);
        const isOpen = this.activeBoard?.id === board.id && Boolean(this.access?.code);
        if (this.unsentBoardIds?.has(board.id) && !isOpen) {
            info.append(make('span', 'cloud-board-unsent', '有尚未上傳的修改，開啟後會自動上傳。'));
        }
        const buttons = make('div', 'cloud-board-actions');
        if (board.cleanup_pending) {
            info.append(make('span', 'cloud-muted', '白板已封鎖，尚未完成清除。'));
            const retry = make('button', 'cloud-danger', '重試清除');
            retry.type = 'button';
            retry.addEventListener('click', async () => {
                try {
                    await this._api(`/api/boards/${board.id}`, { method: 'DELETE' });
                    this._removeCloudCache(currentSyncCode()?.id, board.id);
                    await this._renderPanel();
                } catch (error) { this._showError(error); }
            });
            buttons.append(retry);
            row.append(info, buttons);
            return row;
        }
        const open = make('button', 'cloud-secondary', '開啟');
        open.type = 'button'; open.addEventListener('click', () => this.openBoard(board).catch(error => this._showError(error)));
        buttons.append(open);
        const share = make('button', 'cloud-secondary', '分享');
        share.type = 'button'; share.addEventListener('click', () => this.manageSharing(board).catch(error => this._showError(error)));
        const rename = make('button', 'cloud-secondary', '改名');
        rename.type = 'button'; rename.addEventListener('click', () => this.renameBoard(board).catch(error => this._showError(error)));
        const remove = make('button', 'cloud-danger', '刪除');
        remove.type = 'button'; remove.addEventListener('click', () => this.deleteBoard(board).catch(error => this._showError(error)));
        buttons.append(share, rename, remove);
        row.append(info, buttons);
        return row;
    }

    /** Boards of other people that were opened here with a link: a heading and one row each. */
    _sharedRows(unsentBoardIds, ownIds = new Set()) {
        const hasUnsent = ({ id, role }) => role === 'editor' && unsentBoardIds.has(id);
        // Somebody who tried their own link has the board in the list already.
        const rows = sharedBoards().filter(board => !ownIds.has(board.id) || hasUnsent(board)).map(board => {
            const row = make('article', 'cloud-board-row');
            const info = make('div', 'cloud-board-info');
            info.append(make('strong', 'whiteboard-user-content', board.title), make('span', 'cloud-muted', this._roleLabel(board.role)));
            const isOpen = this.activeBoard?.id === board.id && this.access?.shareToken === board.token;
            const isUnsent = hasUnsent(board) && !isOpen;
            if (isUnsent) info.append(make('span', 'cloud-board-unsent', '有尚未上傳的修改，開啟後會自動上傳。'));
            const buttons = make('div', 'cloud-board-actions');
            buttons.append(
                button('cloud-secondary', '開啟', () => this.openBoard(board, { shareToken: board.token }).catch(error => this._showError(error))),
                button('cloud-secondary', '從清單移除', async () => {
                    if (isUnsent && !confirm('有些修改還沒上傳，移除後就會消失。仍要移除嗎？')) return;
                    if (isUnsent) await (await import('./PendingUpdates.js')).PendingUpdates.clear(GUEST, board.id);
                    forgetSharedBoard(board);
                    if (this.activeBoard?.id !== board.id) this._removeCloudCache(GUEST, board.id);
                    this._renderPanel().catch(error => this._showError(error));
                })
            );
            row.append(info, buttons);
            return row;
        });
        return rows.length ? [make('h4', 'cloud-heading', '別人分享給我的白板'), ...rows] : [];
    }

    async saveCurrentBoard() {
        if (this.saving) return;
        const title = prompt('雲端白板名稱：', this.app.localBoards ? this.app._boardTitle() : i18n.t('未命名白板'));
        if (title === null) return;
        const trimmed = title.trim();
        if (!trimmed || trimmed.length > 80) return this._showError(new Error('名稱長度須為 1–80 個字元。'));
        const switchRevision = this.boardOpenRevision;
        const assertNotSwitched = isCurrent => { if (!isCurrent) throw new Error('已改開其他白板，沒有另存到雲端。'); };
        let syncCode = null;
        let createdBoard = null;
        this.saving = true;
        if (this.saveButton) this.saveButton.disabled = true;
        this.app._toast?.(`正在建立雲端白板「${trimmed}」`);
        try {
            if (this.app.restoring) await this.app.restoring;      // a large board is still being read
            assertNotSwitched(this.boardOpenRevision === switchRevision);
            this._finishEditing();
            this.isReadOnly = true;
            this._setReadOnly(true);
            const seedData = this._snapshot();
            const { BoardCollaboration } = await import('./BoardCollaboration.js');
            const problem = BoardCollaboration.problemWith(seedData.elements);
            if (problem) throw new Error(problem);
            clearTimeout(this.syncTimer);
            this.syncTimer = null;
            if (this.isCloudBoard && !this._boardIsReadOnly() && !await this._flushOrKeep()) {
                throw new Error('修改尚未同步，請同步完成後再建立副本。');
            }
            // Kept before the board exists: should the answer get lost, the board is still in the list.
            syncCode = currentSyncCode() || createSyncCode();
            ({ board: createdBoard } = await this._api('/api/boards', { method: 'POST', body: { title: trimmed }, code: syncCode.code }));
            assertNotSwitched(this.boardOpenRevision === switchRevision);
            assertNotSwitched(await this.openBoard(createdBoard, { syncCode, seedData }));
            if (syncCode.noted) this.closePanel();
            else if (this.modal?.hidden) {                 // closed meanwhile, but the new code must be seen
                if (isModalOpen()) this.app._toast('白板已存到雲端。請打開「雲端白板與分享」，把同步碼存起來。', Infinity);
                else await this.openPanel();
            }
        } catch (error) {
            if (createdBoard) {
                try {
                    await this._api(`/api/boards/${createdBoard.id}`, { method: 'DELETE', code: syncCode.code });
                    if (this.activeBoard?.id === createdBoard.id) await this.returnToLocal({ skipFlush: true });
                } catch (cleanupError) {
                    error.message = `${i18n.t(error.message)}；新白板的清理尚未完成：${i18n.t(cleanupError.message)}`;
                }
            }
            // From openBoard() on, the latest switch decides what can be edited.
            if (this.boardOpenRevision === switchRevision) this._restoreAccess();
            this.syncCodePanel?.render();
            this._showError(error);
        } finally {
            this.saving = false;
            if (this.saveButton) this.saveButton.disabled = false;
        }
    }

    _snapshot() {
        return {
            version: 1,
            elements: this.app.elements.map(element => element.serialize()),
            camera: { x: this.app.camera.x, y: this.app.camera.y, zoom: this.app.camera.zoom }
        };
    }

    /** A ticket for one connection. The owner shows the sync code, everybody else the link. */
    _requestTicket({ code, shareToken }, boardId) {
        return shareToken
            ? this._api('/api/share/access', { method: 'POST', body: { token: shareToken }, code: null })
            : this._api(`/api/boards/${boardId}/connect-ticket`, { method: 'POST', body: {}, code });
    }

    /** Open one's own board, or with `shareToken` that of somebody else. Resolves to false when a later switch has taken over. */
    async openBoard(board, { syncCode = currentSyncCode(), shareToken = null, seedData = null } = {}) {
        const access = shareToken ? { userId: GUEST, shareToken } : { userId: syncCode.id, code: syncCode.code };
        const openRevision = ++this.boardOpenRevision;
        const isCurrentOpen = () => this.boardOpenRevision === openRevision;
        loadMarkdownLibraries();                               // its notes arrive later, and should not appear as plain text first
        if (this.app.restoring) await this.app.restoring;      // the local board must be complete before it is put aside
        if (!isCurrentOpen()) return false;
        let transitionCommitted = false;
        try {
            this._finishEditing();
            this.app._flushAutosave?.();
            this.isReadOnly = true;
            this._setReadOnly(true);
            this.statusOverride = '';
            let preferredCamera = null;
            if (!seedData) {
                try {
                    const cached = JSON.parse(localStorage.getItem(
                        this._cloudCacheKey(access.userId, board.id)
                    ) || 'null');
                    if (cached?.camera) preferredCamera = cached.camera;
                } catch {}
            }
            clearTimeout(this.syncTimer);
            this.syncTimer = null;
            if (this.isCloudBoard && !await this._mayLeave(isCurrentOpen)) {
                throw new Error('修改尚未同步。請恢復連線或匯出資料，再切換白板。');
            }
            if (!this.isCloudBoard) await (this.app._largeBoardSave ?? null);    // may still merge what another tab saved
            if (!isCurrentOpen()) return false;
            // Tickets expire quickly. Request one only after the previous board has
            // finished flushing, so a large board cannot consume its lifetime.
            const connection = await this._requestTicket(access, board.id).catch(async error => {
                if ([403, 404].includes(error.status)) await this._accessHasEnded(access, board);
                throw error;
            });
            if (!isCurrentOpen()) return false;
            if (connection.board.id !== board.id) throw new Error('分享連結與白板不相符。');
            const { role } = connection.board;
            const [{ BoardCollaboration }, { PendingUpdates }] = await Promise.all([
                import('./BoardCollaboration.js'), import('./PendingUpdates.js')
            ]);
            const pendingUpdates = role === 'viewer' ? null : new PendingUpdates(access.userId, board.id);
            const unsentRecords = await pendingUpdates?.load() ?? [];
            if (!isCurrentOpen()) return false;
            // A switch between local boards that is still going on comes first: what is put aside must be one whole board.
            while (!this.isCloudBoard && (this.app._switchingBoard || this.app.restoring)) {
                await new Promise(resolve => setTimeout(resolve, 50));
                if (!isCurrentOpen()) return false;
            }
            if (!this.isCloudBoard) {
                // Only now: until here, changes from another tab still arrive on the local board.
                this.localAutosaveKey = this.app.autosaveKey;
                this.localSnapshot = this._snapshot();
            }
            transitionCommitted = true;
            clearTimeout(this.reconnectTimer);
            this.connection?.disconnect();
            this.connection = null;
            this.activeBoard = connection.board;
            this.access = access;
            this.isCloudBoard = true;
            this.isReadOnly = true;
            this.draftUnsaved = false;
            this.app.autosaveKey = this._cloudCacheKey(access.userId, board.id);
            const previousSkipAutosave = this.app._skipAutosave;
            this.app._skipAutosave = true;
            try {
                this.app.elements = [];
                this.app.selectionManager.clear();
                this.app.history.clear();
                this.app._cancelCameraAnimation?.({ save: false });
                this.app.camera.zoom = 1.5;
                this.app._initCamera();
                this.app._updateZoomDisplay();
                this.app.layerManager._reindex();
                this.app.propertyPanel.update();
                this.app.layerPanel.update();
                this.app.renderer.markDirty();
            } finally {
                this.app._skipAutosave = previousSkipAutosave;
            }
            try {
                this.connection = new BoardCollaboration(this.app, {
                    apiBaseUrl: this.config.apiBaseUrl,
                    board: this.activeBoard,
                    ticket: connection.ticket,
                    seedData: seedData?.elements ? seedData : null,
                    preferredCamera, pendingUpdates, unsentRecords,
                    userName: displayName()
                });
                this.isReadOnly = role === 'viewer';
                this._rememberLastBoard(access, this.activeBoard);
                if (shareToken) rememberSharedBoard({ ...this.activeBoard, token: shareToken });
                this._setReadOnly(this.isReadOnly);
                this.updateUndoControls();
                this._renderStatus();
                if (this.modal && !this.modal.hidden) this._renderPanel().catch(error => this._showError(error));
                return true;
            } catch (error) {
                this.statusOverride = '連線無法啟動。請返回本機白板。';
                this._showError(error);
                throw error;
            }
        } catch (error) {
            if (!transitionCommitted) {
                if (!isCurrentOpen()) return false;
                this._restoreAccess();
            }
            throw error;
        }
    }

    /** The board is gone, or the link to it has ended. Edits that were waiting for it can only be downloaded now. */
    async _accessHasEnded({ userId, shareToken }, board) {
        // The edits may have been made with another link to the same board, which still works.
        const editing = shareToken && sharedBoards().find(({ id, role }) => id === board.id && role === 'editor');
        if (editing && editing.token !== shareToken) return;
        if (!await this._rescueWaitingEdits(userId, board)) return;
        this._toastDraft();
        if (this.modal && !this.modal.hidden) await this._renderPanel();
    }

    _toastDraft() {
        this.app._toast('沒上傳的修改存成草稿，可以在「雲端白板與分享」下載。', 7000);
    }

    /**
     * Make a draft of the cached board when it contains edits that are waiting to be uploaded. It does not when it was
     * too large to be cached, or when another tab saved it last: those edits stay, and a new editing link delivers them.
     */
    async _rescueWaitingEdits(userId, board) {
        const { PendingUpdates } = await import('./PendingUpdates.js');
        const waiting = new PendingUpdates(userId, board.id);
        const keys = (await waiting.load()).map(({ key }) => key);
        try {
            const cached = JSON.parse(localStorage.getItem(this._cloudCacheKey(userId, board.id)) || 'null');
            const rescued = keys.filter(key => cached?.records?.includes(key));
            if (!rescued.length) return false;
            this._storeDraft(userId, board, cached);
            await waiting.remove(rescued);
            return true;
        } catch {
            return false;
        }
    }

    /** What collaborators see next to this person's cursor from now on. */
    renamePerson(name) {
        this.connection?.presence?.rename(name);
    }

    /** What the open board allows, also while a switch has set `isReadOnly`: a local board can always be edited. */
    _boardIsReadOnly() {
        return this.isCloudBoard &&
            (!this.connection || this.connection.status === 'revoked' || this.activeBoard?.role === 'viewer');
    }

    /** A switch that failed leaves the open board as it was. */
    _restoreAccess() {
        this.isReadOnly = this._boardIsReadOnly();
        this._setReadOnly(this.isReadOnly);
    }

    /** Edits that exist only on this screen: neither on the server nor on this device. */
    _hasUnsavedEdits() {
        if (this.draftUnsaved) return true;
        if (!this.isCloudBoard || this._boardIsReadOnly()) return false;
        const { localDirty, hasUnconfirmed, pendingStored } = this.connection;
        return localDirty || (hasUnconfirmed && !pendingStored);
    }

    /** Edits that have not reached the server. */
    _hasUnsyncedEdits() {
        this.connection.syncLocalState();
        return this.connection.localDirty || this.connection.hasUnconfirmed;
    }

    /** Wait for the server; without a connection, keep the edits on this device for the next visit. */
    async _flushOrKeep() {
        const { connection } = this;
        if (connection && (await connection.flush() || this.connection !== connection)) return true;
        if (this._boardIsReadOnly()) return !this._hasUnsavedEdits();
        connection.syncLocalState();
        const stored = await connection.savePending();
        if (connection.localDirty || !stored) return false;
        if (connection.hasUnconfirmed) this.app._toast('尚未上傳的修改已存在這台裝置，下次開啟這個白板時會自動上傳。', 5000);
        return true;
    }

    /** Whether the open cloud board can be closed. When edits would be lost, the user decides, unless a later switch has taken over. */
    async _mayLeave(isCurrent) {
        return await this._flushOrKeep() || !isCurrent() || this._leaveWithoutSync();
    }

    async _leaveWithoutSync() {
        const reason = this.connection?.syncError;
        if (!confirm([...(reason ? [reason, ''] : []), '有些修改沒有同步到雲端，離開後就會消失。', '',
            '「確定」：先下載 JSON，再決定是否離開。', '「取消」：留在這張白板。'].join('\n'))) return false;
        Serializer.exportJSON(this.app);
        await new Promise(resolve => setTimeout(resolve, 500));     // a question blocks the page: let the download start first
        return confirm('確認 JSON 檔案已存好。要離開並放棄沒有同步的修改嗎？');
    }

    _cloudCacheKey(userId, boardId) {
        const safeUser = String(userId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
        return `${CLOUD_CACHE_PREFIX}_${safeUser}_${boardId}`;
    }

    _removeCloudCache(userId, boardId) {
        try { localStorage.removeItem(this._cloudCacheKey(userId, boardId)); } catch {}
    }

    /** Keys of what this browser keeps of cloud boards: the cached boards and the drafts. */
    _cloudKeys(prefix) {
        return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
            .filter(key => key?.startsWith(`${CLOUD_CACHE_PREFIX}_${prefix}`));
    }

    /** Not under the key of the cached board: another tab may go on with the same board, and with its cache. */
    _storeDraft(userId, { id, title }, { version, elements, camera }) {
        const cacheKey = this._cloudCacheKey(userId, id), cached = localStorage.getItem(cacheKey);
        const draft = JSON.stringify({ boardId: id, title: title || '未命名白板', version, elements, camera });
        localStorage.removeItem(cacheKey);                 // it may take the room that the draft needs
        try {
            localStorage.setItem(`${cacheKey}_recovery_${crypto.randomUUID()}`, draft);
        } catch (error) {
            if (cached) try { localStorage.setItem(cacheKey, cached); } catch {}
            throw error;
        }
    }

    /** A connection that has ended for good may leave edits the server never confirmed. Resolves to true when they became a draft. */
    _preserveRevokedDraft() {
        if (!this.activeBoard?.id || this.activeBoard.role === 'viewer' || !this._hasUnsyncedEdits()) return false;
        try {
            this._storeDraft(this.access.userId, this.activeBoard, this._snapshot());
            return true;
        } catch (error) {
            console.warn('[Cloud recovery]', error);
            this.draftUnsaved = true;                      // see _statusProblem()
            return false;
        }
    }

    /** Drafts on this device, whichever sync code or link the board was opened with. */
    _draftRows() {
        const rows = [];
        try {
            for (const key of this._cloudKeys('')) {
                const boardId = key.match(/_([a-f0-9]{32})_recovery_[^_]+$/i)?.[1];
                if (!boardId) continue;
                let draft;
                try { draft = JSON.parse(localStorage.getItem(key)); } catch { draft = null; }
                const title = typeof draft?.title === 'string' ? draft.title : '白板復原草稿';
                const row = make('article', 'cloud-board-row');
                const info = make('div', 'cloud-board-info');
                const draftTitle = document.createElement('strong');
                draftTitle.append(
                    document.createTextNode('未同步草稿：'),
                    make('span', 'whiteboard-user-content', title)
                );
                info.append(
                    draftTitle,
                    make('span', 'cloud-muted', '草稿僅保存在此瀏覽器。下載 JSON 後可匯入白板。')
                );
                const download = make('button', 'cloud-secondary', '下載草稿 JSON');
                download.type = 'button';
                download.addEventListener('click', () => this._downloadRecoveryDraft(key, boardId));
                const discard = make('button', 'cloud-danger', '清除本機草稿');
                discard.type = 'button';
                discard.addEventListener('click', async () => {
                    if (!confirm(`確定清除「${title}」的未同步草稿？此操作無法復原。`)) return;
                    try { localStorage.removeItem(key); } catch {}
                    try { await this._renderPanel(); } catch (error) { this._showError(error); }
                });
                const actions = make('div', 'cloud-board-actions');
                actions.append(download, discard);
                row.append(info, actions);
                rows.push(row);
            }
        } catch {}
        return rows;
    }

    _downloadRecoveryDraft(key, boardId) {
        try {
            let draft = null;
            try { draft = JSON.parse(localStorage.getItem(key)); } catch {}
            if (!Array.isArray(draft?.elements)) throw new Error('本機草稿不存在或格式已損壞。');
            const { version, elements, camera } = draft;
            const blob = new Blob([JSON.stringify({ version, elements, camera })], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `whiteboard-recovery-${boardId}-${Date.now()}.json`;
            document.body.append(anchor);
            anchor.click();
            anchor.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) {
            this._showError(error);
        }
    }

    /** Put on the board what is still being typed. */
    _finishEditing() {
        this.app._finishInlineEditing?.();
        this.app._finishTextEditing();
        this.app._dismissPendingDialogs?.(KEEP_EDITS);
    }

    /** Resolves to false when a later switch has taken over. */
    async returnToLocal({ skipFlush = false } = {}) {
        if (!this.isCloudBoard) return true;
        const returnRevision = ++this.boardOpenRevision;
        const isCurrentReturn = () => this.boardOpenRevision === returnRevision;
        this._finishEditing();
        this.app._flushAutosave?.();
        this.isReadOnly = true;
        this._setReadOnly(true);
        clearTimeout(this.syncTimer);
        this.syncTimer = null;
        try {
            if (!skipFlush && !await this._mayLeave(isCurrentReturn)) {
                throw new Error('修改尚未同步。請恢復連線或匯出後，再返回本機白板。');
            }
        } catch (error) {
            if (isCurrentReturn()) this._restoreAccess();
            throw error;
        }
        if (!isCurrentReturn()) return !this.isCloudBoard;
        // Restore and validate the local snapshot before disconnecting. Import
        // builds off-canvas, so a damaged snapshot leaves the cloud board intact.
        const previousAutosaveKey = this.app.autosaveKey;
        const previousSkipAutosave = this.app._skipAutosave;
        this.app._skipAutosave = true;
        this.app.autosaveKey = this.localAutosaveKey;
        try {
            Serializer.loadJSONData(this.app, this.localSnapshot, { saved: true });
        } catch (error) {
            this.app.autosaveKey = previousAutosaveKey;
            this._restoreAccess();
            throw error;
        } finally {
            this.app._skipAutosave = previousSkipAutosave;
        }
        this._forgetLastBoard(this.access?.userId, this.activeBoard?.id);
        clearTimeout(this.reconnectTimer);
        this.connection?.disconnect();
        this.connection = null;
        this.activeBoard = null;
        this.access = null;
        this.isCloudBoard = false;
        this.isReadOnly = false;
        this.draftUnsaved = false;
        this.statusOverride = '';
        this._setReadOnly(false);
        this.app._refreshUI();
        this.localSnapshot = null;
        this.localAutosaveKey = null;
        await this.app._leaveDeletedBoard?.();
        if (this.modal && !this.modal.hidden) await this._renderPanel().catch(error => this._showError(error));
        return true;
    }

    /** For a computer that others use too: nothing on it opens the boards of this sync code any more. */
    async forgetSyncCode(code) {
        const { id } = syncCodes().find(item => item.code === code) || {};
        if (!id || !confirm('從這台裝置移除同步碼？如果沒有存到別的地方，這組同步碼的雲端白板就再也打不開。')) return;
        if (this.access?.userId === id && !await this.returnToLocal()) return;
        const { PendingUpdates } = await import('./PendingUpdates.js');
        if ((await PendingUpdates.boardIds(id)).size && !confirm('有些修改還沒上傳，移除後就會消失。仍要移除嗎？')) return;
        forgetSyncCode(code);
        await this._removeTraces(id);
        await this._renderPanel();
    }

    /** Nothing of the boards of this sync code stays here but drafts: they are in the list, to be downloaded or deleted. */
    async _removeTraces(userId) {
        const { PendingUpdates } = await import('./PendingUpdates.js');
        await PendingUpdates.clear(userId);
        for (const key of this._cloudKeys(`${userId}_`)) if (!key.includes('_recovery_')) localStorage.removeItem(key);
    }

    /** Another tab has changed the sync codes. The board that is open here is left when its code has been removed. */
    async _syncCodesChangedElsewhere() {
        const { access, connection } = this;
        if (access?.code && !syncCodes().some(({ code }) => code === access.code)) {
            // The question in the other tab was about edits stored by then, not about what is still being typed here.
            const wasAsked = connection?.pendingStored;
            this._finishEditing();
            const isUploaded = !connection || await connection.flush();
            if (this.access === access) {
                if (!isUploaded && !wasAsked && this._preserveRevokedDraft()) this._toastDraft();
                await this.returnToLocal({ skipFlush: true });
            }
            if (this.access !== access) await this._removeTraces(access.userId);
        }
        if (this.modal && !this.modal.hidden) await this._renderPanel();
    }

    _setReadOnly(readOnly, { commitPendingMarkdown = false, preservePendingEdits = false } = {}) {
        document.body.classList.toggle('wb-cloud-readonly', readOnly);
        this.app._updateEmptyHint?.();
        if (readOnly) {
            this.app._finishInlineEditing?.();
            this.app._cancelPointerInteraction?.(this.app._activePointerId ?? null, {
                preserveCreatedElements: preservePendingEdits
            });
            this.app._finishTextEditing?.(!preservePendingEdits);
            this.app._dismissPendingDialogs?.({
                commitMarkdown: commitPendingMarkdown,
                preservePreview: preservePendingEdits
            });
            this.app._hideContextMenu?.();
        }
        for (const id of ['btn-undo', 'btn-redo', 'btn-import-json']) {
            const button = document.getElementById(id);
            if (button) button.disabled = readOnly || (id === 'btn-import-json' && this.isCloudBoard);
        }
        const status = document.getElementById('cloud-status');
        if (status && !status.isConnected) return;
        this._renderStatus();
        this.updateUndoControls();
    }

    updateUndoControls() {
        const manager = this.connection?.undoManager;
        for (const [id, enabled] of [
            ['btn-undo', Boolean(manager?.canUndo())],
            ['btn-redo', Boolean(manager?.canRedo())]
        ]) {
            const button = document.getElementById(id);
            if (button) button.disabled = this.isReadOnly || (this.isCloudBoard && !enabled);
        }
    }

    onLocalChange() {
        if (!this.isCloudBoard || this.isReadOnly || !this.connection || this.connection.isApplyingRemote) return;
        // Throttled, not debounced: others keep seeing changes during continuous writing.
        if (this.syncTimer) return;
        const connection = this.connection;
        const sync = () => {
            this.syncTimer = null;
            if (this.connection !== connection || this.isReadOnly) return;
            if (this._isMidGesture()) this.syncTimer = setTimeout(sync, GESTURE_RETRY_MS);
            else connection.syncLocalState();
        };
        this.syncTimer = setTimeout(sync, SYNC_DELAY_MS);
    }

    /**
     * A drag, resize or new shape is synchronized once, when it is finished. Freehand tools need no wait: the
     * stroke being drawn is skipped while the finished ones are sent.
     */
    _isMidGesture() {
        return ((this.app._activePointerId ?? null) !== null && !this.app.tools?.active) || Boolean(this.app._pinch);
    }

    /** An incoming change replaces the object on screen, and an edit that is not in the shared document yet with it. */
    flushBeforeRemoteChange(connection) {
        if (!this._isMidGesture()) this._flushPendingLocalChange(connection);
    }

    _flushPendingLocalChange(connection) {
        if (this.connection !== connection || this.isReadOnly || !this.syncTimer) return true;
        clearTimeout(this.syncTimer);
        this.syncTimer = null;
        return connection.syncLocalState();
    }

    renderStatus(extra = '') {
        this.statusOverride = extra;
        this._renderStatus();
    }

    /** Edits the cloud does not take are a problem even while the connection itself is fine. */
    _connectionState() {
        const { status, syncError } = this.connection || {};
        return syncError && status !== 'revoked' ? 'error' : status || 'connecting';
    }

    /** What went wrong, in a sentence. */
    _statusProblem() {
        if (this.draftUnsaved) return '權限已變更，草稿未能保存在本機。請立即匯出 JSON。';
        return this.statusOverride || (this._connectionState() === 'error' && this.connection.syncError) || '';
    }

    _statusLabel() {
        const labels = {
            connecting: '連線中…', connected: '同步中…', saving: '同步中…', saved: '雲端已同步',
            error: '同步失敗', disconnected: '連線中斷',
            // 4001 closes carry a closeReason: 'rejected' (server refused an update) or 'revoked' (access changed).
            revoked: this.connection?.closeReason === 'rejected' ? '更新被伺服器拒絕' : '存取權已變更'
        };
        const state = this.connection && this._connectionState();
        if (state === 'disconnected' && this.connection.pendingStored) return '離線，修改已暫存';
        return labels[state] || '雲端白板';
    }

    /** Board name and sync state next to the cloud icon, so it is visible without opening the dialog. */
    _renderChip(trigger) {
        if (typeof trigger?.querySelector !== 'function') return;
        let chip = trigger.querySelector('.cloud-chip');
        if (!this.isCloudBoard) {
            chip?.remove();
            return;
        }
        if (!chip) {
            chip = make('span', 'cloud-chip');
            chip.append(make('span', 'cloud-chip-title whiteboard-user-content'), make('span', 'cloud-chip-state'));
            trigger.append(chip);
        }
        const [title, state] = chip.children;
        const label = i18n.t(this._statusLabel());
        if (title.textContent !== (this.activeBoard?.title || '')) title.textContent = this.activeBoard?.title || '';
        if (state.textContent !== label) state.textContent = label;
    }

    /** Called by the connection once it is synchronized; only then is the retry delay reset. */
    onConnectionSynced() {
        this.reconnectDelay = 1000;
        this.statusOverride = '';
        // People who came in through a link have not seen anything that would tell them what they can do.
        if (!this.access?.shareToken || this.visitorHintFor === this.activeBoard.id) return;
        this.visitorHintFor = this.activeBoard.id;
        if (this.activeBoard.role === 'editor') this.app._toast('你可以直接編輯這張白板，大家會立刻看到。', 5000);
        else if (this.app.elements.some(element => element.type === 'graph' || element.type === 'matrix')) {
            this.app._toast('唯讀白板：雙擊圖或矩陣，可以自己逐步看演算法。', 6000);
        }
    }

    _renderStatus() {
        const status = document.getElementById('cloud-status');
        const trigger = document.getElementById('btn-cloud-boards');
        this._renderChip(trigger);
        this.app?._updateBoardName?.();
        if (this.connection?.status === 'revoked' && this.revokedConnection !== this.connection) {
            this.revokedConnection = this.connection;
            clearTimeout(this.syncTimer);
            this.syncTimer = null;
            this.isReadOnly = true;
            this._setReadOnly(true, { commitPendingMarkdown: true, preservePendingEdits: true });
            const hasDraft = this._preserveRevokedDraft();
            if (this.draftUnsaved) this.app._toast(this._statusProblem(), 'error', 10_000);
            else if (this.access?.shareToken) {
                this.app._toast(hasDraft
                    ? '分享連結已失效，現在只能看。沒上傳的修改存成草稿，可以在「雲端白板與分享」下載。'
                    : '分享連結已失效，現在只能看。', 7000);
            }
        }
        const problem = this._statusProblem();
        if (!status) {
            if (trigger) {
                trigger.dataset.state = this.isCloudBoard ? this._connectionState() : 'local';
                const tooltip = this.isCloudBoard
                    ? (problem
                        ? i18n.t(problem)
                        : (this.activeBoard?.title || i18n.t('雲端白板')))
                    : i18n.t('本機白板');
                trigger.dataset.tooltip = this.isCloudBoard
                    ? `${tooltip}${this.isReadOnly ? ` · ${this._roleLabel('viewer')}` : ''}`
                    : `${tooltip} · ${i18n.t('雲端白板與分享')}`;
            }
            return;
        }
        if (!this.isCloudBoard) {
            status.textContent = i18n.t('本機白板');
            status.dataset.state = 'local';
            if (trigger) {
                trigger.dataset.state = 'local';
                trigger.dataset.tooltip = `${i18n.t('本機白板')} · ${i18n.t('雲端白板與分享')}`;
            }
            return;
        }
        if (problem) {
            status.replaceChildren(make('span', '', i18n.t(problem)));
        } else {
            const statusParts = [make('span', '', i18n.t(this._statusLabel()))];
            const title = this.activeBoard?.title || '';
            if (title || this.isReadOnly) {
                statusParts.push(make('span', '', ' · '));
                if (title) statusParts.push(make('span', 'whiteboard-user-content', title));
                if (this.isReadOnly) {
                    if (title) statusParts.push(make('span', '', ' · '));
                    statusParts.push(make('span', '', this._roleLabel('viewer')));
                }
            }
            status.replaceChildren(...statusParts);
        }
        status.dataset.state = this._connectionState();
        if (trigger) {
            trigger.dataset.state = this._connectionState();
            trigger.dataset.tooltip = status.textContent;
        }
    }

    async reconnect(connection) {
        if (this.connection !== connection || !this.isCloudBoard || connection.status === 'revoked') return;
        const canReconnect = () => this.connection === connection && this.isCloudBoard;
        clearTimeout(this.reconnectTimer);
        const delay = this.reconnectDelay;
        this.reconnectDelay = Math.min(30_000, Math.round(delay * 1.8));
        this.reconnectTimer = setTimeout(async () => {
            this.reconnectTimer = null;
            try {
                if (!canReconnect()) return;
                const { ticket } = await this._requestTicket(this.access, this.activeBoard.id);
                if (!canReconnect()) return;
                this.statusOverride = '';
                connection.reconnect(ticket);
            } catch (error) {
                if (!canReconnect()) return;
                const revoked = [401, 403, 404].includes(error.status);
                if (revoked) {
                    // It ended while the line was down, so the room could not tell. What was drawn since is kept as a draft.
                    connection.closeReason = connection.status = 'revoked';
                    this._renderStatus();
                    connection.discardPending();
                }
                this.statusOverride = error.message;
                this._renderStatus();
                if (!revoked) this.reconnect(connection);
            }
        }, delay);
    }

    async renameBoard(board) {
        const title = prompt('新的白板名稱：', board.title);
        if (title === null) return;
        const response = await this._api(`/api/boards/${board.id}`, { method: 'PATCH', body: { title } });
        if (this.activeBoard?.id === board.id && response?.board?.title) {
            this.activeBoard.title = response.board.title;
            this._renderStatus();
        }
        await this._renderPanel();
    }

    async deleteBoard(board) {
        if (!confirm(`確定刪除白板「${board.title}」？`)) return;
        const userId = currentSyncCode()?.id;
        const kept = this._cloudKeys(`${userId}_${board.id}_recovery_`);
        const cleanUp = async () => {
            if (this.activeBoard?.id === board.id) await this.returnToLocal({ skipFlush: true });
            // The server disconnects a board that is deleted, and edits it did not have yet became a draft.
            for (const key of this._cloudKeys(`${userId}_${board.id}`)) if (!kept.includes(key)) localStorage.removeItem(key);
            await (await import('./PendingUpdates.js')).PendingUpdates.clear(userId, board.id);
            await this._renderPanel();
        };
        try {
            await this._api(`/api/boards/${board.id}`, { method: 'DELETE' });
        } catch (error) {
            if (error.cleanupPending) await cleanUp();
            throw error;
        }
        await cleanUp();
    }

    async manageSharing(board) {
        const list = document.getElementById('cloud-board-list');
        if (!list) return;
        this.panelRenderRevision++;             // drop a board list that is still loading
        this.sharingBoard = { id: board.id, userId: currentSyncCode()?.id || null };
        this._showBoardList(false);
        const back = () => {
            this.sharingBoard = null;
            this._renderPanel().catch(error => this._showError(error));
        };
        await new SharePanel(this, board, back).mount(list);
    }

    async _openSharedUrl() {
        const queryParams = new URLSearchParams(location.search);
        const hashParams = new URLSearchParams(location.hash.slice(1));
        const queryBoard = queryParams.get('board');
        const queryToken = queryParams.get('share');
        const fromFragment = !queryBoard || !queryToken;
        const params = fromFragment ? hashParams : queryParams;
        const boardId = params.get('board');
        const token = params.get('share');
        const hasShareParams = ['board', 'share'].some(key => queryParams.has(key) || hashParams.has(key));
        const cleanShareParams = (clearFragment = false) => {
            const cleanUrl = new URL(location.href);
            cleanUrl.searchParams.delete('board');
            cleanUrl.searchParams.delete('share');
            if (clearFragment || hashParams.has('board') || hashParams.has('share')) cleanUrl.hash = '';
            history.replaceState(history.state, '', `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
        };
        if (!boardId || !token) {
            // A partial share URL can still contain a bearer token. Scrub it
            // even when the pair is malformed or split across query and hash.
            if (hasShareParams) cleanShareParams();
            return;
        }
        // A share token is a bearer credential. Remove it from the address bar
        // and browser history before making requests or loading further content.
        cleanShareParams(fromFragment);
        if (!this._configured()) return;
        await null;                                   // let App finish constructing
        this.app._toast('正在開啟分享的白板…', 2500);
        try {
            await this.openBoard({ id: boardId }, { shareToken: token });
        } catch (error) {
            this.app._toast(`無法開啟分享白板：${i18n.t(error.message)}`, 6000);
        }
    }

    _showError(error) {
        const box = !this.modal?.hidden && document.getElementById('cloud-error');
        const text = error?.message || '發生未知錯誤。';
        if (!box) return this.app._toast(text, 4000);
        box.textContent = text;
        box.scrollIntoView?.({ block: 'nearest' });        // a long list may have scrolled it out of sight
    }
}

