/**
 * Marks <html> with data-layout="workspace" while the Workspace is mounted, so
 * a Workspace-wide rule that cannot be a CSS module class (a browser
 * pseudo-element on every search field, sheets portalled to <body> included,
 * styles/search.css) applies to the Workspace and never to Classic.
 */
import { useEffect } from 'react';

export function useLayoutMarker(): void {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.layout = 'workspace';
    return () => {
      delete root.dataset.layout;
    };
  }, []);
}
