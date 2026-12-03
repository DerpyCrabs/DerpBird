import type { BrowserSnapshot } from './protocol';
export type AddressSuggestion = NonNullable<BrowserSnapshot['addressSuggestions']>['items'][number];

export interface InlineCompletion {
  readonly typed: string;
  readonly suffix: string;
  readonly full: string;
  readonly target: string;
  readonly source?: AddressSuggestion['source'];
}

/** Display metadata never changes the original navigation target. */
export function suggestionDetails(item: Pick<AddressSuggestion, 'text' | 'title' | 'source' | 'subtitle'>): string {
  if (item.subtitle) return item.subtitle;
  if (item.source === 'search') return 'Search the web';
  if (item.text.startsWith('about:')) return item.text;
  try {
    const url = new URL(item.text);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return `${url.host}${url.pathname === '/' ? '' : url.pathname}${url.search}${url.hash}`;
    }
  } catch { /* Search queries are not URLs. */ }
  return item.text === item.title ? 'Search the web' : item.text;
}

function completionCandidate(text: string): string {
  try {
    const url = new URL(text);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.pathname === '/' && !url.search && !url.hash) {
      return `${url.protocol}//${url.host}`;
    }
  } catch { /* Keep raw text for non-HTTP schemes like about:settings. */ }
  return text;
}

/** Computes an inline suffix for a prefix-completable top suggestion. */
export function inlineCompletionFor(
  typed: string,
  item?: { readonly text: string; readonly source?: string; readonly inlineComplete?: boolean; readonly verbatim?: boolean },
): InlineCompletion | null {
  if (!item || !typed || /\s/.test(typed) || item.verbatim || !item.inlineComplete) return null;
  if (item.source === 'search' || item.source === 'settings' || item.source === 'tab') return null;

  const candidate = completionCandidate(item.text);
  const typedLower = typed.toLocaleLowerCase();
  const candidates: string[] = [candidate];
  const withoutScheme = candidate.replace(/^https?:\/\//i, '');
  if (withoutScheme !== candidate) {
    candidates.push(withoutScheme);
    if (/^www\./i.test(withoutScheme)) candidates.push(withoutScheme.slice(4));
  }

  for (const form of candidates) {
    if (form.toLocaleLowerCase().startsWith(typedLower) && form.length > typed.length) {
      const suffix = form.slice(typed.length);
      return {
        typed,
        suffix,
        full: typed + suffix,
        target: item.text,
        source: item.source as AddressSuggestion['source'],
      };
    }
  }
  return null;
}

/** Compact destination hint when the top suggestion is auto-selected without a literal prefix completion. */
export function inlineHintFor(
  typed: string,
  item?: { readonly text: string; readonly title: string; readonly subtitle?: string; readonly source?: string; readonly autoSelect?: boolean; readonly inlineComplete?: boolean; readonly verbatim?: boolean },
): string | null {
  if (!item || !typed.trim() || item.verbatim || !item.autoSelect) return null;
  if (item.source === 'search' || item.source === 'settings' || item.source === 'tab') return null;
  if (inlineCompletionFor(typed, item)) return null;
  const detail = suggestionDetails({
    text: item.text,
    title: item.title,
    subtitle: item.subtitle,
    source: item.source as AddressSuggestion['source'],
  });
  return detail && detail.toLocaleLowerCase() !== typed.trim().toLocaleLowerCase() ? detail : null;
}
