import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  authorUrl,
  authorAnchor,
  scriptSourceUrl,
  groupByAuthor,
  userScriptsJsonLd,
  type GalleryScript,
} from './scriptLinks';

const gallery: GalleryScript[] = JSON.parse(
  readFileSync(fileURLToPath(new URL('../data/user-scripts.json', import.meta.url)), 'utf8')
);

describe('authorUrl', () => {
  it('links a GitHub username to its profile', () => {
    expect(authorUrl({ author: 'maxhayim' })).toBe('https://github.com/maxhayim');
    expect(authorUrl({ author: 'Codename-11' })).toBe('https://github.com/Codename-11');
  });

  it('links the MeshMonitor project to its repository', () => {
    expect(authorUrl({ author: 'MeshMonitor' })).toBe('https://github.com/yeraze/meshmonitor');
  });

  it('prefers an explicit https authorUrl', () => {
    expect(authorUrl({ author: 'Someone', authorUrl: 'https://example.org/me' })).toBe('https://example.org/me');
    expect(authorUrl({ author: 'Someone', authorUrl: 'javascript:alert(1)' })).toBe('https://github.com/Someone');
  });

  it('returns null for names that cannot be GitHub usernames', () => {
    expect(authorUrl({ author: 'Jane Doe' })).toBeNull();
    expect(authorUrl({ author: '-bad' })).toBeNull();
    expect(authorUrl({ author: 'a--b' })).toBeNull();
  });

  it('gives every author in the gallery a link', () => {
    for (const script of gallery) expect(authorUrl(script), script.author).not.toBeNull();
  });
});

describe('authorAnchor', () => {
  it('makes a stable lowercase id', () => {
    expect(authorAnchor('Codename-11')).toBe('author-codename-11');
    expect(authorAnchor('MeshMonitor')).toBe('author-meshmonitor');
  });
});

describe('scriptSourceUrl', () => {
  it('builds main-repo, external, branch and gist URLs', () => {
    expect(scriptSourceUrl({ author: 'MeshMonitor', githubPath: 'examples/auto-responder-scripts/hello.py' }))
      .toBe('https://github.com/yeraze/meshmonitor/blob/main/examples/auto-responder-scripts/hello.py');
    expect(scriptSourceUrl({ author: 'u', githubPath: 'u/repo/scripts/a.py' }))
      .toBe('https://github.com/u/repo/blob/main/scripts/a.py');
    expect(scriptSourceUrl({ author: 'u', githubPath: 'u/repo/develop/scripts/a.py' }))
      .toBe('https://github.com/u/repo/blob/develop/scripts/a.py');
    expect(scriptSourceUrl({ author: 'u', gistId: 'abc123' })).toBe('https://gist.github.com/u/abc123');
    expect(scriptSourceUrl({ author: 'u' })).toBe('#');
  });
});

describe('groupByAuthor', () => {
  it('groups every gallery script exactly once, most scripts first', () => {
    const groups = groupByAuthor(gallery);
    expect(groups.reduce((n, g) => n + g.scripts.length, 0)).toBe(gallery.length);
    expect(new Set(groups.map(g => g.author)).size).toBe(groups.length);
    for (let i = 1; i < groups.length; i++) {
      expect(groups[i - 1].scripts.length).toBeGreaterThanOrEqual(groups[i].scripts.length);
    }
  });
});

describe('userScriptsJsonLd', () => {
  it('lists every script with its author and source', () => {
    const ld = userScriptsJsonLd(gallery) as { '@graph': Array<Record<string, any>> };
    const list = ld['@graph'].find(node => node['@type'] === 'ItemList')!;
    expect(list.numberOfItems).toBe(gallery.length);
    const first = list.itemListElement[0].item;
    expect(first['@type']).toBe('SoftwareSourceCode');
    expect(first.author.name).toBeTruthy();
    expect(first.codeRepository).toMatch(/^https:\/\/(gist\.)?github\.com\//);
    expect(() => JSON.stringify(ld)).not.toThrow();
  });
});
