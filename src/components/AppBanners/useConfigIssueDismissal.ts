import { useCallback, useState } from 'react';
import type { ConfigIssue } from '../../hooks/useSecurityCheck';

/**
 * localStorage key prefix for a dismissed config-issue banner (#6642). The
 * value is the message that was dismissed, so a changed message shows again.
 * Classic's AppBanners and the Workspace's ConfigBanner share it, so hiding a
 * warning in one layout hides it in the other.
 */
export const DISMISSED_CONFIG_ISSUE_KEY_PREFIX = 'meshmonitor_dismissed_config_issue:';

function readDismissedIssue(type: string): string | null {
  try {
    return localStorage.getItem(DISMISSED_CONFIG_ISSUE_KEY_PREFIX + type);
  } catch {
    return null;
  }
}

/** The config issues the user has not hidden, and a way to hide one (per message). */
export function useConfigIssueDismissal(issues: ConfigIssue[]): { visible: ConfigIssue[]; dismiss: (issue: ConfigIssue) => void } {
  // Dismissals made this session, by issue type; storage covers earlier ones.
  const [dismissed, setDismissed] = useState<Record<string, string>>({});
  const visible = issues.filter((issue) => (dismissed[issue.type] ?? readDismissedIssue(issue.type)) !== issue.message);
  const dismiss = useCallback((issue: ConfigIssue) => {
    try {
      localStorage.setItem(DISMISSED_CONFIG_ISSUE_KEY_PREFIX + issue.type, issue.message);
    } catch {
      // Storage unavailable: hidden for this session only.
    }
    setDismissed((prev) => ({ ...prev, [issue.type]: issue.message }));
  }, []);
  return { visible, dismiss };
}
