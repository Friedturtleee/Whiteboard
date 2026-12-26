/** Small pieces shared by the views inside the cloud dialog. */

export function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

export function button(className, label, onClick) {
    const element = make('button', className, label);
    element.type = 'button';
    element.addEventListener('click', onClick);
    return element;
}

/** Resolves to false when the browser refuses; the text is then selected in `field` to be copied by hand. */
export async function copyText(text, field) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        field.focus();
        field.select();
        return false;
    }
}
