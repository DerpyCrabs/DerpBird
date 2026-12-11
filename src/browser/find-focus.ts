/** Focus and select the find-in-page input once mounted. */
export function focusFind(document: Document) {
  const apply = () => {
    const input = document.querySelector<HTMLInputElement>('#find-in-page-input');
    if (!input) return false;
    input.focus();
    input.select();
    return true;
  };
  if (apply()) return;
  document.defaultView?.requestAnimationFrame(() => { apply(); });
}
