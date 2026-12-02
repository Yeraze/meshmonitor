/**
 * Danger-command pattern for the Meshtastic remote-admin CLI console (#6154).
 *
 * Shared between the server route (src/server/services/meshtasticCli.ts) and the
 * client console (src/components/admin-commands/MeshtasticRemoteCliConsole.tsx,
 * passed to the shared CliConsoleBody as its `dangerPattern`) so the typed-name
 * confirmation modal and the server's `confirm:true` enforcement always agree on
 * what is destructive.
 *
 * The leading MeshCore verbs (reboot / erase / clkreboot / factory / poweroff /
 * shutdown) are kept for parity with the shared console; the trailing group adds
 * the Meshtastic-specific destructive flags that have no bare-verb equivalent:
 *   --reset-nodedb   wipes the node database
 *   --remove-node    removes a node from the NodeDB
 *   --enter-dfu      drops the device into DFU (unreachable until reflashed)
 *   --factory-reset / --factory-reset-device  (matched by `factory`)
 *
 * Abbreviated flags (`--reset-noded`, `--ent`) are matched too; see
 * MESHTASTIC_DANGER_LONG_FLAGS.
 *
 * The trailing `(?!\.)` keeps a danger word used as a dotted-key prefix
 * (e.g. `get reboot.interval`) from matching.
 *
 * IMPORTANT: the server tests this against the QUOTE-AWARE PARSED argv, not the
 * raw input, so evasive quoting such as `--rebo"o"t` (which parses to
 * `--reboot`) cannot slip past the guard.
 */

/**
 * Destructive `meshtastic` long flags. Python argparse accepts any unique
 * prefix of a long flag (`allow_abbrev`), so `--reset-noded`, `--ent` and
 * `--shut` run `--reset-nodedb`, `--enter-dfu` and `--shutdown`. The pattern
 * below matches every prefix of these names, not just the full spelling. No
 * non-destructive meshtastic flag is a prefix of one of these names, so this
 * adds no false prompts for full flag names.
 */
export const MESHTASTIC_DANGER_LONG_FLAGS = [
  'reboot',
  'reboot-ota',
  'shutdown',
  'factory-reset',
  'factory-reset-config',
  'factory-reset-device',
  'reset-nodedb',
  'remove-node',
  'enter-dfu',
] as const;

/**
 * Regex source matching any non-empty prefix of `name` (`a(?:b(?:c)?)?`).
 * Names hold only `[a-z-]`, so no character needs escaping.
 */
function prefixSource(name: string): string {
  const chars = name.split('');
  return chars.reduceRight((tail, ch, i) => (i === chars.length - 1 ? ch : `${ch}(?:${tail})?`), '');
}

/** A `--flag` / `--flag=value` token that abbreviates a destructive long flag. */
const DANGER_FLAG_PREFIX_SOURCE =
  `(?:^|\\s)--(?:${MESHTASTIC_DANGER_LONG_FLAGS.map(prefixSource).join('|')})(?=$|[\\s=])`;

export const MESHTASTIC_DANGER_COMMAND_PATTERN = new RegExp(
  `\\b(reboot|erase|clkreboot|factory|poweroff|shutdown|reset-nodedb|remove-node|enter-dfu)\\b(?!\\.)|${DANGER_FLAG_PREFIX_SOURCE}`,
  'i',
);

/** True when the (already-parsed-and-joined) argument text names a destructive command. */
export function isMeshtasticDangerCommand(args: string): boolean {
  return MESHTASTIC_DANGER_COMMAND_PATTERN.test(args);
}
