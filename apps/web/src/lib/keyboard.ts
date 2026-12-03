/** Some input methods report 229 for the candidate commit just after compositionend. */
export function isImeKey(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229
}
