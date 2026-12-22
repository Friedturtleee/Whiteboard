import { i18n } from '../ui/I18n.js';

const LINK_DAYS = [1, 7, 30, 90];

function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function button(className, label, onClick) {
    const element = make('button', className, label);
    element.type = 'button';
    element.addEventListener('click', onClick);
    return element;
}

function roleSelect(value, label) {
    const select = make('select', 'cloud-input');
    select.setAttribute('aria-label', label);
    for (const [role, text] of [['editor', '可編輯'], ['viewer', '僅檢視']]) {
        const option = make('option', '', text);
        option.value = role;
        select.append(option);
    }
    select.value = value;
    return select;
}

/**
 * Sharing view of one board (owner only): members with a role each, and read-only links.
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
        this.members = make('div', 'cloud-board-list');
        this.links = make('div', 'cloud-board-list');
        this.newLink = make('div');
        this.root.append(
            header,
            make('h4', '', '成員'), this._inviteForm(), this.members,
            make('h4', '', '唯讀連結'), this._linkForm(), this.newLink, this.links
        );
        container.replaceChildren(this.root);
        await Promise.all([this._loadMembers(), this._loadLinks()]);
    }

    /** Run one action: disable its controls, clear the old error, and report a new one in the dialog. */
    async _run(controls, action) {
        const errorBox = document.getElementById('cloud-error');
        if (errorBox) errorBox.textContent = '';
        for (const control of controls) control.disabled = true;
        try {
            await action();
            return true;
        } catch (error) {
            if (this.root.isConnected) this.cloud._showError(error);
            return false;
        } finally {
            for (const control of controls) control.disabled = false;
        }
    }

    _path(suffix) {
        return `/api/boards/${this.board.id}/${suffix}`;
    }

    _inviteForm() {
        const form = make('form', 'cloud-share-form');
        const email = make('input', 'cloud-input');
        email.type = 'email';
        email.required = true;
        email.maxLength = 320;
        email.placeholder = '對方的電子郵件';
        email.setAttribute('aria-label', '對方的電子郵件');
        const role = roleSelect('editor', '權限');
        const submit = make('button', 'cloud-primary', '加入');
        submit.type = 'submit';
        form.append(email, role, submit);
        form.addEventListener('submit', event => {
            event.preventDefault();
            this._run([email, role, submit], async () => {
                await this.cloud._api(this._path('members'), {
                    method: 'POST', body: { email: email.value.trim(), role: role.value }
                });
                email.value = '';
                await this._loadMembers();
            });
        });
        const hint = make('p', 'cloud-muted', '對方須先登入過本站。加入後會出現在對方的雲端白板清單，不會寄送通知信。');
        const wrapper = make('div');
        wrapper.append(form, hint);
        return wrapper;
    }

    async _loadMembers() {
        await this._run([], async () => {
            const { members = [] } = await this.cloud._api(this._path('members')) || {};
            this.members.replaceChildren(...(members.length
                ? members.map(member => this._memberRow(member))
                : [make('p', 'cloud-muted', '目前沒有受邀成員。')]));
        });
    }

    _memberRow(member) {
        const row = make('div', 'cloud-board-row');
        const name = make('strong', 'whiteboard-user-content cloud-share-name', member.email_address || member.user_id);
        const path = this._path(`members/${encodeURIComponent(member.user_id)}`);
        const role = roleSelect(member.role, '權限');
        const remove = button('cloud-danger', '移除', () => this._run([role, remove], async () => {
            await this.cloud._api(path, { method: 'DELETE' });
            await this._loadMembers();
        }));
        let currentRole = member.role;
        role.addEventListener('change', async () => {
            const saved = await this._run([role, remove], () =>
                this.cloud._api(path, { method: 'PUT', body: { role: role.value } }));
            if (saved) currentRole = role.value;
            else role.value = currentRole;
        });
        const actions = make('div', 'cloud-board-actions');
        actions.append(role, remove);
        row.append(name, actions);
        return row;
    }

    _linkForm() {
        const form = make('form', 'cloud-share-form');
        const days = make('select', 'cloud-input');
        days.setAttribute('aria-label', '有效期限');
        for (const count of LINK_DAYS) {
            const option = make('option', '', `${count} 天後到期`);
            option.value = String(count);
            days.append(option);
        }
        days.value = '7';
        const submit = make('button', 'cloud-primary', '建立連結');
        submit.type = 'submit';
        form.append(days, submit);
        form.addEventListener('submit', event => {
            event.preventDefault();
            this._run([days, submit], async () => {
                const { link } = await this.cloud._api(this._path('links'), {
                    method: 'POST', body: { expiresInDays: Number(days.value) }
                });
                this._showNewLink(link.token);
                await this._loadLinks();
            });
        });
        return form;
    }

    /** The token is stored only as a hash, so this is the one moment the full link can be shown. */
    _showNewLink(token) {
        const url = new URL(window.location.href);
        url.search = '';
        url.hash = new URLSearchParams({ board: this.board.id, share: token }).toString();
        const field = make('input', 'cloud-input');
        field.readOnly = true;
        field.value = url.href;
        field.setAttribute('aria-label', '唯讀分享連結');
        field.addEventListener('focus', () => field.select());
        const copy = button('cloud-secondary', '複製連結', async () => {
            try {
                await navigator.clipboard.writeText(url.href);
                this.cloud.app._toast('已複製連結。');
            } catch {
                field.focus();
                this.cloud.app._toast('無法自動複製，請手動複製連結。');
            }
        });
        const row = make('div', 'cloud-share-form');
        row.append(field, copy);
        this.newLink.replaceChildren(row, make('p', 'cloud-muted', '任何人拿到連結都能檢視，不必登入。連結只會顯示這一次。'));
        field.focus();
    }

    async _loadLinks() {
        await this._run([], async () => {
            const { links = [] } = await this.cloud._api(this._path('links')) || {};
            const active = links.filter(link => !link.revoked_at && link.expires_at > Date.now());
            this.links.replaceChildren(...(active.length
                ? active.map(link => this._linkRow(link))
                : [make('p', 'cloud-muted', '目前沒有有效的分享連結。')]));
        });
    }

    _linkRow(link) {
        const row = make('div', 'cloud-board-row');
        const info = make('span', 'cloud-share-name');
        const expires = make('time', 'cloud-board-updated', this.cloud._formatDate(link.expires_at));
        expires.dateTime = new Date(link.expires_at).toISOString();
        info.append(make('span', '', i18n.t('到期')), document.createTextNode(' '), expires);
        const revoke = button('cloud-danger', '撤銷', () => this._run([revoke], async () => {
            await this.cloud._api(this._path(`links/${link.id}`), { method: 'DELETE' });
            this.newLink.replaceChildren();
            await this._loadLinks();
        }));
        row.append(info, revoke);
        return row;
    }
}
