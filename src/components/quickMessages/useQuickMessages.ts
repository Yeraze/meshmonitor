import { useState } from 'react';
import { useUserPreferences } from '../../workspace/prefs/useUserPreferences';
import {
  QUICK_MESSAGES_BY_CHANNEL_KEY,
  QUICK_MESSAGES_KEY,
  QUICK_MESSAGE_SORT_KEY,
  QUICK_MESSAGE_USAGE_KEY,
  countQuickMessagePick,
  parseChannelQuickMessages,
  parseQuickMessageUsage,
  parseQuickMessages,
  quickMessageChannelKey,
  sortByUsage,
  type QuickMessage,
} from '../../utils/quickMessages';

/**
 * The quick messages of one conversation (#6930, #6955): the channel's own
 * list when it has one, else the shared list. `channel` is the channel's
 * display name; undefined means a direct message or room.
 */
export function useQuickMessages(channel: string | undefined) {
  const { prefs, isSuccess, isError, setPref } = useUserPreferences();
  const scope = quickMessageChannelKey(channel);
  const own = parseChannelQuickMessages(prefs[QUICK_MESSAGES_BY_CHANNEL_KEY], scope);
  const saved = own ?? parseQuickMessages(prefs[QUICK_MESSAGES_KEY]);
  const byUsage = prefs[QUICK_MESSAGE_SORT_KEY] === 'usage';
  const usage = parseQuickMessageUsage(prefs[QUICK_MESSAGE_USAGE_KEY]);

  // Sort by the counts as they stood when the conversation opened, so a pick
  // never moves a button under the user's finger.
  // Set during render on purpose: an effect would paint the old order first.
  const opened = `${isSuccess}:${scope}`;
  const [frozen, setFrozen] = useState({ opened, usage });
  if (frozen.opened !== opened) setFrozen({ opened, usage });

  return {
    isSuccess,
    isError,
    /** The list in the user's own order, for editing. */
    saved,
    /** The list in the order to show it. */
    shown: byUsage ? sortByUsage(saved, frozen.usage, scope) : saved,
    /** This channel has a list of its own. */
    hasOwn: own !== null,
    /** False in a direct message or room, which always use the shared list. */
    canHaveOwn: scope !== '',
    byUsage,
    setByUsage: (on: boolean) => setPref(QUICK_MESSAGE_SORT_KEY, on ? 'usage' : 'manual'),
    save: (list: QuickMessage[], toOwn: boolean) =>
      toOwn
        ? setPref(QUICK_MESSAGES_BY_CHANNEL_KEY, { ...(prefs[QUICK_MESSAGES_BY_CHANNEL_KEY] as object | undefined), [scope]: list })
        : setPref(QUICK_MESSAGES_KEY, list),
    dropOwn: () => {
      const { [scope]: _dropped, ...rest } = (prefs[QUICK_MESSAGES_BY_CHANNEL_KEY] ?? {}) as Record<string, unknown>;
      return setPref(QUICK_MESSAGES_BY_CHANNEL_KEY, rest);
    },
    /** Count a pick. A lost count only affects sorting, so a failure is ignored. */
    countPick: (text: string) => {
      setPref(QUICK_MESSAGE_USAGE_KEY, countQuickMessagePick(usage, scope, text, saved)).catch(() => {});
    },
  };
}
