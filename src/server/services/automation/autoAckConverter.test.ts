/**
 * `buildAutoAckAutomations()` unit tests (#4340 Phase 4, WP2, spec §7 (a)-(o)).
 *
 * Pure, literals only — no DB. Each `it` in this file corresponds to the
 * lettered case in docs/internal/dev-notes/AUTOACK_CONVERTER_PHASE4_SPEC.md §7.
 */
import { describe, it, expect } from 'vitest';
import { buildAutoAckAutomations, type AutoAckConverterInput, type ResolvedAutoAck } from './autoAckConverter.js';
import { messageMatchesFilter } from './triggerContext.js';
import { compileUserRegex } from '../../../utils/safeRegex.js';
import {
  AUTOACK_CELLS,
  DEFAULT_AUTOACK_MATRIX,
  matrixToSettings,
  type AutoAckMatrix,
  type AutoAckCellId,
  type AutoAckCellConfig,
} from '../../../utils/autoAckMatrix.js';
import { resolveAutoAckReplyRouting } from '../../utils/autoAckDecision.js';
import { computeMatrixValues } from '../../migrations/093_autoack_matrix.js';

// ─── Fixture helpers ────────────────────────────────────────────────────────

function allOffMatrixRaw(): Record<string, string | undefined> {
  return matrixToSettings(DEFAULT_AUTOACK_MATRIX);
}

/** A matrix with exactly one cell overridden from all-off, serialised as raw settings. */
function matrixWith(cell: AutoAckCellId, cfg: Partial<AutoAckCellConfig>): Record<string, string | undefined> {
  const m = Object.fromEntries(
    AUTOACK_CELLS.map((c) => [c.id, { ...DEFAULT_AUTOACK_MATRIX[c.id] }]),
  ) as AutoAckMatrix;
  m[cell] = { ...m[cell], ...cfg };
  return matrixToSettings(m);
}

function baseSettings(overrides: Partial<ResolvedAutoAck> = {}): ResolvedAutoAck {
  return {
    enabled: true,
    regex: undefined,
    message: undefined,
    messageDirect: undefined,
    channelsRaw: undefined,
    skipIncompleteNodes: false,
    ignoredNodesRaw: undefined,
    cooldownSecondsRaw: undefined,
    preSendDelaySecondsRaw: undefined,
    maxAttemptsRaw: undefined,
    rawMatrixAndLegacy: allOffMatrixRaw(),
    ...overrides,
  };
}

function baseInput(overrides: Partial<AutoAckConverterInput> = {}): AutoAckConverterInput {
  return {
    sourceId: 'src1',
    sourceName: 'Home Base',
    settings: baseSettings(),
    channels: [],
    now: new Date('2026-07-28T00:00:00Z'),
    ...overrides,
  };
}

/**
 * A valid, resolvable channel allowlist (index 0 → "gauntlet"). Tests that enable a
 * Channel-type cell but aren't specifically exercising channel-allowlist resolution
 * (§4.2) need this — since the CORRECTION to §4.2, an EMPTY `autoAckChannels` means
 * "no channel automation at all" (AutoAck never acked on an empty allowlist), not
 * "no restriction". Most non-channel-specific tests below use a Direct cell instead,
 * which has no allowlist dependency at all; this fixture is for the few that
 * specifically need a live Channel automation.
 */
const VALID_CHANNEL_ALLOWLIST = { channelsRaw: '0' };
const VALID_CHANNEL_ROWS = [{ index: 0, name: 'gauntlet', role: 1 }];

// ─── (a) ─────────────────────────────────────────────────────────────────────

describe('buildAutoAckAutomations', () => {
  it('(a) an all-off matrix produces no automations and blocks with NO_CELLS_ENABLED', () => {
    const result = buildAutoAckAutomations(baseInput());
    expect(result.automations).toEqual([]);
    expect(result.blocking).toBe('NO_CELLS_ENABLED');
  });

  // ─── (b) ───────────────────────────────────────────────────────────────────
  // `zeroHop` / `viaIp` undefined = that condition must NOT be emitted (#5796):
  // ZeroHop rows need no viaIp test (zeroHop is already 0 for IP), and the Ip
  // row tests viaIp alone (IP wins whatever the hop count).
  it.each([
    { cell: 'channelZeroHop' as const, isDM: '0', zeroHop: '1', viaIp: undefined },
    { cell: 'channelMultiHop' as const, isDM: '0', zeroHop: '0', viaIp: '0' },
    { cell: 'channelIp' as const, isDM: '0', zeroHop: undefined, viaIp: '1' },
    { cell: 'directZeroHop' as const, isDM: '1', zeroHop: '1', viaIp: undefined },
    { cell: 'directMultiHop' as const, isDM: '1', zeroHop: '0', viaIp: '0' },
    { cell: 'directIp' as const, isDM: '1', zeroHop: undefined, viaIp: '1' },
  ])('(b) cell $cell alone produces one automation, one rule, correct isDM/zeroHop/viaIp, correct actions', ({ cell, isDM, zeroHop, viaIp }) => {
    const isChannelCell = cell.startsWith('channel');
    const input = baseInput({
      settings: baseSettings({
        ...(isChannelCell ? VALID_CHANNEL_ALLOWLIST : {}),
        rawMatrixAndLegacy: matrixWith(cell, { reply: true }),
      }),
      channels: isChannelCell ? VALID_CHANNEL_ROWS : [],
    });
    const result = buildAutoAckAutomations(input);
    expect(result.blocking).toBeUndefined();
    expect(result.automations).toHaveLength(1);
    const rule = result.automations[0].form.rules[0];
    expect(result.automations[0].form.rules).toHaveLength(1);
    const c1 = rule.conditions.find((c) => c.type === 'condition.numeric' && c.params.field === 'isDM');
    const c2 = rule.conditions.find((c) => c.type === 'condition.numeric' && c.params.field === 'zeroHop');
    const c3 = rule.conditions.find((c) => c.type === 'condition.numeric' && c.params.field === 'viaIp');
    expect(c1?.params.value).toBe(isDM);
    expect(c2?.params.value).toBe(zeroHop);
    expect(c3?.params.value).toBe(viaIp);
    expect(rule.actions.map((a) => a.type)).toEqual(['action.sendMessage']);
  });

  // ─── (c) ───────────────────────────────────────────────────────────────────
  it('(c) a cell with only replyDm set produces no rule (mirrors AutoAck\'s own early-out)', () => {
    const input = baseInput({ settings: baseSettings({ rawMatrixAndLegacy: matrixWith('channelZeroHop', { replyDm: true }) }) });
    const result = buildAutoAckAutomations(input);
    expect(result.automations).toEqual([]);
    expect(result.blocking).toBe('NO_CELLS_ENABLED');
  });

  // ─── (d) ───────────────────────────────────────────────────────────────────
  it('(d) all four cells enabled produces two automations; only the channel one carries `channels`', () => {
    const fullMatrix: AutoAckMatrix = {
      channelZeroHop: { reply: true, tapback: true, replyDm: false },
      channelMultiHop: { reply: true, tapback: false, replyDm: false },
      directZeroHop: { reply: true, tapback: true, replyDm: false },
      directMultiHop: { reply: true, tapback: false, replyDm: false },
    };
    const input = baseInput({
      settings: baseSettings({ channelsRaw: '0', rawMatrixAndLegacy: matrixToSettings(fullMatrix) }),
      channels: [{ index: 0, name: 'gauntlet', role: 1 }],
    });
    const result = buildAutoAckAutomations(input);
    expect(result.blocking).toBeUndefined();
    expect(result.automations).toHaveLength(2);
    const chan = result.automations.find((a) => a.key === 'channel')!;
    const dir = result.automations.find((a) => a.key === 'direct')!;
    expect(chan.form.trigger.params.channels).toEqual([{ name: 'gauntlet', protocol: 'meshtastic' }]);
    expect(dir.form.trigger.params.channels).toBeUndefined();
    expect(chan.name).toBe('Auto-Ack — Home Base (Channels)');
    expect(dir.name).toBe('Auto-Ack — Home Base (Direct messages)');
  });

  // ─── (e) ───────────────────────────────────────────────────────────────────
  it('(e) blank autoAckRegex emits the Auto-Acknowledge default with (?i)', () => {
    const input = baseInput({ settings: baseSettings({ regex: undefined, rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }) }) });
    const result = buildAutoAckAutomations(input);
    expect(result.automations[0].form.trigger.params.regex).toBe('(?i)^(test|ping)');
    const entry = result.report.converted.find((e) => e.key === 'autoAckRegex');
    expect(entry?.detail).toContain('(?i)^(test|ping)');
  });

  it('(e) a non-blank autoAckRegex is prefixed with (?i) unless it already has a leading inline case flag', () => {
    const buildWith = (regex: string) => buildAutoAckAutomations(
      baseInput({ settings: baseSettings({ regex, rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }) }) }),
    );

    const plain = buildWith('^weather');
    expect(plain.automations[0].form.trigger.params.regex).toBe('(?i)^weather');
    expect(plain.report.converted.find((e) => e.key === 'autoAckRegex')?.detail).toContain('(?i)');

    // Already carries a leading standalone inline flag setting or clearing `i`: keep verbatim.
    expect(buildWith('(?i)^(test|ping)').automations[0].form.trigger.params.regex).toBe('(?i)^(test|ping)');
    expect(buildWith('(?-i)^Test').automations[0].form.trigger.params.regex).toBe('(?-i)^Test');
    expect(buildWith('(?im)^test').automations[0].form.trigger.params.regex).toBe('(?im)^test');
    expect(buildWith('(?m-i)^Test').automations[0].form.trigger.params.regex).toBe('(?m-i)^Test');
    expect(buildWith('(?i)^weather').report.converted.find((e) => e.key === 'autoAckRegex')?.detail).toContain('verbatim');

    // Non-case leading flag or scoped flag group still needs outer (?i) to match legacy 'i' flag.
    expect(buildWith('(?m)^test').automations[0].form.trigger.params.regex).toBe('(?i)(?m)^test');
    expect(buildWith('(?i:test)|foo').automations[0].form.trigger.params.regex).toBe('(?i)(?i:test)|foo');
    expect(buildWith('(?-i:FOO)|bar').automations[0].form.trigger.params.regex).toBe('(?i)(?-i:FOO)|bar');
  });

  it('(e) converted trigger regex matches messageMatchesFilter identically to legacy compileUserRegex(pattern, "i")', () => {
    const cases: Array<{ raw: string | undefined; samples: string[] }> = [
      { raw: undefined, samples: ['test', 'Test', 'PING', 'pong'] },
      { raw: '^weather|^wx', samples: ['weather', 'Weather', 'WX', 'hello'] },
      { raw: '(?-i:FOO)|bar', samples: ['FOO', 'foo', 'BAR', 'baz'] },
      { raw: '(?-i)^Test', samples: ['Test', 'test'] },
    ];
    for (const { raw, samples } of cases) {
      const result = buildAutoAckAutomations(
        baseInput({ settings: baseSettings({ regex: raw, rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }) }) }),
      );
      const triggerParams = result.automations[0].form.trigger.params;
      const legacyRe = compileUserRegex(raw || '^(test|ping)', 'i');
      for (const text of samples) {
        const msg = { id: 'm1', from: 1, to: 2, channel: 0, text, timestamp: 0, isDM: true };
        expect(messageMatchesFilter(msg, triggerParams), `raw=${String(raw)} text=${text}`).toBe(legacyRe.test(text));
      }
    }
  });

  // ─── (f) ───────────────────────────────────────────────────────────────────
  it('(f) blank autoAckCooldownSeconds emits 60 with cooldownScope node', () => {
    const input = baseInput({ settings: baseSettings({ rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }) }) });
    const result = buildAutoAckAutomations(input);
    expect(result.automations[0].form.trigger.params.cooldownSeconds).toBe(60);
    expect(result.automations[0].form.trigger.params.cooldownScope).toBe('node');
  });

  it('(f) a set autoAckCooldownSeconds is emitted as-is', () => {
    const input = baseInput({ settings: baseSettings({ cooldownSecondsRaw: '120', rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }) }) });
    const result = buildAutoAckAutomations(input);
    expect(result.automations[0].form.trigger.params.cooldownSeconds).toBe(120);
  });

  // ─── (g) ───────────────────────────────────────────────────────────────────
  it('(g) channel index→name resolution handles missing/disabled/blank/duplicate plus success', () => {
    const input = baseInput({
      settings: baseSettings({
        channelsRaw: '0,1,2,3,4,5',
        rawMatrixAndLegacy: matrixWith('channelZeroHop', { reply: true }),
      }),
      channels: [
        { index: 0, name: 'gauntlet', role: 1 },
        // index 1 intentionally missing from the channels array
        { index: 2, name: 'Disabled', role: 0 },
        { index: 3, name: '   ', role: 1 },
        { index: 4, name: 'Dup', role: 1 },
        { index: 5, name: 'dup', role: 1 },
      ],
    });
    const result = buildAutoAckAutomations(input);
    expect(result.blocking).toBeUndefined();
    const chan = result.automations.find((a) => a.key === 'channel')!;
    const channelsParam = chan.form.trigger.params.channels as Array<{ name: string; protocol: string }>;
    expect(channelsParam.map((c) => c.name).sort()).toEqual(['Dup', 'gauntlet']);
    expect(channelsParam.every((c) => c.protocol === 'meshtastic')).toBe(true);

    const { report } = result;
    expect(report.notConvertible.some((e) => e.key === 'channel-1-missing')).toBe(true);
    expect(report.notConvertible.some((e) => e.key === 'channel-2-disabled')).toBe(true);
    expect(report.notConvertible.some((e) => e.key === 'channel-3-unnamed')).toBe(true);
    expect(report.approximated.some((e) => e.key === 'channel-name-collision')).toBe(true);
  });

  // ─── (h) ───────────────────────────────────────────────────────────────────
  // Since §4.2a: a SINGLE unnamed survivor now converts via `channel: <index>` (branch 3
  // below) — so "unconvertible" now requires either zero survivors, or MULTIPLE survivors
  // that are all unnamed (branch 4 — no single index or name list can express "any of these").
  it('(h) multiple unnamed surviving channels block with CHANNEL_ALLOWLIST_UNCONVERTIBLE', () => {
    const input = baseInput({
      settings: baseSettings({
        channelsRaw: '1,2,3',
        rawMatrixAndLegacy: matrixWith('channelZeroHop', { reply: true }),
      }),
      // index 1 missing; index 2 and 3 both survive (configured) but both unnamed
      channels: [{ index: 2, name: '', role: 1 }, { index: 3, name: '   ', role: 1 }],
    });
    const result = buildAutoAckAutomations(input);
    expect(result.blocking).toBe('CHANNEL_ALLOWLIST_UNCONVERTIBLE');
    expect(result.automations.find((a) => a.key === 'channel')).toBeUndefined();
    expect(result.report.notConvertible.some((e) => e.key === 'channel-2-unnamed')).toBe(true);
    expect(result.report.notConvertible.some((e) => e.key === 'channel-3-unnamed')).toBe(true);
  });

  // ─── §4.2a ───────────────────────────────────────────────────────────────────
  // The four branches of the CORRECTED §4.2a channel-resolution rule, plus the
  // `channels`/`channel` mutual-exclusion invariant.
  describe('§4.2a: unnamed-channel fallback', () => {
    it('branch 1: missing rows and disabled (role 0) slots still drop with their existing entries', () => {
      const input = baseInput({
        settings: baseSettings({
          channelsRaw: '1,2',
          rawMatrixAndLegacy: matrixWith('channelZeroHop', { reply: true }),
        }),
        channels: [{ index: 2, name: 'Disabled', role: 0 }], // index 1 missing; index 2 role 0
      });
      const result = buildAutoAckAutomations(input);
      expect(result.blocking).toBe('CHANNEL_ALLOWLIST_UNCONVERTIBLE'); // nothing survives
      expect(result.report.notConvertible.some((e) => e.key === 'channel-1-missing')).toBe(true);
      expect(result.report.notConvertible.some((e) => e.key === 'channel-2-disabled')).toBe(true);
    });

    it('branch 2: at least one named survivor emits `channels`; an unnamed survivor is dropped as a narrowing, not a widening', () => {
      const input = baseInput({
        settings: baseSettings({
          channelsRaw: '0,1',
          rawMatrixAndLegacy: matrixWith('channelZeroHop', { reply: true }),
        }),
        channels: [{ index: 0, name: '', role: 1 }, { index: 1, name: 'meshmonitor', role: 2 }],
      });
      const result = buildAutoAckAutomations(input);
      expect(result.blocking).toBeUndefined();
      const chan = result.automations.find((a) => a.key === 'channel')!;
      expect(chan.form.trigger.params.channels).toEqual([{ name: 'meshmonitor', protocol: 'meshtastic' }]);
      expect(chan.form.trigger.params.channel).toBeUndefined();
      expect(result.report.notConvertible.some((e) => e.key === 'channel-0-unnamed' && e.detail.includes('NARROWS'))).toBe(true);
    });

    it('branch 3 (makes the DEFAULT config convertible): exactly one unnamed survivor falls back to `channel: <index>`', () => {
      // Meshtastic's primary (index 0, role 1) normally has a blank name — the #4340
      // reporter's own scenario and the default install.
      const input = baseInput({
        settings: baseSettings({
          channelsRaw: '0',
          rawMatrixAndLegacy: matrixWith('channelZeroHop', { reply: true }),
        }),
        channels: [{ index: 0, name: '', role: 1 }],
      });
      const result = buildAutoAckAutomations(input);
      expect(result.blocking).toBeUndefined();
      const chan = result.automations.find((a) => a.key === 'channel')!;
      expect(chan.form.trigger.params.channel).toBe(0);
      expect(chan.form.trigger.params.channels).toBeUndefined();
      expect(result.report.approximated.some((e) => e.key === 'channel-0-by-index' && e.detail.includes('per-radio'))).toBe(true);
    });

    it('branch 4: multiple unnamed survivors block with CHANNEL_ALLOWLIST_UNCONVERTIBLE (covered above, (h))', () => {
      // Redundant with (h) above by design — kept here so the four branches read as a set.
      const input = baseInput({
        settings: baseSettings({
          channelsRaw: '0,4',
          rawMatrixAndLegacy: matrixWith('channelZeroHop', { reply: true }),
        }),
        channels: [{ index: 0, name: '', role: 1 }, { index: 4, name: '', role: 1 }],
      });
      const result = buildAutoAckAutomations(input);
      expect(result.blocking).toBe('CHANNEL_ALLOWLIST_UNCONVERTIBLE');
    });

    it('`channels` and `channel` are never both present on the same trigger, across every branch', () => {
      const fixtures: AutoAckConverterInput[] = [
        baseInput({
          settings: baseSettings({ channelsRaw: '0,1', rawMatrixAndLegacy: matrixWith('channelZeroHop', { reply: true }) }),
          channels: [{ index: 0, name: '', role: 1 }, { index: 1, name: 'meshmonitor', role: 2 }],
        }),
        baseInput({
          settings: baseSettings({ channelsRaw: '0', rawMatrixAndLegacy: matrixWith('channelZeroHop', { reply: true }) }),
          channels: [{ index: 0, name: '', role: 1 }],
        }),
      ];
      for (const input of fixtures) {
        const result = buildAutoAckAutomations(input);
        const chan = result.automations.find((a) => a.key === 'channel');
        if (!chan) continue;
        const hasChannels = chan.form.trigger.params.channels !== undefined;
        const hasChannel = chan.form.trigger.params.channel !== undefined;
        expect(hasChannels && hasChannel, 'channels and channel must never both be set').toBe(false);
      }
    });
  });

  // ─── (g)/(h) correction: an EMPTY allowlist ≠ "no channels configured but none resolved" ──
  // §4.2 correction (orchestrator, 2026-07-28): AutoAck never acks on an empty allowlist
  // (meshtasticManager.ts's enabledChannelsSet.has(channelIndex) gate rejects everything when
  // the set is empty), so an empty `autoAckChannels` must NOT produce a Channel automation with
  // no `channels` filter (that would answer on every channel — the opposite of dead behaviour).
  it('an empty allowlist with all four cells on produces a Direct-only automation plus a notConvertible report entry', () => {
    const fullMatrix: AutoAckMatrix = {
      channelZeroHop: { reply: true, tapback: true, replyDm: false },
      channelMultiHop: { reply: true, tapback: false, replyDm: false },
      directZeroHop: { reply: true, tapback: true, replyDm: false },
      directMultiHop: { reply: true, tapback: false, replyDm: false },
    };
    const input = baseInput({ settings: baseSettings({ rawMatrixAndLegacy: matrixToSettings(fullMatrix) }) }); // channelsRaw left undefined
    const result = buildAutoAckAutomations(input);
    expect(result.blocking).toBeUndefined();
    expect(result.automations).toHaveLength(1);
    expect(result.automations[0].key).toBe('direct');
    expect(result.automations[0].name).toBe('Auto-Ack — Home Base'); // only automation ⇒ no "(Direct messages)" suffix
    const entry = result.report.notConvertible.find((e) => e.key === 'channel-allowlist-empty');
    expect(entry).toBeDefined();
    expect(entry!.detail).toContain('never acknowledged channel messages');
  });

  it('an empty allowlist with only Channel cells on produces zero automations and blocks with NO_CELLS_ENABLED', () => {
    const input = baseInput({
      settings: baseSettings({ rawMatrixAndLegacy: matrixWith('channelZeroHop', { reply: true, tapback: true }) }),
      // channelsRaw left undefined — the allowlist is empty
    });
    const result = buildAutoAckAutomations(input);
    expect(result.automations).toEqual([]);
    expect(result.blocking).toBe('NO_CELLS_ENABLED');
    expect(result.report.notConvertible.some((e) => e.key === 'channel-allowlist-empty')).toBe(true);
  });

  it('CHANNEL_ALLOWLIST_UNCONVERTIBLE (listed but unresolvable) stays distinct from an empty allowlist', () => {
    // Same cell config as the empty-allowlist case above, but this time the user DID list
    // channels — they just don't resolve. This must block with the "must fix" reason, not the
    // generic NO_CELLS_ENABLED, and must NOT carry the channel-allowlist-empty entry.
    const input = baseInput({
      settings: baseSettings({
        channelsRaw: '9', // listed, but...
        rawMatrixAndLegacy: matrixWith('channelZeroHop', { reply: true, tapback: true }),
      }),
      channels: [], // ...index 9 doesn't exist for this source
    });
    const result = buildAutoAckAutomations(input);
    expect(result.blocking).toBe('CHANNEL_ALLOWLIST_UNCONVERTIBLE');
    expect(result.blocking).not.toBe('NO_CELLS_ENABLED');
    expect(result.report.notConvertible.some((e) => e.key === 'channel-allowlist-empty')).toBe(false);
    expect(result.report.notConvertible.some((e) => e.key === 'channel-9-missing')).toBe(true);
  });

  // ─── (i) ───────────────────────────────────────────────────────────────────
  it('(i) to/replyToTrigger match resolveAutoAckReplyRouting() for every cell × replyDm combination', () => {
    for (const cellMeta of AUTOACK_CELLS) {
      for (const replyDm of [false, true]) {
        const isChannelCell = cellMeta.type === 'channel';
        const input = baseInput({
          settings: baseSettings({
            ...(isChannelCell ? VALID_CHANNEL_ALLOWLIST : {}),
            rawMatrixAndLegacy: matrixWith(cellMeta.id, { reply: true, replyDm }),
          }),
          channels: isChannelCell ? VALID_CHANNEL_ROWS : [],
        });
        const result = buildAutoAckAutomations(input);
        const rule = result.automations[0].form.rules[0];
        const send = rule.actions.find((a) => a.type === 'action.sendMessage')!;
        const isDirectCell = cellMeta.type === 'direct';
        const routing = resolveAutoAckReplyRouting({
          isDirectMessage: isDirectCell, cellReplyDmEnabled: replyDm, channelIndex: 0, fromNum: 0, packetId: 1,
        });
        if (routing.replyViaDm) expect(send.params.to).toBe('{{ trigger.from }}');
        else expect(send.params.to).toBeUndefined();
        if (routing.replyId !== undefined) expect(send.params.replyToTrigger).toBe(true);
        else expect(send.params.replyToTrigger).toBeUndefined();
      }
    }
  });

  // ─── (j) ───────────────────────────────────────────────────────────────────
  it('(j) ignore-list normalisation matches AutoAck\'s own parser and reports discards', () => {
    const input = baseInput({
      settings: baseSettings({
        ignoredNodesRaw: '!DEADBEEF, deadbee1 nothexatall',
        rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }),
      }),
    });
    const result = buildAutoAckAutomations(input);
    const rule = result.automations[0].form.rules[0];
    const s3 = rule.conditions.find((c) => c.type === 'condition.string' && c.params.field === 'fromId');
    expect(s3?.params).toEqual({ field: 'fromId', op: 'notIn', value: '!deadbeef, !deadbee1' });
    expect(result.report.approximated.some((e) => e.key === 'ignored-node-unparseable' && e.detail.includes('nothexatall'))).toBe(true);
  });

  it('(j) an empty ignore list omits the fromId condition entirely', () => {
    const input = baseInput({ settings: baseSettings({ rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }) }) });
    const result = buildAutoAckAutomations(input);
    const rule = result.automations[0].form.rules[0];
    expect(rule.conditions.some((c) => c.type === 'condition.string')).toBe(false);
  });

  // ─── (k) ───────────────────────────────────────────────────────────────────
  it('(k) skipIncompleteNodes adds a node.completeness "in" condition; off omits it', () => {
    const on = buildAutoAckAutomations(baseInput({
      settings: baseSettings({ skipIncompleteNodes: true, rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }) }),
    }));
    const onRule = on.automations[0].form.rules[0];
    const s2 = onRule.conditions.find((c) => c.type === 'condition.string' && c.params.field === 'node.completeness');
    expect(s2?.params).toEqual({ field: 'node.completeness', op: 'in', value: 'complete, unknown' });

    const off = buildAutoAckAutomations(baseInput({
      settings: baseSettings({ rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }) }),
    }));
    const offRule = off.automations[0].form.rules[0];
    expect(offRule.conditions.some((c) => c.type === 'condition.string' && c.params.field === 'node.completeness')).toBe(false);
  });

  // #6449: Auto-Acknowledge skips messages flagged as automated unless the
  // operator opted in, so the converted trigger filters on senderKind.
  it('respondToAutomation maps to trigger.message senderKind: off/absent → human, on → any', () => {
    const matrix = matrixWith('directZeroHop', { reply: true });
    const off = buildAutoAckAutomations(baseInput({ settings: baseSettings({ rawMatrixAndLegacy: matrix }) }));
    expect(off.automations[0].form.trigger.params.senderKind).toBe('human');

    const on = buildAutoAckAutomations(baseInput({
      settings: baseSettings({ respondToAutomation: true, rawMatrixAndLegacy: matrix }),
    }));
    expect(on.automations[0].form.trigger.params.senderKind).toBe('any');
    expect(on.report.converted.some((e) => e.key === 'autoAckRespondToAutomation')).toBe(true);
  });

  // ─── (l) ───────────────────────────────────────────────────────────────────
  it('(l) pre-send delay 0 emits no action.delay; 45 emits it first in every rule', () => {
    const matrix = matrixWith('directZeroHop', { reply: true, tapback: true });

    const zero = buildAutoAckAutomations(baseInput({ settings: baseSettings({ rawMatrixAndLegacy: matrix }) }));
    expect(zero.automations[0].form.rules[0].actions.map((a) => a.type)).not.toContain('action.delay');

    const withDelay = buildAutoAckAutomations(baseInput({
      settings: baseSettings({ preSendDelaySecondsRaw: '45', rawMatrixAndLegacy: matrix }),
    }));
    const actions = withDelay.automations[0].form.rules[0].actions;
    expect(actions[0]).toEqual({ type: 'action.delay', params: { seconds: 45 } });
  });

  // ─── (l2) hop-limit override (#5121) ────────────────────────────────────────
  it('(l2) autoAckHopLimit is emitted onto every tapback and reply; unset emits nothing', () => {
    const matrix = matrixWith('directZeroHop', { reply: true, tapback: true });

    const unset = buildAutoAckAutomations(baseInput({ settings: baseSettings({ rawMatrixAndLegacy: matrix }) }));
    for (const a of unset.automations[0].form.rules[0].actions) {
      expect(a.params).not.toHaveProperty('hopLimit');
    }
    expect(unset.report.converted.map((c) => c.key)).not.toContain('autoAckHopLimit');

    const zero = buildAutoAckAutomations(baseInput({
      settings: baseSettings({ hopLimitRaw: '0', rawMatrixAndLegacy: matrix }),
    }));
    const actions = zero.automations[0].form.rules[0].actions;
    expect(actions.find((a) => a.type === 'action.tapback')!.params.hopLimit).toBe('0');
    expect(actions.find((a) => a.type === 'action.sendMessage')!.params.hopLimit).toBe('0');
    expect(zero.report.converted.map((c) => c.key)).toContain('autoAckHopLimit');

    const malformed = buildAutoAckAutomations(baseInput({
      settings: baseSettings({ hopLimitRaw: '9', rawMatrixAndLegacy: matrix }),
    }));
    for (const a of malformed.automations[0].form.rules[0].actions) {
      expect(a.params).not.toHaveProperty('hopLimit');
    }
  });

  // ─── (m) ───────────────────────────────────────────────────────────────────
  it('(m) translates every §4.5 token, leaving unmapped tokens verbatim', () => {
    const template = '{NUMBER_HOPS} {HOPS} {NODE_ID} {LONG_NAME} {SNR} {RSSI} {CHANNEL} {DATE} {TIME} {SHORT_NAME} {IP}';
    const input = baseInput({
      settings: baseSettings({ message: template, rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }) }),
    });
    const result = buildAutoAckAutomations(input);
    const send = result.automations[0].form.rules[0].actions.find((a) => a.type === 'action.sendMessage')!;
    const text = send.params.text as string;
    expect(text).toContain('{{ trigger.hops }}');
    expect(text).toContain('{{ trigger.fromId }}');
    expect(text).toContain('{{ trigger.fromName }}');
    expect(text).toContain('{{ trigger.snr }}');
    expect(text).toContain('{{ trigger.rssi }}');
    expect(text).toContain('{{ trigger.channelName }}');
    expect(text).toContain('{{ NOW }}');
    expect(text).toContain('{SHORT_NAME}'); // left verbatim — no engine equivalent
    expect(text).toContain('{IP}'); // left verbatim
    expect(text).not.toContain('{NUMBER_HOPS}');
    expect(text).not.toContain('{NODE_ID}');

    const { report } = result;
    expect(report.notConvertible.some((e) => e.key === 'token-{SHORT_NAME}')).toBe(true);
    expect(report.notConvertible.some((e) => e.key === 'token-{IP}')).toBe(true);
    expect(report.converted.some((e) => e.key === 'token-{NODE_ID}')).toBe(true);
    expect(report.approximated.some((e) => e.key === 'token-{SNR}')).toBe(true);
    expect(report.approximated.some((e) => e.key === 'token-{NUMBER_HOPS}')).toBe(true);
    // {HOPS} translates to the same engine token as {NUMBER_HOPS} — a single report entry.
    expect(report.approximated.filter((e) => e.key === 'token-{NUMBER_HOPS}' || e.key === 'token-{HOPS}')).toHaveLength(2);
  });

  // ─── (n) ───────────────────────────────────────────────────────────────────
  it('(n) blank messageDirect falls back to message on ZeroHop cells', () => {
    const input = baseInput({
      settings: baseSettings({
        message: 'standard {NODE_ID}',
        messageDirect: undefined,
        rawMatrixAndLegacy: matrixWith('directZeroHop', { reply: true }),
      }),
    });
    const result = buildAutoAckAutomations(input);
    const send = result.automations[0].form.rules[0].actions.find((a) => a.type === 'action.sendMessage')!;
    expect(send.params.text).toContain('standard');
  });

  it('(n) a non-blank messageDirect is used on ZeroHop cells only, not MultiHop', () => {
    const matrix: AutoAckMatrix = {
      channelZeroHop: { reply: true, tapback: false, replyDm: false },
      channelMultiHop: { reply: true, tapback: false, replyDm: false },
      directZeroHop: { reply: false, tapback: false, replyDm: false },
      directMultiHop: { reply: false, tapback: false, replyDm: false },
    };
    const input = baseInput({
      settings: baseSettings({
        ...VALID_CHANNEL_ALLOWLIST,
        message: 'standard', messageDirect: 'direct-only', rawMatrixAndLegacy: matrixToSettings(matrix),
      }),
      channels: VALID_CHANNEL_ROWS,
    });
    const result = buildAutoAckAutomations(input);
    const chan = result.automations.find((a) => a.key === 'channel')!;
    const zeroHopRule = chan.form.rules.find((r) => r.conditions.some((c) => c.type === 'condition.numeric' && c.params.field === 'zeroHop' && c.params.value === '1'))!;
    const multiHopRule = chan.form.rules.find((r) => r.conditions.some((c) => c.type === 'condition.numeric' && c.params.field === 'zeroHop' && c.params.value === '0'))!;
    expect(zeroHopRule.actions.find((a) => a.type === 'action.sendMessage')!.params.text).toBe('direct-only');
    expect(multiHopRule.actions.find((a) => a.type === 'action.sendMessage')!.params.text).toBe('standard');
  });

  // ─── IP row (#5796) ──────────────────────────────────────────────────────
  it('(n2) Ip cells use the standard template, not messageDirect, and carry their own tapback/DM routing', () => {
    const matrix = Object.fromEntries(
      AUTOACK_CELLS.map((c) => [c.id, { reply: false, tapback: false, replyDm: false }]),
    ) as AutoAckMatrix;
    matrix.channelIp = { reply: true, tapback: true, replyDm: true };
    matrix.directIp = { reply: true, tapback: false, replyDm: false };
    const input = baseInput({
      settings: baseSettings({
        ...VALID_CHANNEL_ALLOWLIST,
        message: 'standard', messageDirect: 'direct-only', rawMatrixAndLegacy: matrixToSettings(matrix),
      }),
      channels: VALID_CHANNEL_ROWS,
    });
    const result = buildAutoAckAutomations(input);
    expect(result.blocking).toBeUndefined();
    const chan = result.automations.find((a) => a.key === 'channel')!;
    const dir = result.automations.find((a) => a.key === 'direct')!;
    expect(chan.description).toContain('Channel · IP (MQTT / UDP)');
    expect(dir.description).toContain('Direct Message · IP (MQTT / UDP)');
    const chanRule = chan.form.rules[0];
    expect(chanRule.actions.map((a) => a.type)).toEqual(['action.tapback', 'action.sendMessage']);
    const chanSend = chanRule.actions.find((a) => a.type === 'action.sendMessage')!;
    expect(chanSend.params.text).toBe('standard');
    // Channel trigger + Respond via DM → DM to the sender, not threaded.
    expect(chanSend.params.to).toBe('{{ trigger.from }}');
    expect(chanSend.params.replyToTrigger).toBeUndefined();
    const dirSend = dir.form.rules[0].actions.find((a) => a.type === 'action.sendMessage')!;
    expect(dirSend.params.text).toBe('standard');
  });

  it('(n3) with ZeroHop, MultiHop and Ip all on, each row is mutually exclusive on (zeroHop, viaIp)', () => {
    const matrix = Object.fromEntries(
      AUTOACK_CELLS.map((c) => [c.id, { reply: c.type === 'direct', tapback: false, replyDm: false }]),
    ) as AutoAckMatrix;
    const result = buildAutoAckAutomations(baseInput({ settings: baseSettings({ rawMatrixAndLegacy: matrixToSettings(matrix) }) }));
    const dir = result.automations.find((a) => a.key === 'direct')!;
    expect(dir.form.rules).toHaveLength(3);
    const val = (r: (typeof dir.form.rules)[number], field: string) =>
      r.conditions.find((c) => c.type === 'condition.numeric' && c.params.field === field)?.params.value;
    // A packet's (zeroHop, viaIp) can be (1,0), (0,0) or (0,1) — never (1,1).
    const matches = (zeroHop: string, viaIp: string) => dir.form.rules.filter((r) => {
      const z = val(r, 'zeroHop');
      const ip = val(r, 'viaIp');
      return (z === undefined || z === zeroHop) && (ip === undefined || ip === viaIp);
    }).length;
    expect(matches('1', '0')).toBe(1);
    expect(matches('0', '0')).toBe(1);
    expect(matches('0', '1')).toBe(1);
  });

  // ─── (o) ───────────────────────────────────────────────────────────────────
  it('(o) legacy fallback derives the same matrix computeMatrixValues() would, and reports it', () => {
    const legacy: Record<string, string | undefined> = {
      autoAckDirectMessages: 'true',
      autoAckUseDM: 'true',
      autoAckMultihopEnabled: 'false',
    };
    const expectedRaw = computeMatrixValues(legacy);
    const viaLegacy = buildAutoAckAutomations(baseInput({ settings: baseSettings({ rawMatrixAndLegacy: legacy }) }));
    const viaDirectMatrix = buildAutoAckAutomations(baseInput({ settings: baseSettings({ rawMatrixAndLegacy: expectedRaw }) }));

    expect(viaLegacy.automations).toEqual(viaDirectMatrix.automations);
    expect(viaLegacy.blocking).toBe(viaDirectMatrix.blocking);

    const entry = viaLegacy.report.converted.find((e) => e.key === 'legacy-matrix-derived');
    expect(entry).toBeDefined();
    expect(entry!.detail).toContain('autoAckDirectMessages');
    expect(entry!.detail).toContain('autoAckUseDM');
    expect(entry!.detail).toContain('autoAckMultihopEnabled');
    // The direct-matrix path never sees a legacy fallback.
    expect(viaDirectMatrix.report.converted.some((e) => e.key === 'legacy-matrix-derived')).toBe(false);
  });

  it('(o) no matrix keys and no legacy keys yields the all-off matrix (§2.2 case 3)', () => {
    const result = buildAutoAckAutomations(baseInput({ settings: baseSettings({ rawMatrixAndLegacy: {} }) }));
    expect(result.automations).toEqual([]);
    expect(result.blocking).toBe('NO_CELLS_ENABLED');
  });
});
