import type { ShellModel } from './controller';
import { suggestionDetails } from './address-suggestions';
export function paletteItems(model: ShellModel) {
  const input = model.paletteFilter ?? model.addressInput ?? '';
  const remote = model.addressSuggestionsOpen ? model.browser.addressSuggestions?.items ?? [] : [];
  return remote.map(item => ({
    ...item,
    id: item.text,
    key: item.source === 'search' && item.text.trim() === input.trim()
      ? 'current-query'
      : `suggestion:${item.source}:${item.text}`,
    detail: suggestionDetails(item),
  }));
}

export function paletteFavicon(item: ReturnType<typeof paletteItems>[number], isPrivate: boolean) {
  if (item.favicon) return item.favicon;
  if (isPrivate || item.source === 'search' || !/^https?:\/\//i.test(item.text)) return;
  try {
    return new URL('/favicon.ico', item.text).href;
  } catch { return; }
}
