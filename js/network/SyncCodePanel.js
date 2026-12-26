import {
    currentSyncCode, displayName, formatSyncCode, markSyncCodeNoted, maskSyncCode, parseSyncCode, setDisplayName, syncCodes, useSyncCode
} from './CloudIdentity.js';
import { button, copyText, make } from './DialogParts.js';

/** The part of the cloud dialog about this browser: its sync code, one from another device, and the name others see. */
export class SyncCodePanel {
    /** @param {object} cloud CloudBoards instance (uses `_api`, `_renderPanel`, `_showError`, `forgetSyncCode`, `renamePerson` and `app._toast`) */
    constructor(cloud) {
        this.cloud = cloud;
        this.root = make('section', 'cloud-sync');
        this.codes = make('div', 'cloud-sync');
        this.root.append(this.codes, this._nameForm());
    }

    /** Only when the codes have changed: the list of boards is drawn again at any time, also while somebody types here. */
    render() {
        const codes = syncCodes();
        const state = JSON.stringify(codes);
        if (state === this.state) return;
        this.state = state;
        const [current, ...others] = codes;
        this.codes.replaceChildren(...(current ? this._currentCode(current) : []), this._otherCodes(others, !current));
    }

    /** Before the dialog disappears: whoever sees it next, perhaps on a projector, must not see the code. */
    reset() {
        this.state = null;
        this.render();
    }

    _currentCode({ code, noted }) {
        const field = make('input', 'cloud-input');
        field.readOnly = true;
        field.value = maskSyncCode(code);
        field.setAttribute('aria-label', '同步碼');
        const show = button('cloud-secondary', '顯示同步碼', () => {
            const isHidden = field.value !== formatSyncCode(code);
            field.value = isHidden ? formatSyncCode(code) : maskSyncCode(code);
            show.textContent = isHidden ? '隱藏同步碼' : '顯示同步碼';
        });
        const copy = this.copyButton = button('cloud-primary', '複製同步碼', async () => {
            field.value = formatSyncCode(code);
            const copied = await copyText(formatSyncCode(code), field);
            if (copied) field.value = maskSyncCode(code);
            show.textContent = copied ? '顯示同步碼' : '隱藏同步碼';
            this.cloud.app._toast(copied ? '已複製同步碼。請貼到只有你看得到的地方存好。' : '無法自動複製，請手動複製。', 4000);
            if (!copied || noted) return;
            markSyncCodeNoted(code);
            this.render();
            this.copyButton.focus();
        });
        const row = make('div', 'cloud-share-form');
        row.append(field, show, copy);
        const box = make('div', noted ? 'cloud-sync-code' : 'cloud-sync-code is-new');
        box.append(
            ...(noted ? [] : [make('strong', '', '先把同步碼存起來')]),
            row,
            make('p', 'cloud-muted', '在其他裝置輸入同步碼，就會看到同樣的白板。請像密碼一樣保管：拿到它的人可以開啟、修改和刪除你所有的雲端白板。'),
            make('p', 'cloud-muted', '沒有帳號，所以沒有人能幫你找回同步碼。瀏覽器資料被清除時它也會消失（Safari 會自動刪除七天沒有使用的網站資料），沒有另外存好，雲端白板就再也打不開。'),
            button('cloud-danger', '從這台裝置移除同步碼', () => this.cloud.forgetSyncCode(code).catch(error => this.cloud._showError(error)))
        );
        return [make('h4', 'cloud-heading', '同步碼'), box];
    }

    /** A code from another device, or one that was used here before. */
    _otherCodes(others, isOpen) {
        const field = make('input', 'cloud-input');
        field.autocomplete = 'off';
        field.spellcheck = false;
        field.setAttribute('aria-label', '已有的同步碼');
        const submit = make('button', 'cloud-secondary', '使用');
        submit.type = 'submit';
        const form = make('form', 'cloud-share-form');
        form.append(field, submit);
        form.addEventListener('submit', event => {
            event.preventDefault();
            submit.disabled = true;
            this._run(() => this._enter(field.value)).finally(() => { submit.disabled = false; });
        });
        const details = make('details', 'cloud-sync-other');
        details.open = isOpen;
        details.append(make('summary', '', '輸入已有的同步碼'), form);
        for (const { code } of others) {
            const back = button('cloud-secondary', undefined, () => this._run(() => useSyncCode(code)));
            back.append(make('span', '', '換回'), ' ', make('span', 'whiteboard-user-content', maskSyncCode(code)));
            details.append(back);
        }
        return details;
    }

    async _enter(text) {
        const code = parseSyncCode(text);
        if (!code) throw new Error('同步碼的格式不對，應該是 25 個英文字母和數字。');
        const current = currentSyncCode();
        if (current?.code === code) throw new Error('這台裝置已經在用這組同步碼。');
        // A mistyped code is a valid one without boards. Found out now, no board is saved under it.
        const { boards } = await this.cloud._api('/api/boards', { code });
        if (!boards.length) throw new Error('這組同步碼沒有任何白板。請檢查有沒有打錯，並先在原本的裝置把一張白板存到雲端。');
        if (current && !confirm('換成這組同步碼？清單會改成它的白板。原本的同步碼會留在這台裝置，可以隨時換回來。')) return;
        useSyncCode(code, { noted: true });
        this.cloud.app._toast('已換成這組同步碼。', 3000);
    }

    async _run(action) {
        try {
            await action();
            await this.cloud._renderPanel();
        } catch (error) {
            this.cloud._showError(error);
        }
    }

    _nameForm() {
        const field = make('input', 'cloud-input whiteboard-user-content');
        field.value = displayName();
        field.maxLength = 40;
        field.autocomplete = 'nickname';
        field.addEventListener('change', () => {
            field.value = setDisplayName(field.value);
            this.cloud.renamePerson(field.value);
        });
        const label = make('label', 'cloud-sync-name');
        label.append(make('span', 'cloud-muted', '一起編輯時顯示的名字（可不填）'), field);
        return label;
    }
}
