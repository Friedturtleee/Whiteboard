import { i18n } from '../ui/I18n.js';
import { Serializer } from '../core/Serializer.js?v=2';
import { SharePanel } from './SharePanel.js';

const CLOUD_CACHE_PREFIX = 'cp_whiteboard_cloud_v1';
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const LAST_BOARD_KEY = 'cp_whiteboard_cloud_last';
const SIGN_IN_KEY = 'cp_whiteboard_signing_in';
const RESUME_TIMEOUT_MS = 10_000;
const SYNC_DELAY_MS = 180;
const GESTURE_RETRY_MS = 120;
const CLOUD_ROLE_LABELS = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' };

function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

export class CloudBoards {
    constructor(app) {
        this.app = app;
        this.config = window.WHITEBOARD_CLOUD_CONFIG || {};
        this.clerk = null;
        this.clerkLoadPromise = null;
        this.clerkUserId = null;
        this.clerkIdentityRevision = 0;
        this.modal = null;
        this.panelRenderRevision = 0;
        this.activeBoard = null;
        this.activeUserId = null;
        this.connection = null;
        this.boardOpenRevision = 0;
        this.syncTimer = null;
        this.localSnapshot = null;
        this.localAutosaveKey = null;
        this.guestShareToken = null;
        this.reconnectTimer = null;
        this.reconnectDelay = 1000;
        this.isCloudBoard = false;
        this.isReadOnly = false;
        this.accountRecoveryPending = false;
        this.statusOverride = '';
        // Visitors of a site without a cloud server should not see a button that cannot work.
        const trigger = document.getElementById('btn-cloud-boards');
        if (trigger?.style && !this._configured() && !LOCAL_HOSTS.includes(location.hostname)) trigger.style.display = 'none';
        this._renderStatus();
        const openingSharedBoard = this._hasShareParams();
        this._openSharedUrl();
        if (!openingSharedBoard) this._resumeLastBoard();
        this._resumeSignIn();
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
            const syncPending = this.isCloudBoard && !this.isReadOnly && this.connection &&
                this.connection.hasUnconfirmed && !this.connection.pendingStored;
            if (!this.accountRecoveryPending && !syncPending) return;
            event.preventDefault();
            event.returnValue = '';
        });
        window.addEventListener('pagehide', () => {
            clearTimeout(this.syncTimer);
            this.syncTimer = null;
            if (!this.isReadOnly) {
                this.app._flushAutosave?.();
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

    _rememberLastBoard(userId, board) {
        try { localStorage.setItem(LAST_BOARD_KEY, JSON.stringify({ userId, id: board.id, title: board.title })); } catch {}
    }

    _forgetLastBoard() {
        try { localStorage.removeItem(LAST_BOARD_KEY); } catch {}
    }

    /** After a reload, return to the cloud board this browser had open (same account only). */
    async _resumeLastBoard() {
        if (!this._configured()) return;
        let last = null;
        try { last = JSON.parse(localStorage.getItem(LAST_BOARD_KEY) || 'null'); } catch {}
        if (!last?.userId || !/^[a-f0-9]{32}$/.test(last.id || '')) return;
        await null;                                   // let App finish constructing
        const revision = this.boardOpenRevision;
        // Drawing now would land on the local board that is about to be replaced on screen.
        this.isReadOnly = true;
        this._setReadOnly(true);
        this.app._toast('正在開啟上次的雲端白板…', 2500);
        const release = () => {
            if (this.isCloudBoard || this.boardOpenRevision !== revision) return;
            this.isReadOnly = false;
            this._setReadOnly(false);
        };
        const timer = setTimeout(release, RESUME_TIMEOUT_MS);
        try {
            const clerk = await this._loadClerk();
            if (this.boardOpenRevision !== revision || !this.isReadOnly) return;
            this.isReadOnly = false;
            if (clerk.user?.id !== last.userId) {
                this._forgetLastBoard();
                this._setReadOnly(false);
                return;
            }
            await this.openBoard({ id: last.id, title: last.title });
        } catch (error) {
            if (!this.isCloudBoard) {
                this.isReadOnly = false;
                this._setReadOnly(false);
            }
            if ([403, 404].includes(error.status)) this._forgetLastBoard();
            this.app._toast(`無法開啟上次的雲端白板：${i18n.t(error.message)}`, 5000);
        } finally {
            clearTimeout(timer);
        }
    }

    /** Signing in with Google and the like leaves the page and comes back: finish it and show the boards. */
    async _resumeSignIn() {
        let started = false;
        try {
            started = sessionStorage.getItem(SIGN_IN_KEY) === '1';
            sessionStorage.removeItem(SIGN_IN_KEY);
        } catch {}
        const returning = /[?&#/](?:__clerk_|sso-callback)/.test(location.search + location.hash);
        if (!this._configured() || !(started || returning)) return;
        await null;                                   // let App finish constructing
        try {
            this.signingIn = true;                    // Clerk may still have a step to do in its own window
            const clerk = await this._loadClerk();
            if (clerk.user) await this.openPanel();
        } catch {
            this.app._toast('無法完成登入，請再試一次。', 5000);
        }
    }

    _openSignIn() {
        this.signingIn = true;
        try { sessionStorage.setItem(SIGN_IN_KEY, '1'); } catch {}
        this.clerk.openSignIn({});
    }

    _endSignIn() {
        this.signingIn = false;
        try { sessionStorage.removeItem(SIGN_IN_KEY); } catch {}
    }

    _configured() {
        if (typeof this.config.apiBaseUrl !== 'string' ||
            typeof this.config.clerkPublishableKey !== 'string' || !this.config.clerkPublishableKey.startsWith('pk_')) return false;
        try {
            const api = new URL(this.config.apiBaseUrl);
            return api.protocol === 'https:' || LOCAL_HOSTS.includes(api.hostname);
        } catch {
            return false;
        }
    }

    async _loadClerk() {
        if (this.clerk) return this.clerk;
        if (this.clerkLoadPromise) return this.clerkLoadPromise;
        this.clerkLoadPromise = (async () => {
            const key = this.config.clerkPublishableKey.trim();
            const encodedDomain = key.split('_')[2];
            if (!encodedDomain) throw new Error('Clerk 公開金鑰格式錯誤。');
            let domain;
            try {
                const normalized = encodedDomain.replaceAll('-', '+').replaceAll('_', '/');
                domain = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4)).replace(/\$$/, '');
                if (!/^[a-zA-Z0-9.-]+$/.test(domain)) throw new Error('invalid domain');
            } catch {
                throw new Error('無法從 Clerk 公開金鑰讀取網域。');
            }
            const loadScript = (src, attributes = {}) => new Promise((resolve, reject) => {
                const existing = document.querySelector(`script[src="${CSS.escape(src)}"]`);
                if (existing?.dataset.loaded === 'true') return resolve();
                const script = existing || document.createElement('script');
                Object.entries(attributes).forEach(([name, value]) => script.setAttribute(name, value));
                script.src = src;
                script.async = true;
                script.crossOrigin = 'anonymous';
                script.onload = () => { script.dataset.loaded = 'true'; resolve(); };
                script.onerror = () => {
                    script.remove();
                    reject(new Error('無法載入 Clerk 登入服務。'));
                };
                if (!existing) document.head.appendChild(script);
            });
            // TODO(security): these major-version ranges float and carry no SRI hash.
            // Pin exact versions (e.g. @clerk/ui@x.y.z / @clerk/clerk-js@x.y.z) and add
            // `integrity` once verified against the Clerk release in use; the exact
            // versions could not be confirmed offline, so they are intentionally unchanged.
            await loadScript(`https://${domain}/npm/@clerk/ui@1/dist/ui.browser.js`);
            await loadScript(`https://${domain}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`, {
                'data-clerk-publishable-key': key
            });
            const clerk = window.Clerk;
            if (!clerk) throw new Error('無法啟動 Clerk 登入服務。');
            if (!clerk.loaded) {
                const here = location.pathname;
                // After signing in or out Clerk goes to a page of the app: this one. Without a router it reloads it.
                const navigate = (to, { windowNavigate } = {}) => {
                    const url = new URL(to, location.href);
                    const page = value => value.pathname.replace(/index\.html$/, '');
                    if (url.origin === location.origin && page(url) === page(location)) {
                        if (url.hash !== location.hash) history.replaceState(history.state, '', url.hash || here + location.search);
                    } else if (windowNavigate) windowNavigate(url);
                    else location.assign(url);
                };
                await clerk.load({
                    ui: { ClerkUI: window.__internal_ClerkUICtor },
                    localization: i18n.locale === 'zh-TW' ? (await import('../vendor/clerk-zh-TW.js')).default : undefined,
                    routerPush: navigate, routerReplace: navigate,
                    signInFallbackRedirectUrl: here, signUpFallbackRedirectUrl: here, afterSignOutUrl: here,
                    telemetry: false
                });
            }
            this.clerk = clerk;
            this.clerkUserId = clerk.user?.id || null;
            clerk.addListener?.(() => this._handleClerkIdentityChange(clerk.user?.id || null));
            return clerk;
        })().finally(() => { this.clerkLoadPromise = null; });
        return this.clerkLoadPromise;
    }

    _handleClerkIdentityChange(nextUserId) {
        const previousUserId = this.clerkUserId;
        this.clerkUserId = nextUserId;
        if (previousUserId !== nextUserId) this.clerkIdentityRevision++;
        if (previousUserId !== nextUserId && this.activeUserId &&
            this.activeUserId !== nextUserId) {
            this._handleAccountChange(this.activeUserId).catch(error => this._showError(error));
        }
        if (nextUserId && this.signingIn) {
            this._endSignIn();
            this.openPanel();
        } else if (this.modal?.isConnected) {
            this._renderPanel().catch(error => this._showError(error));
        }
    }

    async openPanel() {
        if (!this._configured()) {
            this.app._toast('雲端功能尚未設定。請執行 setup-cloud.cmd。', 4500);
            return;
        }
        this._ensureModal();
        this.modal.hidden = false;
        this.modal.setAttribute('aria-hidden', 'false');
        try {
            const clerk = await this._loadClerk();
            if (clerk.user) this._endSignIn();
            else this._openSignIn();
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
        panel.setAttribute('aria-label', '帳號與雲端白板');
        const header = make('header', 'cloud-panel-header');
        header.append(make('h2', '', '帳號與白板'));
        const close = make('button', 'cloud-icon-button', '×');
        close.type = 'button'; close.setAttribute('aria-label', '關閉'); close.addEventListener('click', () => this.closePanel());
        header.append(close);
        const identity = make('div', 'cloud-identity'); identity.id = 'cloud-identity';
        const status = make('div', 'cloud-status'); status.id = 'cloud-status';
        const actions = make('div', 'cloud-actions');
        const create = make('button', 'cloud-primary', '將目前白板另存到雲端');
        create.type = 'button'; create.id = 'cloud-save-current';
        create.addEventListener('click', () => this.saveCurrentBoard());
        const local = make('button', 'cloud-secondary', '返回本機白板');
        local.type = 'button'; local.id = 'cloud-return-local';
        local.addEventListener('click', () => this.returnToLocal().catch(error => this._showError(error)));
        const refresh = make('button', 'cloud-secondary', '重新整理清單');
        refresh.type = 'button'; refresh.addEventListener('click', () => this._renderPanel().catch(error => this._showError(error)));
        const signOut = make('button', 'cloud-secondary', '登出');
        signOut.type = 'button'; signOut.id = 'cloud-signout'; signOut.hidden = true;
        signOut.addEventListener('click', async () => {
            try {
                if (this.isCloudBoard && !await this.returnToLocal()) return;
                const cloudKeys = [];
                for (let index = 0; index < localStorage.length; index++) {
                    const key = localStorage.key(index);
                    if (key?.startsWith(`${CLOUD_CACHE_PREFIX}_`)) cloudKeys.push(key);
                }
                const recoveryKeys = cloudKeys.filter(key => key.endsWith('_recovery'));
                const recoverySnapshots = new Set(recoveryKeys.map(key => key.slice(0, -'_recovery'.length)));
                if (recoveryKeys.length && !confirm('未同步草稿仍保存在此瀏覽器。請先下載或清除，再登出；共用裝置請留意。確定登出？')) return;
                await this.clerk?.signOut();
                for (const key of cloudKeys) {
                    if (!key.endsWith('_recovery') && !recoverySnapshots.has(key)) localStorage.removeItem(key);
                }
                this.closePanel();
            } catch (error) { this._showError(error); }
        });
        actions.append(create, local, refresh, signOut);
        this.panelActions = actions;
        const list = make('div', 'cloud-board-list'); list.id = 'cloud-board-list';
        const errorBox = make('div', 'cloud-error'); errorBox.id = 'cloud-error'; errorBox.setAttribute('role', 'alert');
        panel.append(header, identity, status, actions, errorBox, list);
        modal.append(panel);
        document.body.append(modal);
        this.modal = modal;
    }

    closePanel() {
        if (!this.modal) return;
        this._endSignIn();
        this.sharingBoard = null;
        this.modal.hidden = true;
        this.modal.setAttribute('aria-hidden', 'true');
    }

    async _token() {
        const clerk = await this._loadClerk();
        if (!clerk.user || !clerk.session) throw new Error('請先登入帳號。');
        const token = await clerk.session.getToken();
        if (!token) throw new Error('無法取得登入憑證。請重新登入。');
        return token;
    }

    async _api(path, { method = 'GET', body, auth = true, token: suppliedToken = null } = {}) {
        const headers = new Headers({ Accept: 'application/json' });
        if (body !== undefined) headers.set('Content-Type', 'application/json');
        if (auth) headers.set('Authorization', `Bearer ${suppliedToken || await this._token()}`);
        const response = await fetch(`${this.config.apiBaseUrl.replace(/\/+$/, '')}${path}`, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body),
            mode: 'cors', cache: 'no-store', credentials: 'omit'
        });
        if (response.status === 204) return null;
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            const error = new Error(payload.error || `雲端服務回應 ${response.status}`);
            error.status = response.status;
            error.cleanupPending = payload.cleanup_pending === true;
            throw error;
        }
        return payload;
    }

    _setIdentity(identity, user, fallback) {
        const accountLabel = user?.fullName || user?.primaryEmailAddress?.emailAddress;
        if (accountLabel) identity.replaceChildren(make('span', 'whiteboard-user-content', accountLabel));
        else {
            identity.replaceChildren();
            identity.textContent = fallback;
        }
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
        const modal = this.modal;
        const identityRevision = this.clerkIdentityRevision;
        let renderedUserId = null;
        const isCurrentRender = () => this.panelRenderRevision === renderRevision &&
            this.modal === modal && modal?.isConnected &&
            this.clerkIdentityRevision === identityRevision &&
            (!this.clerk || (this.clerk.user?.id || null) === renderedUserId);
        // Leave an open sharing view alone unless the account behind it changed.
        if (this.sharingBoard) {
            if (this.sharingBoard.userId === (this.clerk?.user?.id || null)) return;
            this.sharingBoard = null;
        }
        if (this.panelActions) this.panelActions.hidden = false;
        const list = document.getElementById('cloud-board-list');
        const identity = document.getElementById('cloud-identity');
        const errorBox = document.getElementById('cloud-error');
        const saveButton = document.getElementById('cloud-save-current');
        const localButton = document.getElementById('cloud-return-local');
        const signOutButton = document.getElementById('cloud-signout');
        if (!list || !this.modal) return;
        errorBox.textContent = '';
        if (localButton) localButton.hidden = !this.isCloudBoard;
        if (this.accountRecoveryPending) {
            this._setIdentity(identity, this.clerk?.user, '帳號已切換');
            if (signOutButton) signOutButton.hidden = !this.clerk?.user;
            errorBox.textContent = '舊帳號仍有草稿。請先匯出 JSON，或返回本機並放棄草稿。';
            if (saveButton) saveButton.disabled = true;
            list.replaceChildren(make('p', 'cloud-muted', '復原期間已停用雲端操作，以防止跨帳號存取。'));
            return;
        }
        if (saveButton) saveButton.disabled = saveButton.hidden = false;
        list.replaceChildren(make('p', 'cloud-muted', '載入白板清單…'));
        const clerk = await this._loadClerk();
        renderedUserId = clerk.user?.id || null;
        if (!isCurrentRender()) return;
        if (signOutButton) signOutButton.hidden = !clerk.user;
        if (!clerk.user) {
            identity.textContent = '登入後查看雲端白板。';
            const signIn = make('button', 'cloud-primary', '登入');
            signIn.type = 'button';
            signIn.addEventListener('click', () => this._openSignIn());
            if (this.panelActions) this.panelActions.hidden = !this.isCloudBoard;
            if (saveButton) saveButton.hidden = true;
            list.replaceChildren(signIn);
            return;
        }
        this._setIdentity(identity, clerk.user, '已登入');
        const { PendingUpdates } = await import('./PendingUpdates.js');
        this.unsentBoardIds = await PendingUpdates.boardIds(clerk.user.id);
        if (!isCurrentRender()) return;
        const recoveryRows = this._localRecoveryRows(clerk.user.id);
        let boards = [];
        let boardListResponse = null;
        try {
            boardListResponse = await this._api('/api/boards');
            boards = boardListResponse.boards || [];
        } catch (error) {
            if (!isCurrentRender()) return;
            if (!recoveryRows.length) throw error;
            errorBox.textContent = `無法載入雲端清單（${error.message}）。仍可下載本機草稿。`;
        }
        if (!isCurrentRender()) return;
        if (!boards.length && !recoveryRows.length) {
            list.replaceChildren(make('p', 'cloud-muted', '尚無雲端白板。可將目前白板另存至雲端。'));
            return;
        }
        list.replaceChildren(...boards.map(board => this._boardRow(board)), ...recoveryRows);
        if (boardListResponse?.hasMore && Number.isSafeInteger(boardListResponse.nextOffset)) {
            this._appendBoardPageControl(
                list,
                recoveryRows,
                boardListResponse.nextOffset,
                isCurrentRender,
                new Set(boards.map(board => board.id))
            );
        }
    }

    _appendBoardPageControl(list, recoveryRows, nextOffset, isCurrentRender, seenBoardIds) {
        const button = make('button', 'cloud-secondary', '載入更多白板');
        button.type = 'button';
        const recoveryAnchor = () => recoveryRows.find(row => row.parentElement === list) || button;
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
                    list.insertBefore(this._boardRow(board), recoveryAnchor());
                }
                button.remove();
                if (response.hasMore && Number.isSafeInteger(response.nextOffset)) {
                    this._appendBoardPageControl(
                        list, recoveryRows, response.nextOffset, isCurrentRender, seenBoardIds
                    );
                }
            } catch (error) {
                if (!isCurrentRender()) return;
                button.disabled = false;
                this._showError(error);
            }
        });
        const firstRecoveryRow = recoveryRows.find(row => row.parentElement === list);
        if (firstRecoveryRow) list.insertBefore(button, firstRecoveryRow);
        else list.append(button);
    }

    _boardRow(board) {
        const row = make('article', 'cloud-board-row');
        const info = make('div', 'cloud-board-info');
        const metadata = make('span', 'cloud-muted');
        const updatedAt = new Date(board.updated_at);
        const date = make('time', 'cloud-board-updated', this._formatDate(board.updated_at));
        date.dateTime = Number.isFinite(updatedAt.getTime()) ? updatedAt.toISOString() : '';
        metadata.append(
            make('span', '', this._roleLabel(board.role)),
            make('span', '', ' · '),
            date
        );
        info.append(make('strong', 'whiteboard-user-content', board.title), metadata);
        if (this.unsentBoardIds?.has(board.id) && board.id !== this.activeBoard?.id) {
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
                    this._removeCloudCacheUnlessRecovery(this.clerk?.user?.id || 'guest', board.id);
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
        if (board.role === 'owner') {
            const share = make('button', 'cloud-secondary', '分享');
            share.type = 'button'; share.addEventListener('click', () => this.manageSharing(board).catch(error => this._showError(error)));
            const rename = make('button', 'cloud-secondary', '改名');
            rename.type = 'button'; rename.addEventListener('click', () => this.renameBoard(board).catch(error => this._showError(error)));
            const remove = make('button', 'cloud-danger', '刪除');
            remove.type = 'button'; remove.addEventListener('click', () => this.deleteBoard(board).catch(error => this._showError(error)));
            buttons.append(share, rename, remove);
        }
        row.append(info, buttons);
        return row;
    }

    async saveCurrentBoard() {
        if (this.accountRecoveryPending) {
            return this._showError(new Error('請先匯出或清除舊帳號的復原草稿，再使用其他帳號。'));
        }
        const title = prompt('雲端白板名稱：', this.app.localBoards ? this.app._boardTitle() : i18n.t('未命名白板'));
        if (title === null) return;
        const trimmed = title.trim();
        if (!trimmed || trimmed.length > 80) return this._showError(new Error('名稱長度須為 1–80 個字元。'));
        const wasCloudBoard = this.isCloudBoard;
        const originalBoardId = this.activeBoard?.id || null;
        const previousReadOnly = this.isCloudBoard
            ? this.activeBoard?.role === 'viewer'
            : this.isReadOnly;
        let createdBoard = null;
        let createdBoardToken = null;
        try {
            this.app._finishInlineEditing?.();
            this.app._finishTextEditing();
            this.app._dismissPendingDialogs?.();
            this.isReadOnly = true;
            this._setReadOnly(true);
            const clerk = await this._loadClerk();
            const ownerUserId = clerk.user?.id;
            const identityRevision = this.clerkIdentityRevision;
            if (!ownerUserId) throw new Error('請先登入帳號。');
            const seedData = this._snapshot();
            clearTimeout(this.syncTimer);
            this.syncTimer = null;
            if (this.connection && !previousReadOnly && !await this._flushOrKeep()) {
                throw new Error('修改尚未同步，請同步完成後再建立副本。');
            }
            const ownerToken = await this._token();
            if (this.clerkIdentityRevision !== identityRevision || clerk.user?.id !== ownerUserId) {
                throw new Error('建立白板前帳號已變更。請重新操作。');
            }
            const { board } = await this._api('/api/boards', {
                method: 'POST', body: { title: trimmed }, token: ownerToken
            });
            createdBoard = board;
            createdBoardToken = ownerToken;
            if (this.clerkIdentityRevision !== identityRevision || clerk.user?.id !== ownerUserId) {
                throw new Error('建立期間帳號已切換，正以原帳號清理新白板。');
            }
            await this.openBoard({ ...board, role: 'owner' }, null, { seedData });
            this.closePanel();
            this.app._toast(`正在建立雲端白板「${board.title}」`);
        } catch (error) {
            if (createdBoard) {
                try {
                    await this._api(`/api/boards/${createdBoard.id}`, {
                        method: 'DELETE', token: createdBoardToken
                    });
                    if (this.activeBoard?.id === createdBoard.id) await this.returnToLocal({ skipFlush: true });
                } catch (cleanupError) {
                    error.message = `${error.message}；新白板的清理尚未完成：${cleanupError.message}`;
                }
            }
            if (this.isCloudBoard === wasCloudBoard &&
                (!wasCloudBoard || this.activeBoard?.id === originalBoardId)) {
                this.isReadOnly = previousReadOnly;
                this._setReadOnly(previousReadOnly);
            }
            this._showError(error);
        }
    }

    _snapshot() {
        return {
            version: 1,
            elements: this.app.elements.map(element => element.serialize()),
            camera: { x: this.app.camera.x, y: this.app.camera.y, zoom: this.app.camera.zoom }
        };
    }

    async openBoard(board, existingTicket = null, options = {}) {
        const openRevision = ++this.boardOpenRevision;
        if (this.app.restoring) await this.app.restoring;      // the local board must be complete before it is put aside
        const isCurrentOpen = () => this.boardOpenRevision === openRevision;
        if (this.accountRecoveryPending) {
            throw new Error('切換白板前，請先匯出或清除舊帳號的復原草稿。');
        }
        const requestedUserId = options.shareToken ? null : (this.clerk?.user?.id || null);
        if (requestedUserId && this._hasCloudRecoveryDraft(requestedUserId, board.id)) {
            throw new Error('此白板尚未同步。請下載 JSON 或清除草稿，再開啟雲端版。');
        }
        const previousReadOnly = this.isCloudBoard
            ? this.activeBoard?.role === 'viewer'
            : this.isReadOnly;
        let transitionCommitted = false;
        try {
            this.app._finishInlineEditing?.();
            this.app._finishTextEditing();
            this.app._dismissPendingDialogs?.();
            this.app._flushAutosave?.();
            this.isReadOnly = true;
            this._setReadOnly(true);
            const identityRevision = this.clerkIdentityRevision;
            this.statusOverride = '';
            const seedData = options.seedData?.seedData ?? options.seedData ?? null;
            let preferredCamera = null;
            if (!seedData) {
                try {
                    const cached = JSON.parse(localStorage.getItem(
                        this._cloudCacheKey(this.clerk?.user?.id || 'guest', board.id)
                    ) || 'null');
                    if (cached?.camera) preferredCamera = cached.camera;
                } catch {}
            }
            const firstCloudBoard = !this.isCloudBoard;
            if (firstCloudBoard) {
                this.localAutosaveKey = this.app.autosaveKey;
                this.localSnapshot = this._snapshot();
            }
            clearTimeout(this.syncTimer);
            this.syncTimer = null;
            if (this.connection && !previousReadOnly && !await this._flushOrKeep()) {
                throw new Error('修改尚未同步。請恢復連線或匯出資料，再切換白板。');
            }
            if (!isCurrentOpen()) return false;
            // Tickets expire quickly. Request one only after the previous board has
            // finished flushing, so a large board cannot consume its lifetime.
            const connection = options.shareToken
                ? await this._api('/api/share/access', {
                    method: 'POST', auth: false, body: { token: options.shareToken }
                })
                : existingTicket
                    ? { board, ticket: existingTicket }
                    : await this._api(`/api/boards/${board.id}/connect-ticket`, { method: 'POST', body: {} });
            if (!isCurrentOpen()) return false;
            if (!options.shareToken && (!requestedUserId ||
                this.clerkIdentityRevision !== identityRevision || this.clerk?.user?.id !== requestedUserId)) {
                throw new Error('開啟期間帳號已變更。請重新選取白板。');
            }
            if (connection.board.id !== board.id) throw new Error('分享連結與白板不相符。');
            const [{ BoardCollaboration }, { PendingUpdates }] = await Promise.all([
                import('./BoardCollaboration.js?v=2'), import('./PendingUpdates.js')
            ]);
            const pendingUpdates = requestedUserId ? new PendingUpdates(requestedUserId, board.id) : null;
            const unsentRecords = pendingUpdates ? await pendingUpdates.load() : [];
            if (!isCurrentOpen()) return false;
            if (!options.shareToken && (this.clerkIdentityRevision !== identityRevision ||
                this.clerk?.user?.id !== requestedUserId)) return false;
            transitionCommitted = true;
            clearTimeout(this.reconnectTimer);
            this.connection?.disconnect();
            this.connection = null;
            this.activeBoard = { ...connection.board, id: board.id, role: connection.board.role || board.role };
            this.guestShareToken = options.shareToken || null;
            this.activeUserId = requestedUserId;
            this.isCloudBoard = true;
            this.isReadOnly = true;
            this.app.autosaveKey = this._cloudCacheKey(requestedUserId || 'guest', board.id);
            const previousSkipAutosave = this.app._skipAutosave;
            this.app._skipAutosave = true;
            try {
                this.app.elements = [];
                this.app.selectionManager.clear();
                this.app.history.clear();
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
                    userName: requestedUserId ? this._displayName() : ''
                });
                this.isReadOnly = this.activeBoard.role === 'viewer';
                if (requestedUserId) this._rememberLastBoard(requestedUserId, this.activeBoard);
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
            if (!transitionCommitted && isCurrentOpen()) {
                this.isReadOnly = previousReadOnly;
                this._setReadOnly(previousReadOnly);
            }
            throw error;
        }
    }

    /** What collaborators see next to this person's cursor. Never the email address. */
    _displayName() {
        const user = this.clerk?.user;
        return String(user?.firstName || user?.username || user?.fullName || '').trim().slice(0, 40);
    }

    /** Wait for the server; without a connection, keep the edits on this device for the next visit. */
    async _flushOrKeep() {
        const { connection } = this;
        if (await connection.flush()) return true;
        if (!connection.everSynced || !connection.syncLocalState()) return !connection.localDirty && !connection.hasUnconfirmed;
        if (!connection.hasUnconfirmed) return true;
        if (!await connection.savePending()) return false;
        this.app._toast('尚未上傳的修改已存在這台裝置，下次開啟這個白板時會自動上傳。', 5000);
        return true;
    }

    _cloudCacheKey(userId, boardId) {
        const safeUser = String(userId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
        return `${CLOUD_CACHE_PREFIX}_${safeUser}_${boardId}`;
    }

    _cloudRecoveryKey(userId, boardId) {
        return `${this._cloudCacheKey(userId, boardId)}_recovery`;
    }

    _hasCloudRecoveryDraft(userId, boardId) {
        try {
            return Boolean(localStorage.getItem(this._cloudRecoveryKey(userId, boardId)));
        } catch {
            throw new Error('無法檢查本機草稿。請允許瀏覽器使用本機儲存，再開啟雲端白板。');
        }
    }

    _removeCloudCacheUnlessRecovery(userId, boardId) {
        try {
            if (localStorage.getItem(this._cloudRecoveryKey(userId, boardId))) return false;
            localStorage.removeItem(this._cloudCacheKey(userId, boardId));
            return true;
        } catch {
            return false;
        }
    }

    _preserveRevokedDraft() {
        // A revoked connection may still have edits that were never acknowledged.
        // Keep those edits isolated to the account that opened the board and make
        // them discoverable in the recovery list instead of deleting the cache.
        if (!this.activeBoard?.id || this.activeBoard.role === 'viewer') return false;
        const userId = this.activeUserId || this.clerk?.user?.id;
        if (!userId) return false;
        try {
            localStorage.setItem(this._cloudCacheKey(userId, this.activeBoard.id), JSON.stringify(this._snapshot()));
            localStorage.setItem(this._cloudRecoveryKey(userId, this.activeBoard.id), JSON.stringify({
                boardId: this.activeBoard.id,
                title: this.activeBoard.title || '未命名白板'
            }));
            return true;
        } catch (error) {
            console.warn('[Cloud recovery]', error);
            this.app._toast('權限已變更，草稿未能保存在本機。請立即匯出 JSON。', 6500);
            return false;
        }
    }

    _localRecoveryRows(userId) {
        const prefix = this._cloudCacheKey(userId, '');
        const rows = [];
        try {
            for (let index = 0; index < localStorage.length; index++) {
                const key = localStorage.key(index);
                if (!key?.startsWith(prefix) || !key.endsWith('_recovery')) continue;
                const boardId = key.slice(prefix.length, -'_recovery'.length);
                if (!/^[a-f0-9]{32}$/i.test(boardId)) continue;
                let marker;
                try { marker = JSON.parse(localStorage.getItem(key)); } catch { marker = null; }
                const title = marker?.boardId === boardId && typeof marker.title === 'string'
                    ? marker.title
                    : '白板復原草稿';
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
                download.addEventListener('click', () => this._downloadRecoveryDraft(userId, boardId));
                const discard = make('button', 'cloud-danger', '清除本機草稿');
                discard.type = 'button';
                discard.addEventListener('click', async () => {
                    if (!confirm(`確定清除「${title}」的未同步草稿？此操作無法復原。`)) return;
                    try {
                        localStorage.removeItem(this._cloudCacheKey(userId, boardId));
                        localStorage.removeItem(key);
                    } catch {}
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

    _downloadRecoveryDraft(userId, boardId) {
        try {
            const draft = JSON.parse(localStorage.getItem(this._cloudCacheKey(userId, boardId)) || 'null');
            if (!Array.isArray(draft?.elements)) throw new Error('本機草稿不存在或格式已損壞。');
            const blob = new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' });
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

    async returnToLocal({ skipFlush = false } = {}) {
        this.boardOpenRevision++;
        if (this.accountRecoveryPending &&
            !confirm('舊帳號修改尚未同步。請先匯出 JSON，再返回本機白板。確定返回？')) {
            return false;
        }
        const previousReadOnly = this.isCloudBoard
            ? this.activeBoard?.role === 'viewer'
            : this.isReadOnly;
        this.app._finishInlineEditing?.();
        this.app._finishTextEditing();
        this.app._dismissPendingDialogs?.();
        this.app._flushAutosave?.();
        this.isReadOnly = true;
        this._setReadOnly(true);
        const restoreEditAccess = () => {
            this.isReadOnly = previousReadOnly;
            this._setReadOnly(previousReadOnly);
        };
        clearTimeout(this.syncTimer);
        this.syncTimer = null;
        let acknowledged = true;
        try {
            if (!skipFlush && this.connection && !previousReadOnly &&
                this.connection.status !== 'revoked') {
                acknowledged = await this._flushOrKeep();
            }
        } catch (error) {
            restoreEditAccess();
            throw error;
        }
        if (!acknowledged) {
            restoreEditAccess();
            throw new Error('修改尚未同步。請恢復連線或匯出後，再返回本機白板。');
        }
        // Restore and validate the local snapshot before disconnecting. Import
        // builds off-canvas, so a damaged snapshot leaves the cloud board intact.
        const previousAutosaveKey = this.app.autosaveKey;
        const localAutosaveKey = this.localAutosaveKey || 'cp_whiteboard_autosave_whiteboard';
        const previousSkipAutosave = this.app._skipAutosave;
        this.app._skipAutosave = true;
        this.app.autosaveKey = localAutosaveKey;
        try {
            if (this.localSnapshot) Serializer.loadJSONData(this.app, this.localSnapshot);
            else this.app._tryLoadAutosave();
        } catch (error) {
            this.app.autosaveKey = previousAutosaveKey;
            restoreEditAccess();
            throw error;
        } finally {
            this.app._skipAutosave = previousSkipAutosave;
        }
        this._forgetLastBoard();
        clearTimeout(this.reconnectTimer);
        this.connection?.disconnect();
        this.connection = null;
        this.activeBoard = null;
        this.activeUserId = null;
        this.guestShareToken = null;
        this.isCloudBoard = false;
        this.isReadOnly = false;
        this.accountRecoveryPending = false;
        this.statusOverride = '';
        this._setReadOnly(false);
        this.app._refreshUI();
        this.localSnapshot = null;
        this.localAutosaveKey = null;
        if (this.modal && !this.modal.hidden) await this._renderPanel();
        return true;
    }

    async _handleAccountChange(previousUserId) {
        if (!this.isCloudBoard || this.guestShareToken || this.activeUserId !== previousUserId) return;
        const identityRevision = this.clerkIdentityRevision;
        const boardId = this.activeBoard?.id;
        const connection = this.connection;
        const isCurrentTransition = () => this.isCloudBoard && !this.guestShareToken &&
            this.activeUserId === previousUserId && this.activeBoard?.id === boardId &&
            this.connection === connection && this.clerkIdentityRevision === identityRevision;
        const wasReadOnly = this.isReadOnly;
        // Block keyboard/history edits immediately while the old session flushes.
        this.isReadOnly = true;
        this.app._finishTextEditing();
        this._setReadOnly(true, { commitPendingMarkdown: true, preservePendingEdits: true });
        clearTimeout(this.syncTimer);
        this.syncTimer = null;
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        let saved = this.activeBoard?.role === 'viewer';
        if (!saved && connection && connection.status !== 'revoked') {
            saved = await connection.flush();
        }
        if (!isCurrentTransition()) {
            // If the account changed away and back while flushing, keep the
            // existing board session and restore its original editability.
            if (this.isCloudBoard && this.activeUserId === previousUserId &&
                this.clerk?.user?.id === previousUserId && this.connection === connection) {
                this.isReadOnly = wasReadOnly;
                this._setReadOnly(wasReadOnly);
            }
            return;
        }
        let draftCached = false;
        if (!saved) {
            // Preserve the latest snapshot under the old account's isolated key
            // if the server could not acknowledge it before the identity changed.
            try {
                if (this.app.autosaveStore?.isLocked?.(this.app.autosaveKey)) throw new Error('autosave locked');
                localStorage.setItem(this.app.autosaveKey, JSON.stringify(this._snapshot()));
                draftCached = true;
            } catch {}
        }
        const recoveryBoard = this.activeBoard;
        if (!saved && draftCached && recoveryBoard?.id) {
            try {
                localStorage.setItem(this._cloudRecoveryKey(previousUserId, recoveryBoard.id), JSON.stringify({
                    boardId: recoveryBoard.id,
                    title: recoveryBoard.title || '未命名白板'
                }));
            } catch {}
        }
        if (!saved && !draftCached) {
            clearTimeout(this.reconnectTimer);
            this.connection?.disconnect();
            this.connection = null;
            this.accountRecoveryPending = true;
            this.isReadOnly = true;
            this.statusOverride = '帳號已切換。請先匯出尚未同步的白板 JSON。';
            this._setReadOnly(true);
            this.app._toast('白板過大，無法保存在本機。已設為唯讀，請匯出 JSON。', 6500);
            if (this.modal?.isConnected) this._renderPanel().catch(error => this._showError(error));
            return;
        }
        const returnedToLocal = await this.returnToLocal({ skipFlush: true });
        if (!returnedToLocal) return;
        if (saved) {
            const safeUser = String(previousUserId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
            const prefix = `${CLOUD_CACHE_PREFIX}_${safeUser}_`;
            try {
                const cachedKeys = [];
                for (let index = 0; index < localStorage.length; index++) {
                    const key = localStorage.key(index);
                    if (key?.startsWith(prefix)) cachedKeys.push(key);
                }
                const recoverySnapshots = new Set(cachedKeys
                    .filter(key => key.endsWith('_recovery'))
                    .map(key => key.slice(0, -'_recovery'.length)));
                for (const key of cachedKeys) {
                    if (!key.endsWith('_recovery') && !recoverySnapshots.has(key)) {
                        localStorage.removeItem(key);
                    }
                }
            } catch {}
        } else {
            this.app._toast('帳號已切換。未同步修改已存為舊帳號的本機草稿。', 5500);
        }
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
            // A drag, resize or new shape is synchronized once, when it is finished. Freehand tools need no
            // wait: the stroke being drawn is skipped while the finished ones are sent.
            const gestureActive = ((this.app._activePointerId ?? null) !== null && !this.app.tools?.active) ||
                Boolean(this.app._pinch);
            if (gestureActive) this.syncTimer = setTimeout(sync, GESTURE_RETRY_MS);
            else connection.syncLocalState();
        };
        this.syncTimer = setTimeout(sync, SYNC_DELAY_MS);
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

    _statusLabel() {
        const labels = {
            connecting: '連線中…', connected: '同步中…', saving: '同步中…', saved: '雲端已同步',
            error: '同步失敗', disconnected: '連線中斷',
            // 4001 closes carry a closeReason: 'rejected' (server refused an update) or 'revoked' (access changed).
            revoked: this.connection?.closeReason === 'rejected' ? '更新被伺服器拒絕' : '存取權已變更'
        };
        if (this.connection?.status === 'disconnected' && this.connection.pendingStored) return '離線，修改已暫存';
        return labels[this.connection?.status] || '雲端白板';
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
        // Visitors have no buttons that would tell them what they can still do.
        if (this.activeBoard?.role !== 'viewer' || this.visitorHintFor === this.activeBoard.id) return;
        this.visitorHintFor = this.activeBoard.id;
        if (this.app.elements.some(element => element.type === 'graph' || element.type === 'matrix')) {
            this.app._toast('唯讀白板：雙擊圖或矩陣，可以自己逐步看演算法。', 6000);
        }
    }

    _renderStatus() {
        const status = document.getElementById('cloud-status');
        const trigger = document.getElementById('btn-cloud-boards');
        this._renderChip(trigger);
        this.app?._updateBoardName?.();
        if (this.connection?.status === 'revoked' && !this.isReadOnly) {
            clearTimeout(this.syncTimer);
            this.syncTimer = null;
            this.isReadOnly = true;
            this._setReadOnly(true, { commitPendingMarkdown: true, preservePendingEdits: true });
            this._preserveRevokedDraft();
        }
        if (!status) {
            if (trigger) {
                trigger.dataset.state = this.isCloudBoard ? (this.connection?.status || 'connecting') : 'local';
                const tooltip = this.isCloudBoard
                    ? (this.statusOverride
                        ? i18n.t(this.statusOverride)
                        : (this.activeBoard?.title || i18n.t('雲端白板')))
                    : i18n.t('本機白板');
                trigger.dataset.tooltip = this.isCloudBoard
                    ? `${tooltip}${this.isReadOnly ? ` · ${this._roleLabel('viewer')}` : ''}`
                    : `${tooltip} · ${i18n.t('帳號與雲端白板')}`;
            }
            return;
        }
        if (!this.isCloudBoard) {
            status.textContent = i18n.t('本機白板');
            status.dataset.state = 'local';
            if (trigger) {
                trigger.dataset.state = 'local';
                trigger.dataset.tooltip = `${i18n.t('本機白板')} · ${i18n.t('帳號與雲端白板')}`;
            }
            return;
        }
        if (this.statusOverride) {
            status.replaceChildren(make('span', '', i18n.t(this.statusOverride)));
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
        status.dataset.state = this.connection?.status || 'connecting';
        if (trigger) {
            trigger.dataset.state = this.connection?.status || 'connecting';
            trigger.dataset.tooltip = status.textContent;
        }
    }

    async reconnect(connection) {
        if (this.connection !== connection || !this.isCloudBoard || connection.status === 'revoked') return;
        const identityRevision = this.clerkIdentityRevision;
        const userId = this.activeUserId;
        const shareToken = this.guestShareToken;
        const canReconnect = () => this.connection === connection && this.isCloudBoard &&
            (shareToken
                ? this.guestShareToken === shareToken
                : !this.guestShareToken && this.activeUserId === userId &&
                    this.clerkIdentityRevision === identityRevision && this.clerk?.user?.id === userId);
        clearTimeout(this.reconnectTimer);
        const delay = this.reconnectDelay;
        this.reconnectDelay = Math.min(30_000, Math.round(delay * 1.8));
        this.reconnectTimer = setTimeout(async () => {
            this.reconnectTimer = null;
            try {
                if (!canReconnect()) return;
                let ticketResponse;
                if (shareToken) {
                    ticketResponse = await this._api('/api/share/access', {
                        method: 'POST', auth: false, body: { token: shareToken }
                    });
                } else {
                    ticketResponse = await this._api(`/api/boards/${this.activeBoard.id}/connect-ticket`, {
                        method: 'POST', body: {}
                    });
                }
                if (!canReconnect()) return;
                this.statusOverride = '';
                connection.reconnect(ticketResponse.ticket);
            } catch (error) {
                if (!canReconnect()) return;
                this.statusOverride = error.message;
                this._renderStatus();
                if ([401, 403, 404].includes(error.status)) {
                    connection.status = 'revoked';
                    this._renderStatus();
                } else if (this.connection === connection) this.reconnect(connection);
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
        try {
            await this._api(`/api/boards/${board.id}`, { method: 'DELETE' });
        } catch (error) {
            if (error.cleanupPending) {
                this._removeCloudCacheUnlessRecovery(this.clerk?.user?.id || 'guest', board.id);
                if (this.activeBoard?.id === board.id) await this.returnToLocal({ skipFlush: true });
                await this._renderPanel();
            }
            throw error;
        }
        this._removeCloudCacheUnlessRecovery(this.clerk?.user?.id || 'guest', board.id);
        if (this.activeBoard?.id === board.id) await this.returnToLocal({ skipFlush: true });
        await this._renderPanel();
    }

    async manageSharing(board) {
        const list = document.getElementById('cloud-board-list');
        if (!list) return;
        this.panelRenderRevision++;             // drop a board list that is still loading
        this.sharingBoard = { id: board.id, userId: this.clerk?.user?.id || null };
        if (this.panelActions) this.panelActions.hidden = true;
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
        try {
            await this.openBoard({ id: boardId, role: 'viewer' }, null, { shareToken: token });
        } catch (error) {
            this.app._toast(`無法開啟分享白板：${error.message}`, 4500);
        }
    }

    _showError(error) {
        const box = document.getElementById('cloud-error');
        if (box) box.textContent = error?.message || '發生未知錯誤。';
        else this.app._toast(error?.message || '發生未知錯誤。', 4000);
    }
}

