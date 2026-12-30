import { bindModal, dialogHeader } from './Modal.js';
import { Flyout } from './Flyout.js';

/** Real shortcuts (see Toolbar.js and app.js _bindKeyboard). "Mod" = Ctrl on Windows/Linux, ⌘ on macOS. */
const SHORTCUT_GROUPS = [
    { title: '工具', items: [
        ['選取', ['V']], ['平移', ['H']], ['畫筆', ['P']], ['直線筆畫（畫筆時）', ['Shift']], ['橡皮擦', ['E']],
        ['矩形', ['R']], ['圓形', ['C']], ['線段', ['L']], ['箭頭', ['A']], ['文字', ['T']], ['Markdown', ['M']],
        ['鎖定工具（畫完不回到選取）', ['Q']]
    ] },
    { title: '競程資料結構', items: [
        ['矩陣', ['1']], ['堆疊', ['2']], ['佇列', ['3']], ['圖 / 樹', ['4']]
    ] },
    { title: '編輯', items: [
        ['復原', ['Mod', 'Z']], ['取消復原', ['Mod', 'Shift', 'Z']],
        ['複製／剪下／貼上物件', ['Mod', 'C / X / V']], ['建立副本', ['Mod', 'D']], ['全選', ['Mod', 'A']],
        ['微調位置（Shift 移動 10）', ['方向鍵']], ['拖曳時暫停對齊', ['Alt', '拖曳']],
        ['編輯選取的物件', ['Enter']], ['刪除選取', ['Delete']], ['取消目前操作並回到選取', ['Esc']]
    ] },
    { title: '檢視', items: [
        ['捲動畫布', ['滾輪 / 觸控板']], ['縮放', ['Mod', '滾輪 / 雙指縮放']], ['暫時平移', ['Space', '拖曳']],
        ['放大／縮小', ['Mod', '= / -']], ['縮放 100%', ['Mod', '0']],
        ['搜尋指令與內容', ['Mod', 'K']], ['顯示全部', ['Shift', '1']], ['顯示選取物件', ['Shift', '2']]
    ] },
    { title: '矩陣儲存格', items: [
        ['選取多格', ['拖曳']], ['移動選取格', ['方向鍵 / Tab']], ['擴大選取範圍', ['Shift', '方向鍵']], ['編輯儲存格', ['Enter / F2']],
        ['輸入新值（選取的格子都會改）', ['0–9']],
        ['複製／剪下／貼上格子', ['Mod', 'C / X / V']]
    ] },
    { title: '圖層', items: [
        ['選取多個圖層', ['Mod / Shift', '點選']], ['重新命名', ['F2']], ['調整順序', ['Alt', '↑ / ↓']]
    ] },
    { title: '檔案與對話框', items: [
        ['匯出 JSON', ['Mod', 'S']], ['對話框確認', ['Mod', 'Enter']], ['對話框取消', ['Esc']], ['顯示此說明', ['?']]
    ] }
];

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');

function buildShortcutsDialog() {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog shortcuts-dialog';
    const { header, close } = dialogHeader('shortcuts-dialog-title', '快捷鍵');
    dialog.setAttribute('aria-labelledby', 'shortcuts-dialog-title');
    dialog.appendChild(header);
    const hint = document.createElement('p');
    hint.className = 'shortcuts-hint';
    hint.textContent = '雙擊物件可編輯內容；右鍵拖曳空白處可暫時平移。';
    dialog.appendChild(hint);
    const columns = document.createElement('div');
    columns.className = 'shortcuts-columns';
    dialog.appendChild(columns);

    for (const group of SHORTCUT_GROUPS) {
        const section = document.createElement('section');
        section.className = 'shortcuts-group';
        const heading = document.createElement('h4');
        heading.textContent = group.title;
        const list = document.createElement('dl');
        list.className = 'shortcuts-list';
        for (const [label, keys] of group.items) {
            const dt = document.createElement('dt');
            dt.textContent = label;
            const dd = document.createElement('dd');
            keys.forEach((key, index) => {
                if (index) dd.append(' + ');
                const kbd = document.createElement('kbd');
                kbd.textContent = key.replace('Mod', isMac ? '⌘' : 'Ctrl');
                // Physical key caps ("Delete", "Esc"...) must not be run through the translator.
                if (!/\p{Script=Han}/u.test(kbd.textContent)) kbd.dataset.noI18n = '';
                dd.appendChild(kbd);
            });
            list.append(dt, dd);
        }
        section.append(heading, list);
        columns.appendChild(section);
    }

    overlay.appendChild(dialog);
    return { overlay, dialog, close };
}

let closeShortcuts = null;
/** Open (or toggle closed) the keyboard-shortcut overlay. */
export function toggleShortcutsDialog() {
    if (closeShortcuts) { closeShortcuts(); return; }
    const { overlay, dialog, close } = buildShortcutsDialog();
    document.body.appendChild(overlay);
    let release = null;
    const dismiss = () => {
        release?.();
        release = null;
        overlay.remove();
        closeShortcuts = null;
    };
    closeShortcuts = dismiss;
    close.addEventListener('click', dismiss);
    overlay.addEventListener('click', e => { if (e.target === overlay) dismiss(); });
    release = bindModal(dialog, { onCancel: dismiss, onConfirm: dismiss, initialFocus: close });
}

/** 檔案 menu: import and export. App binds the JSON / PNG items by id; the import dialog arrives later. */
function initFileMenu(app) {
    const button = document.getElementById('btn-file');
    const menu = document.getElementById('file-menu');
    if (!button || !menu) return;
    const flyout = new Flyout(button, menu);
    button.addEventListener('click', () => flyout.toggle());
    document.getElementById('btn-import')?.addEventListener('click', () => app?.importer?.openDialog());
}

/** Give icon-only controls an accessible name and hide their icons from screen readers. */
export function labelTooltipControls(root) {
    root.querySelectorAll('[data-tooltip]').forEach(control => {
        if (!control.getAttribute('aria-label')?.trim()) control.setAttribute('aria-label', control.dataset.tooltip);
        control.querySelectorAll('.material-symbols-outlined').forEach(icon =>
            icon.setAttribute('aria-hidden', 'true'));
    });
    root.querySelectorAll('button[title]').forEach(button => {
        if (!button.getAttribute('aria-label')?.trim()) button.setAttribute('aria-label', button.title);
    });
}

/** How much of the bottom of the page the on-screen keyboard covers, in CSS pixels. `viewport`: window.visualViewport. */
export function keyboardHeight(viewport, pageHeight) {
    if (Math.abs(viewport.scale - 1) > 0.01) return 0;       // zoomed into the page: that says nothing about a keyboard
    const height = Math.round(pageHeight - viewport.offsetTop - viewport.height);
    // Less than 240 px left (a phone on its side) is no room for a panel: the browser moves the page to the text instead.
    return height > 0 && viewport.height >= 240 ? height : 0;
}

/** Phones and tablets lay their keyboard over the page without a resize. Panels and dialogs use --keyboard to stay above it. */
function watchKeyboard() {
    const viewport = window.visualViewport, root = document.documentElement;
    let last = 0;
    const update = () => {
        const height = keyboardHeight(viewport, root.clientHeight);
        if (height === last) return;
        last = height;
        root.style.setProperty('--keyboard', `${height}px`);
        // The panel around the text field became shorter.
        const field = document.activeElement;
        if (height && field?.closest('.side-panel, .modal-dialog, .cloud-panel, #property-panel')) field.scrollIntoView({ block: 'nearest' });
    };
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
}

/**
 * A button pressed with the mouse or a finger does not keep the keyboard, nor get it back from an editor it opened:
 * after colouring a cell neither digits nor arrows nor Delete reached the cell, and Space pressed the button again.
 * Whoever moves with the keyboard stays on the button. A slider or a list gives it back once its value is chosen.
 */
function giveKeyboardBack(canvas) {
    let byPointer = false;
    const giveBack = ({ target }, controls) => {
        if (byPointer && target.matches?.(controls)) canvas.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', () => { byPointer = true; }, true);
    document.addEventListener('keydown', () => { byPointer = false; }, true);
    document.addEventListener('focusin', event =>
        giveBack(event, ':is(#property-panel, #toolbar, #tool-options, #zoom-bar, #top-bar, #layer-panel .layer-actions) button'));
    document.addEventListener('click', event => giveBack(event, ':is(#property-panel, #tool-options) input[type="range"]'));
    document.addEventListener('change', event => giveBack(event, '#property-panel select'));
}

/** Labels, bounded tooltips, number steppers, shortcut help and collapsible panels for the canvas UI. */
export function initInterface(app) {
    labelTooltipControls(document);
    document.querySelectorAll('kbd[data-keys]').forEach(kbd => {
        kbd.textContent = kbd.dataset.keys.replace('Mod+', isMac ? '⌘' : 'Ctrl+');
    });
    document.querySelectorAll('button .material-symbols-outlined').forEach(icon =>
        icon.setAttribute('aria-hidden', 'true'));
    const fields = { 'prop-x': 'X 位置', 'prop-y': 'Y 位置', 'prop-w': '寬度',
        'prop-h': '高度', 'prop-rot': '旋轉角度' };
    for (const [id, label] of Object.entries(fields)) {
        const input = document.getElementById(id);
        input?.setAttribute('aria-label', label);
        input?.closest('.num-field')?.querySelectorAll('.num-spinners button').forEach((button, index) => {
            button.type = 'button';
            button.setAttribute('aria-label', `${index ? '減少' : '增加'}${label}`);
        });
    }
    document.querySelectorAll('.toolbar-btn').forEach(button =>
        button.setAttribute('aria-pressed', String(button.classList.contains('active'))));

    // Number steppers: one delegated handler instead of inline onclick attributes. The synthetic
    // `change` makes PropertyPanel commit an undo entry for each click, like a typed value would.
    document.addEventListener('click', event => {
        const step = event.target.closest?.('.num-step');
        if (!step) return;
        const input = step.closest('.num-field')?.querySelector('input');
        if (!input || input.disabled || input.readOnly) return;
        if (step.dataset.step === 'down') input.stepDown(); else input.stepUp();
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    initFileMenu(app);
    watchKeyboard();
    giveKeyboardBack(app.canvas);

    // On phones the property panel is a drawer over the board, so it starts as just its header.
    const panel = document.getElementById('property-panel');
    const toggle = document.getElementById('toggle-properties');
    if (panel && toggle) {
        const setCollapsed = collapsed => {
            panel.classList.toggle('collapsed', collapsed);
            toggle.setAttribute('aria-expanded', String(!collapsed));
            toggle.setAttribute('aria-label', collapsed ? '展開屬性' : '收合屬性');
            toggle.querySelector('.material-symbols-outlined').textContent = collapsed ? 'expand_more' : 'expand_less';
        };
        panel.querySelector('.property-panel-header').addEventListener('click', () =>
            setCollapsed(!panel.classList.contains('collapsed')));
        panel.addEventListener('fold', () => setCollapsed(true));       // see PropertyPanel.place()
        setCollapsed(window.matchMedia?.('(max-width: 640px)').matches ?? false);
    }

    // Keyboard shortcut help: "?" button and the "?" key.
    document.getElementById('btn-shortcuts')?.addEventListener('click', toggleShortcutsDialog);
    document.addEventListener('keydown', event => {
        if (event.key !== '?' || event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.defaultPrevented || event.isComposing || event.target.isContentEditable ||
            event.target.closest?.('input, textarea, select, [role="dialog"], .modal-overlay, #settings-modal.open')) return;
        event.preventDefault();
        toggleShortcutsDialog();
    });

    const tooltip = document.createElement('div');
    tooltip.className = 'app-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    tooltip.hidden = true;
    document.body.appendChild(tooltip);
    let active = null;
    const hide = () => { active = null; tooltip.hidden = true; };
    const show = target => {
        const control = target.closest?.('[data-tooltip]');
        if (!control || control.disabled || control.getAttribute('aria-expanded') === 'true') return;
        active = control;
        tooltip.textContent = control.dataset.tooltip;
        tooltip.hidden = false;
        const rect = control.getBoundingClientRect();
        const box = tooltip.getBoundingClientRect();
        const toolbar = control.closest('#toolbar');
        const beside = toolbar && toolbar.offsetHeight > toolbar.offsetWidth;
        let x = beside ? rect.right + 8 : rect.x + (rect.width - box.width) / 2;
        let y = beside ? rect.y + (rect.height - box.height) / 2 : rect.bottom + 8;
        if (y + box.height > innerHeight - 8) y = rect.top - box.height - 8;
        tooltip.style.left = `${Math.max(8, Math.min(innerWidth - box.width - 8, x))}px`;
        tooltip.style.top = `${Math.max(8, Math.min(innerHeight - box.height - 8, y))}px`;
    };
    // Touch has no hover: a long-press would otherwise leave a stuck tooltip behind.
    document.addEventListener('pointerover', e => { if (e.pointerType !== 'touch') show(e.target); });
    document.addEventListener('pointerout', e => {
        if (active && !active.contains(e.relatedTarget)) hide();
    });
    // Keyboard focus only: a tap or click also moves the focus.
    document.addEventListener('focusin', e => { if (e.target.matches?.(':focus-visible')) show(e.target); });
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', hide);
    document.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
}
