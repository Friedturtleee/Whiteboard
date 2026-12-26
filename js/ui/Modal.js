import { isImeKey } from '../core/InputMethod.js';

/** Title row of a dialog with its close button: { header, close }. */
export function dialogHeader(id, text) {
    const header = document.createElement('div');
    header.className = 'dialog-header';
    const title = document.createElement('h3');
    title.id = id;
    title.textContent = text;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'dialog-close';
    close.setAttribute('aria-label', '關閉');
    const icon = document.createElement('span');
    icon.className = 'material-symbols-outlined';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = 'close';
    close.append(icon);
    header.append(title, close);
    return { header, close };
}

export const isModalOpen = () => [...document.querySelectorAll('[aria-modal="true"]')].some(dialog => dialog.getClientRects().length);

/** Keep keyboard focus and shortcuts inside an open modal. */
export function bindModal(dialog, { onCancel, onConfirm, initialFocus } = {}) {
    const overlay = dialog.parentElement;
    const previousFocus = document.activeElement;
    const siblings = [...document.body.children]
        .filter(element => element !== overlay && element.id !== 'toast-region' && !element.contains(dialog))
        .map(element => ({ element, inert: element.inert }));
    for (const { element } of siblings) element.inert = true;
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.tabIndex = -1;
    const controls = () => [...dialog.querySelectorAll(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, a[href], [tabindex="0"]'
    )].filter(element => !element.hidden && element.getClientRects().length);
    const focusFirst = () => (initialFocus?.isConnected ? initialFocus : controls()[0] || dialog)
        .focus({ preventScroll: true });
    const onKey = event => {
        // The control that had the focus may be gone since the dialog was drawn again. No key reaches the page behind it.
        if (event.target === document.body) {
            event.stopPropagation();
            dialog.focus({ preventScroll: true });
        }
        if (isImeKey(event)) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onCancel?.();
        } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && onConfirm) {
            event.preventDefault();
            event.stopPropagation();
            onConfirm();
        } else if (event.key === 'Tab') {
            if (!event.shiftKey && event.target.matches('textarea[data-tab-indent]')) return;
            const items = controls();
            const first = items[0] || dialog;
            const last = items.at(-1) || dialog;
            if ((event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) ||
                (!event.shiftKey && document.activeElement === last) || !dialog.contains(document.activeElement)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            }
        }
    };
    const onFocus = event => { if (!dialog.contains(event.target)) focusFirst(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus, true);
    focusFirst();
    return () => {
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('focusin', onFocus, true);
        for (const { element, inert } of siblings) element.inert = inert;
        if (previousFocus?.isConnected && !previousFocus.closest('[inert]')) {
            previousFocus.focus({ preventScroll: true });
        }
    };
}
