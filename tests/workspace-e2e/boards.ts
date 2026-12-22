/**
 * Boards screenshotted by `npm run test:workspace-e2e`. Each task that builds a
 * board adds its entry here (board protocol step BP6).
 */
import { expect, type Page } from '@playwright/test';
import { athensFixture } from '../../src/workspace/__fixtures__/athens';
import { renumberedFixtures } from '../../src/workspace/node-page/__tests__/nodePageFixtures';
import { captureOn } from '../../src/workspace/__fixtures__/packets';
import { usersFixtures } from '../../src/workspace/__fixtures__/users';
import type { FixtureHandler } from '../../src/workspace/__fixtures__/fixtureApi';
import { deviceConfigFixtures } from '../../src/workspace/__fixtures__/deviceConfig';
import { g2deviceConfigWith } from '../../src/workspace/settings/__tests__/radioFixtures';
import { boardChannels, g2On282, pollWith } from '../../src/workspace/settings/__tests__/categoryFixtures';
import { flashFailed, maintenanceFixtures, reloadFixtures } from '../../src/workspace/settings/__tests__/maintenanceFixtures';
import { bridgeFixtures, meshmonitorFixtures } from '../../src/workspace/settings/__tests__/meshmonitorFixtures';
import { NODE, remoteFixtures } from '../../src/workspace/settings/__tests__/remoteBoardFixtures';
import { accountFixtures, PASSKEYS, RECOVERY_CODES } from '../../src/workspace/__fixtures__/account';
import { signInFixtures, TYPED_RECOVERY } from '../../src/workspace/__fixtures__/signIn';
import { prefsFixtures } from '../../src/workspace/__fixtures__/preferences';
import { newServerLog, serverFixtures } from '../../src/workspace/__fixtures__/server';
import { devicesFixtures, type DevicesFixtureOptions } from '../../src/workspace/__fixtures__/devices';
import { MC, meshcoreFixtures, type MeshCoreFixtureOptions } from '../../src/workspace/__fixtures__/meshcore';
import { regionFeedFixtures } from '../../src/workspace/__fixtures__/meshcoreTools';
import { RNS, reticulumFixtures, type ReticulumFixtureOptions } from '../../src/workspace/__fixtures__/reticulum';
import { dashboardFixtures, overviewBoard, phoneBoard, savedBoard } from '../../src/workspace/__fixtures__/dashboard';
import { automationFixtures } from '../../src/workspace/__fixtures__/automations';
import { rulesFixtures } from '../../src/workspace/__fixtures__/rules';
import { toolsFixtures } from '../../src/workspace/__fixtures__/tools';
import { EMBED_PROFILE, embedFixtures, newsFixtures, outlierFixtures, presetRoutes, privacyFixtures } from '../../src/workspace/__fixtures__/oddPages';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Board {
  id: string;
  size: 'phone' | 'desktop';
  path: string;
  /** Opens the sheet or menu the board shows, after the page has loaded. */
  setup?: (page: Page) => Promise<void>;
  /** Runs before the page loads (`page.addInitScript`). */
  init?: (page: Page) => Promise<void>;
  /** Fixture overrides for this board (`routeFixtures`). */
  fixtures?: Partial<Record<string, FixtureHandler>>;
  /** Latte: the light theme (a light OS scheme); default Mocha, as the boards are drawn. */
  theme?: 'latte';
}

const PINS: Board['fixtures'] = {
  ...deviceConfigFixtures,
  'GET /api/user/preferences': () => ({
    success: true,
    data: { preferences: { ...athensFixture.userPreferences, 'settings.pins': ['modules/mqtt', 'modules/storeforward'] } },
  }),
};

/** Task 5.5: Station G2's three channels as the boards draw them. */
const CHANNELS: Board['fixtures'] = {
  ...PINS,
  ...pollWith(boardChannels),
  'POST /api/channels/encode-url': () => ({ url: 'https://meshtastic.org/e/#CgcSAQE6AggNEg8IATgDQANIAVAeaAHABgE' }),
  'POST /api/channels/decode-url': () => ({
    channels: [
      { name: 'LongFast', psk: 'AQ==', positionPrecision: 13, uplinkEnabled: true, downlinkEnabled: false },
      { name: 'Coast', psk: 'b3JkZXJzLXN0cmluZy05UT0=', positionPrecision: 15, uplinkEnabled: false, downlinkEnabled: true },
    ],
    loraConfig: { region: 3, modemPreset: 0, hopLimit: 3 },
  }),
};

/** Station G2 after the 2.8.2 update, with two admin keys (12-04). */
const SECURITY: Board['fixtures'] = {
  ...PINS,
  ...g2On282,
  'GET /api/device/security-keys': () => ({ publicKey: 'Kq7xF2bW9mQpublicpublicpublicpublicpublic0=', privateKey: 'cHJpdmF0ZXByaXZhdGVwcml2YXRlcHJpdmF0ZTAxMjM=' }),
};

/** Task 5.9: Station G2's mesh with Hilltop Relay, a fresh server per board. */
const REMOTE = (extra: Board['fixtures'] = {}): Board['fixtures'] => ({ ...PINS, ...remoteFixtures(), ...extra });

/** Load All Config held on LoRa, as 12-11 / 12-29 draw it: the route never answers that one read. */
async function holdLoRa(page: Page) {
  await page.route('**/api/admin/load-config', async (route) => {
    if ((route.request().postData() ?? '').includes('"lora"')) return;
    await route.fallback();
  });
}

/** Task 5.7: Station G2's backups, releases (OTA on) and a reload that finds three changes. */
const MAINTENANCE = (): Board['fixtures'] => ({ ...PINS, ...maintenanceFixtures, ...reloadFixtures() });

/** Task 5.8: Station G2's MeshMonitor settings and notification preferences. */
/** A fresh server per board, as MAINTENANCE() is: one board's saves never reach another. */
const MESHMONITOR = (): Board['fixtures'] => ({ ...PINS, ...meshmonitorFixtures() });

/** This browser is subscribed for Station G2 and Heltec MeshCore (s2). */
const PUSH_HERE: Board['fixtures'] = {
  'POST /api/push/subscription-status': (_url, init) => ({
    subscribed: [athensFixture.sources[0].id, athensFixture.sources[1].id].includes(JSON.parse(String(init?.body)).sourceId),
    otherSources: 1,
  }),
};

/** Two bridge edits, so the dock shows "2 changes · Save bridge settings" (12-13 / 12-24). */
async function editBridge(page: Page) {
  await page.getByLabel('Username').fill('athens-ops');
  await page.getByLabel('Upstream URL').fill('mqtts://mqtt.athensmesh.gr:8884');
  await page.getByRole('region', { name: 'Unsaved bridge settings' }).waitFor();
}

/** Push in this browser, granted and subscribed, before the page's scripts run (s2). */
async function pushInThisBrowser(page: Page) {
  await page.addInitScript(() => {
    const subscription = { endpoint: 'https://push.example/abc', getKey: () => new ArrayBuffer(3), unsubscribe: async () => true };
    const pushManager = { getSubscription: async () => subscription, subscribe: async () => subscription };
    Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'granted', requestPermission: async () => 'granted' } });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: function PushManager() {} });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager }), register: async () => ({}), addEventListener: () => {} } });
  });
  await page.reload();
  await page.getByText('DMs only').first().waitFor();
}

async function reloadFromRadio(page: Page) {
  await page.getByRole('button', { name: 'Reload Config' }).click();
  await page.getByText('3 change(s) detected', { exact: true }).waitFor();
}

async function openRestore(page: Page) {
  await page.getByRole('listitem').filter({ hasText: 'g2-1111.yaml' }).getByRole('button', { name: 'Restore' }).click();
  await page.getByRole('dialog', { name: 'Restore this backup?' }).waitFor();
}

async function openPurge(page: Page) {
  await page.getByRole('button', { name: 'Purge Node Database' }).click();
  await page.getByRole('dialog', { name: 'Purge the node database?' }).waitFor();
}

/** Station G2 holding Medium Fast, so a Long Fast edit reads as on b-set-d1 / d3 / p2. */
const MEDIUM_FAST: Board['fixtures'] = { ...PINS, ...g2deviceConfigWith({ modemPreset: 4 }) };

/** Task 6.1: the signed-in user as a local admin with password sign-in off (11-11, 11-12). */
const PASSWORD_OFF: Board['fixtures'] = {
  ...accountFixtures({ passwordLoginDisabled: true, recoveryCodesLeft: 10, passkeys: [PASSKEYS[1]] }),
  'GET /api/auth/status': () => ({ ...athensFixture.authStatus, user: { ...athensFixture.authStatus.user!, passwordLoginDisabled: true } }),
  'DELETE /api/auth/passkey/:id': () =>
    new Response(JSON.stringify({ success: false, error: 'Last passkey', code: 'LAST_PASSKEY' }), { status: 409, headers: { 'content-type': 'application/json' } }),
};

/** Task 6.1: the server asks the only admin to type DISABLE once, then sends the recovery codes (11-04). */
function onlyAdminFixtures(): Board['fixtures'] {
  let asked = false;
  return {
    ...accountFixtures(),
    'POST /api/auth/passkey/password-login': () => {
      if (asked) return { success: true, data: { disabled: true, recoveryCodes: RECOVERY_CODES } };
      asked = true;
      return { success: true, data: { requireConfirm: true } };
    },
  };
}

/** The browser's passkey prompt answers at once (headless Chromium has no authenticator). */
async function stubPasskeyPrompt(page: Page): Promise<void> {
  await page.evaluate(() => {
    const buf = () => new Uint8Array([1, 2, 3, 4]).buffer;
    Object.defineProperty(navigator.credentials, 'get', {
      configurable: true,
      value: async () => ({
        id: 'AQIDBA', rawId: buf(), type: 'public-key', authenticatorAttachment: 'platform',
        response: { authenticatorData: buf(), clientDataJSON: buf(), signature: buf(), userHandle: null },
        getClientExtensionResults: () => ({}),
      }),
    });
  });
}

/** Turn off password sign-in up to the step the board shows (11-04: Type DISABLE; 11-12: the codes). */
async function turnOffPasswordSignIn(page: Page, until: 'confirm' | 'codes'): Promise<void> {
  await stubPasskeyPrompt(page);
  await page.getByRole('button', { name: 'Turn off password sign-in' }).click();
  await page.getByRole('button', { name: 'Continue with a passkey' }).click();
  if (until === 'confirm') {
    await page.getByLabel('Type DISABLE to confirm').fill('DISABLE');
    return;
  }
  await page.getByRole('dialog', { name: 'Your recovery codes' }).waitFor();
  await page.getByLabel('I saved these codes').check();
}

/**
 * Task 6.2: no passkey autofill wait. Headless Chromium has no authenticator, so the wait would fail
 * and show today's passkey error over the board.
 */
async function noPasskeyAutofill(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (window.PublicKeyCredential) Object.defineProperty(PublicKeyCredential, 'isConditionalMediationAvailable', { value: async () => false });
  });
}

/** Task 6.2: the sign-in form filled as the boards draw it. */
async function fillSignIn(page: Page): Promise<void> {
  await page.getByLabel('Username').fill('giannoug');
  await page.getByLabel('Password', { exact: true }).fill('correct-horse');
}

/** Task 6.2: a password the server accepts with two-factor on. */
async function toTwoFactor(page: Page): Promise<void> {
  await fillSignIn(page);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  await page.getByLabel('Authenticator Code').waitFor();
}

/** Task 6.3: the display settings, themes, news and status the 13-xx boards draw, for an admin with themes:write. */
function PREFS(): Board['fixtures'] {
  return {
    ...prefsFixtures(),
    'GET /api/auth/status': () => ({ ...athensFixture.authStatus, permissions: { global: { themes: { read: true, write: true } }, bySource: {} } }),
  };
}

/** Task 6.4: the install as the Server boards draw it, for an admin. */
function SERVER(): Board['fixtures'] {
  return serverFixtures();
}

/** Scripts (13-09, 13-25): Check for updates, as the boards show the update states. */
async function checkScripts(page: Page) {
  await page.getByRole('button', { name: /Check for updates/ }).click();
  await page.getByText('v1.5.0 available').waitFor();
}

/** Integrations (13-11, 13-27): one translation Test, as the boards show its result. */
async function testTranslation(page: Page) {
  await page.getByRole('button', { name: 'Test Translation Connection' }).click();
  await page.getByText(/Translation service connected successfully!/).waitFor();
}

/** Notification services: one Test Connection, as the boards show its result. */
async function testApprise(page: Page) {
  await page.getByRole('button', { name: 'Test Connection' }).click();
  await page.getByText('Connected successfully (42ms)').waitFor();
}

/** Task 6.6: Server › Devices as h4 draws it, and the source routes Add device calls (one install per board). */
function DEVICES(opts: DevicesFixtureOptions = {}): Board['fixtures'] {
  return { ...serverFixtures(), ...devicesFixtures(newServerLog(), opts) };
}

/** Add device: pick `type` (phone: the row goes on; desktop: Next). */
async function addType(page: Page, type: string, phone = false) {
  const dialog = page.getByRole('dialog', { name: 'Add device' });
  await dialog.getByRole('radio', { name: type, exact: true }).click();
  if (!phone) await dialog.getByRole('button', { name: 'Next' }).click();
}

/** Add device: a Meshtastic node at `host`, named `name`, saved; waits for the result. */
async function addMeshtastic(page: Page, host: string, name: string, phone: boolean, result: string) {
  await addType(page, 'Meshtastic node', phone);
  const dialog = page.getByRole('dialog', { name: 'Add device' });
  await dialog.getByLabel('Host / IP').fill(host);
  await dialog.getByRole('button', { name: 'Next' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog.getByText(result).waitFor();
}

/** Task 6.7: Rooftop RAK's stored history (the fixture's G2 poll). */
const RAK_HISTORY: Board['fixtures'] = { 'GET /api/poll': () => athensFixture.poll };

/** Task 6.7 (i6): a guest whom anonymous read lets see Station G2's nodes, dashboard and two channels. */
const GUEST_READ = { read: true, write: false };
const GUEST: Board['fixtures'] = {
  'GET /api/auth/status': () => ({
    ...athensFixture.authStatus,
    authenticated: false,
    user: null,
    permissions: { global: {}, bySource: { 'src-g2': { nodes: GUEST_READ, dashboard: GUEST_READ, channel_0: GUEST_READ, channel_1: GUEST_READ } } },
  }),
};

/** Task 9.1: Station G2's LoRa page, with today's COOKIE_SECURE error from the server. */
const REBOOT_WAIT: Board['fixtures'] = {
  ...PINS,
  'GET /api/auth/check-config-issues': () => ({
    issues: [{
      type: 'cookie_secure',
      severity: 'error',
      message: 'Secure cookies are enabled but you are accessing via HTTP. Session cookies will not work. Set COOKIE_SECURE=false or access via HTTPS.',
      docsUrl: 'https://meshmonitor.org/faq.html#i-see-a-blank-white-screen-when-accessing-meshmonitor',
    }],
  }),
  'POST /api/config/lora': () => ({ success: true }),
};

export const BOARDS: Board[] = [
  // Task 1.6 built the frame (rail + sidebar); Task 2.3 the channel list and the open channel.
  { id: 'a-chat-D-desktop', size: 'desktop', path: '/source/src-g2/channel/0' },
  // Task 1.7 built the phone frame (header, tab bar); Task 2.6 the device Home under it.
  { id: 'a-chat-D-phone', size: 'phone', path: '/source/src-g2' },
  {
    id: 'c-home-e2-switcher',
    size: 'phone',
    path: '/source/src-g2/channels',
    setup: async (page) => {
      await page.getByRole('button', { name: /switch device/ }).click();
      await page.getByRole('dialog', { name: 'Devices' }).getByText('Athens MQTT').waitFor();
    },
  },
  { id: 's1-you', size: 'phone', path: '/you' },
  // Task 1.8. The You sidebar of r2 is 6.1's; r4's Server sidebar and the rest of General are 6.4's.
  // Task 9.3: today's Classic page for a user with no layout choice, while the admin offers the Workspace.
  {
    id: 'r3-classic-banner',
    size: 'desktop',
    path: '/source/src-g2/channels',
    fixtures: { 'GET /api/user/preferences': () => ({ success: true, data: { preferences: {} } }) },
    setup: (page) => page.getByText('Try the Workspace layout.').waitFor(),
  },
  // Fix round 1: over Classic's default tab (Nodes, a fixed map view) and under a TX-disabled AppBanner.
  {
    id: 'r3-classic-banner-nodes',
    size: 'desktop',
    path: '/source/src-g2',
    fixtures: { 'GET /api/user/preferences': () => ({ success: true, data: { preferences: {} } }) },
    setup: (page) => page.getByText('Try the Workspace layout.').waitFor(),
  },
  {
    id: 'r3-classic-banner-tx',
    size: 'desktop',
    path: '/source/src-g2/channels',
    fixtures: {
      'GET /api/user/preferences': () => ({ success: true, data: { preferences: {} } }),
      'GET /api/device/tx-status': () => ({ txEnabled: false, udpRelayEnabled: false, canTransmit: false }),
    },
    setup: async (page) => {
      await page.locator('.warning-banner').waitFor();
      await page.getByText('Try the Workspace layout.').waitFor();
    },
  },
  // F.2 A1-I1: the banner on the Classic landing page and on a MeshCore source (under `.dashboard-topbar`).
  {
    id: 'r3-classic-banner-dashboard',
    size: 'desktop',
    path: '/',
    fixtures: { 'GET /api/user/preferences': () => ({ success: true, data: { preferences: {} } }) },
    setup: (page) => page.getByText('Try the Workspace layout.').waitFor(),
  },
  {
    id: 'r3-classic-banner-meshcore',
    size: 'desktop',
    path: '/source/src-heltec',
    fixtures: { 'GET /api/user/preferences': () => ({ success: true, data: { preferences: {} } }) },
    setup: (page) => page.getByText('Try the Workspace layout.').waitFor(),
  },
  { id: 'r2-you-layout', size: 'desktop', path: '/you/layout' },
  { id: 's3-layout', size: 'phone', path: '/you/layout' },
  { id: 'r4-server-general', size: 'desktop', path: '/server/general', fixtures: SERVER() },
  // Task 2.3: the channel thread, its menu and info, beacons, the read-only states.
  { id: '10-06-channel-thread', size: 'phone', path: '/source/src-g2/channel/0' },
  {
    // The board also draws Channel info beside the menu; built one at a time (D9c), the shot shows the menu.
    id: '10-03-channel-menu',
    size: 'desktop',
    path: '/source/src-g2/channel/0',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Channel options' }).click();
      await page.getByRole('menu', { name: 'Channel options' }).waitFor();
    },
  },
  {
    id: '10-12-channel-info',
    size: 'phone',
    path: '/source/src-g2/channel/0',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Channel options' }).click();
      await page.getByRole('dialog', { name: 'Channel Information' }).getByRole('button', { name: 'Purge' }).click();
      await page.getByRole('dialog', { name: 'Purge All Messages' }).waitFor();
    },
  },
  ...(['desktop', 'phone'] as const).map((size) => ({
    id: size === 'desktop' ? '10-04-beacons' : '10-13-beacons',
    size,
    path: '/source/src-g2/channel/0/beacons',
    setup: async (page: Page) => {
      await page.getByTestId('beacons-filter-all').click();
      await page.getByTestId(`beacon-offer-${0xa1b2c303}`).getByRole('button', { name: 'Join channel' }).click();
      const sheet = page.getByRole('dialog', { name: 'Join this channel?' });
      await sheet.getByText('in use by "gauntlet"').click();
      await sheet.getByRole('button', { name: 'Replace and join' }).waitFor();
    },
  })),
  // The MQTT mirror, on a DM as the boards draw it (Task 2.4); the TX-disabled and guest states
  // need other fixtures and are checked in Vitest.
  { id: '10-05-read-only', size: 'desktop', path: '/source/src-mqtt/dm/!a1b2c301' },
  { id: '10-14-read-only', size: 'phone', path: '/source/src-mqtt/dm/!a1b2c301' },
  // Task 2.4: the DM, past "Message anyway", replying, with Purge data open (desktop) / the node actions sheet (phone).
  {
    id: '10-01-dm-conversation',
    size: 'desktop',
    path: '/source/src-g2/dm/!a1b2c301',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Message anyway' }).click();
      const theirs = page.locator('[data-message-id]', { hasText: 'Can you run a traceroute to me?' });
      await theirs.hover();
      await theirs.getByRole('button', { name: 'Reply' }).click();
      await page.getByTestId('dm-header').getByRole('button', { name: 'Data' }).click();
      await page.getByRole('button', { name: /^Purge Data/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Purge Data for Kifisia Rooftop' });
      await sheet.getByRole('checkbox', { name: 'Purge All Messages' }).check();
      await sheet.getByRole('checkbox', { name: 'Purge Traceroutes' }).check();
    },
  },
  {
    id: '10-07-dm-conversation',
    size: 'phone',
    path: '/source/src-g2/dm/!a1b2c301',
    setup: async (page) => {
      await page.getByTestId('key-mismatch-warning').waitFor();
      await page.getByRole('button', { name: 'Node actions' }).click();
      await page.getByRole('dialog', { name: /Kifisia Rooftop/ }).getByRole('tab', { name: 'Ask the node' }).waitFor();
    },
  },
  // Task 2.5: message actions, details, translate and the emoji picker, on the Kifisia Rooftop DM.
  {
    id: '10-02-message-details',
    size: 'desktop',
    path: '/source/src-g2/dm/!a1b2c301',
    setup: async (page) => {
      await openDm(page);
      const ours = page.locator('[data-message-id]', { hasText: 'Running one now' });
      await ours.hover();
      await ours.getByRole('button', { name: 'More actions' }).click();
      await ours.getByRole('button', { name: /^Details/ }).click();
      await page.getByRole('complementary', { name: 'Delivery Details' }).getByText('Attempt 2').waitFor();
    },
  },
  {
    id: '10-08-message-actions',
    size: 'phone',
    path: '/source/src-g2/dm/!a1b2c301',
    setup: async (page) => {
      await openDm(page);
      await page.locator('[data-message-id]', { hasText: 'Running one now' }).click({ button: 'right' });
      await page.getByRole('dialog', { name: /^You · / }).waitFor();
    },
  },
  {
    id: '10-09-translate',
    size: 'phone',
    path: '/source/src-g2/dm/!a1b2c301',
    setup: async (page) => {
      await openDm(page);
      await page.locator('textarea').fill('Running one now, should be 2 hops via Halandri, then I will try the Hymettus relay at noon');
      await page.getByRole('button', { name: 'Translate', exact: true }).click();
      const sheet = page.getByRole('dialog', { name: 'Translate Outgoing Message' });
      await sheet.getByRole('button', { name: 'Translate', exact: true }).click();
      await sheet.getByText('LoRa Packet Payload Warning').waitFor();
    },
  },
  {
    id: '10-10-message-details',
    size: 'phone',
    path: '/source/src-g2/dm/!a1b2c301',
    setup: async (page) => {
      await openDm(page);
      await page.locator('[data-message-id]', { hasText: 'Running one now' }).click({ button: 'right' });
      await page.getByRole('dialog', { name: /^You · / }).getByRole('button', { name: /^Details/ }).click();
      await page.getByRole('dialog', { name: 'Delivery Details' }).getByText('Attempt 2').waitFor();
    },
  },
  {
    id: '18-05-emoji-picker',
    size: 'desktop',
    path: '/source/src-g2/dm/!a1b2c301',
    setup: async (page) => {
      await openDm(page);
      const theirs = page.locator('[data-message-id]', { hasText: 'Can you run a traceroute to me?' });
      await theirs.hover();
      await theirs.getByRole('button', { name: 'React', exact: true }).click();
      await page.getByRole('dialog', { name: 'React with an emoji' }).getByRole('button', { name: 'Custom emoji' }).click();
    },
  },
  {
    // The set saved in Appearance replaces the defaults: served for this shot, then the page reloads.
    id: '18-06-emoji-picker',
    size: 'phone',
    path: '/source/src-g2/dm/!a1b2c301',
    setup: async (page) => {
      const saved = [['👍', 'Thumbs up'], ['❤️', 'Heart'], ['😂', 'Laugh'], ['😮', 'Wow'], ['👋', 'Wave']].map(([emoji, title]) => ({ emoji, title }));
      await page.route((url) => url.pathname.endsWith('/api/settings'), (route) =>
        route.fulfill({ json: { ...athensFixture.settings, customTapbackEmojis: JSON.stringify(saved) } }),
      );
      await page.reload();
      await page.waitForLoadState('networkidle');
      await openDm(page);
      await page.locator('[data-message-id]', { hasText: 'Can you run a traceroute to me?' }).click({ button: 'right' });
      await page.getByRole('dialog', { name: /^Kifisia Rooftop · / }).getByRole('button', { name: /Custom/ }).click();
      await page.getByRole('dialog', { name: 'React with an emoji' }).getByRole('button', { name: 'Custom emoji' }).click();
    },
  },
  // Task 2.6: the phone device Home, the DM inbox, and message search.
  { id: 'c-home-e1-home', size: 'phone', path: '/source/src-g2' },
  { id: 'c-home-e3-dms', size: 'phone', path: '/source/src-g2/dms' },
  {
    // Today's filter is a select (DmFilterSelect); the shot shows the inbox with it, not an open sheet.
    id: '10-11-dm-inbox',
    size: 'phone',
    path: '/source/src-g2/dms',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Pin to top of list: Kifisia Rooftop' }).click();
    },
  },
  {
    id: '10-15-search-messages',
    size: 'desktop',
    path: '/source/src-g2/channel/0',
    setup: async (page) => {
      // The board draws the Mac hint; the sidebar reads the platform again when search opens.
      await page.evaluate(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
      await page.getByRole('complementary', { name: 'Station G2' }).getByRole('link', { name: /LongFast/ }).waitFor();
      await page.getByRole('button', { name: /^Search Messages/ }).click();
      await searchRelay(page);
    },
  },
  {
    id: '10-16-search-messages',
    size: 'phone',
    path: '/source/src-g2',
    setup: async (page) => {
      await page.getByRole('link', { name: /Athens Rover/ }).waitFor();
      await page.getByRole('button', { name: /Search Messages/ }).click();
      await searchRelay(page);
    },
  },
  // Task 2.8: Activity (phone tab, empty, and the desktop bell's panel).
  { id: 'c-home-e4-activity', size: 'phone', path: '/source/src-g2/activity' },
  { id: 'c-home-e5-activity-empty', size: 'phone', path: '/source/src-rak/activity' },
  {
    id: 'c-home-e6-desktop-activity',
    size: 'desktop',
    path: '/source/src-g2/channel/0',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Activity, 3 unread' }).click();
      await page.getByRole('dialog', { name: /Activity/ }).getByText(/replied in #LongFast/).waitFor();
    },
  },
  // Task 3.1: the device map, its node peek, the Layers drawer and the neighbour link peek.
  {
    id: 'Main',
    size: 'desktop',
    path: '/source/src-g2/map',
    setup: async (page) => {
      await page.getByRole('list', { name: 'On the map' }).getByRole('button', { name: /Kifisia Rooftop/ }).click();
      await page.getByRole('complementary', { name: 'Kifisia Rooftop' }).waitFor();
    },
  },
  {
    id: 'f2-layers',
    size: 'desktop',
    path: '/source/src-g2/map',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Layers' }).click();
      await page.getByTestId('layers-drawer').getByText('Ducting').waitFor();
    },
  },
  {
    // The board also draws a one-way link's hover card; built one at a time (D9c), the shot shows the peek.
    id: '15-09-neighbour-peek',
    size: 'desktop',
    path: '/source/src-g2/map',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Layers' }).click();
      await page.getByRole('switch', { name: 'Show Neighbor Info' }).click();
      await page.getByTestId('layers-drawer').getByRole('button', { name: 'Close' }).click();
      await page.getByRole('button', { name: 'Hide the node list' }).click();
      await page.locator('path.neighbor-line').first().click({ force: true });
      await page.getByRole('complementary', { name: 'Neighbour link' }).waitFor();
    },
  },
  // Task 3.2: the phone map, its peek sheet, the Layers sheet and the neighbour link sheet.
  {
    id: 'g1-map',
    size: 'phone',
    path: '/source/src-g2/map',
    setup: async (page) => {
      // The board's state: Show Traceroute off (today it defaults on, with its mode banner).
      await page.getByRole('button', { name: 'Turn off Show Traceroute' }).click();
      await page.getByRole('button', { name: 'Node list' }).click();
      await page.getByRole('list', { name: 'On the map' }).getByRole('button', { name: /Kifisia Rooftop/ }).click();
      await page.getByRole('dialog', { name: 'Kifisia Rooftop' }).getByText('Swipe up for the node page').waitFor();
      await mapSettled(page);
    },
  },
  {
    id: 'g2-layers',
    size: 'phone',
    path: '/source/src-g2/map',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Layers' }).click();
      await page.getByRole('dialog', { name: 'Layers' }).getByText('Ducting').waitFor();
    },
  },
  {
    // As 15-09: the board's one-way hover card is built apart (D9c); the shot shows the peek.
    id: '15-21-neighbour-peek',
    size: 'phone',
    path: '/source/src-g2/map',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Layers' }).click();
      const sheet = page.getByRole('dialog', { name: 'Layers' });
      await sheet.getByRole('switch', { name: 'Show Neighbor Info' }).click();
      await sheet.getByRole('button', { name: 'Close' }).click();
      // The link runs past the phone viewport, so a pointer click cannot land on it: send the DOM click to
      // its hit line (the invisible companion after it, NEIGHBOR_LINK_HIT_WEIGHT), which Leaflet handles.
      await page.locator('path.neighbor-line + path').first().dispatchEvent('click');
      await page.getByRole('dialog', { name: /Neighbour link/ }).waitFor();
    },
  },
  // Task 3.3: Nodes, its Columns picker, the filters (desktop panel, phone sheet) and Add node from URL.
  {
    id: 'f3-nodes',
    size: 'desktop',
    path: '/source/src-g2/nodes',
    setup: async (page) => {
      await page.getByRole('button', { name: /Columns/ }).click();
      await page.getByText('Columns · drag to reorder').waitFor();
    },
  },
  { id: 'g3-nodes', size: 'phone', path: '/source/src-g2/nodes' },
  {
    id: '15-10-more-filters',
    size: 'desktop',
    path: '/source/src-g2/nodes',
    setup: async (page) => {
      await page.getByRole('button', { name: /More filters/ }).click();
      await page.getByRole('dialog', { name: /More filters/ }).getByText('Device Role').waitFor();
    },
  },
  {
    id: '15-14-filters',
    size: 'phone',
    path: '/source/src-g2/nodes',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Filters' }).click();
      await page.getByRole('dialog', { name: /Filters/ }).getByText('Device Role').waitFor();
    },
  },
  {
    id: '15-15-add-from-url',
    size: 'phone',
    path: '/source/src-g2/nodes',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Add node from URL' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add node from URL' });
      await dialog.getByRole('textbox').fill('https://meshtastic.org/v/#CgcI5o2q7gUSDkx5Y2FiZXR0dXMgSGlrZXIaBExZQ0gi');
    },
  },
  // Task 3.4: the node page. Kifisia Rooftop, and Athens Rover (a tracked asset) for Position.
  { id: 'f4-node', size: 'desktop', path: '/source/src-g2/node/!a1b2c301', setup: (page) => nodeHeading(page, 'Kifisia Rooftop') },
  {
    id: 'f5-telemetry',
    size: 'desktop',
    path: '/source/src-g2/node/!a1b2c301/telemetry',
    setup: async (page) => {
      await page.getByText(/Battery Level/).first().waitFor();
    },
  },
  { id: 'g4-node', size: 'phone', path: '/source/src-g2/node/!a1b2c301', setup: (page) => nodeHeading(page, 'Kifisia Rooftop') },
  {
    id: 'g5-links',
    size: 'phone',
    path: '/source/src-g2/node/!a1b2c301/links',
    setup: async (page) => {
      await page.getByText(/Last traced/).waitFor();
    },
  },
  {
    id: '15-02-position',
    size: 'desktop',
    path: '/source/src-g2/node/!a1b2c302/position',
    setup: async (page) => {
      await page.getByTestId('asset-playback-bar').waitFor();
    },
  },
  {
    id: '15-03-admin',
    size: 'desktop',
    path: '/source/src-g2/node/!a1b2c301/admin',
    setup: async (page) => {
      await showRenumbering(page);
      await page.getByRole('button', { name: 'Create QR code' }).click();
      await page.getByRole('button', { name: /Copy URL/ }).waitFor();
    },
  },
  {
    id: '15-04-traceroute-history',
    size: 'desktop',
    path: '/source/src-g2/node/!a1b2c301/links',
    setup: async (page) => {
      await page.getByText(/Showing 4 traceroute/).waitFor();
    },
  },
  {
    // The phone boards draw the header collapsed to one bar, as after a scroll.
    id: '15-12-position',
    size: 'phone',
    path: '/source/src-g2/node/!a1b2c302/position',
    setup: async (page) => {
      await page.getByTestId('asset-playback-bar').waitFor();
      await collapseNodeHeader(page);
    },
  },
  {
    id: '15-16-admin',
    size: 'phone',
    path: '/source/src-g2/node/!a1b2c301/admin',
    setup: async (page) => {
      await showRenumbering(page);
      await page.getByRole('button', { name: 'Create QR code' }).click();
      await page.getByRole('button', { name: /Copy URL/ }).waitFor();
      await collapseNodeHeader(page);
    },
  },
  {
    id: '15-17-traceroute-history',
    size: 'phone',
    path: '/source/src-g2/node/!a1b2c301/links',
    setup: async (page) => {
      await page.getByText(/Showing 4 traceroute/).waitFor();
      await collapseNodeHeader(page);
    },
  },
  // Task 3.5: the node menus and dialogs. Boards that draw several menus or dialogs at once are built one
  // at a time (D9c): each shot shows one, and Vitest checks the rest.
  {
    // 15-01 draws the three menus open; the shot shows Data, with its "Who can use these" card.
    id: '15-01-node-menus',
    size: 'desktop',
    path: '/source/src-g2/node/!a1b2c301',
    setup: async (page) => {
      await nodeHeading(page, 'Kifisia Rooftop');
      await page.getByRole('button', { name: 'Data', exact: true }).click();
      await page.getByRole('note', { name: 'Who can use these' }).waitFor();
    },
  },
  {
    // 15-05 draws four dialogs; the shot shows Copy NodeInfo.
    id: '15-05-node-dialogs',
    size: 'desktop',
    path: '/source/src-g2/node/!a1b2c301',
    setup: async (page) => {
      await nodeHeading(page, 'Kifisia Rooftop');
      await page.getByRole('button', { name: 'Data', exact: true }).click();
      await page.getByRole('button', { name: /^Copy NodeInfo/ }).click();
      await page.getByRole('dialog', { name: 'Copy NodeInfo' }).getByText('Incoming').waitFor();
    },
  },
  {
    id: '15-06-identity-merge',
    size: 'desktop',
    path: '/source/src-g2/node/!a1b2c301/admin',
    setup: async (page) => {
      await showRenumbering(page);
      await page.getByRole('button', { name: /Merge history…/ }).click();
      await page.getByRole('dialog', { name: 'Merge node history' }).getByText('Rows moved:').waitFor();
    },
  },
  { id: '15-11-node-menus', size: 'phone', path: '/source/src-g2/node/!a1b2c301', setup: (page) => openNodeTile(page, 'Organise') },
  {
    id: '15-18-node-dialogs',
    size: 'phone',
    path: '/source/src-g2/node/!a1b2c301',
    setup: async (page) => {
      await openNodeTile(page, 'Data');
      await page.getByRole('button', { name: /^Purge Data/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Purge Data for Kifisia Rooftop' });
      await sheet.getByRole('checkbox', { name: 'Purge All Messages' }).check();
      await sheet.getByRole('checkbox', { name: 'Purge Traceroutes' }).check();
    },
  },
  {
    id: '15-19-identity-merge',
    size: 'phone',
    path: '/source/src-g2/node/!a1b2c301',
    setup: async (page) => {
      await serveRenumbering(page);
      await openNodeTile(page, 'Data');
      await page.getByRole('button', { name: /^Merge history…/ }).click();
      await page.getByRole('dialog', { name: 'Merge node history' }).getByText('Rows moved:').waitFor();
    },
  },
  { id: '15-22-data-menu', size: 'phone', path: '/source/src-g2/node/!a1b2c301', setup: (page) => openNodeTile(page, 'Data') },
  {
    id: '15-25-request-telemetry',
    size: 'phone',
    path: '/source/src-g2/node/!a1b2c301',
    setup: async (page) => {
      await openNodeTile(page, 'Ask the node');
      await page.getByRole('button', { name: /^Request Telemetry/ }).click();
      await page.getByRole('dialog', { name: 'Request Telemetry' }).waitFor();
    },
  },
  // Task 3.6: map editing. Boards drawing several things at once are built one at a time (D9c).
  {
    id: '15-07-waypoint-editor',
    size: 'desktop',
    path: '/source/src-g2/map',
    setup: async (page) => {
      await openMapMenu(page, 'Add waypoint here');
      const sheet = page.getByRole('dialog', { name: 'New waypoint' });
      await sheet.getByLabel('Name (≤29 bytes)').fill('Trailhead');
      await sheet.getByLabel(/^Rebroadcast every/).fill('30');
      await sheet.getByRole('combobox', { name: 'Shape' }).selectOption('circle');
    },
  },
  {
    // 15-08 also draws the marker form and the delete confirm; the shot shows the menu.
    id: '15-08-map-menu',
    size: 'desktop',
    path: '/source/src-g2/map',
    setup: (page) => openMapMenu(page),
  },
  {
    id: '15-13-waypoint-editor',
    size: 'phone',
    path: '/source/src-g2/map',
    setup: async (page) => {
      await openMapMenu(page, 'Add waypoint here');
      await page.getByRole('dialog', { name: 'New waypoint' }).getByLabel(/^Rebroadcast every/).fill('30');
    },
  },
  { id: '15-20-long-press-menu', size: 'phone', path: '/source/src-g2/map', setup: (page) => openMapMenu(page) },
  {
    id: '15-23-delete-waypoint',
    size: 'phone',
    path: '/source/src-g2/map',
    setup: async (page) => {
      await openTrailhead(page, 'Delete…');
      await page.getByRole('dialog', { name: 'Delete waypoint “Trailhead”?' }).waitFor();
    },
  },
  {
    id: '15-24-geofence',
    size: 'phone',
    path: '/source/src-g2/map',
    setup: async (page) => {
      await openTrailhead(page, 'Edit');
      await page.getByRole('dialog', { name: 'Edit waypoint' }).getByRole('button', { name: /^Geofence/ }).click();
      await page.getByRole('dialog', { name: 'Geofence' }).getByRole('button', { name: 'Done' }).waitFor();
    },
  },
  {
    id: '15-26-local-marker',
    size: 'phone',
    path: '/source/src-g2/map',
    setup: async (page) => {
      await openMapMenu(page, 'Add local marker here');
      await page.getByRole('dialog', { name: 'New local marker' }).getByLabel('Label').fill('Site B');
    },
  },
  // Task 4.1: the Overview. Task 4.3 adds 5-08's Analysis frame (Tools, Time, Layers, the chips, the inspect hint).
  { id: 'f6-overview', size: 'desktop', path: '/overview/map' },
  { id: '5-07-overview-home', size: 'phone', path: '/overview' },
  {
    id: '5-08-overview-map',
    size: 'phone',
    path: '/overview/map',
    setup: (page) => presetAnalysis(page, { traceroutes: ON_24H, neighbors: ON_24H }),
  },
  // Task 4.2: Analysis on the Overview map (desktop). Today's Map Analysis config is preset as a returning user has it.
  {
    id: '5-01-overview-analysis',
    size: 'desktop',
    path: '/overview/map',
    setup: async (page) => {
      await presetAnalysis(page, { traceroutes: ON_24H, neighbors: ON_24H, hopShading: { enabled: true, lookbackHours: null } });
      await page.locator('.leaflet-marker-icon', { hasText: 'KFR' }).dispatchEvent('click');
      await page.getByTestId('analysis-inspector').getByText('Traceroute Links').waitFor();
    },
  },
  {
    id: '5-02-layers-analysis',
    size: 'desktop',
    path: '/overview/analysis',
    setup: async (page) => {
      await presetAnalysis(page, { traceroutes: ON_24H, neighbors: ON_24H });
      // Analysis opens with Layers closed (#6365): open it as a user does.
      await page.getByRole('button', { name: /^Layers/ }).click();
      const drawer = page.getByTestId('layers-drawer');
      await drawer.getByRole('button', { name: /^Traceroute filters/ }).click();
      await drawer.getByText('Min occurrences').waitFor();
    },
  },
  {
    id: '5-03-time-trails',
    size: 'desktop',
    path: '/overview/map',
    setup: async (page) => {
      await presetAnalysis(page, { trails: { enabled: true, lookbackHours: 6 } }, { timeSlider: { enabled: true } });
      await page.locator('.leaflet-trails-pane path.leaflet-interactive').first().dispatchEvent('click');
      await page.getByTestId('analysis-inspector').getByText('Position Trail').waitFor();
    },
  },
  {
    // 5-04 draws the Tools menu over the open Link Profile drawer.
    id: '5-04-link-profile',
    size: 'desktop',
    path: '/overview/map',
    setup: async (page) => {
      await openTools(page, 'Link Profile');
      const drawer = page.getByTestId('link-profile-drawer');
      await drawer.waitFor();
      // A and B: two clicks on the map, clear of the legend and the drawer; the fixture serves the terrain.
      const map = page.locator('.leaflet-container');
      const box = (await map.boundingBox())!;
      await map.click({ position: { x: box.width * 0.45, y: box.height * 0.3 } });
      await map.click({ position: { x: box.width * 0.75, y: box.height * 0.45 } });
      await drawer.getByText('Margin', { exact: true }).waitFor();
      await openTools(page);
    },
  },
  {
    id: '5-05-site-planner',
    size: 'desktop',
    path: '/overview/map',
    setup: async (page) => {
      await page.route((url) => url.pathname.endsWith('/api/sources/src-g2/markers'), (route) =>
        route.fulfill({ json: { success: true, data: [CANDIDATE_SITE] } }),
      );
      await page.reload();
      await page.waitForLoadState('networkidle');
      await page.locator('.leaflet-localMarkers-pane .leaflet-marker-icon').dispatchEvent('click');
      await page.getByText('Candidate site').waitFor();
      await page.getByRole('button', { name: /^Layers/ }).click();
      await page.getByTestId('layers-drawer').getByRole('switch', { name: 'GNSS DOP' }).click();
      await page.getByRole('button', { name: /^Layers/ }).click();
      await openTools(page, 'Site Planner');
      await page.getByText('Predict coverage').waitFor();
    },
  },
  {
    id: '5-06-route-segment',
    size: 'desktop',
    path: '/overview/map',
    setup: async (page) => {
      await presetAnalysis(page, { traceroutes: ON_24H });
      // A node first, so its segments carry a direction.
      await page.locator('.leaflet-marker-icon', { hasText: 'KFR' }).dispatchEvent('click');
      await page.getByTestId('analysis-inspector').getByText('Traceroute Links').waitFor();
      await page.locator('.leaflet-paths-pane path.leaflet-interactive').first().dispatchEvent('click');
      await page.getByTestId('analysis-inspector').getByText('Route Segment').waitFor();
      await page.getByTestId('analysis-inspector').getByText(/^\d+ m$/).first().waitFor();
    },
  },
  // Task 4.3: Analysis on the phone. The Tools and Layers sheets, the docked inspector, Link Profile and Site Planner / GNSS DOP.
  {
    // 5-09 draws Link Profile chosen: picked, then the sheet opened again over its drawer.
    id: '5-09-tools-time',
    size: 'phone',
    path: '/overview/map',
    setup: async (page) => {
      await presetAnalysis(page, {}, { timeSlider: { enabled: true } });
      await openPhoneSheet(page, 'Tools');
      await page.getByRole('dialog', { name: 'Tools' }).getByRole('radio', { name: 'Link Profile' }).click();
      await page.getByTestId('link-profile-drawer').waitFor();
      await openPhoneSheet(page, 'Time');
    },
  },
  {
    id: '5-10-inspector-sheet',
    size: 'phone',
    path: '/overview/map',
    setup: async (page) => {
      await presetAnalysis(page, { neighbors: ON_24H });
      await page.locator('.leaflet-neighbors-pane path.leaflet-interactive').first().dispatchEvent('click');
      await page.getByTestId('analysis-inspector').getByText('View terrain profile').waitFor();
    },
  },
  {
    id: '5-11-link-profile-sheet',
    size: 'phone',
    path: '/overview/map',
    setup: async (page) => {
      await openPhoneSheet(page, 'Tools');
      await page.getByRole('dialog', { name: 'Tools' }).getByRole('radio', { name: 'Link Profile' }).click();
      const drawer = page.getByTestId('link-profile-drawer');
      await drawer.waitFor();
      // A and B: two taps on the map above the sheet; the fixture serves the terrain.
      const map = page.locator('.leaflet-container');
      const box = (await map.boundingBox())!;
      await map.click({ position: { x: box.width * 0.3, y: box.height * 0.15 } });
      await map.click({ position: { x: box.width * 0.7, y: box.height * 0.3 } });
      await drawer.getByText('Margin', { exact: true }).waitFor();
    },
  },
  {
    id: '5-12-layers-sheet',
    size: 'phone',
    path: '/overview/map',
    setup: async (page) => {
      await presetAnalysis(page, { traceroutes: ON_24H, neighbors: ON_24H });
      await openPhoneSheet(page, 'Layers');
    },
  },
  {
    id: '5-13-planner-dop-sheet',
    size: 'phone',
    path: '/overview/map',
    setup: async (page) => {
      await openPhoneSheet(page, 'Layers');
      const layers = page.getByRole('dialog', { name: 'Layers' });
      await layers.getByRole('switch', { name: 'GNSS DOP' }).click();
      await layers.getByRole('button', { name: 'Close' }).click();
      await openPhoneSheet(page, 'Tools');
      await page.getByRole('dialog', { name: 'Tools' }).getByRole('radio', { name: 'Site Planner' }).click();
      await page.getByText('Predict coverage').waitFor();
      await page.getByText('GNSS DOP overlay').waitFor();
    },
  },
  // Task 4.4: Overview › Reports — the list, Mesh Issues (today's parts, sections preset open), Coverage.
  { id: '6-01-reports-list', size: 'desktop', path: '/overview/reports' },
  { id: '6-08-reports-list', size: 'phone', path: '/overview/reports' },
  {
    id: '6-02-mesh-issues',
    size: 'desktop',
    path: '/overview/reports/mesh-issues',
    setup: async (page) => {
      await presetMeshIssues(page, ['B1_router_cluster', 'B3_asymmetric_link', 'C2_over_broadcasting'], { includeDismissed: true });
      await showClusterDetails(page);
    },
  },
  {
    // The router cluster's finding sheet over the list, its map shown, as the board draws it.
    id: '6-09-mesh-issues',
    size: 'phone',
    path: '/overview/reports/mesh-issues',
    setup: async (page) => {
      await presetMeshIssues(page, ['B1_router_cluster'], {});
      await page.getByRole('list', { name: 'B1 Router cluster' }).getByText('Cluster of 2').click();
      const sheet = page.getByRole('dialog');
      await sheet.getByRole('button', { name: 'Show map' }).click();
      await sheet.locator('.leaflet-container').waitFor();
    },
  },
  {
    id: '6-15-mesh-issues-filters',
    size: 'phone',
    path: '/overview/reports/mesh-issues',
    setup: async (page) => {
      await presetMeshIssues(page, [], { includeDismissed: true, tiers: ['B'] });
      await page.getByRole('button', { name: 'Filters · 2' }).click();
      await page.getByRole('dialog', { name: 'Filters' }).getByText('Station G2').waitFor();
    },
  },
  {
    // The linked live survey (Kifisia walk) applied, the receivers list open as the board draws it.
    id: '6-03-coverage',
    size: 'desktop',
    path: '/overview/reports/coverage?report=coverage&sender=!a1b2c302&survey=6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Stop survey' }).waitFor();
      await page.getByText('Distance vs SNR (direct receptions)').waitFor();
      await page.getByRole('button', { name: 'All receivers' }).click();
      await page.getByRole('textbox', { name: 'Search receivers' }).waitFor();
    },
  },
  {
    id: '6-10-coverage',
    size: 'phone',
    path: '/overview/reports/coverage?report=coverage&sender=!a1b2c302',
    setup: async (page) => {
      await page.getByText('Distance vs SNR (direct receptions)').waitFor();
    },
  },
  // Task 4.5: Traceroute Explorer, Solar, ok_to_mqtt and NodeInfo Enrichment.
  {
    id: '6-04-traceroute-explorer',
    size: 'desktop',
    path: '/overview/reports/traceroute-explorer',
    setup: async (page) => {
      // Station G2 → Kifisia Rooftop: open the pair and select its newest run.
      const pair = page.getByTestId('explorer-pair-row').filter({ hasText: 'KIF' });
      await pair.click();
      await page.locator('[data-testid="explorer-pair-row"]:has-text("KIF") + tr').click();
      await page.getByTestId('traceroute-explorer-detail').waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  },
  {
    id: '6-11-traceroute-explorer',
    size: 'phone',
    path: '/overview/reports/traceroute-explorer',
    setup: async (page) => {
      await page.getByTestId('explorer-pair-item').first().getByRole('button').click();
      await page.getByRole('dialog').getByTestId('traceroute-explorer-detail').waitFor();
    },
  },
  ...(['desktop', 'phone'] as const).map((size) => ({
    id: size === 'desktop' ? '6-05-solar' : '6-12-solar',
    size,
    path: '/overview/reports/solar',
    setup: async (page: Page) => {
      await page.getByRole('button', { name: 'Run analysis' }).click();
      await page.getByRole('button', { name: 'Run forecast' }).click();
      await page.getByText('Solar Forecast').waitFor();
      await page.getByRole('button', { name: /Glyfada Beach/ }).first().click();
      await page.locator('.recharts-surface').first().waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  })),
  {
    id: '6-06-mqtt-violations',
    size: 'desktop',
    path: '/overview/reports/mqtt-violations',
    setup: async (page) => {
      await page.getByRole('checkbox', { name: 'Include unproven (unreadable bit)' }).check();
      await page.getByRole('button', { name: 'Run report' }).click();
      await page.getByText('Athens MQTT gw').click();
      await page.getByText('Nikos T-Echo').waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  },
  {
    id: '6-13-mqtt-violations',
    size: 'phone',
    path: '/overview/reports/mqtt-violations',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Filters' }).click();
      const filters = page.getByRole('dialog', { name: 'Filters' });
      await filters.getByRole('checkbox', { name: 'Include unproven (unreadable bit)' }).check();
      await filters.getByRole('button', { name: 'Close' }).click();
      await page.getByRole('button', { name: 'Run report' }).click();
      await page.getByTestId('mqtt-gateway-item').first().getByRole('button').click();
      await page.getByRole('dialog').getByText('Nikos T-Echo').waitFor();
    },
  },
  {
    id: '6-07-nodeinfo-enrichment',
    size: 'desktop',
    path: '/overview/reports/nodeinfo-enrichment',
    setup: async (page) => {
      await page.getByRole('checkbox', { name: 'Also push to device NodeDB' }).check();
      await page.getByText('Marousi Mobile').click();
      await page.getByRole('dialog', { name: 'Copy NodeInfo' }).getByRole('button', { name: 'Confirm' }).waitFor();
    },
  },
  {
    id: '6-14-nodeinfo-enrichment',
    size: 'phone',
    path: '/overview/reports/nodeinfo-enrichment',
    setup: async (page) => {
      await page.getByRole('checkbox', { name: 'Also push to device NodeDB' }).check();
    },
  },
  // Task 4.6: Overview › Messages and its export.
  {
    id: '7-01-messages',
    size: 'desktop',
    path: '/overview/messages',
    setup: async (page) => {
      await page.getByTestId('feed-row').filter({ hasText: 'Anyone hearing the Hymettus relay' }).getByRole('button', { name: 'heard by 3' }).click();
      await page.getByRole('complementary', { name: 'Reception details' }).waitFor();
    },
  },
  {
    id: '7-02-export-messages',
    size: 'desktop',
    path: '/overview/messages',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Export' }).click();
      await page.getByRole('dialog', { name: 'Export messages' }).waitFor();
    },
  },
  {
    // The board shows All channels, with a channel tag on each message (s7n2).
    id: '7-06-messages',
    size: 'phone',
    path: '/overview/messages',
    setup: async (page) => {
      await page.getByRole('combobox', { name: 'Channel' }).selectOption('__all__');
      await page.getByTestId('feed-row').filter({ hasText: 'Anyone hearing the Hymettus relay' }).first().click();
      await page.getByRole('dialog', { name: 'Reception details' }).waitFor();
    },
  },
  { id: '7-09-export-messages', size: 'phone', path: '/overview/messages/export' },
  // Task 4.7: Overview › Telemetry and Packets, the pop-out window, an MQTT device's receptions.
  {
    // The board draws the Temperature card's menu open.
    id: '7-03-telemetry-graphs',
    size: 'desktop',
    path: '/overview/telemetry',
    setup: async (page) => {
      const card = page.getByTestId('combined-telemetry-chart').filter({ has: page.getByRole('heading', { name: /^Temperature/ }) });
      await card.getByRole('button', { name: 'Chart actions' }).click();
      await page.getByRole('menu').waitFor();
    },
  },
  {
    id: '7-04-telemetry-latest',
    size: 'desktop',
    path: '/overview/telemetry',
    setup: async (page) => {
      await page.getByRole('tab', { name: 'Latest' }).click();
      await page.getByRole('region', { name: 'Station G2' }).waitFor();
    },
  },
  {
    id: '7-05-packets',
    fixtures: captureOn,
    size: 'desktop',
    path: '/overview/packets',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Filters' }).click();
      await page.getByRole('row').filter({ hasText: 'Hearing you direct from Marousi' }).first().click();
      await page.getByRole('complementary', { name: 'Raw packet #4821' }).waitFor();
    },
  },
  {
    id: '7-07-telemetry',
    size: 'phone',
    path: '/overview/telemetry',
    setup: async (page) => {
      await page.getByRole('heading', { name: /^Battery Level/ }).waitFor();
    },
  },
  {
    // The board draws the filter sheet open over the list.
    id: '7-08-packets',
    fixtures: captureOn,
    size: 'phone',
    path: '/overview/packets',
    setup: async (page) => {
      await page.getByTestId('packet-row').first().waitFor();
      await page.getByRole('button', { name: 'Filters' }).click();
      await page.getByRole('dialog', { name: 'Filters' }).waitFor();
    },
  },
  {
    id: '18-01-packets-popout',
    fixtures: captureOn,
    size: 'desktop',
    path: '/packet-monitor',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Filters' }).click();
      await page.getByRole('row').filter({ hasText: 'Hearing you direct from Marousi' }).first().click();
      await page.getByRole('complementary', { name: 'Raw packet #4821' }).waitFor();
    },
  },
  {
    id: '18-02-packets-popout',
    fixtures: captureOn,
    size: 'phone',
    path: '/packet-monitor',
    setup: async (page) => {
      await page.getByTestId('packet-row').first().waitFor();
    },
  },
  {
    // Five of the six gateways picked (the board's "5 of 6"), then the first packet's receptions.
    id: '18-03-mqtt-receptions',
    size: 'desktop',
    path: '/source/src-mqtt/packetmonitor',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Filters' }).click();
      const gateways = page.getByRole('group', { name: 'Gateways' });
      await gateways.getByRole('button', { name: 'Select all' }).click();
      await gateways.getByRole('checkbox', { name: /Glyfada Beach/ }).uncheck();
      await page.getByRole('button', { name: '4 Receptions' }).first().click();
      await page.getByRole('complementary', { name: 'Packet Detail' }).getByText('Kifisia Rooftop').waitFor();
    },
  },
  {
    id: '18-04-mqtt-receptions',
    size: 'phone',
    path: '/source/src-mqtt/packetmonitor',
    setup: async (page) => {
      await page.getByTestId('packet-row').filter({ hasText: 'Marousi Mobile' }).click();
      await page.getByRole('dialog', { name: 'Packet Detail' }).getByText('Kifisia Rooftop').waitFor();
    },
  },
  // Task 4.8: Users (admins only) and the Audit log (audit:read), install-wide.
  {
    id: 'o4-users',
    fixtures: usersFixtures,
    size: 'desktop',
    path: '/overview/users',
    setup: async (page) => {
      await openUserRow(page, 'nikos');
      await page.getByRole('tab', { name: 'Permissions' }).click();
      await page.getByRole('button', { name: /^Node Details & DM on Station G2: / }).waitFor();
    },
  },
  {
    id: '13-13-manage-user',
    fixtures: usersFixtures,
    size: 'desktop',
    path: '/overview/users',
    setup: async (page) => {
      await openUserRow(page, 'Field team');
      await page.getByRole('tabpanel', { name: 'Account' }).waitFor();
    },
  },
  {
    id: '13-18-users',
    fixtures: usersFixtures,
    size: 'phone',
    path: '/overview/users',
    setup: async (page) => {
      await openUserRow(page, 'Field team');
      await page.getByRole('dialog', { name: 'Field team' }).getByRole('button', { name: 'Make Admin' }).waitFor();
    },
  },
  {
    id: 'q4-permissions',
    fixtures: usersFixtures,
    size: 'phone',
    path: '/overview/users',
    setup: async (page) => {
      await openUserRow(page, 'nikos');
      await page.getByRole('dialog', { name: 'nikos' }).getByRole('button', { name: /^Permissions/ }).click();
      await page.getByRole('group', { name: 'Node Details & DM' }).waitFor();
    },
  },
  {
    id: 'o5-audit',
    fixtures: usersFixtures,
    size: 'desktop',
    path: '/overview/audit',
    setup: async (page) => {
      await page.getByRole('row').filter({ hasText: 'settings_updated' }).click();
      await page.locator('pre').filter({ hasText: 'maxNodeAgeHours' }).waitFor();
    },
  },
  {
    id: '16-03-audit-log',
    fixtures: usersFixtures,
    size: 'phone',
    path: '/overview/audit',
    setup: async (page) => {
      await page.getByTestId('audit-row').first().waitFor();
      await page.getByRole('button', { name: /^Filters/ }).click();
      await page.getByRole('dialog', { name: 'Filters' }).waitFor();
    },
  },
  {
    id: '16-08-audit-entry',
    fixtures: usersFixtures,
    size: 'phone',
    path: '/overview/audit',
    setup: async (page) => {
      await page.getByTestId('audit-row').first().click();
      await page.getByRole('dialog', { name: 'settings_updated' }).waitFor();
    },
  },
  // Task 5.2: the device settings frame, its list and the Device / Modules indexes.
  // Station G2's device configuration; the Pinned group shows from the user's pins (Task 5.4 adds pinning).
  // Task 5.3: with a LoRa edit queued, the list shows the one-line save bar.
  {
    id: 'b-set-p1-list',
    size: 'phone',
    path: '/source/src-g2/settings/lora',
    fixtures: PINS,
    setup: async (page) => {
      await stepHops(page);
      await page.getByTestId('settings-back').click();
      await page.getByRole('region', { name: 'Unsaved radio changes' }).getByText('1 unsaved change').waitFor();
    },
  },
  { id: '12-06-device-index', size: 'desktop', path: '/source/src-g2/settings/device', fixtures: PINS },
  { id: '12-22-device-index', size: 'phone', path: '/source/src-g2/settings/device', fixtures: deviceConfigFixtures },
  { id: 'b-set-d2-modules', size: 'desktop', path: '/source/src-g2/settings/modules', fixtures: PINS },
  { id: '12-07-modules-index', size: 'desktop', path: '/source/src-g2/settings/modules', fixtures: PINS },
  { id: 'b-set-p4-modules', size: 'phone', path: '/source/src-g2/settings/modules', fixtures: deviceConfigFixtures },
  // Task 5.3: LoRa, the radio save bar and Review. Station G2 holds Medium Fast here, so the edit reads as on the boards.
  { id: 'b-set-d1-lora', size: 'desktop', path: '/source/src-g2/settings/lora', fixtures: MEDIUM_FAST, setup: queueLoraAndDevice },
  {
    id: 'b-set-d3-review',
    size: 'desktop',
    path: '/source/src-g2/settings/lora',
    fixtures: MEDIUM_FAST,
    setup: async (page) => {
      await queueLoraAndDevice(page);
      await page.getByRole('region', { name: 'Unsaved radio changes' }).getByRole('button', { name: 'Review' }).click();
      await page.getByRole('dialog', { name: 'Review changes' }).waitFor();
    },
  },
  // Task 5.4: ⌘, settings search over Node display, with the user's pins in the list.
  {
    id: 'b-set-d4-search',
    size: 'desktop',
    path: '/source/src-g2/settings/node-display',
    fixtures: PINS,
    setup: async (page) => {
      // The board draws the Mac hint in the sidebar and the dialog; the sidebar reads the platform as it
      // renders, so set it before the page's scripts run and load the page again.
      await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
      await page.reload();
      await page.getByRole('heading', { level: 1, name: 'Node Display' }).waitFor();
      await page.keyboard.press('Meta+Comma');
      const dialog = page.getByRole('dialog', { name: 'Search settings' });
      await dialog.getByRole('combobox', { name: 'Search settings' }).fill('hop');
      await dialog.getByRole('group', { name: 'Station G2' }).waitFor();
    },
  },
  {
    id: 'b-set-p2-lora',
    size: 'phone',
    path: '/source/src-g2/settings/lora',
    fixtures: MEDIUM_FAST,
    setup: async (page) => {
      await pickLongFast(page);
      await stepHops(page);
      await page.getByRole('region', { name: 'Unsaved radio changes' }).waitFor();
    },
  },
  {
    // US, where Short Turbo is legal on 2.7.15 (EU_868 hides it, as today).
    id: 'b-set-p3-sheet',
    size: 'phone',
    path: '/source/src-g2/settings/lora',
    fixtures: { ...deviceConfigFixtures, ...g2deviceConfigWith({ modemPreset: 4, region: 1 }) },
    setup: async (page) => {
      await pickLongFast(page);
      await page.getByRole('button', { name: 'Modem Preset' }).click();
      await page.getByRole('dialog', { name: 'Modem Preset' }).waitFor();
    },
  },
  // Task 5.5: Identity, Channels (list, a channel, Share and import) and Security.
  { id: '12-05-identity', size: 'desktop', path: '/source/src-g2/settings/identity', fixtures: PINS, setup: renameShort },
  { id: '12-21-identity', size: 'phone', path: '/source/src-g2/settings/identity', fixtures: PINS, setup: renameShort },
  { id: '12-01-channels', size: 'desktop', path: '/source/src-g2/settings/channels', fixtures: CHANNELS, setup: reorderAthens },
  { id: '12-14-channels', size: 'phone', path: '/source/src-g2/settings/channels', fixtures: CHANNELS, setup: reorderAthens },
  {
    id: '12-02-channel-edit',
    size: 'desktop',
    path: '/source/src-g2/settings/channels/2',
    fixtures: CHANNELS,
    setup: async (page) => {
      await page.getByLabel('Location Precision (bits)').fill('13');
      await page.getByRole('region', { name: 'Unsaved channel changes' }).waitFor();
    },
  },
  {
    id: '12-15-channel-edit',
    size: 'phone',
    path: '/source/src-g2/settings/channels/2',
    fixtures: CHANNELS,
    setup: async (page) => {
      await page.getByRole('switch', { name: 'Uplink Enabled' }).click();
      await page.getByRole('region', { name: 'Unsaved channel changes' }).waitFor();
    },
  },
  {
    id: '12-03-share-import',
    size: 'desktop',
    path: '/source/src-g2/settings/channels/share',
    fixtures: CHANNELS,
    setup: async (page) => {
      // Hold the import's reply so the page stays on its first step for the screenshot. A fixture handler
      // cannot do this: fixtureApi answers synchronously, so a pending promise went out as `{}` at once and
      // the page moved on to Syncing, sometimes before the wait below saw "Sending" (the flake).
      await page.route('**/api/channels/import-config', () => {});
      await page.getByLabel('Meshtastic Configuration URL').fill('https://meshtastic.org/e/#CgcSAQE6AggNEg8IATgDQANIAVAeaAHABgE');
      await page.getByRole('button', { name: 'Decode URL' }).click();
      await page.getByRole('button', { name: 'Import Selected' }).click();
      await page.getByText('Sending configuration to device...').waitFor();
    },
  },
  { id: '12-16-share-qr', size: 'phone', path: '/source/src-g2/settings/channels/share', fixtures: CHANNELS },
  { id: '12-04-security', size: 'desktop', path: '/source/src-g2/settings/security', fixtures: SECURITY, setup: (page) => confirmPolicy(page, 'desktop', 'Strict') },
  {
    id: '12-17-security',
    size: 'phone',
    path: '/source/src-g2/settings/security',
    fixtures: SECURITY,
    setup: async (page) => {
      await page.getByRole('switch', { name: 'Debug Log API Enabled' }).click();
      await page.getByRole('region', { name: 'Unsaved radio changes' }).waitFor();
    },
  },
  { id: '12-26-security-strict', size: 'phone', path: '/source/src-g2/settings/security', fixtures: SECURITY, setup: (page) => confirmPolicy(page, 'phone', 'Strict') },
  { id: '18-07-security-balanced', size: 'desktop', path: '/source/src-g2/settings/security', fixtures: SECURITY, setup: (page) => confirmPolicy(page, 'desktop', 'Balanced') },
  { id: '18-08-security-balanced', size: 'phone', path: '/source/src-g2/settings/security', fixtures: SECURITY, setup: (page) => confirmPolicy(page, 'phone', 'Balanced') },
  // Task 5.7: Maintenance (the page, its Backup and Danger zone sheets) and Firmware (today's OTA wizard, stopped mid-flash).
  {
    id: '12-08-maintenance',
    size: 'desktop',
    path: '/source/src-g2/settings/maintenance',
    fixtures: MAINTENANCE(),
    setup: async (page) => {
      await reloadFromRadio(page);
      await openRestore(page);
    },
  },
  { id: '12-18-maintenance', size: 'phone', path: '/source/src-g2/settings/maintenance', fixtures: MAINTENANCE(), setup: reloadFromRadio },
  { id: '12-27-restore-confirm', size: 'phone', path: '/source/src-g2/settings/maintenance', fixtures: MAINTENANCE(), setup: openRestore },
  { id: '12-28-purge-confirm', size: 'phone', path: '/source/src-g2/settings/maintenance', fixtures: MAINTENANCE(), setup: openPurge },
  { id: '12-10-danger-confirm', size: 'desktop', path: '/source/src-g2/settings/maintenance/danger', fixtures: MAINTENANCE(), setup: openPurge },
  {
    id: '12-09-firmware-update',
    size: 'desktop',
    path: '/source/src-g2/settings/maintenance/firmware',
    fixtures: { ...MAINTENANCE(), ...flashFailed },
    setup: (page) => page.getByRole('button', { name: /Retry Flash/ }).waitFor(),
  },
  {
    id: '12-19-firmware',
    size: 'phone',
    path: '/source/src-g2/settings/maintenance/firmware',
    fixtures: { ...MAINTENANCE(), ...flashFailed },
    setup: (page) => page.getByRole('button', { name: /Retry Flash/ }).waitFor(),
  },
  // Task 5.8: the In MeshMonitor pages (saved as you go), the bridge setup (its own Save) and You › Notifications.
  {
    id: 'b-set-d5-notifications',
    size: 'desktop',
    path: '/source/src-g2/settings/notifications',
    fixtures: MESHMONITOR(),
    setup: async (page) => {
      await page.getByRole('switch', { name: 'Emoji Reactions' }).click();
      await page.getByText('Saved').first().waitFor();
    },
  },
  // Task 6.1: You › Sign-in & security, two-factor setup, passkeys, passkey-only, API Token, Change password.
  { id: 'r1-you-security', size: 'desktop', path: '/you/security', fixtures: accountFixtures() },
  { id: 's4-security', size: 'phone', path: '/you/security', fixtures: accountFixtures() },
  { id: 'b-set-p5-you', size: 'phone', path: '/you' },
  {
    id: '11-03-set-up-two-factor',
    size: 'desktop',
    path: '/you/security',
    fixtures: accountFixtures({ mfa: false }),
    setup: async (page) => {
      await page.getByRole('button', { name: 'Enable Two-Factor Authentication' }).click();
      await page.getByLabel('Verification Code').fill('482913');
    },
  },
  {
    id: '11-10-set-up-two-factor',
    size: 'phone',
    path: '/you/security',
    fixtures: accountFixtures({ mfa: false }),
    setup: async (page) => {
      await page.getByRole('button', { name: 'Enable Two-Factor Authentication' }).click();
      await page.getByLabel('Verification Code').fill('4829');
    },
  },
  // Built one at a time (D9c): the only admin's DISABLE step; 11-12 shows the codes.
  { id: '11-04-passkey-only', size: 'desktop', path: '/you/security', fixtures: onlyAdminFixtures(), setup: (page) => turnOffPasswordSignIn(page, 'confirm') },
  { id: '11-12-passkey-only', size: 'phone', path: '/you/security', fixtures: accountFixtures(), setup: (page) => turnOffPasswordSignIn(page, 'codes') },
  {
    // The just-generated reveal; the Revoke confirm and the after-revoke row are one tap away (D9c).
    id: '11-05-api-token',
    size: 'desktop',
    path: '/you/token',
    fixtures: accountFixtures({ token: false }),
    setup: async (page) => {
      await page.getByRole('button', { name: /Generate API Token/ }).click();
      await page.getByText('Token Generated!').waitFor();
    },
  },
  {
    id: '11-13-api-token',
    size: 'phone',
    path: '/you/token',
    fixtures: accountFixtures({ token: false }),
    setup: async (page) => {
      await page.getByRole('button', { name: /Generate API Token/ }).click();
      await page.getByText('Token Generated!').waitFor();
    },
  },
  {
    // From Sign-in & security, with today's mismatch error; the forced form is the same without Current and Cancel.
    id: '11-06-change-password',
    size: 'desktop',
    path: '/you/password',
    fixtures: accountFixtures(),
    setup: async (page) => {
      await page.getByLabel('Current Password').fill('old-password');
      await page.getByLabel('New Password', { exact: true }).fill('brand-new-pass');
      await page.getByLabel('Confirm New Password').fill('brand-new-pas');
      await page.getByRole('button', { name: 'Change Password' }).click();
      await page.getByText('New passwords do not match').waitFor();
    },
  },
  {
    // The last passkey with password sign-in off: today's LAST_PASSKEY refusal, the sheet still open.
    id: '11-11-passkeys',
    size: 'phone',
    path: '/you/security',
    fixtures: PASSWORD_OFF,
    setup: async (page) => {
      await page.getByTestId('passkey-row').getByRole('button', { name: 'Delete' }).click();
      await page.getByRole('dialog', { name: 'Delete this passkey?' }).getByRole('button', { name: 'Delete' }).click();
      await page.getByText(/This is your only passkey/).waitFor();
      await page.waitForTimeout(400); // the toast's 0.3 s slide-in
    },
  },
  // Task 6.2: the sign-in page (anonymous viewing off), its two-factor step and the recovery-code step.
  { id: '11-01-sign-in', size: 'desktop', path: '/', init: noPasskeyAutofill, fixtures: signInFixtures(), setup: (page) => fillSignIn(page) },
  {
    id: '11-07-sign-in',
    size: 'phone',
    path: '/',
    init: noPasskeyAutofill,
    fixtures: signInFixtures({ login: 'rate-limited' }),
    setup: async (page) => {
      await fillSignIn(page);
      await page.getByRole('button', { name: 'Login', exact: true }).click();
      await page.getByRole('alert').waitFor();
    },
  },
  {
    // After an invalid code (left); the backup-code card is one tap away (D9c).
    id: '11-02-two-factor-step',
    size: 'desktop',
    path: '/',
    init: noPasskeyAutofill,
    fixtures: signInFixtures({ login: 'mfa' }),
    setup: async (page) => {
      await toTwoFactor(page);
      await page.getByLabel('Authenticator Code').fill('482913');
      await page.getByRole('button', { name: 'Verify' }).click();
      await page.getByRole('alert').waitFor();
    },
  },
  {
    id: '11-08-two-factor-step',
    size: 'phone',
    path: '/',
    init: noPasskeyAutofill,
    fixtures: signInFixtures({ login: 'mfa' }),
    setup: async (page) => {
      await toTwoFactor(page);
      await page.getByLabel('Authenticator Code').fill('482');
    },
  },
  {
    // The recovery step; after its reload the forced "Choose a new password" is 11-06's sheet (D9c).
    id: '11-09-recovery-code',
    size: 'phone',
    path: '/',
    init: noPasskeyAutofill,
    fixtures: signInFixtures(),
    setup: async (page) => {
      await page.getByRole('button', { name: 'Lost your passkey? Use a recovery code' }).click();
      await page.getByLabel('Username').fill('giannoug');
      await page.getByRole('textbox', { name: 'Recovery code' }).fill(TYPED_RECOVERY);
    },
  },
  { id: 's2-notifications', size: 'phone', path: '/you/notifications', fixtures: { ...MESHMONITOR(), ...PUSH_HERE }, setup: pushInThisBrowser },
  {
    id: '12-12-meshmonitor-data',
    size: 'desktop',
    path: '/source/src-g2/settings/node-display',
    fixtures: MESHMONITOR(),
    setup: async (page) => {
      await page.getByRole('switch', { name: 'Detect likely aircraft' }).click();
      await page.getByText('Saved').first().waitFor();
    },
  },
  { id: '12-23-meshmonitor-data', size: 'phone', path: '/source/src-g2/settings/data', fixtures: MESHMONITOR() },
  { id: '12-13-mqtt-bridge', size: 'desktop', path: '/source/src-bridge/settings/mqtt-bridge', fixtures: { ...PINS, ...bridgeFixtures() }, setup: editBridge },
  { id: '12-24-mqtt-bridge', size: 'phone', path: '/source/src-bridge/settings/mqtt-bridge', fixtures: { ...PINS, ...bridgeFixtures() }, setup: editBridge },
  // Task 5.9: the remote target (Hilltop Relay, three hops out).
  {
    id: 'b-set-d6-remote',
    size: 'desktop',
    path: `/source/src-g2/settings/device/position?node=${NODE}`,
    fixtures: REMOTE(),
    setup: async (page) => {
      await page.getByRole('button', { name: 'Read from node' }).click();
      await page.getByText(/Showing values read/).waitFor();
      await page.getByLabel('Position Broadcast Interval (seconds)').waitFor();
    },
  },
  {
    id: '12-11-remote-node-cli',
    size: 'desktop',
    path: `/source/src-g2/settings/node-management?node=${NODE}`,
    fixtures: REMOTE(),
    setup: async (page) => {
      await page.getByRole('button', { name: 'Set as Favorite: Kifisia Rooftop' }).click();
      await page.getByText('Favorite, from this session').waitFor();
      await page.getByRole('button', { name: 'Retrieve Device Metadata' }).click();
      await page.getByText('Device Metadata', { exact: true }).waitFor();
      await holdLoRa(page);
      await page.getByRole('button', { name: /Load All Config/ }).click();
      await page.getByText(/Loading LoRa/).waitFor();
    },
  },
  {
    id: '12-20-remote-picker',
    size: 'phone',
    path: `/source/src-g2/settings/device/position?node=${NODE}`,
    fixtures: REMOTE({
      'POST /api/admin/session-passkey-status': () => ({ success: true, isLocalNode: false, hasPasskey: false, remainingSeconds: null }),
    }),
    setup: async (page) => {
      await page.getByRole('button', { name: /Remote node/ }).click();
      await page.getByRole('dialog', { name: 'Configuring' }).waitFor();
    },
  },
  {
    id: '12-25-remote-console',
    size: 'phone',
    path: `/source/src-g2/settings/remote-console?node=${NODE}`,
    fixtures: REMOTE({
      'POST /api/sources/:id/meshtastic/admin/cli': () => ({
        success: true,
        data: { output: 'Set device.role to ROUTER', stdout: '', stderr: '', exitCode: 0, elapsedMs: 900 },
      }),
    }),
    setup: async (page) => {
      await page.getByPlaceholder('CLI arguments (e.g. --set device.role CLIENT)').fill('--set device.role ROUTER');
      await page.getByRole('button', { name: /^Send$/ }).click();
      await page.getByText(/Set device.role to ROUTER/).last().waitFor();
    },
  },
  {
    id: '12-29-target-actions',
    size: 'phone',
    path: `/source/src-g2/settings/remote-console?node=${NODE}`,
    fixtures: REMOTE(),
    setup: async (page) => {
      await page.getByRole('button', { name: 'Node actions' }).click();
      const sheet = page.getByRole('dialog', { name: 'Hilltop Relay' });
      await sheet.getByRole('button', { name: /Retrieve Device Metadata/ }).click();
      await sheet.getByText(/2\.7\.15/).waitFor();
      await holdLoRa(page);
      await sheet.getByRole('button', { name: /Load All Config/ }).click();
      await sheet.getByText(/Loading LoRa/).waitFor();
    },
  },
  // Task 6.3: You › Preferences and Help & about. The admin also holds themes:write (the theme UI reads only that grant).
  { id: '13-01-appearance', size: 'desktop', path: '/preferences/appearance', fixtures: PREFS() },
  { id: '13-15-appearance', size: 'phone', path: '/preferences/appearance', fixtures: PREFS() },
  { id: '13-02-theme-editor', size: 'desktop', path: '/preferences/appearance/themes/custom-athens-night', fixtures: PREFS() },
  { id: '13-19-theme-editor', size: 'phone', path: '/preferences/appearance/themes/custom-athens-night', fixtures: PREFS() },
  { id: '13-03-language-units', size: 'desktop', path: '/preferences/language', fixtures: PREFS() },
  { id: '13-20-language-units', size: 'phone', path: '/preferences/language', fixtures: PREFS() },
  { id: '13-04-map-prefs', size: 'desktop', path: '/preferences/map', fixtures: PREFS() },
  { id: '13-21-map-prefs', size: 'phone', path: '/preferences/map', fixtures: PREFS() },
  { id: '13-14-help-about', size: 'desktop', path: '/you/help', fixtures: PREFS() },
  { id: '13-29-help-about', size: 'phone', path: '/you/help', fixtures: PREFS() },
  // Task 6.4: Server categories, part 1.
  { id: 'b-set-d7-server', size: 'desktop', path: '/server/notification-services', fixtures: SERVER(), setup: testApprise },
  { id: '18-11-notification-services', size: 'desktop', path: '/server/notification-services', fixtures: SERVER(), setup: testApprise },
  { id: '18-12-notification-services', size: 'phone', path: '/server/notification-services', fixtures: SERVER(), setup: testApprise },
  { id: '13-16-server-list', size: 'phone', path: '/server', fixtures: SERVER() },
  { id: '13-05-map-tiles', size: 'desktop', path: '/server/map', fixtures: SERVER() },
  { id: '13-22-map-tiles', size: 'phone', path: '/server/map', fixtures: SERVER() },
  {
    id: '13-06-embed',
    size: 'desktop',
    path: '/server/embed',
    fixtures: SERVER(),
    setup: async (page) => {
      await page.getByRole('button', { name: 'Edit Athens public' }).click();
      await page.getByTestId('embed-preview').waitFor();
    },
  },
  {
    id: '13-23-embed',
    size: 'phone',
    path: '/server/embed',
    fixtures: SERVER(),
    setup: async (page) => {
      await page.getByRole('button', { name: 'Edit Athens public' }).click();
      await page.getByTestId('embed-preview').waitFor();
    },
  },
  {
    // The board also draws the restart confirm beside the page; built one at a time (D9c), the shot shows it open.
    id: '13-07-backup-maintenance',
    size: 'desktop',
    path: '/server/backup',
    fixtures: SERVER(),
    setup: async (page) => {
      await page.getByRole('button', { name: /Restart Container/ }).click();
      await page.getByRole('dialog', { name: 'Are you sure you want to restart MeshMonitor?' }).waitFor();
    },
  },
  { id: '13-24-backup-maintenance', size: 'phone', path: '/server/backup', fixtures: SERVER() },
  {
    id: '13-08-channel-database',
    size: 'desktop',
    path: '/server/channel-database',
    fixtures: SERVER(),
    setup: async (page) => {
      await page.getByRole('button', { name: 'More for Athens Ops' }).click();
      await page.getByRole('menuitem', { name: 'Decrypt' }).click();
      await page.getByText('Retroactive Decryption', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Edit Athens Ops' }).click();
      await page.getByRole('textbox', { name: 'Channel Name' }).waitFor();
    },
  },
  {
    id: '13-17-channel-database',
    size: 'phone',
    path: '/server/channel-database',
    fixtures: SERVER(),
    setup: async (page) => {
      await page.getByRole('button', { name: 'More for Athens Ops' }).click();
      await page.getByRole('menuitem', { name: 'Decrypt' }).click();
      await page.getByText('Retroactive Decryption', { exact: true }).waitFor();
    },
  },
  // Task 6.5: Server categories, part 2. 13-12 draws Analytics beside Security & privacy only to fit the canvas (s13n0).
  { id: '13-09-scripts', size: 'desktop', path: '/server/scripts', fixtures: SERVER(), setup: checkScripts },
  { id: '13-25-scripts', size: 'phone', path: '/server/scripts', fixtures: SERVER(), setup: checkScripts },
  { id: '13-10-background-jobs', size: 'desktop', path: '/server/background-jobs', fixtures: SERVER() },
  { id: '13-26-background-jobs', size: 'phone', path: '/server/background-jobs', fixtures: SERVER() },
  { id: '13-11-integrations', size: 'desktop', path: '/server/integrations', fixtures: SERVER(), setup: testTranslation },
  { id: '13-27-integrations', size: 'phone', path: '/server/integrations', fixtures: SERVER(), setup: testTranslation },
  { id: '13-12-security-privacy', size: 'desktop', path: '/server/security', fixtures: SERVER() },
  { id: '13-28-security-privacy', size: 'phone', path: '/server/security', fixtures: SERVER() },
  // Task 6.6: Add device and Server › Devices.
  { id: 'h4-server-devices', size: 'desktop', path: '/server/devices', fixtures: DEVICES() },
  { id: 'h1-add-type', size: 'desktop', path: '/server/devices?add=1', fixtures: DEVICES() },
  { id: 'i1-add-type', size: 'phone', path: '/server/devices?add=1', fixtures: DEVICES() },
  {
    id: 'h2-add-connection',
    size: 'desktop',
    path: '/server/devices?add=1',
    fixtures: DEVICES(),
    setup: async (page) => {
      await addType(page, 'Meshtastic node');
      await page.getByLabel('Host / IP').fill('192.168.1.40');
    },
  },
  {
    id: 'i2-meshcore',
    size: 'phone',
    path: '/server/devices?add=1',
    fixtures: DEVICES(),
    setup: async (page) => {
      await addType(page, 'MeshCore', true);
      await page.getByLabel('Serial port').fill('/dev/ttyACM0');
    },
  },
  {
    id: '18-09-add-reticulum',
    size: 'desktop',
    path: '/server/devices?add=1',
    fixtures: DEVICES(),
    setup: async (page) => {
      await addType(page, 'Reticulum');
      await page.getByLabel('Config directory').fill('/rns');
    },
  },
  {
    id: '18-10-add-reticulum',
    size: 'phone',
    path: '/server/devices?add=1',
    fixtures: DEVICES(),
    setup: async (page) => {
      await addType(page, 'Reticulum', true);
      await page.getByRole('radio', { name: 'TCP peer' }).click();
      await page.getByLabel('Host / IP').fill('amsterdam.connect.reticulum.network');
    },
  },
  {
    id: 'h3-add-connect',
    size: 'desktop',
    path: '/server/devices?add=1',
    fixtures: DEVICES(),
    setup: (page) => addMeshtastic(page, '192.168.1.40', 'Station G2', false, 'Loaded channels'),
  },
  {
    id: 'i3-failed',
    size: 'phone',
    path: '/server/devices?add=1',
    fixtures: DEVICES({ outcome: 'failed' }),
    setup: (page) => addMeshtastic(page, '192.168.1.52', 'Rooftop RAK', true, 'Couldn’t connect.'),
  },
  // Task 6.7: device states. Rooftop RAK is offline (its stored history is G2's poll); the status line or the banner opens its Connection card.
  {
    id: 'h5-offline',
    size: 'desktop',
    path: '/source/src-rak/channel/0',
    fixtures: RAK_HISTORY,
    setup: async (page) => {
      await page.getByRole('button', { name: 'Disconnected', exact: true }).click();
      await page.getByRole('dialog', { name: 'Connection' }).waitFor();
    },
  },
  { id: 'h6-first-run', size: 'desktop', path: '/', fixtures: { 'GET /api/sources': () => [] } },
  {
    id: 'i4-offline',
    size: 'phone',
    path: '/source/src-rak',
    fixtures: RAK_HISTORY,
    setup: async (page) => {
      await page.getByRole('button', { name: /Rooftop RAK is offline/ }).click();
      await page.getByRole('dialog', { name: 'Connection' }).waitFor();
    },
  },
  { id: 'i5-receive-only', size: 'phone', path: '/source/src-mqtt/channel/0' },
  { id: 'i6-guest', size: 'phone', path: '/source/src-g2', fixtures: GUEST },
  // Task 7.1: Heltec MeshCore's shell, #athens and the rooms (section 8).
  {
    // The board also draws a message's actions; built one at a time (D9c), the shot shows the Scope menu.
    id: '8-01-heltec-shell',
    size: 'desktop',
    path: '/source/src-heltec/channel/1',
    fixtures: MESHCORE(),
    setup: async (page) => {
      await page.getByText(MC_OWN).waitFor();
      await page.getByRole('button', { name: /^Scope: gr-att/ }).click();
      await page.getByRole('menu', { name: /Send scope for # athens/ }).waitFor();
    },
  },
  { id: '8-02-route-details', size: 'desktop', path: '/source/src-heltec/channel/1', fixtures: MESHCORE(), setup: openMcRoute },
  { id: '8-03-room-login', size: 'desktop', path: `/source/src-heltec/room/${MC.kifisia}`, fixtures: MESHCORE({ login: 'hang' }), setup: waitMcLogin },
  {
    id: '8-04-room-posts',
    size: 'desktop',
    path: `/source/src-heltec/room/${MC.athensRoom}`,
    fixtures: MESHCORE(),
    setup: async (page) => {
      await logInMcRoom(page);
      await page.getByRole('button', { name: 'Sort rooms by' }).click();
      await page.getByRole('menu', { name: 'Sort rooms by' }).waitFor();
    },
  },
  {
    id: '8-16-meshcore-home',
    size: 'phone',
    path: '/source/src-heltec',
    fixtures: MESHCORE(),
    setup: async (page) => {
      await page.getByText('Kifisia BBS').waitFor();
      await page.getByRole('button', { name: 'Device actions' }).click();
      await page.getByRole('menu', { name: 'Device actions' }).waitFor();
    },
  },
  { id: '8-17-room-login', size: 'phone', path: `/source/src-heltec/room/${MC.kifisia}`, fixtures: MESHCORE({ login: 'hang' }), setup: waitMcLogin },
  { id: '8-18-room-posts', size: 'phone', path: `/source/src-heltec/room/${MC.athensRoom}`, fixtures: MESHCORE(), setup: logInMcRoom },
  {
    id: '8-19-channel-thread',
    size: 'phone',
    path: '/source/src-heltec/channel/1',
    fixtures: MESHCORE(),
    setup: async (page) => {
      const own = page.locator('[data-message-id]', { hasText: MC_OWN });
      await own.getByRole('button', { name: /^Heard by 1/ }).click();
      await page.getByRole('dialog', { name: /Heard by 1 of 2 repeaters/ }).waitFor();
    },
  },
  { id: '8-24-route-details', size: 'phone', path: '/source/src-heltec/channel/1', fixtures: MESHCORE(), setup: openMcRoute },
  // Task 7.2: MeshCore contacts, the node page and Nodes.
  { id: '8-05-companion-contact', size: 'desktop', path: `/source/src-heltec/node/${MC.glyfada}`, fixtures: MESHCORE(), setup: pingAndTrace },
  { id: '8-20-companion-contact', size: 'phone', path: `/source/src-heltec/node/${MC.glyfada}`, fixtures: MESHCORE(), setup: pingAndTrace },
  {
    id: 'g6-meshcore',
    size: 'phone',
    path: `/source/src-heltec/node/${MC.lycabettus}`,
    fixtures: MESHCORE(),
    setup: async (page) => {
      await page.getByText('Not logged in').waitFor();
    },
  },
  { id: '8-11-nodes', size: 'desktop', path: '/source/src-heltec/nodes', fixtures: MESHCORE(), init: groupByRole, setup: discoverRepeaters },
  { id: '8-28-nodes-discover', size: 'phone', path: '/source/src-heltec/nodes', fixtures: MESHCORE(), init: groupByRole, setup: discoverRepeaters },
  // Task 7.3: MeshCore remote targets (repeater and room admin).
  {
    id: '8-06-repeater-console',
    size: 'desktop',
    path: `/source/src-heltec/settings/console?node=${MC.lycabettus}`,
    fixtures: MESHCORE({ adminSession: true }),
    init: macPlatform,
    setup: async (page) => {
      await resumeMcSession(page);
      await page.getByRole('button', { name: 'Fetch stats', exact: true }).click();
      await page.getByText('4.11 V').waitFor();
      await page.getByRole('button', { name: 'Load more' }).waitFor();
      await page.getByRole('button', { name: 'reboot', exact: true }).click();
      await page.getByRole('dialog', { name: 'Confirm destructive command' }).waitFor();
    },
  },
  {
    id: '8-07-repeater-settings',
    size: 'desktop',
    path: `/source/src-heltec/settings/node-settings?node=${MC.lycabettus}`,
    fixtures: MESHCORE({ adminSession: true }),
    init: macPlatform,
    setup: async (page) => {
      await readMcSettings(page);
      // Two changes, as the board draws them: Flood advert interval 24 → 12 h and TX power 20 → 17 dBm.
      for (const [label, value] of [['Flood advert interval', '12'], ['TX power', '17']]) {
        await page.getByRole('button', { name: label, exact: true }).click();
        const sheet = page.getByRole('dialog', { name: label });
        await sheet.getByLabel(label).fill(value);
        await sheet.getByLabel(label).blur();
        await sheet.getByRole('button', { name: 'Done' }).click();
      }
      await page.getByText('2 changes · Save repeater settings').waitFor();
    },
  },
  {
    id: '8-21-repeater-console',
    size: 'phone',
    path: `/source/src-heltec/settings/console?node=${MC.lycabettus}`,
    fixtures: MESHCORE({ adminSession: true }),
    setup: resumeMcSession,
  },
  {
    id: '8-25-repeater-settings',
    size: 'phone',
    path: `/source/src-heltec/settings/node-settings?node=${MC.lycabettus}`,
    fixtures: MESHCORE({ adminSession: true }),
    setup: async (page) => {
      await readMcSettings(page);
      await page.getByRole('button', { name: 'Increase' }).click();
      await page.getByText('1 change · Lycabettus Repeater').waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  },
  // Task 7.4: a MeshCore radio's settings, channels and maintenance.
  {
    id: '8-08-settings-radio',
    size: 'desktop',
    path: '/source/src-heltec/settings/radio',
    fixtures: MESHCORE(),
    init: macPlatform,
    setup: async (page) => {
      // The board's three edits: preset, bandwidth and spreading factor.
      await page.getByLabel('Spreading Factor').waitFor();
      await page.getByLabel('Bandwidth (kHz)').selectOption('250');
      await page.getByLabel('Spreading Factor').fill('11');
      await page.getByLabel('Spreading Factor').blur();
      await page.getByText(/changes in Radio/).waitFor();
    },
  },
  {
    id: '8-09-channels',
    size: 'desktop',
    path: '/source/src-heltec/settings/channels',
    fixtures: MESHCORE({ slot0Renamed: true }),
    init: macPlatform,
    setup: async (page) => {
      await page.getByText('Key from the name').waitFor();
      await page.getByRole('button', { name: 'Share' }).first().click();
      await page.getByText('As a URL and QR code').waitFor();
      await page.getByRole('button', { name: 'Add channel' }).click();
      await page.getByText('Add channel · slot 3').waitFor();
    },
  },
  {
    id: '8-10-maintenance',
    size: 'desktop',
    path: '/source/src-heltec/settings/maintenance',
    fixtures: MESHCORE(),
    init: macPlatform,
    setup: async (page) => {
      await page.getByText('Add only these types').waitFor();
      await page.getByRole('button', { name: 'Factory Reset…' }).click();
      const sheet = page.getByRole('dialog', { name: 'Factory reset this device?' });
      await sheet.getByRole('textbox').fill('Heltec Mesh');
    },
  },
  { id: '8-22-settings-list', size: 'phone', path: '/source/src-heltec/settings', fixtures: MESHCORE(), setup: (page) => page.getByText('3 of 8').waitFor() },
  {
    id: '8-26-channels',
    size: 'phone',
    path: '/source/src-heltec/settings/channels',
    fixtures: MESHCORE({ slot0Renamed: true }),
    setup: async (page) => {
      await page.getByText('Scope: inherit default').first().waitFor();
      await page.getByRole('button', { name: 'Add channel' }).click();
      await page.getByText('Add channel · slot 3').waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  },
  {
    id: '8-27-maintenance',
    size: 'phone',
    path: '/source/src-heltec/settings/maintenance',
    fixtures: MESHCORE(),
    setup: async (page) => {
      await page.getByText('Add only these types').waitFor();
      await page.getByRole('button', { name: 'Factory Reset…' }).scrollIntoViewIfNeeded();
      await page.getByRole('button', { name: 'Factory Reset…' }).click();
      await page.getByRole('dialog', { name: 'Factory reset this device?' }).getByRole('textbox').fill('Heltec Mesh');
    },
  },
  // Task 7.5: Heltec MeshCore's packet monitor, Info and Automations, and the Athens MeshCore feed.
  { id: '8-12-packet-detail', size: 'desktop', path: '/source/src-heltec/packets', fixtures: MESHCORE(), setup: openMcDecode },
  { id: '8-29-packet-detail', size: 'phone', path: '/source/src-heltec/packets', fixtures: MESHCORE(), setup: openMcDecode },
  { id: '8-13-info', size: 'desktop', path: '/source/src-heltec/info', fixtures: MESHCORE(), setup: (page) => page.getByText('Heltec V3').waitFor() },
  { id: '8-30-info', size: 'phone', path: '/source/src-heltec/info', fixtures: MESHCORE(), setup: (page) => page.getByText(/Heltec V3/).waitFor() },
  { id: '8-14-automations', size: 'desktop', path: '/source/src-heltec/automations', fixtures: MESHCORE(), setup: (page) => page.getByText('Welcome new nodes', { exact: true }).waitFor() },
  { id: '8-31-automations', size: 'phone', path: '/source/src-heltec/automations', fixtures: MESHCORE(), setup: (page) => page.getByText('Auto-ack', { exact: true }).waitFor() },
  { id: '8-15-mqtt-region-feed', size: 'desktop', path: '/source/src-af', fixtures: REGION_FEED(), setup: feedTabsVisible },
  { id: '8-23-region-feed', size: 'phone', path: '/source/src-af', fixtures: REGION_FEED(), setup: (page) => page.getByText('Lycabettus Repeater').first().waitFor() },
  // Task 7.6: Reticulum node, every view native.
  { id: '9-01-reticulum-shell', size: 'desktop', path: `/source/src-rns/dm/${RNS.kifisia}`, fixtures: RETICULUM(), setup: (page) => page.getByText('Bringing water either way').waitFor() },
  { id: '9-02-destinations', size: 'desktop', path: '/source/src-rns/destinations', fixtures: RETICULUM(), setup: openRnsDestination },
  { id: '9-03-interfaces', size: 'desktop', path: '/source/src-rns/interfaces', fixtures: RETICULUM(), setup: rnsRates },
  { id: '9-04-paths', size: 'desktop', path: '/source/src-rns/paths', fixtures: RETICULUM(), setup: rnsProbes },
  { id: '9-05-map-connections', size: 'desktop', path: '/source/src-rns/map', fixtures: RETICULUM(), setup: rnsConnections },
  { id: '9-06-settings-identity', size: 'desktop', path: '/source/src-rns/settings/lxmf-identity', fixtures: RETICULUM({ cooldownRemainingSeconds: 42 }), init: macPlatform, setup: (page) => page.getByText(/Announce now \(\d+ s\)/).waitFor() },
  { id: '9-07-settings-rnode', size: 'desktop', path: '/source/src-rns/settings/rnode', fixtures: RETICULUM(), init: macPlatform, setup: rnsRadioEdit },
  { id: '9-08-info', size: 'desktop', path: '/source/src-rns/info', fixtures: RETICULUM(), setup: (page) => page.getByText('0.9.6').waitFor() },
  { id: '9-09-reticulum-home', size: 'phone', path: '/source/src-rns', fixtures: RETICULUM(), setup: (page) => page.getByText('Trail attached, see you at the top').waitFor() },
  { id: '9-10-lxmf-thread', size: 'phone', path: `/source/src-rns/dm/${RNS.kifisia}`, fixtures: RETICULUM(), setup: (page) => page.getByText('Bringing water either way').waitFor() },
  { id: '9-11-destinations', size: 'phone', path: '/source/src-rns/destinations', fixtures: RETICULUM(), setup: (page) => page.getByText('Athens Rover').waitFor() },
  { id: '9-12-interfaces-paths', size: 'phone', path: '/source/src-rns/paths', fixtures: RETICULUM(), setup: rnsProbes },
  { id: '9-13-settings-list', size: 'phone', path: '/source/src-rns/settings', fixtures: RETICULUM(), setup: (page) => page.getByRole('link', { name: 'Global Settings' }).waitFor() },
  { id: '9-14-map-connections', size: 'phone', path: '/source/src-rns/map', fixtures: RETICULUM(), setup: rnsConnections },
  { id: '9-15-settings-identity', size: 'phone', path: '/source/src-rns/settings/lxmf-identity', fixtures: RETICULUM({ cooldownRemainingSeconds: 42 }), setup: (page) => page.getByText(/Announce now \(\d+ s\)/).waitFor() },
  { id: '9-16-info', size: 'phone', path: '/source/src-rns/info', fixtures: RETICULUM(), setup: (page) => page.getByText('0.9.6').waitFor() },
  // Task 8.1: Station G2's Dashboard, the user's saved board (j1's order; k1/k2 the phone board's).
  { id: 'j1-dashboard', size: 'desktop', path: '/source/src-g2/dashboard', fixtures: DASHBOARD(savedBoard), setup: dashboardLoaded },
  { id: 'j2-dashboard-edit', size: 'desktop', path: '/source/src-g2/dashboard', fixtures: DASHBOARD(savedBoard), setup: (page) => editDashboard(page, true) },
  { id: 'k1-dashboard', size: 'phone', path: '/source/src-g2/dashboard', fixtures: DASHBOARD(phoneBoard), setup: dashboardLoaded },
  { id: 'k2-dashboard-edit', size: 'phone', path: '/source/src-g2/dashboard', fixtures: DASHBOARD(phoneBoard), setup: (page) => editDashboard(page, false) },
  { id: 'k3-add-widget', size: 'phone', path: '/source/src-g2/dashboard', fixtures: DASHBOARD(phoneBoard), setup: (page) => editDashboard(page, true) },
  // Task 8.2: the Overview dashboard, one row per device, then the user's Overview board.
  { id: 'j3-overview-dashboard', size: 'desktop', path: '/overview/dashboard', fixtures: OVERVIEW_DASHBOARD(), setup: overviewDashboardLoaded },
  { id: '16-04-overview-dashboard', size: 'phone', path: '/overview/dashboard', fixtures: OVERVIEW_DASHBOARD(), setup: overviewDashboardLoaded },
  // Task 8.3: Station G2's Automations, its built-ins list and the drawn built-ins.
  { id: 'm1-automations', size: 'desktop', path: '/source/src-g2/automation', fixtures: AUTOMATIONS(), setup: (page) => page.getByRole('link', { name: 'Open Weather bot' }).waitFor() },
  { id: 'n1-automations', size: 'phone', path: '/source/src-g2/automation', fixtures: AUTOMATIONS(), setup: (page) => page.getByRole('link', { name: 'Open Weather bot' }).waitFor() },
  { id: '14-05-builtins-list', size: 'desktop', path: '/source/src-g2/automation/builtins', fixtures: AUTOMATIONS(), setup: (page) => page.getByText('4 ignored').waitFor() },
  { id: '14-14-builtins-list', size: 'phone', path: '/source/src-g2/automation/builtins', fixtures: AUTOMATIONS(), setup: (page) => page.getByText('4 ignored').waitFor() },
  { id: 'm3-builtin', size: 'desktop', path: '/source/src-g2/automation/auto-acknowledge', fixtures: AUTOMATIONS(), setup: (page) => page.getByText('Response Matrix').first().waitFor() },
  { id: '14-08-auto-acknowledge', size: 'desktop', path: '/source/src-g2/automation/auto-acknowledge', fixtures: AUTOMATIONS(), setup: (page) => page.getByText('Response Matrix').first().waitFor() },
  { id: '14-16-auto-acknowledge', size: 'phone', path: '/source/src-g2/automation/auto-acknowledge', fixtures: AUTOMATIONS(), setup: (page) => page.getByText('Response Matrix').first().waitFor() },
  { id: 'n4-builtin', size: 'phone', path: '/source/src-g2/automation/auto-announce', fixtures: AUTOMATIONS(), setup: (page) => page.getByText('Next announcement').waitFor() },
  { id: '14-06-auto-responder', size: 'desktop', path: '/source/src-g2/automation/auto-responder', fixtures: AUTOMATIONS(), setup: (page) => openTrigger(page, 0, true) },
  { id: '14-12-responder-trigger', size: 'phone', path: '/source/src-g2/automation/auto-responder', fixtures: AUTOMATIONS(), setup: (page) => openTrigger(page, 0, false) },
  { id: '14-07-geofence-trigger', size: 'desktop', path: '/source/src-g2/automation/geofence-triggers', fixtures: AUTOMATIONS(), setup: (page) => openTrigger(page, 0, false) },
  { id: '14-15-geofence-trigger', size: 'phone', path: '/source/src-g2/automation/geofence-triggers', fixtures: AUTOMATIONS(), setup: (page) => openTrigger(page, 0, false) },
  // Overview › Automations, Variables, Templates and a rule (Task 8.4).
  { id: '14-01-overview-automations', size: 'desktop', path: '/overview/automations', fixtures: RULES(), setup: (page) => openRuleMenu(page, false) },
  { id: '14-09-overview-automations', size: 'phone', path: '/overview/automations', fixtures: RULES(), setup: async (page) => {
    await openRuleMenu(page, true);
    await page.getByRole('list', { name: 'Automations' }).getByRole('button', { name: 'Delete…' }).click();
    await page.getByRole('dialog').waitFor();
  } },
  { id: '14-02-variables', size: 'desktop', path: '/overview/automations/variables', fixtures: RULES(), setup: async (page) => {
    await page.getByText('lowBatteryThreshold').waitFor();
    await newFlagVariable(page);
    await page.getByRole('button', { name: 'What are types & scopes?' }).click();
  } },
  { id: '14-10-variables', size: 'phone', path: '/overview/automations/variables', fixtures: RULES(), setup: async (page) => {
    await page.getByText('lowBatteryThreshold').waitFor();
    await newFlagVariable(page);
  } },
  { id: '14-03-templates-wizard', size: 'desktop', path: '/overview/automations/templates/mt-mc-bridge', fixtures: RULES(), setup: (page) => page.getByRole('button', { name: 'Advanced' }).click() },
  { id: '14-11-template-wizard', size: 'phone', path: '/overview/automations/templates/mt-mc-bridge', fixtures: RULES(), setup: (page) => page.getByRole('button', { name: 'Advanced' }).click() },
  { id: 'm2-rule', size: 'desktop', path: '/automations/e3', fixtures: RULES(), setup: async (page) => {
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    const test = page.getByRole('region', { name: 'Test run' });
    await test.getByLabel('Sample message').fill('!wx athens');
    await test.getByRole('button', { name: 'Run test' }).click();
    await test.getByRole('button', { name: 'Run again' }).waitFor();
  } },
  { id: 'n2-rule', size: 'phone', path: '/automations/e3', fixtures: RULES(), setup: (page) => page.getByText('Add a limit').waitFor() },
  { id: 'n3-when', size: 'phone', path: '/automations/e3', fixtures: RULES(), setup: async (page) => {
    await page.getByRole('button', { name: /^WHEN:/ }).click();
    await page.getByRole('button', { name: 'Change step' }).click();
    await page.getByRole('dialog', { name: 'When…' }).waitFor();
  } },
  { id: 'm4-runs', size: 'desktop', path: '/automations/e3/runs', fixtures: RULES(), setup: (page) => page.getByRole('button', { name: 'Nikos T-Echo: “!wx marousi”' }).click() },
  { id: '14-13-runs-trace', size: 'phone', path: '/automations/e3/runs', fixtures: RULES(), setup: async (page) => {
    await page.getByRole('button', { name: /Nikos T-Echo: “!wx marousi”/ }).click();
    await page.getByText('Trigger payload').click();
  } },
  { id: '14-04-live-trace', size: 'desktop', path: '/automations/e7/trace', fixtures: RULES(), setup: async (page) => {
    await page.getByRole('button', { name: 'Run now' }).click();
    await page.getByRole('dialog', { name: 'Run this automation now?' }).waitFor();
  } },
  // Task 8.5: a device's More tools (packets, Info, Security, Quiet nodes).
  { id: 'q1-tools', size: 'phone', path: '/source/src-g2/tools', fixtures: TOOLS(), setup: (page) => page.getByText('Analysis, Reports, Users, Audit log').waitFor() },
  { id: 'o1-packets', size: 'desktop', path: '/source/src-g2/packetmonitor', fixtures: TOOLS(), setup: async (page) => {
    await page.getByRole('row').filter({ hasText: 'Nikos T-Echo' }).first().click();
    await page.getByRole('complementary', { name: 'Raw packet #4821' }).waitFor();
  } },
  { id: 'q2-packets', size: 'phone', path: '/source/src-g2/packetmonitor', fixtures: TOOLS(), setup: (page) => page.getByTestId('packet-row').first().waitFor() },
  { id: 'q3-packet', size: 'phone', path: '/source/src-g2/packetmonitor', fixtures: TOOLS(), setup: async (page) => {
    await page.getByTestId('packet-row').first().click();
    await page.getByRole('dialog', { name: 'Raw packet #4821' }).waitFor();
  } },
  { id: 'o2-info', size: 'desktop', path: '/source/src-g2/info', fixtures: TOOLS(), setup: (page) => page.getByText('24.2 km · Keratea Hill').waitFor() },
  { id: '16-01-info', size: 'phone', path: '/source/src-g2/info', fixtures: TOOLS(), setup: (page) => page.getByText('EU_868 · LongFast').waitFor() },
  { id: 'o3-security', size: 'desktop', path: '/source/src-g2/security', fixtures: TOOLS(), setup: (page) => page.getByText('Shared public key').waitFor() },
  { id: '16-02-security', size: 'phone', path: '/source/src-g2/security', fixtures: TOOLS(), setup: (page) => page.getByText('Shared public key').waitFor() },
  { id: '16-05-security-digest', size: 'phone', path: '/source/src-g2/security', fixtures: TOOLS(), setup: async (page) => {
    await page.getByText('Shared public key').waitFor();
    await page.getByRole('heading', { name: 'Security Digest' }).scrollIntoViewIfNeeded();
  } },
  { id: '16-06-quiet-nodes', size: 'phone', path: '/source/src-g2/security/quiet', fixtures: TOOLS(), setup: tickTwoQuiet },
  { id: '16-07-delete-nodes', size: 'phone', path: '/source/src-g2/security/quiet', fixtures: TOOLS(), setup: async (page) => {
    await tickTwoQuiet(page);
    await page.getByRole('button', { name: 'Delete 2 node(s)' }).click();
    await page.getByRole('dialog').waitFor();
  } },
  // Task 9.1: the shared confirm (one state per screenshot, D9c), the reboot wait with toasts and the config banner, and the route states.
  { id: '17-01-confirm-patterns', size: 'desktop', path: '/source/src-g2/settings/maintenance/danger', fixtures: MAINTENANCE(), setup: async (page) => {
    await page.getByRole('button', { name: 'Reboot Device' }).click();
    await page.getByRole('dialog', { name: 'Reboot the device?' }).waitFor();
  } },
  { id: '17-02-confirm-sheets', size: 'phone', path: '/source/src-g2/settings/channels/2', fixtures: CHANNELS, setup: async (page) => {
    await page.getByLabel('Channel Name').fill('Athens');
    await page.getByRole('switch', { name: 'Uplink Enabled' }).click();
    await page.getByTestId('settings-back').click();
    await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).waitFor();
  } },
  { id: '17-03-toasts-reboot', size: 'desktop', path: '/source/src-g2/settings/lora', fixtures: REBOOT_WAIT, init: holdConnection, setup: saveLoraAndWait },
  { id: '17-10-toasts-reboot', size: 'phone', path: '/source/src-g2/settings/lora', fixtures: REBOOT_WAIT, init: holdConnection, setup: saveLoraAndWait },
  { id: '17-04-states', size: 'desktop', path: '/source/src-g2/packetmonitor', fixtures: { ...TOOLS(), 'GET /api/packets': () => ({ packets: [], total: 0, offset: 0, limit: 100 }) }, setup: (page) => page.getByText('No packets logged yet').waitFor() },
  // A Users row that is not a user: the page throws while it renders, and the shell shows the route error state.
  { id: '17-11-states', size: 'phone', path: '/overview/users', fixtures: { ...usersFixtures, 'GET /api/users': () => ({ users: [null] }) }, setup: (page) => page.getByText('Something went wrong').waitFor() },
  // Task 9.2: the odd pages. The public privacy document and embed map are today's pages, outside both layouts.
  { id: '17-05-privacy-document', size: 'desktop', path: '/privacy/privacy', fixtures: privacyFixtures(), setup: (page) => page.getByText('What this instance collects').waitFor() },
  { id: '17-12-privacy-document', size: 'phone', path: '/privacy/privacy', fixtures: privacyFixtures(), setup: (page) => page.getByText('What this instance collects').waitFor() },
  { id: '17-06-embed-map', size: 'desktop', path: `/embed/${EMBED_PROFILE}`, fixtures: embedFixtures(), init: serveEmbed, setup: openEmbedPopup },
  { id: '17-13-embed-map', size: 'phone', path: `/embed/${EMBED_PROFILE}`, fixtures: embedFixtures(), init: serveEmbed, setup: (page) => page.getByText('13 nodes online').waitFor() },
  { id: '17-07-outlier-cleanup', size: 'desktop', path: '/source/src-g2/settings/data', fixtures: { ...PINS, ...outlierFixtures() }, setup: previewOutliers },
  { id: '17-14-outlier-cleanup', size: 'phone', path: '/source/src-g2/settings/data', fixtures: { ...PINS, ...outlierFixtures() }, setup: previewOutliers },
  // Station G2's Modules › MQTT, as the boards draw it (the bridge page opens the same sheets).
  { id: '17-08-broker-presets', size: 'desktop', path: '/source/src-g2/settings/modules/mqtt', fixtures: { ...PINS, ...presetRoutes() }, setup: askDeletePreset },
  { id: '17-15-broker-presets', size: 'phone', path: '/source/src-g2/settings/modules/mqtt', fixtures: { ...PINS, ...presetRoutes() }, setup: askDeletePreset },
  { id: '17-09-news', size: 'desktop', path: '/you/help', fixtures: { ...PREFS(), ...newsFixtures(), 'GET /api/news/unread': () => ({ items: [] }) }, setup: secondNewsItem },
  { id: '17-16-news', size: 'phone', path: '/you/help', fixtures: { ...PREFS(), ...newsFixtures(), 'GET /api/news/unread': () => ({ items: [] }) }, setup: secondNewsItem },
];

/** The preview server has no /embed route: serve the built embed entry for it, as the server does. */
async function serveEmbed(page: Page) {
  const html = fileURLToPath(new URL('../../dist/embed.html', import.meta.url));
  await page.route(`**/embed/${EMBED_PROFILE}`, (route) => route.fulfill({ contentType: 'text/html', body: readFileSync(html, 'utf8') }));
}

/** Opens Hymettus Relay's popup on the embed map, as 17-06 draws it (the second marker; the icons carry no label). */
async function openEmbedPopup(page: Page) {
  await page.getByText('13 nodes online').waitFor();
  await page.locator('.leaflet-marker-icon').nth(1).click();
  await page.locator('.embed-popup', { hasText: 'Hymettus Relay' }).waitFor();
  await expect(page.locator('.leaflet-popup')).toHaveCSS('opacity', '1');
}

/** Clean outliers… from Settings › Data, Temperature with a 60 °C cap, previewed (17-07 / 17-14). */
async function previewOutliers(page: Page) {
  await page.getByRole('button', { name: 'Clean outliers…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Clean telemetry outliers' });
  await sheet.getByRole('combobox', { name: 'Metric' }).selectOption('temperature');
  await sheet.getByLabel('Remove values above').fill('60');
  await sheet.getByRole('button', { name: 'Preview' }).click();
  await sheet.getByText('37 of 4,812 readings would be removed').waitFor();
}

/** Manage saved presets, with Piraeus test broker's inline "Delete this preset?" (17-08 / 17-15). */
async function askDeletePreset(page: Page) {
  await page.getByRole('button', { name: 'Manage saved presets' }).click();
  const sheet = page.getByRole('dialog', { name: 'Saved broker presets' });
  await sheet.getByTestId('saved-broker-preset-delete-2').click();
  await sheet.getByText('Delete this preset?').waitFor();
}

/** Show all news, then the second item (17-09 / 17-16 draw 2 / 3). */
async function secondNewsItem(page: Page) {
  await page.getByRole('button', { name: 'Show all news' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Next' }).click();
  await sheet.getByText('2 / 3').waitFor();
}

// Review Focus 5 (Task 9.1): three boards again in Latte, the light theme.
for (const id of ['10-01-dm-conversation', '12-04-security', '13-01-appearance']) {
  const board = BOARDS.find((b) => b.id === id)!;
  const settings = board.fixtures?.['GET /api/settings'];
  // 13-01's install is set to dark: the light appearance, so the light theme (Latte) applies.
  const light: FixtureHandler = (url, init) => ({ ...((settings?.(url, init) ?? athensFixture.settings) as object), appearanceMode: 'light' });
  BOARDS.push({ ...board, id: `${id}-latte`, theme: 'latte', fixtures: { ...board.fixtures, 'GET /api/settings': light } });
}

/** The connection check never answers, so the wait holds on "Verifying device connection…" as 17-03 / 17-10 draw it. */
async function holdConnection(page: Page) {
  await page.clock.install();
  await page.route('**/api/connection*', () => {});
}

/** Saves a Hop Limit change (the radio restarts), then runs the wait's clock to 34 s. */
async function saveLoraAndWait(page: Page) {
  await page.getByLabel('Hop Limit').fill('4');
  await page.getByRole('region', { name: 'Unsaved radio changes' }).getByRole('button', { name: /^Save/ }).click();
  await page.getByRole('dialog', { name: /Device Reboot/ }).waitFor();
  await page.clock.runFor(34_000);
  await page.getByText('Elapsed: 34s').waitFor();
}

/** Task 8.5: Station G2's tools, with capture on. */
function TOOLS(): Board['fixtures'] {
  return { ...captureOn, ...toolsFixtures() };
}

/** The Automation Engine's rules, variables and runs (Task 8.4), a fresh log per board. */
function RULES(): Board['fixtures'] {
  return rulesFixtures({ writes: [] });
}

/** Weather bot's ⋯: the desktop menu, or the phone's actions under the row. */
async function openRuleMenu(page: Page, phone: boolean): Promise<void> {
  const list = page.getByRole('list', { name: 'Automations' });
  await list.getByText('Weather bot').waitFor();
  await list.getByRole('button', { name: 'Actions for Weather bot' }).click();
  if (!phone) await page.getByRole('menuitem', { name: /Duplicate/ }).waitFor();
}

/** The new-variable form as 14-02 / 14-10 draw it. */
async function newFlagVariable(page: Page): Promise<void> {
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('welcomedRecently');
  await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption('flag');
  await page.getByRole('combobox', { name: 'Scope', exact: true }).selectOption('node');
  await page.getByRole('textbox', { name: /^Default value/ }).fill('false');
  await page.getByRole('textbox', { name: /Flag auto-clear/ }).fill('86400');
}

/** Station G2's automations (Task 8.3), a fresh log per board. */
function AUTOMATIONS(): Board['fixtures'] {
  return automationFixtures({ writes: [] });
}

/** A built-in's trigger list: Edit the `i`th trigger; with `test`, run its script test in the sheet. */
async function openTrigger(page: Page, i: number, test: boolean): Promise<void> {
  await page.getByRole('button', { name: 'Edit' }).nth(i).click();
  const sheet = page.getByRole('dialog');
  await sheet.waitFor();
  if (test) {
    // Today's script test waits for a message.
    await sheet.getByLabel('Test Message', { exact: true }).fill('weather marousi');
    await sheet.getByRole('button', { name: /Run Test/ }).click();
    await sheet.getByText('Marousi 17 °C, wind 9 km/h N, clear').waitFor();
  }
}

/** The user's Overview board (Task 8.2) over the Dashboard fixture. */
function OVERVIEW_DASHBOARD(): Board['fixtures'] {
  return dashboardFixtures({ writes: [] }, { overview: overviewBoard });
}

/** The device rows and the board's chart have drawn. */
async function overviewDashboardLoaded(page: Page): Promise<void> {
  await page.getByTestId('device-rows').waitFor();
  await page.locator('.recharts-surface').first().waitFor();
}

/** Station G2's Dashboard with the user's saved board, a fresh log per board. */
function DASHBOARD(saved: unknown): Board['fixtures'] {
  return dashboardFixtures({ writes: [] }, { saved });
}

/** The strip and the board's first chart have drawn. */
async function dashboardLoaded(page: Page): Promise<void> {
  await page.getByText('Nodes online').waitFor();
  await page.locator('.recharts-surface').first().waitFor();
}

/** Edit mode (j2, k2), then the Add widget sheet when asked (j2, k3). */
async function editDashboard(page: Page, add: boolean): Promise<void> {
  await dashboardLoaded(page);
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  // A click on a disabled button is dropped silently: wait until the user could press it.
  await expect(edit).toBeEnabled();
  await edit.click();
  await page.getByRole('list', { name: 'Your board' }).waitFor();
  if (!add) return;
  await page.getByRole('button', { name: 'Add widget' }).click();
  await page.getByRole('dialog', { name: 'Add widget' }).waitFor();
}


/** Reticulum node's section 9 data, a fresh log per board. */
function RETICULUM(opts?: ReticulumFixtureOptions): Board['fixtures'] {
  return reticulumFixtures({ reads: [], writes: [] }, opts);
}

/** 9-02: Kifisia Sideband's details beside the table. */
async function openRnsDestination(page: Page) {
  await page.getByText('Kifisia Sideband', { exact: true }).first().waitFor();
  await page.locator('tr', { hasText: 'Kifisia Sideband' }).click();
  await page.getByRole('complementary', { name: 'Kifisia Sideband' }).waitFor();
}

/** 9-03: a second poll (Refresh), so today's live rates show. */
async function rnsRates(page: Page) {
  await page.getByText('RX rate').waitFor();
  // Playwright's click waits for the button to be enabled (the first poll done).
  await page.getByRole('button', { name: 'Refresh', disabled: false }).click();
  await page.getByText(/TX \d/).first().waitFor();
}

/** 9-04 / 9-12: probes answered (Kifisia, Glyfada), one in flight (Psychiko), and a Remote Fleet answer. */
async function rnsProbes(page: Page) {
  await page.route('**/reticulum/paths/probe', async (route) => {
    if ((route.request().postData() ?? '').includes(RNS.psychiko)) return;
    await route.fallback();
  });
  await page.getByText('Glyfada Propagation').first().waitFor();
  const rowOf = (name: string) => page.locator('tr, li', { hasText: name }).filter({ has: page.getByRole('button', { name: 'Probe' }) }).first();
  for (const name of ['Kifisia Sideband', 'Glyfada Propagation', 'Psychiko NomadNet']) {
    const row = rowOf(name);
    if ((await row.count()) === 0) continue;
    const probe = row.getByRole('button', { name: 'Probe' });
    await probe.scrollIntoViewIfNeeded();
    await probe.click();
  }
  await page.getByText('No reply').first().waitFor();
  await page.getByRole('textbox', { name: 'Destination hash…' }).fill(RNS.halandriT);
  const query = page.getByRole('button', { name: 'Query' });
  await query.click();
  await page.getByText(/is reachable/).waitFor();
  await page.getByText('Remote Fleet').first().scrollIntoViewIfNeeded();
}

/** 9-05 / 9-14: Connections, with Kifisia Sideband's details open. */
async function rnsConnections(page: Page) {
  await page.getByRole('tab', { name: 'Connections' }).click();
  await page.getByRole('button', { name: 'Kifisia Sideband' }).click();
  await page.getByText('Next hop').first().waitFor();
}

/** 9-07: one edit queued (bandwidth), so the dock shows. */
async function rnsRadioEdit(page: Page) {
  await page.getByText('ESP32-S3').waitFor();
  const field = page.locator('[data-setting-id="reticulum.bandwidth"] input');
  await field.fill('125000');
  await field.blur();
  await page.getByText(/1 change in RNode radio/).waitFor();
}

/** 8-06 / 8-07: the board draws the Mac hint in the settings list. */
async function macPlatform(page: Page) {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
}

/** 8-06 / 8-21: Resume the remembered admin session (sends nothing). */
async function resumeMcSession(page: Page) {
  await page.getByRole('button', { name: 'Resume session' }).click();
  await page.getByText('Logged in', { exact: true }).first().waitFor();
}

/** 8-07 / 8-25: logged in, every group read with one Read. */
async function readMcSettings(page: Page) {
  await page.getByRole('button', { name: 'Resume session' }).click();
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await page.getByRole('button', { name: 'Read again' }).waitFor();
}

/** 8-05 / 8-20: the board shows a ping and a trace already answered. */
async function pingAndTrace(page: Page) {
  await page.getByRole('heading', { level: 1, name: 'Glyfada Beach' }).waitFor();
  await page.getByRole('button', { name: 'Ping', exact: true }).first().click();
  await page.getByText(/RTT 412 ms/).waitFor();
  await page.getByRole('button', { name: 'Trace path', exact: true }).first().click();
  await page.getByText(/per-hop SNR/).first().waitFor();
  await page.getByRole('heading', { level: 1, name: 'Glyfada Beach' }).scrollIntoViewIfNeeded();
}

/** 8-11 / 8-28: grouped by role (today's per-browser switch). */
async function groupByRole(page: Page) {
  await page.addInitScript(() => localStorage.setItem('groupNodesByRole', 'true'));
}

/** 8-11 / 8-28: after Discover Repeaters answered. */
async function discoverRepeaters(page: Page) {
  await page.getByRole('button', { name: /Discover Repeaters/ }).click();
  await page.getByText(/4 contacts returned/).waitFor();
}

/** 8-12 / 8-29: Grouped, and the #athens frame decoded with a key from another source. */
async function openMcDecode(page: Page) {
  await page.getByRole('button', { name: 'Grouped' }).click();
  await page.getByTestId('mc-packet-row').first().click();
  await page.getByText('#athens · key from source Athens MQTT').waitFor();
  await page.locator('[data-observer]', { hasText: 'Lycabettus Repeater' }).waitFor();
}

/** 8-15: the feed's tabs are drawn at full height (the review's I1: the bar once collapsed to its border). */
async function feedTabsVisible(page: Page) {
  await page.getByText('Lycabettus Repeater').first().waitFor();
  const nav = page.getByRole('navigation', { name: 'Athens MeshCore feed' });
  for (const name of ['Overview', 'Nodes', 'Channels', 'Packets', 'Notifications']) await nav.getByRole('link', { name, exact: true }).waitFor();
  const box = await nav.boundingBox();
  if (!box || box.height < 30) throw new Error(`region feed tabs collapsed: ${JSON.stringify(box)}`);
}

/** 8-15 / 8-23: Heltec MeshCore's data and the Athens MeshCore feed (added to the strip). */
function REGION_FEED(): Board['fixtures'] {
  return { ...meshcoreFixtures({ writes: [] }), ...regionFeedFixtures() };
}

/** Heltec MeshCore's section 8 data, a fresh log per board. */
function MESHCORE(opts?: MeshCoreFixtureOptions): Board['fixtures'] {
  return meshcoreFixtures({ writes: [] }, opts);
}

const MC_OWN = 'Heading to Glyfada, will report back on the coast road';

/** Route details on Glyfada Beach's message: the panel (desktop) or sheet (phone). */
async function openMcRoute(page: Page): Promise<void> {
  const row = page.locator('[data-message-id]', { hasText: 'Morning, anyone on the coast road?' });
  await row.getByRole('button', { name: 'Route details' }).click();
  await page.getByRole('heading', { name: 'Message Route' }).waitFor();
}

/** Kifisia BBS: Log in with saved password, held on attempt 2 of 3 (the login never answers). */
async function waitMcLogin(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Log in with saved password' }).click();
  await page.getByText(/Attempt 2 of 3: waiting for a reply/).waitFor();
}

/** Athens Room: a guest login, then its posts. */
async function logInMcRoom(page: Page): Promise<void> {
  const card = page.locator('div', { has: page.getByRole('heading', { name: 'Log in to read posts' }) }).last();
  await card.getByRole('button', { name: 'Login', exact: true }).click();
  await page.getByRole('button', { name: 'Log out' }).waitFor();
  await page.getByText('Meetup Saturday 11:00 at the Psychiko park, bring radios.').waitFor();
}


/** Identity: the short name G2 → SG2. */
async function renameShort(page: Page) {
  await page.getByLabel('Short Name').fill('SG2');
  await page.getByRole('region', { name: 'Unsaved radio changes' }).waitFor();
}

/** Channels: Reorder mode, Athens Ops moved to the top. */
async function reorderAthens(page: Page) {
  await page.getByRole('button', { name: 'Reorder' }).click();
  await page.getByRole('button', { name: 'Move Athens Ops up' }).click();
  await page.getByRole('button', { name: 'Move Athens Ops up' }).click();
  await page.getByRole('region', { name: 'Reorder mode' }).getByText('Channel order changed. Apply to device?').waitFor();
}

/** Security: pick a Protection Level, Save & restart, and (Strict) type the short name. */
async function confirmPolicy(page: Page, size: 'desktop' | 'phone', level: 'Strict' | 'Balanced') {
  const label = 'Protection Level (packet authenticity)';
  const option = level === 'Strict' ? 'Strict: require authentication' : 'Balanced: prefer authenticated';
  if (size === 'desktop') {
    await page.getByLabel(label).selectOption(level === 'Strict' ? '2' : '1');
  } else {
    await page.getByRole('button', { name: label }).click();
    await page.getByRole('dialog', { name: label }).getByRole('radio', { name: option }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
  }
  await page.getByRole('region', { name: 'Unsaved radio changes' }).getByRole('button', { name: 'Save & restart' }).click();
  const dialog = page.getByRole('dialog', { name: `Set Protection Level to ${level}?` });
  await dialog.waitFor();
  if (level === 'Strict') await dialog.getByLabel('Type G2 to confirm').fill('G2');
}

/** Phone: one step up on Hop Limit. */
async function stepHops(page: Page) {
  await page.locator('[data-setting-id="lora.hopLimit"]').getByRole('button', { name: 'Increase' }).click();
}

/** Phone: Long Fast from the preset sheet. */
async function pickLongFast(page: Page) {
  await page.getByRole('button', { name: 'Modem Preset' }).click();
  await page.getByRole('dialog', { name: 'Modem Preset' }).getByRole('radio', { name: /^LONG_FAST/ }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
}

/** Desktop: Long Fast and hop limit 4 on LoRa, Local only on Device, then back to LoRa. */
async function queueLoraAndDevice(page: Page) {
  await page.getByLabel('Modem Preset').selectOption('0');
  await page.getByLabel('Hop Limit').fill('4');
  const nav = page.getByRole('navigation', { name: 'Settings' });
  await nav.getByRole('link', { name: 'Device', exact: true }).click();
  await page.getByRole('main').getByRole('link', { name: /^Device/ }).first().click();
  await page.getByLabel(/Rebroadcast Mode/).selectOption('2');
  await nav.getByRole('link', { name: 'LoRa' }).click();
  await page.getByRole('region', { name: 'Unsaved radio changes' }).getByText(/3 changes in LoRa and Device/).waitFor();
}

const ON_24H = { enabled: true, lookbackHours: 24 };
const CANDIDATE_SITE = {
  id: 7, sourceId: 'src-g2', label: 'Candidate site', description: 'Rooftop survey', latitude: 37.99, longitude: 23.76,
  altitude: null, icon: 'pin', color: 'amber', createdBy: 1, createdAt: Date.now() - 86_400_000, updatedAt: Date.now() - 86_400_000,
};

/** Today's Map Analysis config (localStorage `mapAnalysis.config.v1`) with these layers on, then the page reloads. */
async function presetAnalysis(page: Page, layers: Record<string, { enabled: boolean; lookbackHours: number | null }>, extra: object = {}): Promise<void> {
  await page.evaluate(([l, e]) => {
    const key = 'mapAnalysis.config.v1';
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null') ?? {};
    localStorage.setItem(key, JSON.stringify({ version: 1, ...stored, ...e, layers: { ...(stored.layers ?? {}), ...l } }));
  }, [layers, extra] as const);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.locator('.leaflet-marker-icon', { hasText: 'KFR' }).waitFor();
}

/** Today's Mesh Issues view state (localStorage `meshIssues.viewState.v1`): these sections open and these filters, then the page reloads. */
async function presetMeshIssues(page: Page, expandedTypes: string[], filters: object): Promise<void> {
  await page.evaluate(([types, f]) => {
    localStorage.setItem('meshIssues.viewState.v1', JSON.stringify({
      version: 1, view: 'byIssue', sortByType: {}, expandedNodes: [], expandedTypes: types,
      filters: { severities: [], tiers: [], issueTypes: [], sources: [], q: '', includeClosed: false, includeDismissed: false, ...f },
    }));
  }, [expandedTypes, filters] as const);
  await page.reload();
  await page.waitForLoadState('networkidle');
}

/** Opens the router cluster's finding (recommendation, map, members), as 6-02 and 6-09 draw it. */
async function showClusterDetails(page: Page): Promise<void> {
  const section = page.locator('section', { has: page.getByRole('button', { name: /^B1 Router cluster/, expanded: true }) });
  await section.getByRole('button', { name: 'Show details' }).click();
  await section.getByRole('button', { name: 'Show map' }).click();
  await section.locator('.leaflet-container').waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
}

/** Opens the Overview map's Tools menu, and picks `item` if given. */
async function openTools(page: Page, item?: string): Promise<void> {
  await page.getByRole('button', { name: 'Tools' }).click();
  const menu = page.getByRole('menu', { name: 'Tools' });
  await menu.waitFor();
  if (item) await menu.getByRole('menuitemradio', { name: new RegExp(`^${item}`) }).click();
}

/** Phone (Task 4.3): a button on the bar under the map opens its sheet; Tools and Time open the one Tools sheet. */
async function openPhoneSheet(page: Page, button: 'Tools' | 'Time' | 'Layers'): Promise<void> {
  await page.getByRole('toolbar', { name: 'Map tools' }).getByRole('button', { name: new RegExp(`^${button}`) }).click();
  await page.getByRole('dialog', { name: button === 'Layers' ? 'Layers' : 'Tools' }).waitFor();
}

/** Kifisia Rooftop's detected renumbering, served for this shot, then the page reloads. */
async function serveRenumbering(page: Page): Promise<void> {
  await page.route((url) => url.pathname.endsWith('/api/nodes/identity-changes'), (route) =>
    route.fulfill({ json: renumberedFixtures['GET /api/nodes/identity-changes']() }),
  );
  await page.reload();
  await page.waitForLoadState('networkidle');
}

/** As serveRenumbering, on the Admin tab: waits for 15-03 / 15-16's notice. */
async function showRenumbering(page: Page): Promise<void> {
  await serveRenumbering(page);
  await page.getByRole('button', { name: /Merge history…/ }).waitFor();
}

/**
 * Waits for the map to stop moving and for its tiles to load, in place of a fixed sleep over the
 * centring fly-to (up to 2 s) and the tile loads. The map instance is not reachable from the page, so
 * "moved" is read off the DOM: the map pane's transform and the tile layers' z-order held for 20 frames
 * with no tile loading and no zoom or pan animation class.
 */
async function mapSettled(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const w = window as unknown as { __mapSettle?: { key: string; frames: number } };
      const pane = document.querySelector<HTMLElement>('.leaflet-map-pane');
      if (!pane) return false;
      const busy = !!document.querySelector('.leaflet-tile-loading, .leaflet-zoom-anim, .leaflet-pan-anim');
      const key = pane.style.transform + [...document.querySelectorAll<HTMLElement>('.leaflet-tile-container')].map((c) => c.style.zIndex).join();
      const prev = w.__mapSettle;
      w.__mapSettle = { key, frames: !busy && prev?.key === key ? prev.frames + 1 : 0 };
      return w.__mapSettle.frames >= 20;
    },
    undefined,
    { polling: 'raf' },
  );
}

/** The phone node page's tile, opening the Node actions sheet on that tab. */
async function openNodeTile(page: Page, name: 'Ask the node' | 'Organise' | 'Data'): Promise<void> {
  await nodeHeading(page, 'Kifisia Rooftop');
  await page.getByRole('button', { name, exact: true }).click();
  await page.getByRole('dialog', { name: /Node actions/ }).waitFor();
}

async function nodeHeading(page: Page, name: string): Promise<void> {
  await page.getByRole('heading', { level: 1, name }).waitFor();
}

/** Scroll the node page until its full header has slid under the bar, and wait for the one-bar header. */
async function collapseNodeHeader(page: Page): Promise<void> {
  await page.getByTestId('node-bar').evaluate((bar) => {
    const header = bar.nextElementSibling as HTMLElement;
    bar.parentElement!.scrollTop = header.offsetTop + header.offsetHeight - bar.offsetHeight + 8;
  });
  await page.locator('[data-testid="node-bar"][data-collapsed]').waitFor();
}

async function searchRelay(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Search Messages' }).or(page.getByRole('region', { name: 'Search Messages' }));
  await dialog.getByRole('textbox', { name: 'Search for text in messages...' }).fill('relay');
  await dialog.getByRole('button', { name: 'Search', exact: true }).click();
  await dialog.getByText(/Showing 5 of 31 results/).waitFor();
}

/** Past the unmessageable banner, to the conversation. */
async function openDm(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Message anyway' }).click();
  await page.getByText('Running one now').waitFor();
}

/** Right-clicks the map (a long-press on touch fires the same event), then picks `item` if given. */
async function openMapMenu(page: Page, item?: string): Promise<void> {
  const map = page.locator('.leaflet-container');
  const box = (await map.boundingBox())!;
  // Clear of the desktop's node list (left) and the phone's map buttons (right).
  await map.click({ button: 'right', position: { x: box.width * 0.45, y: box.height * 0.4 } });
  const menu = page.getByRole('menu', { name: 'Map actions' });
  await menu.waitFor();
  if (item) await menu.getByRole('menuitem', { name: new RegExp(`^${item}`) }).click();
}

/** Trailhead's popup (its marker may sit under the phone's overlay: the DOM click goes to Leaflet), then one of its actions. */
async function openTrailhead(page: Page, action: 'Edit' | 'Delete…'): Promise<void> {
  await page.locator('.waypoint-icon', { hasText: '\u26FA' }).dispatchEvent('click');
  await page.locator('.leaflet-popup').getByRole('button', { name: action }).click();
}

/** A row of the Users list (desktop column or phone list). */
async function openUserRow(page: Page, name: string): Promise<void> {
  await page.getByRole('list', { name: 'Users' }).getByRole('button', { name: new RegExp(`^${name}\\b`) }).click();
}

/** 16-06 / 16-07: the board's two ticks. */
async function tickTwoQuiet(page: Page): Promise<void> {
  await page.getByRole('checkbox', { name: 'Test bench T-Beam' }).check();
  await page.getByRole('checkbox', { name: 'Lycabettus Hiker' }).check();
}
