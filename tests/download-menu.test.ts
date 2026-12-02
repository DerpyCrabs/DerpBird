import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { createDownloadMenu, downloadDirectory, formatDownloadDirectory, groupDownloads, type DownloadEntry } from '../src/ui/collections/download-menu';

const makeEntry = (id: string, path: string, status: DownloadEntry['status'] = 'Finished', size = '1 KB'): DownloadEntry => ({
  id,
  name: path.split('/').pop()!,
  path,
  status,
  resumable: false,
  size,
});

test('downloadDirectory and formatDownloadDirectory extract and shorten directories', () => {
  expect(downloadDirectory('/home/crab/Downloads/file.jpg')).toBe('/home/crab/Downloads');
  expect(downloadDirectory('/tmp/a.txt')).toBe('/tmp');
  expect(downloadDirectory('/root-file')).toBe('/');
  expect(formatDownloadDirectory('/home/crab/Downloads')).toBe('~/Downloads');
  expect(formatDownloadDirectory('/home/crab/Pictures/Art')).toBe('~/Pictures/Art');
  expect(formatDownloadDirectory('/tmp/out')).toBe('/tmp/out');
});

test('groupDownloads reverses order and groups by directory with newest directory first', () => {
  const entries = [
    makeEntry('1', '/home/crab/Downloads/oldest.zip'),
    makeEntry('2', '/home/crab/Pictures/Art/first.jpg'),
    makeEntry('3', '/home/crab/Downloads/newer.zip'),
    makeEntry('4', '/home/crab/Pictures/Art/newest.jpg'),
  ];
  const groups = groupDownloads(entries);
  expect(groups.map(g => g.label)).toEqual(['~/Pictures/Art', '~/Downloads']);
  expect(groups[0]!.files.map(f => f.id)).toEqual(['4', '2']);
  expect(groups[1]!.files.map(f => f.id)).toEqual(['3', '1']);
});

test('download menu renders directory groups in reverse order and updates rows by id', async () => {
  const window = new Window();
  const document = window.document;
  document.body.innerHTML = '<header class="navigation"><button class="proxy-switcher-button"></button></header>';
  const globals: Record<string, unknown> = { document, window, innerWidth: 1280, innerHeight: 800, HTMLImageElement: window.HTMLImageElement };
  const previous = new Map(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });

  try {
    const menu = createDownloadMenu([], () => {});
    const initial = [
      makeEntry('1', '/home/crab/Downloads/a.txt', 'Finished', '10 KB'),
      makeEntry('2', '/home/crab/Pictures/Art/b.jpg', 'Downloading', '5 KB'),
      makeEntry('3', '/home/crab/Downloads/c.txt', 'Finished', '20 KB'),
    ];
    menu.update(initial);
    const groups = [...document.querySelectorAll('.download-group')];
    expect(groups.map(g => g.querySelector('.download-group-header span')?.textContent)).toEqual(['~/Downloads', '~/Pictures/Art']);
    expect([...groups[0]!.querySelectorAll('.transfer-row')].map(r => (r as HTMLElement).dataset.id)).toEqual(['3', '1']);
    expect([...groups[1]!.querySelectorAll('.transfer-row')].map(r => (r as HTMLElement).dataset.id)).toEqual(['2']);

    // Progress update should update row id=2 in place even though its DOM position differs from input index.
    menu.update([
      initial[0]!,
      { ...initial[1]!, size: '12 KB' },
      initial[2]!,
    ]);
    const row2 = document.querySelector('.transfer-row[data-id="2"]')!;
    expect(row2.querySelector('small')?.textContent).toContain('12 KB');
    menu.dispose();
  } finally {
    for (const [k, v] of previous) {
      if (v) Object.defineProperty(globalThis, k, v);
      else Reflect.deleteProperty(globalThis, k);
    }
    await window.happyDOM.close();
  }
});
