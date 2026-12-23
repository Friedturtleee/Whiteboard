/**
 * Whether a key press belongs to an input method (Chinese, Japanese…) and must not act on the text field.
 * Safari ends the composition before it reports the Enter or Esc that ended it: only the key code tells.
 */
export const isImeKey = event => event.isComposing || event.keyCode === 229;
