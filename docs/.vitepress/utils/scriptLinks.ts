/**
 * Links and grouping for the User Scripts gallery (docs/user-scripts.md).
 *
 * Shared by the interactive gallery, the static "Scripts by author" list and
 * the page's JSON-LD, so every place builds the same author and source URLs.
 */

export interface GalleryScript {
  name: string;
  filename: string;
  description: string;
  language: string;
  author: string;
  /** Optional override for the author link; defaults to the author's GitHub profile. */
  authorUrl?: string;
  tags?: string[];
  icon?: string;
  githubPath?: string;
  gistId?: string;
  exampleTrigger?: string;
}

export interface AuthorGroup {
  author: string;
  url: string | null;
  scripts: GalleryScript[];
}

export const SITE_URL = 'https://meshmonitor.org';
export const PAGE_URL = `${SITE_URL}/user-scripts.html`;
const MAIN_REPO_URL = 'https://github.com/yeraze/meshmonitor';

// GitHub usernames: 1-39 letters, digits or single hyphens, not starting or ending with one.
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** Link for a script's author: an explicit authorUrl, the project repo, or the GitHub profile. */
export function authorUrl(script: Pick<GalleryScript, 'author' | 'authorUrl'>): string | null {
  if (script.authorUrl && /^https:\/\//.test(script.authorUrl)) return script.authorUrl;
  if (script.author === 'MeshMonitor') return MAIN_REPO_URL;
  if (GITHUB_LOGIN.test(script.author)) return `https://github.com/${script.author}`;
  return null;
}

/** Anchor id for an author's section in the static list, e.g. "author-maxhayim". */
export function authorAnchor(author: string): string {
  return `author-${author.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
}

/**
 * GitHub URL for viewing a script.
 *
 * - Gist: gist.github.com/<author>/<gistId>
 * - Main repo: "examples/auto-responder-scripts/script.py"
 * - External repo: "USERNAME/repo/branch/path" (branch main, master, develop or dev)
 *   or "USERNAME/repo/path" (main branch)
 */
export function scriptSourceUrl(script: Pick<GalleryScript, 'author' | 'githubPath' | 'gistId'>): string {
  if (script.gistId) return `https://gist.github.com/${script.author}/${script.gistId}`;
  if (!script.githubPath) return '#';
  if (script.githubPath.startsWith('examples/')) {
    return `${MAIN_REPO_URL}/blob/main/${script.githubPath}`;
  }
  const parts = script.githubPath.split('/');
  if (parts.length >= 3) {
    const [username, repo, possibleBranch] = parts;
    const commonBranches = ['main', 'master', 'develop', 'dev'];
    if (commonBranches.includes(possibleBranch.toLowerCase()) && parts.length >= 4) {
      return `https://github.com/${username}/${repo}/blob/${possibleBranch}/${parts.slice(3).join('/')}`;
    }
    return `https://github.com/${username}/${repo}/blob/main/${parts.slice(2).join('/')}`;
  }
  return `${MAIN_REPO_URL}/blob/main/${script.githubPath}`;
}

/** Scripts grouped by author: most scripts first, then by name; scripts sorted by name. */
export function groupByAuthor(scripts: GalleryScript[]): AuthorGroup[] {
  const groups = new Map<string, GalleryScript[]>();
  for (const script of scripts) {
    const list = groups.get(script.author) ?? [];
    list.push(script);
    groups.set(script.author, list);
  }
  return Array.from(groups, ([author, list]) => ({
    author,
    url: authorUrl(list[0]),
    scripts: [...list].sort((a, b) => a.name.localeCompare(b.name)),
  })).sort((a, b) => b.scripts.length - a.scripts.length || a.author.localeCompare(b.author));
}

/** schema.org JSON-LD for the gallery page: a CollectionPage listing every script with its author. */
export function userScriptsJsonLd(scripts: GalleryScript[]): Record<string, unknown> {
  const items = [...scripts]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((script, index) => {
      const url = authorUrl(script);
      const author: Record<string, unknown> =
        script.author === 'MeshMonitor'
          ? { '@type': 'Organization', name: 'MeshMonitor', url: MAIN_REPO_URL }
          : { '@type': 'Person', name: script.author, ...(url ? { url, sameAs: url } : {}) };
      return {
        '@type': 'ListItem',
        position: index + 1,
        item: {
          '@type': 'SoftwareSourceCode',
          name: script.name,
          description: script.description,
          programmingLanguage: script.language,
          codeRepository: scriptSourceUrl(script),
          url: `${PAGE_URL}#${authorAnchor(script.author)}`,
          author,
          keywords: ['MeshMonitor', 'Auto Responder', 'Meshtastic', ...(script.tags ?? [])].join(', '),
          isPartOf: { '@id': `${PAGE_URL}#gallery` },
        },
      };
    });

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': PAGE_URL,
        url: PAGE_URL,
        name: 'MeshMonitor User Scripts Gallery',
        description:
          'Community Auto Responder scripts for MeshMonitor, the self-hosted Meshtastic and MeshCore dashboard: weather and earthquake alerts, satellite passes, AI chat bridges, BBS, Home Assistant and Discord, in Python, JavaScript and shell, listed by author.',
        isPartOf: { '@type': 'WebSite', name: 'MeshMonitor', url: SITE_URL },
        about: { '@type': 'SoftwareApplication', name: 'MeshMonitor', applicationCategory: 'NetworkingApplication', url: SITE_URL },
        mainEntity: { '@id': `${PAGE_URL}#gallery` },
      },
      {
        '@type': 'ItemList',
        '@id': `${PAGE_URL}#gallery`,
        name: 'MeshMonitor Auto Responder scripts',
        numberOfItems: items.length,
        itemListElement: items,
      },
    ],
  };
}
