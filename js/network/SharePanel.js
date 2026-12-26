import { button, copyText, make } from './DialogParts.js';

const LINK_DAYS = [1, 7, 30, 90];
const ROLE_LABELS = { editor: '可以編輯', viewer: '只能看' };

/**
 * Sharing view of one board (owner only): links that allow editing or only viewing.
 * Rendered inside the cloud dialog in place of the board list.
 */
export class SharePanel {
    /**
     * @param {object} cloud CloudBoards instance (uses `_api`, `_formatDate`, `_showError` and `app._toast`)
     * @param {object} board board row from the API
     * @param {() => void} onBack returns to the board list
     */
    constructor(cloud, board, onBack) {
        this.cloud = cloud;
        this.board = board;
        this.onBack = onBack;
        this.root = make('div', 'cloud-share');
    }

    async mount(container) {
        const title = make('h3');
        title.append(make('span', '', '分享'), make('span', '', ' · '), make('span', 'whiteboard-user-content', this.board.title));
        const header = make('div', 'cloud-share-header');
        header.append(button('cloud-secondary', '返回清單', this.onBack), title);
        this.links = make('div', 'cloud-board-list');
        this.newLink = make('div');
        this.root.append(
            header, this._linkForm(),
            make('p', 'cloud-muted', '拿到連結的人不用登入就能打開白板。可編輯連結也能刪除內容，請只給信任的人。'),
            this.newLink, make('h4', 'cloud-heading', '有效的連結'), this.links
        );
        container.replaceChildren(this.root);
        await this._loadLinks();
    }

    /** Run one action: disable its controls, clear the old error, and report a new one in the dialog. */
    async _run(controls, action) {
        const errorBox = document.getElementById('cloud-error');
        if (errorBox) errorBox.textContent = '';
        for (const control of controls) control.disabled = true;
        try {
            await action();
        } catch (error) {
            if (this.root.isConnected) this.cloud._showError(error);
        } finally {
            for (const control of controls) control.disabled = false;
        }
    }

    _path(suffix) {
        return `/api/boards/${this.board.id}/${suffix}`;
    }

    _linkForm() {
        const days = make('select', 'cloud-input');
        days.setAttribute('aria-label', '有效期限');
        for (const count of LINK_DAYS) {
            const option = make('option', '', `${count} 天後到期`);
            option.value = String(count);
            days.append(option);
        }
        days.value = '7';
        const create = (label, role) => button('cloud-primary', label, () => this._run(controls, async () => {
            const { link } = await this.cloud._api(this._path('links'), {
                method: 'POST', body: { role, expiresInDays: Number(days.value) }
            });
            this._showNewLink(link);
            await this._loadLinks();
        }));
        const controls = [days, create('建立可編輯連結', 'editor'), create('建立唯讀連結', 'viewer')];
        const form = make('div', 'cloud-actions');
        form.append(...controls);
        return form;
    }

    /** The token is stored only as a hash, so this is the one moment the full link can be shown. */
    _showNewLink({ role, token }) {
        const url = new URL(window.location.href);
        url.search = '';
        url.hash = new URLSearchParams({ board: this.board.id, share: token }).toString();
        const field = make('input', 'cloud-input');
        field.readOnly = true;
        field.value = url.href;
        field.setAttribute('aria-label', '分享連結');
        field.addEventListener('focus', () => field.select());
        const copy = async () => {
            const copied = await copyText(url.href, field);
            this.cloud.app._toast(copied ? '已複製連結。' : '無法自動複製，請手動複製。');
        };
        const row = make('div', 'cloud-share-form');
        row.append(field, button('cloud-secondary', '複製連結', copy));
        const title = make('p');
        title.append(make('strong', '', ROLE_LABELS[role]), ' ', make('span', 'cloud-muted', '連結只會顯示這一次，請現在複製。'));
        this.newLink.replaceChildren(title, row);
        copy();
    }

    async _loadLinks() {
        await this._run([], async () => {
            const { links } = await this.cloud._api(this._path('links'));
            this.links.replaceChildren(...(links.length
                ? links.map(link => this._linkRow(link))
                : [make('p', 'cloud-muted', '目前沒有有效的分享連結。')]));
        });
    }

    _linkRow(link) {
        const row = make('div', 'cloud-board-row');
        const info = make('span', 'cloud-share-name');
        const expires = make('time', 'cloud-board-updated', this.cloud._formatDate(link.expires_at));
        expires.dateTime = new Date(link.expires_at).toISOString();
        info.append(make('span', '', ROLE_LABELS[link.role]), ' · ', make('span', '', '到期'), ' ', expires);
        const revoke = button('cloud-danger', '撤銷', () => this._run([revoke], async () => {
            await this.cloud._api(this._path(`links/${link.id}`), { method: 'DELETE' });
            this.newLink.replaceChildren();
            await this._loadLinks();
        }));
        row.append(info, revoke);
        return row;
    }
}
