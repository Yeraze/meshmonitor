/**
 * MeshCore Auto Welcome (#6224) — the decision and helpers. The safety rules
 * (greet once, hop gate, hourly cap, wait-for-name) live in the pure
 * `decideAutoWelcome`, so they are unit-tested here without a device.
 */
import { describe, it, expect } from 'vitest';
import databaseService from '../../services/database.js';
import {
  decideAutoWelcome,
  recordWelcomeSend,
  renderWelcomeMessage,
  welcomeHopCount,
  sendsInLastHour,
  contactDisplayName,
  clampMaxHops,
  clampDelaySeconds,
  clampMaxPerHour,
  clampAdvertWaitSeconds,
  resolveWelcomeChannels,
  welcomeChannelLabel,
  claimWelcomeAdvertSlotUnlocked,
  resolveAutoWelcome,
  type AutoWelcomeSettings,
  type AutoWelcomeContact,
} from './meshcoreAutoWelcome.js';

const NOW = 1_700_000_000_000;

const settings = (over: Partial<AutoWelcomeSettings> = {}): AutoWelcomeSettings => ({
  enabled: true,
  message: 'Welcome {NAME}!',
  target: 'dm',
  waitForName: true,
  maxHops: 3,
  delaySeconds: 30,
  maxPerHour: 6,
  channelNames: [],
  advertBeforeWelcome: false,
  advertWaitSeconds: 60,
  ...over,
});

const contact = (over: Partial<AutoWelcomeContact> = {}): AutoWelcomeContact => ({
  publicKey: 'ABCDEF',
  advName: 'Repeater One',
  pathLen: 2,
  ...over,
});

describe('renderWelcomeMessage', () => {
  it('replaces {NAME} (any case) with the display name', () => {
    expect(renderWelcomeMessage('Hi {NAME}, hello {name}', contact({ advName: 'Zed' }))).toBe('Hi Zed, hello Zed');
  });
  it('falls back to "neighbor" when the contact is nameless', () => {
    expect(renderWelcomeMessage('Hi {NAME}', contact({ advName: '', name: '' }))).toBe('Hi neighbor');
  });
});

describe('welcomeHopCount', () => {
  it('returns null for no cached path', () => {
    expect(welcomeHopCount(null)).toBeNull();
    expect(welcomeHopCount(undefined)).toBeNull();
  });
  it('maps the 0xff direct sentinel to 0 hops', () => {
    expect(welcomeHopCount(0xff)).toBe(0);
  });
  it('passes a small hop count through and masks a packed byte', () => {
    expect(welcomeHopCount(3)).toBe(3);
    expect(welcomeHopCount(0x42)).toBe(2); // top 2 bits are hash width, low 6 = hops
  });
});

describe('sendsInLastHour', () => {
  it('keeps only timestamps within the trailing hour', () => {
    const times = [NOW - 10_000, NOW - 3_500_000, NOW - 7_200_000];
    expect(sendsInLastHour(times, NOW)).toEqual([NOW - 10_000, NOW - 3_500_000]);
  });
});

describe('contactDisplayName', () => {
  it('prefers advName, treats "" as nameless', () => {
    expect(contactDisplayName(contact({ advName: 'A', name: 'B' }))).toBe('A');
    expect(contactDisplayName(contact({ advName: '', name: 'B' }))).toBe('B');
    expect(contactDisplayName(contact({ advName: '', name: '' }))).toBeNull();
  });
});

describe('decideAutoWelcome', () => {
  const base = { alreadyWelcomed: false, recentSendTimes: [] as number[], now: NOW };

  it('sends a rendered DM for a fresh near node', () => {
    const d = decideAutoWelcome({ ...base, settings: settings(), contact: contact({ advName: 'Nina' }) });
    expect(d).toEqual({ action: 'send', text: 'Welcome Nina!', target: 'dm', sendCount: 1 });
  });

  it('still sends to a legacy saved channel index (pre-#6739), naming it when known', () => {
    const d = decideAutoWelcome({ ...base, settings: settings({ target: '2' }), contact: contact() });
    expect(d).toMatchObject({ action: 'send', target: 'channel', channels: [{ channelIdx: 2, name: null }], sendCount: 1 });
    const named = decideAutoWelcome({
      ...base, settings: settings({ target: '2' }), contact: contact(), channels: [{ index: 2, name: '#local' }],
    });
    expect(named).toMatchObject({ channels: [{ channelIdx: 2, name: '#local' }] });
  });

  const SLOTS = [
    { index: 0, name: 'Public' },
    { index: 1, name: '' },
    { index: 3, name: '#local' },
  ];

  it('resolves channel names to their current slots (#6739)', () => {
    const d = decideAutoWelcome({
      ...base,
      settings: settings({ target: 'channel', channelNames: ['#local', 'Public'] }),
      contact: contact(),
      channels: SLOTS,
    });
    expect(d).toMatchObject({
      action: 'send',
      target: 'channel',
      channels: [{ channelIdx: 3, name: '#local' }, { channelIdx: 0, name: 'Public' }],
      missing: [],
      sendCount: 2,
    });
  });

  it('follows a channel that moved to another slot', () => {
    const d = decideAutoWelcome({
      ...base,
      settings: settings({ target: 'channel', channelNames: ['#local'] }),
      contact: contact(),
      channels: [{ index: 5, name: '#local' }],
    });
    expect(d).toMatchObject({ channels: [{ channelIdx: 5, name: '#local' }] });
  });

  it('skips with channel_missing when no saved name has a slot', () => {
    const d = decideAutoWelcome({
      ...base,
      settings: settings({ target: 'channel', channelNames: ['#gone'] }),
      contact: contact(),
      channels: SLOTS,
    });
    expect(d).toEqual({ action: 'skip', reason: 'channel_missing', detail: '#gone' });
  });

  it('posts to the channels still present and lists the missing ones', () => {
    const d = decideAutoWelcome({
      ...base,
      settings: settings({ target: 'channel', channelNames: ['#gone', 'Public'] }),
      contact: contact(),
      channels: SLOTS,
    });
    expect(d).toMatchObject({ action: 'send', channels: [{ channelIdx: 0 }], missing: ['#gone'], sendCount: 1 });
  });

  it('skips a channel target with no channels ticked', () => {
    expect(decideAutoWelcome({ ...base, settings: settings({ target: 'channel' }), contact: contact(), channels: SLOTS }))
      .toEqual({ action: 'skip', reason: 'no_channels' });
  });

  it('counts each channel as one send against the hourly cap', () => {
    const recentSendTimes = [NOW - 60_000, NOW - 120_000, NOW - 180_000, NOW - 240_000];
    const at = (channelNames: string[]) => decideAutoWelcome({
      ...base, recentSendTimes, settings: settings({ target: 'channel', channelNames, maxPerHour: 6 }), contact: contact(), channels: SLOTS,
    });
    expect(at(['Public', '#local']).action).toBe('send'); // 4 + 2 = 6
    expect(decideAutoWelcome({
      ...base, recentSendTimes, reservedSlots: 1, settings: settings({ target: 'channel', channelNames: ['Public', '#local'], maxPerHour: 6 }), contact: contact(), channels: SLOTS,
    })).toEqual({ action: 'skip', reason: 'rate_capped' }); // 4 + 1 + 2 = 7
  });

  it('skips with advert_capped when the advert budget is spent (#6738)', () => {
    const recentAdvertTimes = Array.from({ length: 6 }, (_, i) => NOW - i * 60_000);
    const s = settings({ advertBeforeWelcome: true, maxPerHour: 6 });
    expect(decideAutoWelcome({ ...base, settings: s, contact: contact(), recentAdvertTimes }))
      .toEqual({ action: 'skip', reason: 'advert_capped' });
    // Not checked when the advert is off, or at the final send-time check.
    expect(decideAutoWelcome({ ...base, settings: { ...s, advertBeforeWelcome: false }, contact: contact(), recentAdvertTimes }).action).toBe('send');
    expect(decideAutoWelcome({ ...base, settings: s, contact: contact() }).action).toBe('send');
    // Adverts older than an hour do not count.
    expect(decideAutoWelcome({ ...base, settings: s, contact: contact(), recentAdvertTimes: recentAdvertTimes.map(() => NOW - 4_000_000) }).action).toBe('send');
  });

  it('skips when disabled', () => {
    expect(decideAutoWelcome({ ...base, settings: settings({ enabled: false }), contact: contact() }))
      .toEqual({ action: 'skip', reason: 'disabled' });
  });

  it('skips a node already welcomed', () => {
    expect(decideAutoWelcome({ ...base, alreadyWelcomed: true, settings: settings(), contact: contact() }))
      .toEqual({ action: 'skip', reason: 'already_welcomed' });
  });

  it('waits for a name when wait-for-name is on', () => {
    expect(decideAutoWelcome({ ...base, settings: settings(), contact: contact({ advName: '', name: '' }) }))
      .toEqual({ action: 'skip', reason: 'waiting_for_name' });
  });

  it('greets a nameless node when wait-for-name is off', () => {
    const d = decideAutoWelcome({ ...base, settings: settings({ waitForName: false }), contact: contact({ advName: '', name: '' }) });
    expect(d).toMatchObject({ action: 'send', text: 'Welcome neighbor!' });
  });

  it('skips a node past the hop limit', () => {
    expect(decideAutoWelcome({ ...base, settings: settings({ maxHops: 2 }), contact: contact({ pathLen: 5 }) }))
      .toEqual({ action: 'skip', reason: 'too_far' });
  });

  it('greets a node with no known path (unknown hops pass the gate)', () => {
    const d = decideAutoWelcome({ ...base, settings: settings({ maxHops: 2 }), contact: contact({ pathLen: null }) });
    expect(d.action).toBe('send');
  });

  it('drops a welcome once the hourly cap is reached', () => {
    const recentSendTimes = Array.from({ length: 6 }, (_, i) => NOW - i * 60_000);
    expect(decideAutoWelcome({ ...base, recentSendTimes, settings: settings({ maxPerHour: 6 }), contact: contact() }))
      .toEqual({ action: 'skip', reason: 'rate_capped' });
  });

  it('does not count sends older than an hour against the cap', () => {
    const recentSendTimes = Array.from({ length: 6 }, () => NOW - 4_000_000); // all > 1h old
    const d = decideAutoWelcome({ ...base, recentSendTimes, settings: settings({ maxPerHour: 6 }), contact: contact() });
    expect(d.action).toBe('send');
  });

  it('counts reserved (scheduled, not yet sent) welcomes against the cap', () => {
    const recentSendTimes = [NOW - 60_000, NOW - 120_000];
    const at = (reservedSlots: number) =>
      decideAutoWelcome({ ...base, recentSendTimes, reservedSlots, settings: settings({ maxPerHour: 6 }), contact: contact() });
    expect(at(3).action).toBe('send');
    expect(at(4)).toEqual({ action: 'skip', reason: 'rate_capped' });
  });

  it.each([
    ['Repeater', 2],
    ['Room Server', 3],
    ['Sensor', 4],
  ])('never greets a %s', (_label, advType) => {
    expect(decideAutoWelcome({ ...base, settings: settings(), contact: contact({ advType }) }))
      .toEqual({ action: 'skip', reason: 'not_chat_node' });
  });

  it.each([
    ['a Companion', 1],
    ['an unknown type (0)', 0],
    ['an absent type', undefined],
  ])('greets %s', (_label, advType) => {
    expect(decideAutoWelcome({ ...base, settings: settings(), contact: contact({ advType }) }).action).toBe('send');
  });
});

describe('resolveWelcomeChannels / welcomeChannelLabel', () => {
  it('matches names case-insensitively as a fallback and dedupes slots', () => {
    const r = resolveWelcomeChannels({ target: 'channel', channelNames: ['public', 'Public'] }, [{ index: 0, name: 'Public' }]);
    expect(r).toEqual({ channels: [{ channelIdx: 0, name: 'Public' }], missing: [] });
  });
  it('trims names on both sides when matching, skipping blank entries', () => {
    const r = resolveWelcomeChannels({ target: 'channel', channelNames: [' #local ', '  '] }, [{ index: 3, name: '#local ' }]);
    expect(r).toEqual({ channels: [{ channelIdx: 3, name: '#local ' }], missing: [] });
  });
  it('rejects a garbage legacy target', () => {
    expect(resolveWelcomeChannels({ target: '2abc', channelNames: [] }, [])).toEqual({ error: 'bad_target' });
    expect(resolveWelcomeChannels({ target: 'everyone', channelNames: [] }, [])).toEqual({ error: 'bad_target' });
  });
  it('labels a channel with its slot and name', () => {
    expect(welcomeChannelLabel({ channelIdx: 2, name: '#local' })).toBe('2 · #local');
    expect(welcomeChannelLabel({ channelIdx: 2, name: null })).toBe('2');
  });
});

describe('claimWelcomeAdvertSlotUnlocked (#6738)', () => {
  const SRC = 'src-autowelcome-advert-claim';
  const read = async () =>
    JSON.parse((await databaseService.settings.getSettingForSource(SRC, 'meshcoreAutoWelcomeAdvertSendTimes')) || '[]') as number[];

  it('persists each claim and refuses past maxPerHour', async () => {
    await databaseService.settings.setSourceSetting(SRC, 'meshcoreAutoWelcomeAdvertSendTimes', '[]');
    const now = Date.now();
    expect(await claimWelcomeAdvertSlotUnlocked(SRC, 2, now)).toBe(true);
    expect(await claimWelcomeAdvertSlotUnlocked(SRC, 2, now + 1)).toBe(true);
    expect(await claimWelcomeAdvertSlotUnlocked(SRC, 2, now + 2)).toBe(false);
    expect(await read()).toEqual([now, now + 1]);
    // An hour later the old claims age out.
    expect(await claimWelcomeAdvertSlotUnlocked(SRC, 2, now + 3_600_001)).toBe(true);
  });
});

describe('resolveAutoWelcome (persisted state)', () => {
  const SRC = 'src-autowelcome-resolve';
  const set = (k: string, v: string) => databaseService.settings.setSourceSetting(SRC, k, v);

  it('reads the advert cap from settings so a restart cannot reset it', async () => {
    const now = Date.now();
    await set('meshcoreAutoWelcomeEnabled', 'true');
    await set('meshcoreAutoWelcomeTarget', 'dm');
    await set('meshcoreAutoWelcomeMaxPerHour', '2');
    await set('meshcoreAutoWelcomeWelcomed', '[]');
    await set('meshcoreAutoWelcomeSendTimes', '[]');
    await set('meshcoreAutoWelcomeAdvertSendTimes', JSON.stringify([now - 1000, now - 2000]));
    const c = contact({ publicKey: 'aa'.repeat(32) });
    expect(await resolveAutoWelcome(SRC, c, now, 0, { checkAdvertCap: true })).toEqual({ action: 'skip', reason: 'advert_capped' });
    expect((await resolveAutoWelcome(SRC, c, now, 0)).action).toBe('send');
  });

  it('resolves a channel target by name from the channel table', async () => {
    await set('meshcoreAutoWelcomeEnabled', 'true');
    await set('meshcoreAutoWelcomeTarget', 'channel');
    await set('meshcoreAutoWelcomeChannelNames', JSON.stringify(['#welcome-test']));
    await set('meshcoreAutoWelcomeMaxPerHour', '6');
    await set('meshcoreAutoWelcomeAdvertSendTimes', '[]');
    await databaseService.channels.upsertChannel({ id: 4, name: '#welcome-test', psk: null } as never, SRC);
    const d = await resolveAutoWelcome(SRC, contact({ publicKey: 'bb'.repeat(32) }), Date.now());
    expect(d).toMatchObject({ action: 'send', target: 'channel', channels: [{ channelIdx: 4, name: '#welcome-test' }] });
  });
});

describe('recordWelcomeSend', () => {
  const SRC = 'src-autowelcome-record';
  const read = async (key: string) => JSON.parse((await databaseService.settings.getSettingForSource(SRC, key)) || '[]');

  it('keeps every entry when several sends are recorded at once', async () => {
    await databaseService.settings.setSourceSetting(SRC, 'meshcoreAutoWelcomeWelcomed', '[]');
    await databaseService.settings.setSourceSetting(SRC, 'meshcoreAutoWelcomeSendTimes', '[]');
    const now = Date.now();
    const keys = Array.from({ length: 6 }, (_, i) => `${i}`.repeat(64));

    await Promise.all(keys.map((k, i) => recordWelcomeSend(SRC, k, now + i)));

    expect((await read('meshcoreAutoWelcomeWelcomed')).sort()).toEqual([...keys].sort());
    expect(await read('meshcoreAutoWelcomeSendTimes')).toHaveLength(6);
  });

  it('records one send per channel posted to', async () => {
    await databaseService.settings.setSourceSetting(SRC, 'meshcoreAutoWelcomeSendTimes', '[]');
    await recordWelcomeSend(SRC, 'c'.repeat(64), Date.now(), 3);
    expect(await read('meshcoreAutoWelcomeSendTimes')).toHaveLength(3);
  });
});

describe('clamps', () => {
  it('maxHops: default on garbage, 0..7 range', () => {
    expect(clampMaxHops('abc')).toBe(3);
    expect(clampMaxHops('99')).toBe(7);
    expect(clampMaxHops('-1')).toBe(0);
  });
  it('delay: default on garbage, 0..600 range', () => {
    expect(clampDelaySeconds(null)).toBe(10);
    expect(clampDelaySeconds('9999')).toBe(600);
  });
  it('advert wait: default 60 on garbage, 10..300 range', () => {
    expect(clampAdvertWaitSeconds(null)).toBe(60);
    expect(clampAdvertWaitSeconds('1')).toBe(10);
    expect(clampAdvertWaitSeconds('9999')).toBe(300);
  });
  it('maxPerHour: default on garbage, 1..60 range', () => {
    expect(clampMaxPerHour('')).toBe(6);
    expect(clampMaxPerHour('0')).toBe(1);
    expect(clampMaxPerHour('999')).toBe(60);
  });
});
