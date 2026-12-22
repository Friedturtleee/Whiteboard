/**
 * Flyout — a small menu attached to one button (tool groups, 檔案). The menu element lives in index.html
 * with role="menu" and `hidden`; its items are the buttons inside. Only one flyout is open at a time.
 * Keys: arrows, Home, End, Esc. It closes on an outside press, on Tab and after an item is used.
 */
let current = null;

export class Flyout {
    /** side() returns 'right' | 'below' | 'above': where the menu opens relative to the button. */
    constructor(anchor, menu, { side = () => 'below' } = {}) {
        this.anchor = anchor;
        this.menu = menu;
        this.side = side;
        menu.addEventListener('keydown', event => this._onKey(event));
        menu.addEventListener('click', event => {
            if (event.target.closest('button:not(:disabled):not([aria-disabled="true"])')) this.close();
        });
        this._outside = event => {
            if (!menu.contains(event.target) && !anchor.contains(event.target)) this.close({ restoreFocus: false });
        };
        this._resize = () => this.close({ restoreFocus: false });
    }

    get isOpen() { return current === this; }

    open() {
        if (this.isOpen) return;
        current?.close({ restoreFocus: false });
        current = this;
        this.menu.hidden = false;
        this.anchor.setAttribute('aria-expanded', 'true');
        this._position();
        document.addEventListener('pointerdown', this._outside, true);
        window.addEventListener('resize', this._resize);
        (this.menu.querySelector('[aria-checked="true"]') || this._items()[0])?.focus({ preventScroll: true });
    }

    close({ restoreFocus = true } = {}) {
        if (!this.isOpen) return;
        current = null;
        const hadFocus = this.menu.contains(document.activeElement);
        this.menu.hidden = true;
        this.anchor.setAttribute('aria-expanded', 'false');
        document.removeEventListener('pointerdown', this._outside, true);
        window.removeEventListener('resize', this._resize);
        if (restoreFocus && hadFocus) this.anchor.focus({ preventScroll: true });
    }

    toggle() { if (this.isOpen) this.close(); else this.open(); }

    _items() { return [...this.menu.querySelectorAll('button:not(:disabled)')]; }

    _position() {
        const rect = this.anchor.getBoundingClientRect(), box = this.menu.getBoundingClientRect();
        const side = this.side();
        const gap = 10;
        let x = rect.left, y = rect.bottom + gap;
        if (side === 'right') { x = rect.right + 15; y = rect.top - 6; }    // clears the toolbar's padding
        else if (side === 'above') { x = rect.left + (rect.width - box.width) / 2; y = rect.top - box.height - gap; }
        this.menu.style.left = `${Math.max(8, Math.min(innerWidth - box.width - 8, x))}px`;
        this.menu.style.top = `${Math.max(8, Math.min(innerHeight - box.height - 8, y))}px`;
    }

    _onKey(event) {
        const items = this._items();
        const index = items.indexOf(document.activeElement);
        const next = {
            ArrowDown: items[(index + 1) % items.length], ArrowUp: items[(index - 1 + items.length) % items.length],
            Home: items[0], End: items.at(-1)
        }[event.key];
        if (next) next.focus();
        else if (event.key === 'Escape' || (event.key === 'ArrowLeft' && this.side() === 'right')) this.close();
        else if (event.key === 'Tab') { this.close(); return; }
        else return;
        event.preventDefault();
        event.stopPropagation();
    }
}
