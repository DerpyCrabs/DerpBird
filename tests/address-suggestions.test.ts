import { expect, test } from 'bun:test';
import { inlineCompletionFor, inlineHintFor, suggestionDetails } from '../src/browser/address-suggestions';

test('suggestion labels do not duplicate search queries or alter navigation targets', () => {
  expect(suggestionDetails({ source: 'search', title: 'Zen browser', text: 'Zen browser' })).toBe('Search the web');
  const item = { source: 'history' as const, title: 'Docs', text: 'https://example.com/docs?q=one#part' };
  expect(suggestionDetails(item)).toBe('example.com/docs?q=one#part');
  expect(item.text).toBe('https://example.com/docs?q=one#part');
  expect(suggestionDetails({ source: 'settings', title: 'Choose an engine', text: 'about:settings', subtitle: 'to search for “hello”' })).toBe('to search for “hello”');
});

test('inline completion strips scheme/www and origin trailing slash while preserving typed case', () => {
  const origin = { source: 'history' as const, title: 'GitHub', text: 'https://www.github.com/', inlineComplete: true, autoSelect: true };
  expect(inlineCompletionFor('Gi', origin)).toEqual({
    typed: 'Gi',
    suffix: 'thub.com',
    full: 'Github.com',
    target: 'https://www.github.com/',
    source: 'history',
  });
  expect(inlineCompletionFor('www.git', origin)?.suffix).toBe('hub.com');
  expect(inlineCompletionFor('https://www.git', origin)?.suffix).toBe('hub.com');
  expect(inlineCompletionFor('github.com', origin)).toBeNull();
  expect(inlineCompletionFor('gi', { ...origin, verbatim: true })).toBeNull();
  expect(inlineCompletionFor('gi', { ...origin, inlineComplete: false })).toBeNull();
  expect(inlineCompletionFor('gi', { source: 'search', text: 'git', inlineComplete: true })).toBeNull();
});

test('inline hint shows compact destination for non-prefix auto-selected adaptive matches', () => {
  const adaptive = { source: 'history' as const, title: 'Manual', text: 'https://example.com/manual/', autoSelect: true, inlineComplete: false };
  expect(inlineHintFor('docs', adaptive)).toBe('example.com/manual/');
  expect(inlineHintFor('ex', { ...adaptive, inlineComplete: true })).toBeNull();
  expect(inlineHintFor('docs', { ...adaptive, verbatim: true })).toBeNull();
});
