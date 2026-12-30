/**
 * SidePanel — the one shell for every data editor (graph/tree, matrix, stack, queue, Markdown).
 *
 * It is docked on the right, over the property panel, and is NOT modal: the canvas stays visible and can
 * be panned and zoomed, so an edit is seen on the board while it is typed. Only one panel is open at a time.
 *
 *   const panel = openSidePanel({ title, icon, width, onConfirm, onCancel });
 *   panel.body.append(…);            // content
 *   panel.setStatus('5 個節點', 'ok'); // 'ok' | 'warning' | 'error' | '' — announced to screen readers
 *   panel.close();                   // closes without calling onConfirm / onCancel
 *
 * `onClose` runs after every way of closing.
 *
 * Keys inside the panel: Esc = cancel, Ctrl/Cmd+Enter = confirm. `onConfirm` may return false to stay open.
 * While a panel is open, `body` has the class `side-panel-open` and `--side-panel-width` is set, and
 * `getOpenSidePanel()` returns it.
 */
import { isImeKey } from '../core/InputMethod.js';

let current = null;
const MIN_WIDTH = 300;

export function getOpenSidePanel() {
    return current;
}

function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

export function openSidePanel({
    title, icon = '', width = 380, className = '', confirmLabel = '完成', cancelLabel = '取消',
    onConfirm, onCancel, onClose, storageKey = ''
} = {}) {
    current?.cancel();
    const previousFocus = document.activeElement;
    const root = make('section', `side-panel ${className}`.trim());
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'false');

    const header = make('header', 'side-panel-header');
    const heading = make('h2');
    heading.id = 'side-panel-title';
    if (icon) {
        const symbol = make('span', 'material-symbols-outlined', icon);
        symbol.setAttribute('aria-hidden', 'true');
        heading.append(symbol);
    }
    heading.append(make('span', '', title));
    root.setAttribute('aria-labelledby', heading.id);
    const closeButton = make('button', 'side-panel-close', '×');
    closeButton.type = 'button';
    closeButton.setAttribute('aria-label', '取消並關閉');
    header.append(heading, closeButton);

    const body = make('div', 'side-panel-body');
    const status = make('p', 'side-panel-status');
    status.setAttribute('role', 'status');
    const footer = make('footer', 'side-panel-footer');
    const cancelButton = make('button', 'side-panel-button', cancelLabel);
    cancelButton.type = 'button';
    const confirmButton = make('button', 'side-panel-button side-panel-primary', confirmLabel);
    confirmButton.type = 'button';
    confirmButton.title = 'Ctrl/⌘+Enter';
    footer.append(cancelButton, confirmButton);

    // Drag the left edge to resize.
    const grip = make('div', 'side-panel-grip');
    grip.setAttribute('aria-hidden', 'true');
    root.append(grip, header, body, status, footer);

    const setWidth = value => {
        const limit = Math.max(MIN_WIDTH, window.innerWidth - 120);
        const next = Math.round(Math.min(limit, Math.max(MIN_WIDTH, value)));
        document.documentElement.style.setProperty('--side-panel-width', `${next}px`);
        return next;
    };
    let savedWidth = 0;
    try { savedWidth = Number(storageKey && localStorage.getItem(storageKey)) || 0; } catch { /* private mode */ }
    setWidth(savedWidth || width);
    grip.addEventListener('pointerdown', event => {
        event.preventDefault();
        grip.setPointerCapture(event.pointerId);
        const move = moveEvent => {
            const next = setWidth(window.innerWidth - moveEvent.clientX - 12);
            try { if (storageKey) localStorage.setItem(storageKey, String(next)); } catch { /* private mode */ }
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('lostpointercapture', () => grip.removeEventListener('pointermove', move), { once: true });
    });

    const panel = {
        root, body, footer, confirmButton,
        get isOpen() { return current === panel; },
        setStatus(message = '', kind = '') {
            if (status.textContent !== message) status.textContent = message;
            status.dataset.kind = kind;
        },
        close() {
            if (current !== panel) return;
            current = null;
            root.remove();
            document.body.classList.remove('side-panel-open');
            if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
            onClose?.();
        },
        cancel() {
            if (current !== panel) return;
            onCancel?.();
            panel.close();
        },
        /** Returns true when the panel closed. */
        confirm() {
            if (current !== panel) return true;
            if (onConfirm?.() === false) return false;
            panel.close();
            return true;
        }
    };
    closeButton.addEventListener('click', () => panel.cancel());
    cancelButton.addEventListener('click', () => panel.cancel());
    confirmButton.addEventListener('click', () => panel.confirm());
    root.addEventListener('keydown', event => {
        if (isImeKey(event)) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            panel.cancel();
        } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            panel.confirm();
        }
    });
    panel.openedAt = Date.now();
    current = panel;
    document.body.append(root);
    document.body.classList.add('side-panel-open');
    return panel;
}
