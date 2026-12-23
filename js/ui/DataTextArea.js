/**
 * DataTextArea — a textarea with line numbers and one marked error line, for the data editors.
 * `showBlanks` paints full-width spaces (explicit empty cells) and lets typing replace them.
 */
import { isImeKey } from '../core/InputMethod.js';

export function createDataTextArea({ value = '', label = '', placeholder = '', showBlanks = false, onInput } = {}) {
    const root = document.createElement('div');
    root.className = 'data-text';
    // The gutter and the backdrop mirror user text: never translate them.
    root.innerHTML = '<div class="data-text-marks" aria-hidden="true" data-no-i18n><div class="data-text-scroll">' +
        '<div class="data-text-error" hidden></div><div class="data-text-numbers"></div><div class="data-text-blanks"></div></div></div>';
    const [scroll, errorLine, numbers, blanks] = ['scroll', 'error', 'numbers', 'blanks']
        .map(name => root.querySelector(`.data-text-${name}`));
    const input = document.createElement('textarea');
    Object.assign(input, { value, placeholder, spellcheck: false, wrap: 'off', maxLength: 1_000_000 });
    input.setAttribute('aria-label', label);
    input.setAttribute('autocapitalize', 'off');
    root.append(input);

    let lineCount = 0;
    const refresh = () => {
        const text = input.value;
        const count = text.split('\n').length;
        if (count !== lineCount) {
            lineCount = count;
            numbers.textContent = Array.from({ length: count }, (_, index) => index + 1).join('\n');
            root.style.setProperty('--gutter', `${Math.max(2, String(count).length) + 1.5}ch`);
        }
        if (!showBlanks) return;
        blanks.replaceChildren();
        if (!text.includes('　')) return;
        text.split(/(　)/).slice(0, 20_000).forEach(part => {
            if (part !== '　') { blanks.append(part); return; }
            const mark = document.createElement('mark');
            mark.textContent = part;
            blanks.append(mark);
        });
    };
    const syncScroll = () => {
        scroll.style.transform = `translateY(${-input.scrollTop}px)`;
        blanks.style.transform = `translateX(${-input.scrollLeft}px)`;
    };
    const field = {
        root, input,
        get value() { return input.value; },
        set value(text) { input.value = text; field.setError(0); refresh(); syncScroll(); },
        /** Mark one line (from 1), or none with 0. */
        setError(line) {
            errorLine.hidden = !line;
            errorLine.style.setProperty('--line', String(Math.max(0, line - 1)));
            input.setAttribute('aria-invalid', String(Boolean(line)));
        },
        focus() {
            input.focus({ preventScroll: true });
            input.setSelectionRange(input.value.length, input.value.length);
        }
    };
    input.addEventListener('keydown', event => {
        // Typing on an empty cell fills it instead of pushing it along.
        if (!showBlanks || isImeKey(event) || event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) return;
        const at = input.selectionStart;
        if (at !== input.selectionEnd || input.value[at] !== '　') return;
        event.preventDefault();
        input.setRangeText(event.key, at, at + 1, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    input.addEventListener('input', () => { refresh(); onInput?.(); });
    input.addEventListener('scroll', syncScroll);
    refresh();
    return field;
}
