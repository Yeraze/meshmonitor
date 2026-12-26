/**
 * Multi-Database Notifications Repository Tests
 *
 * Validates NotificationsRepository against SQLite, PostgreSQL, and MySQL backends
 * using the shared test factory from test-utils.ts.
 *
 * SQLite: always runs (in-memory)
 * PostgreSQL: requires test container on port 5433 (skipped if unavailable)
 * MySQL: requires test container on port 3307 (skipped if unavailable)
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, beforeAll } from 'vitest';
import { NotificationsRepository, NotificationPreferences } from './notifications.js';
import { ALL_SOURCES } from './base.js';
import {
  TestBackend,
  createPostgresBackend,
  createMysqlBackend,
  clearTable,
  postgresAvailable,
  mysqlAvailable,
} from './test-utils.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';

const POSTGRES_CREATE = `
  DROP TABLE IF EXISTS read_messages CASCADE;
  DROP TABLE IF EXISTS messages CASCADE;
  DROP TABLE IF EXISTS user_notification_preferences CASCADE;
  DROP TABLE IF EXISTS push_subscriptions CASCADE;
  DROP TABLE IF EXISTS users CASCADE;
  DROP TABLE IF EXISTS nodes CASCADE;

  CREATE TABLE nodes (
    "nodeNum" BIGINT PRIMARY KEY,
    "longName" TEXT,
    "shortName" TEXT,
    "macAddr" TEXT,
    "hwModel" TEXT,
    "role" TEXT,
    "firmwareVersion" TEXT,
    "hasDefaultChannel" BOOLEAN DEFAULT FALSE,
    "numOnlineLocalNodes" INTEGER,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    altitude DOUBLE PRECISION,
    snr DOUBLE PRECISION,
    "lastHeard" BIGINT,
    "isOnline" BOOLEAN DEFAULT FALSE,
    "uptimeSeconds" BIGINT,
    "hasXeddsaSigned" BOOLEAN,
    "lastSignedAt" BIGINT,
    "airUtilTx" DOUBLE PRECISION,
    "channelUtilization" DOUBLE PRECISION,
    "hopsAway" INTEGER,
    "isFavorite" BOOLEAN DEFAULT FALSE,
    "isIgnored" BOOLEAN DEFAULT FALSE,
    "outboundMessage" TEXT,
    "nodeId" TEXT,
    "viaMqtt" BOOLEAN DEFAULT FALSE,
    "createdAt" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" BIGINT NOT NULL DEFAULT 0,
    "publicKey" TEXT,
    "inferredKey" BOOLEAN DEFAULT FALSE,
    "isManaged" BOOLEAN DEFAULT FALSE,
    "keyMismatch" BOOLEAN DEFAULT FALSE
  );

  CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    "passwordHash" TEXT,
    email TEXT,
    "displayName" TEXT,
    "authMethod" TEXT NOT NULL DEFAULT 'local',
    "oidcSubject" TEXT UNIQUE,
    "isAdmin" BOOLEAN NOT NULL DEFAULT FALSE,
    "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
    "passwordLocked" BOOLEAN DEFAULT FALSE,
    "mfaEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
    "mfaSecret" TEXT,
    "createdAt" BIGINT NOT NULL,
    "updatedAt" BIGINT NOT NULL
  );

  CREATE TABLE push_subscriptions (
    id SERIAL PRIMARY KEY,
    "userId" INTEGER REFERENCES users(id) ON DELETE CASCADE,
    "sourceId" TEXT NOT NULL DEFAULT '',
    endpoint TEXT NOT NULL,
    "p256dhKey" TEXT NOT NULL,
    "authKey" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" BIGINT NOT NULL,
    "updatedAt" BIGINT NOT NULL,
    "lastUsedAt" BIGINT,
    UNIQUE("userId", endpoint, "sourceId")
  );

  CREATE TABLE user_notification_preferences (
    id SERIAL PRIMARY KEY,
    "userId" INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    "sourceId" TEXT NOT NULL DEFAULT '',
    "notifyOnMessage" BOOLEAN DEFAULT TRUE,
    "notifyOnDirectMessage" BOOLEAN DEFAULT TRUE,
    "notifyOnChannelMessage" BOOLEAN DEFAULT FALSE,
    "notifyOnEmoji" BOOLEAN DEFAULT FALSE,
    "notifyOnNewNode" BOOLEAN DEFAULT TRUE,
    "notifyOnTraceroute" BOOLEAN DEFAULT TRUE,
    "notifyOnInactiveNode" BOOLEAN DEFAULT FALSE,
    "notifyOnLowBattery" BOOLEAN DEFAULT FALSE,
    "lowBatteryThreshold" INTEGER DEFAULT 20,
    "lowBatteryVoltageThreshold" INTEGER DEFAULT 3300,
    "notifyOnWaypoint" BOOLEAN DEFAULT FALSE,
    "notifyOnMention" BOOLEAN DEFAULT FALSE,
    "notifyOnAutoTrace" BOOLEAN DEFAULT FALSE,
    "notifyOnReply" BOOLEAN DEFAULT FALSE,
    "waypointRadiusKm" DOUBLE PRECISION DEFAULT 10,
    "waypointCenterLat" DOUBLE PRECISION,
    "waypointCenterLon" DOUBLE PRECISION,
    "notifyOnServerEvents" BOOLEAN DEFAULT FALSE,
    "prefixWithNodeName" BOOLEAN DEFAULT FALSE,
    "appriseEnabled" BOOLEAN DEFAULT TRUE,
    "appriseUrls" TEXT,
    "enabledChannels" TEXT,
    "monitoredNodes" TEXT,
    "whitelist" TEXT,
    "blacklist" TEXT,
    "notifyOnMqtt" BOOLEAN DEFAULT TRUE,
    "mutedChannels" TEXT,
    "mutedDMs" TEXT,
    "messageTitleTemplate" TEXT,
    "messageBodyTemplate" TEXT,
    "messageTextMaxPush" INTEGER,
    "messageTextMaxApprise" INTEGER,
    "pushSourceIds" TEXT,
    "meshDefaultsSaved" BOOLEAN DEFAULT FALSE,
    "createdAt" BIGINT NOT NULL,
    "updatedAt" BIGINT NOT NULL,
    UNIQUE("userId", "sourceId")
  );

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    "fromNodeNum" BIGINT NOT NULL,
    "toNodeNum" BIGINT NOT NULL,
    "fromNodeId" TEXT NOT NULL,
    "toNodeId" TEXT NOT NULL,
    text TEXT NOT NULL,
    channel INTEGER NOT NULL DEFAULT 0,
    portnum INTEGER,
    "requestId" INTEGER,
    timestamp BIGINT NOT NULL,
    "rxTime" BIGINT,
    "hopStart" INTEGER,
    "hopLimit" INTEGER,
    "relayNode" BIGINT,
    "replyId" BIGINT,
    emoji INTEGER,
    "viaMqtt" BOOLEAN,
    "rxSnr" DOUBLE PRECISION,
    "rxRssi" DOUBLE PRECISION,
    "sourceId" TEXT
  );

  CREATE TABLE read_messages (
    id SERIAL PRIMARY KEY,
    "userId" INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    "messageId" TEXT NOT NULL,
    "readAt" BIGINT NOT NULL,
    UNIQUE ("messageId", "userId")
  );
`;

const MYSQL_CREATE = `
  SET FOREIGN_KEY_CHECKS = 0;
  DROP TABLE IF EXISTS read_messages;
  DROP TABLE IF EXISTS messages;
  DROP TABLE IF EXISTS user_notification_preferences;
  DROP TABLE IF EXISTS push_subscriptions;
  DROP TABLE IF EXISTS users;
  DROP TABLE IF EXISTS nodes;
  SET FOREIGN_KEY_CHECKS = 1;

  CREATE TABLE nodes (
    nodeNum BIGINT PRIMARY KEY,
    longName TEXT,
    shortName TEXT,
    macAddr TEXT,
    hwModel TEXT,
    role TEXT,
    firmwareVersion TEXT,
    hasDefaultChannel BOOLEAN DEFAULT FALSE,
    numOnlineLocalNodes INTEGER,
    latitude DOUBLE,
    longitude DOUBLE,
    altitude DOUBLE,
    snr DOUBLE,
    lastHeard BIGINT,
    isOnline BOOLEAN DEFAULT FALSE,
    uptimeSeconds BIGINT,
    hasXeddsaSigned BOOLEAN,
    lastSignedAt BIGINT,
    airUtilTx DOUBLE,
    channelUtilization DOUBLE,
    hopsAway INTEGER,
    isFavorite BOOLEAN DEFAULT FALSE,
    isIgnored BOOLEAN DEFAULT FALSE,
    outboundMessage TEXT,
    nodeId TEXT,
    viaMqtt BOOLEAN DEFAULT FALSE,
    createdAt BIGINT NOT NULL DEFAULT 0,
    updatedAt BIGINT NOT NULL DEFAULT 0,
    publicKey TEXT,
    inferredKey BOOLEAN DEFAULT FALSE,
    isManaged BOOLEAN DEFAULT FALSE,
    keyMismatch BOOLEAN DEFAULT FALSE
  );

  CREATE TABLE users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(255) NOT NULL UNIQUE,
    passwordHash VARCHAR(255),
    email VARCHAR(255),
    displayName VARCHAR(255),
    authMethod VARCHAR(32) NOT NULL DEFAULT 'local',
    oidcSubject VARCHAR(255) UNIQUE,
    isAdmin BOOLEAN NOT NULL DEFAULT FALSE,
    isActive BOOLEAN NOT NULL DEFAULT TRUE,
    passwordLocked BOOLEAN DEFAULT FALSE,
    mfaEnabled BOOLEAN NOT NULL DEFAULT FALSE,
    mfaSecret TEXT,
    createdAt BIGINT NOT NULL,
    updatedAt BIGINT NOT NULL
  );

  CREATE TABLE push_subscriptions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    userId INTEGER REFERENCES users(id) ON DELETE CASCADE,
    sourceId VARCHAR(64) NOT NULL DEFAULT '',
    endpoint TEXT NOT NULL,
    p256dhKey VARCHAR(512) NOT NULL,
    authKey VARCHAR(128) NOT NULL,
    userAgent VARCHAR(512),
    createdAt BIGINT NOT NULL,
    updatedAt BIGINT NOT NULL,
    lastUsedAt BIGINT,
    UNIQUE KEY unique_user_endpoint_source (userId, endpoint(255), sourceId)
  );

  CREATE TABLE user_notification_preferences (
    id INT AUTO_INCREMENT PRIMARY KEY,
    userId INTEGER NOT NULL,
    sourceId VARCHAR(64) NOT NULL DEFAULT '',
    UNIQUE KEY uniq_user_source (userId, sourceId),
    notifyOnMessage BOOLEAN DEFAULT TRUE,
    notifyOnDirectMessage BOOLEAN DEFAULT TRUE,
    notifyOnChannelMessage BOOLEAN DEFAULT FALSE,
    notifyOnEmoji BOOLEAN DEFAULT FALSE,
    notifyOnNewNode BOOLEAN DEFAULT TRUE,
    notifyOnTraceroute BOOLEAN DEFAULT TRUE,
    notifyOnInactiveNode BOOLEAN DEFAULT FALSE,
    notifyOnLowBattery BOOLEAN DEFAULT FALSE,
    lowBatteryThreshold INT DEFAULT 20,
    lowBatteryVoltageThreshold INT DEFAULT 3300,
    notifyOnWaypoint BOOLEAN DEFAULT FALSE,
    notifyOnMention BOOLEAN DEFAULT FALSE,
    notifyOnAutoTrace BOOLEAN DEFAULT FALSE,
    notifyOnReply BOOLEAN DEFAULT FALSE,
    waypointRadiusKm DOUBLE DEFAULT 10,
    waypointCenterLat DOUBLE,
    waypointCenterLon DOUBLE,
    notifyOnServerEvents BOOLEAN DEFAULT FALSE,
    prefixWithNodeName BOOLEAN DEFAULT FALSE,
    appriseEnabled BOOLEAN DEFAULT TRUE,
    appriseUrls TEXT,
    enabledChannels TEXT,
    monitoredNodes TEXT,
    whitelist TEXT,
    blacklist TEXT,
    notifyOnMqtt BOOLEAN DEFAULT TRUE,
    mutedChannels TEXT,
    mutedDMs TEXT,
    messageTitleTemplate TEXT,
    messageBodyTemplate TEXT,
    messageTextMaxPush INT,
    messageTextMaxApprise INT,
    pushSourceIds TEXT,
    meshDefaultsSaved BOOLEAN DEFAULT FALSE,
    createdAt BIGINT NOT NULL,
    updatedAt BIGINT NOT NULL,
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE messages (
    id VARCHAR(64) PRIMARY KEY,
    fromNodeNum BIGINT NOT NULL,
    toNodeNum BIGINT NOT NULL,
    fromNodeId VARCHAR(64) NOT NULL,
    toNodeId VARCHAR(64) NOT NULL,
    \`text\` TEXT NOT NULL,
    channel INTEGER NOT NULL DEFAULT 0,
    portnum INTEGER,
    requestId INTEGER,
    timestamp BIGINT NOT NULL,
    rxTime BIGINT,
    hopStart INTEGER,
    hopLimit INTEGER,
    relayNode BIGINT,
    replyId BIGINT,
    emoji INTEGER,
    viaMqtt BOOLEAN,
    rxSnr DOUBLE,
    rxRssi DOUBLE,
    sourceId VARCHAR(36)
  );

  CREATE TABLE read_messages (
    id INT AUTO_INCREMENT PRIMARY KEY,
    userId INTEGER NOT NULL,
    messageId VARCHAR(64) NOT NULL,
    readAt BIGINT NOT NULL,
    UNIQUE KEY unique_message_user (messageId, userId),
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
  );
`;

// Default test preferences
function makeDefaultPrefs(overrides: Partial<NotificationPreferences> = {}): NotificationPreferences {
  return {
    enableWebPush: false,
    enableApprise: false,
    enabledChannels: [],
    enableDirectMessages: false,
    notifyOnEmoji: false,
    notifyOnMqtt: false,
    notifyOnNewNode: false,
    notifyOnTraceroute: false,
    notifyOnInactiveNode: false,
    notifyOnLowBattery: false,
    lowBatteryThreshold: 20,
    lowBatteryVoltageThreshold: 3300,
    notifyOnServerEvents: false,
    prefixWithNodeName: false,
    monitoredNodes: [],
    whitelist: [],
    blacklist: [],
    appriseUrls: [],
    ...overrides,
  };
}

// SQL to insert a test user per backend
function insertUserSql(backend: TestBackend, id: number, username: string): string {
  const now = Date.now();
  if (backend.dbType === 'sqlite') {
    return `INSERT INTO users (id, username, password_hash, auth_provider, is_admin, is_active, mfa_enabled, created_at, updated_at) VALUES (${id}, '${username}', 'hash', 'local', 0, 1, 0, ${now}, ${now})`;
  } else if (backend.dbType === 'postgres') {
    return `INSERT INTO users (id, username, "passwordHash", "authMethod", "isAdmin", "isActive", "mfaEnabled", "createdAt", "updatedAt") VALUES (${id}, '${username}', 'hash', 'local', FALSE, TRUE, FALSE, ${now}, ${now})`;
  } else {
    return `INSERT INTO users (id, username, passwordHash, authMethod, isAdmin, isActive, mfaEnabled, createdAt, updatedAt) VALUES (${id}, '${username}', 'hash', 'local', FALSE, TRUE, FALSE, ${now}, ${now})`;
  }
}

// SQL to insert a test message per backend
function insertMessageSql(backend: TestBackend, id: string, channel: number, portnum: number, timestamp: number, fromNodeId: string = '!node1', toNodeId: string = '!node2'): string {
  if (backend.dbType === 'sqlite') {
    return `INSERT INTO messages (id, fromNodeNum, toNodeNum, fromNodeId, toNodeId, text, channel, portnum, timestamp, createdAt) VALUES ('${id}', 1, 2, '${fromNodeId}', '${toNodeId}', 'test', ${channel}, ${portnum}, ${timestamp}, ${timestamp})`;
  } else if (backend.dbType === 'postgres') {
    return `INSERT INTO messages (id, "fromNodeNum", "toNodeNum", "fromNodeId", "toNodeId", text, channel, portnum, timestamp) VALUES ('${id}', 1, 2, '${fromNodeId}', '${toNodeId}', 'test', ${channel}, ${portnum}, ${timestamp})`;
  } else {
    return `INSERT INTO messages (id, fromNodeNum, toNodeNum, fromNodeId, toNodeId, \`text\`, channel, portnum, timestamp) VALUES ('${id}', 1, 2, '${fromNodeId}', '${toNodeId}', 'test', ${channel}, ${portnum}, ${timestamp})`;
  }
}

// SQL to insert a test message tagged with a sourceId (per-source tests, #3712)
function insertMessageWithSourceSql(backend: TestBackend, id: string, channel: number, portnum: number, timestamp: number, sourceId: string, fromNodeId: string = '!node1', toNodeId: string = '!node2'): string {
  if (backend.dbType === 'sqlite') {
    return `INSERT INTO messages (id, fromNodeNum, toNodeNum, fromNodeId, toNodeId, text, channel, portnum, timestamp, createdAt, sourceId) VALUES ('${id}', 1, 2, '${fromNodeId}', '${toNodeId}', 'test', ${channel}, ${portnum}, ${timestamp}, ${timestamp}, '${sourceId}')`;
  } else if (backend.dbType === 'postgres') {
    return `INSERT INTO messages (id, "fromNodeNum", "toNodeNum", "fromNodeId", "toNodeId", text, channel, portnum, timestamp, "sourceId") VALUES ('${id}', 1, 2, '${fromNodeId}', '${toNodeId}', 'test', ${channel}, ${portnum}, ${timestamp}, '${sourceId}')`;
  } else {
    return `INSERT INTO messages (id, fromNodeNum, toNodeNum, fromNodeId, toNodeId, \`text\`, channel, portnum, timestamp, sourceId) VALUES ('${id}', 1, 2, '${fromNodeId}', '${toNodeId}', 'test', ${channel}, ${portnum}, ${timestamp}, '${sourceId}')`;
  }
}

// SQL to insert a text message flagged as received via MQTT (viaMqtt = true).
// Used to assert the excludeMqtt unread filter (#3787).
function insertMqttMessageSql(backend: TestBackend, id: string, channel: number, timestamp: number): string {
  if (backend.dbType === 'sqlite') {
    return `INSERT INTO messages (id, fromNodeNum, toNodeNum, fromNodeId, toNodeId, text, channel, portnum, timestamp, createdAt, viaMqtt) VALUES ('${id}', 1, 2, '!node1', '!node2', 'test', ${channel}, 1, ${timestamp}, ${timestamp}, 1)`;
  } else if (backend.dbType === 'postgres') {
    return `INSERT INTO messages (id, "fromNodeNum", "toNodeNum", "fromNodeId", "toNodeId", text, channel, portnum, timestamp, "viaMqtt") VALUES ('${id}', 1, 2, '!node1', '!node2', 'test', ${channel}, 1, ${timestamp}, true)`;
  } else {
    return `INSERT INTO messages (id, fromNodeNum, toNodeNum, fromNodeId, toNodeId, \`text\`, channel, portnum, timestamp, viaMqtt) VALUES ('${id}', 1, 2, '!node1', '!node2', 'test', ${channel}, 1, ${timestamp}, true)`;
  }
}

// SQL to insert a node (needed for foreign keys in messages for sqlite)
function insertNodeSql(backend: TestBackend, nodeNum: number): string {
  const now = Date.now();
  if (backend.dbType === 'sqlite') {
    const nodeId = `!${nodeNum.toString(16).padStart(8, '0')}`;
    return `INSERT OR IGNORE INTO nodes (nodeNum, nodeId, sourceId, createdAt, updatedAt) VALUES (${nodeNum}, '${nodeId}', 'default', ${now}, ${now})`;
  } else if (backend.dbType === 'postgres') {
    return `INSERT INTO nodes ("nodeNum", "createdAt", "updatedAt") VALUES (${nodeNum}, ${now}, ${now}) ON CONFLICT DO NOTHING`;
  } else {
    return `INSERT IGNORE INTO nodes (nodeNum, createdAt, updatedAt) VALUES (${nodeNum}, ${now}, ${now})`;
  }
}

/**
 * Shared test suite that runs against any backend.
 */
function runNotificationsTests(getBackend: () => TestBackend) {
  let repo: NotificationsRepository;

  beforeEach(async () => {
    const backend = getBackend();
    if (!backend.available) return;
    repo = new NotificationsRepository(backend.drizzleDb, backend.dbType);
    // Insert test nodes for message foreign keys
    await backend.exec(insertNodeSql(backend, 1));
    await backend.exec(insertNodeSql(backend, 2));
  });

  // ============ MESH-WIDE ROW (#5729) ============

  describe('Mesh-wide row (#5729)', () => {
    it('setPushSourceIds writes an unsaved row that no "who has X on" read counts', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }
      await backend.exec(insertUserSql(backend, 1, 'meshuser'));

      await repo.setPushSourceIds(1, ['src-b', 'src-a', 'src-a']);

      expect(await repo.getMeshPreferences(1)).toMatchObject({ saved: false, pushSourceIds: ['src-a', 'src-b'] });
      expect(await repo.getUserPreferenceRows(1)).toEqual([]);
      expect(await repo.getUsersWithServiceEnabled('web_push')).toEqual([]);
      expect(await repo.getUsersWithServiceEnabled('apprise')).toEqual([]);
      expect(await repo.getUsersWithInactiveNodeNotifications()).toEqual([]);
      expect(await repo.getOverrideSourceIds(1)).toEqual([]);

      await repo.setPushSourceIds(1, null);
      expect((await repo.getMeshPreferences(1))?.pushSourceIds).toBeNull();
    });

    it('a mesh-wide save marks the row saved and keeps the push list unless given', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }
      await backend.exec(insertUserSql(backend, 1, 'meshuser'));
      await repo.setPushSourceIds(1, ['src-a']);

      await repo.saveUserPreferences(1, makeDefaultPrefs({ notifyOnNewNode: true, enableApprise: true }), '__mesh__', { meshDefaultsSaved: true });

      const mesh = await repo.getMeshPreferences(1);
      expect(mesh).toMatchObject({ saved: true, pushSourceIds: ['src-a'] });
      expect(mesh?.prefs.notifyOnNewNode).toBe(true);
      expect(await repo.getUserPreferenceRows(1)).toHaveLength(1);
      expect(await repo.getUsersWithServiceEnabled('apprise')).toEqual([1]);
    });

    it('deleteUserPreferences drops one source row; getOverrideSourceIds lists real sources only', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }
      await backend.exec(insertUserSql(backend, 1, 'meshuser'));
      await repo.saveUserPreferences(1, makeDefaultPrefs(), 'src-a');
      await repo.saveUserPreferences(1, makeDefaultPrefs(), 'src-b');
      await repo.saveUserPreferences(1, makeDefaultPrefs(), '');
      await repo.setPushSourceIds(1, null);

      expect((await repo.getOverrideSourceIds(1)).sort()).toEqual(['src-a', 'src-b']);
      expect(await repo.deleteUserPreferences(1, 'src-a')).toBe(true);
      expect(await repo.deleteUserPreferences(1, 'src-a')).toBe(false);
      expect(await repo.getOverrideSourceIds(1)).toEqual(['src-b']);
      expect(await repo.getMeshPreferences(1)).not.toBeNull();
    });
  });

  // ============ PUSH SUBSCRIPTIONS ============

  describe('Push Subscriptions', () => {
    it('saveSubscription and getUserSubscriptions - save and retrieve', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));

      await repo.saveSubscription({
        userId: 1,
        sourceId: 'src-test',
        endpoint: 'https://push.example.com/sub1',
        p256dhKey: 'key-p256dh-1',
        authKey: 'key-auth-1',
      });

      const subs = await repo.getUserSubscriptions(1);
      expect(subs).toHaveLength(1);
      expect(subs[0].endpoint).toBe('https://push.example.com/sub1');
      expect(subs[0].p256dhKey).toBe('key-p256dh-1');
      expect(subs[0].authKey).toBe('key-auth-1');
      expect(subs[0].userId).toBe(1);
    });

    it('saveSubscription - upserts on duplicate endpoint', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));

      await repo.saveSubscription({
        userId: 1,
        sourceId: 'src-test',
        endpoint: 'https://push.example.com/sub1',
        p256dhKey: 'key-old',
        authKey: 'auth-old',
      });

      await repo.saveSubscription({
        userId: 1,
        sourceId: 'src-test',
        endpoint: 'https://push.example.com/sub1',
        p256dhKey: 'key-new',
        authKey: 'auth-new',
      });

      const subs = await repo.getUserSubscriptions(1);
      expect(subs).toHaveLength(1);
      expect(subs[0].p256dhKey).toBe('key-new');
      expect(subs[0].authKey).toBe('auth-new');
    });

    it('getUserSubscriptions - returns empty array for user with no subscriptions', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      const subs = await repo.getUserSubscriptions(999);
      expect(subs).toEqual([]);
    });

    it('getUserSubscriptions - returns all when userId is null', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'user1'));
      await backend.exec(insertUserSql(backend, 2, 'user2'));

      await repo.saveSubscription({
        userId: 1,
        sourceId: 'src-test',
        endpoint: 'https://push.example.com/a',
        p256dhKey: 'k1',
        authKey: 'a1',
      });
      await repo.saveSubscription({
        userId: 2,
        sourceId: 'src-test',
        endpoint: 'https://push.example.com/b',
        p256dhKey: 'k2',
        authKey: 'a2',
      });

      const subs = await repo.getUserSubscriptions(null);
      expect(subs.length).toBeGreaterThanOrEqual(2);
    });

    it('removeSubscription - removes by endpoint', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));

      await repo.saveSubscription({
        userId: 1,
        sourceId: 'src-test',
        endpoint: 'https://push.example.com/to-remove',
        p256dhKey: 'k1',
        authKey: 'a1',
      });
      await repo.saveSubscription({
        userId: 1,
        sourceId: 'src-test',
        endpoint: 'https://push.example.com/to-keep',
        p256dhKey: 'k2',
        authKey: 'a2',
      });

      await repo.removeSubscription('https://push.example.com/to-remove');

      const subs = await repo.getUserSubscriptions(1);
      expect(subs).toHaveLength(1);
      expect(subs[0].endpoint).toBe('https://push.example.com/to-keep');
    });

    it('removeSubscription with sourceId - removes only that source for the endpoint (#5493)', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      const endpoint = 'https://push.example.com/shared-browser';
      await repo.saveSubscription({ userId: 1, sourceId: 'src-a', endpoint, p256dhKey: 'k', authKey: 'a' });
      await repo.saveSubscription({ userId: 1, sourceId: 'src-b', endpoint, p256dhKey: 'k', authKey: 'a' });

      await repo.removeSubscription(endpoint, 'src-a');

      const subs = await repo.getUserSubscriptions(1);
      expect(subs).toHaveLength(1);
      expect(subs[0].sourceId).toBe('src-b');
      expect(await repo.getSubscriptionSourceIds(endpoint)).toEqual(['src-b']);
    });

    it('removeSubscription without sourceId - removes every source for the endpoint (#5493)', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      const endpoint = 'https://push.example.com/shared-browser';
      await repo.saveSubscription({ userId: 1, sourceId: 'src-a', endpoint, p256dhKey: 'k', authKey: 'a' });
      await repo.saveSubscription({ userId: 1, sourceId: 'src-b', endpoint, p256dhKey: 'k', authKey: 'a' });
      await repo.saveSubscription({ userId: 1, sourceId: 'src-a', endpoint: 'https://push.example.com/other', p256dhKey: 'k', authKey: 'a' });

      await repo.removeSubscription(endpoint);

      expect(await repo.getSubscriptionSourceIds(endpoint)).toEqual([]);
      expect(await repo.getSubscriptionSourceIds('https://push.example.com/other')).toEqual(['src-a']);
    });

    it('getSubscriptionSourceIds - distinct sourceIds for the endpoint (#5493)', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'user1'));
      await backend.exec(insertUserSql(backend, 2, 'user2'));
      const endpoint = 'https://push.example.com/shared-browser';
      // Two users on the same browser + source yield one distinct sourceId.
      await repo.saveSubscription({ userId: 1, sourceId: 'src-a', endpoint, p256dhKey: 'k', authKey: 'a' });
      await repo.saveSubscription({ userId: 2, sourceId: 'src-a', endpoint, p256dhKey: 'k', authKey: 'a' });
      await repo.saveSubscription({ userId: 1, sourceId: 'src-b', endpoint, p256dhKey: 'k', authKey: 'a' });

      const ids = await repo.getSubscriptionSourceIds(endpoint);
      expect([...ids].sort()).toEqual(['src-a', 'src-b']);
      expect(await repo.getSubscriptionSourceIds('https://push.example.com/none')).toEqual([]);
    });

    it('removeSubscription - no error when endpoint does not exist', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await expect(repo.removeSubscription('https://nonexistent.example.com')).resolves.not.toThrow();
    });

    it('getAllSubscriptions - returns all subscriptions', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'user1'));
      await backend.exec(insertUserSql(backend, 2, 'user2'));

      await repo.saveSubscription({ userId: 1, sourceId: 'src-test', endpoint: 'https://a.com', p256dhKey: 'k1', authKey: 'a1' });
      await repo.saveSubscription({ userId: 2, sourceId: 'src-test', endpoint: 'https://b.com', p256dhKey: 'k2', authKey: 'a2' });

      const all = await repo.getAllSubscriptions();
      expect(all.length).toBeGreaterThanOrEqual(2);
    });
  });

  // ============ USER NOTIFICATION PREFERENCES ============

  describe('User Notification Preferences', () => {
    it('saveUserPreferences and getUserPreferences - save and retrieve', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));

      const prefs = makeDefaultPrefs({
        enableWebPush: true,
        enableApprise: true,
        notifyOnNewNode: true,
        notifyOnLowBattery: true,
        lowBatteryThreshold: 15,
        appriseUrls: ['http://apprise.example.com'],
        monitoredNodes: ['!node1', '!node2'],
        enabledChannels: [0, 1],
      });

      const saved = await repo.saveUserPreferences(1, prefs);
      expect(saved).toBe(true);

      const result = await repo.getUserPreferences(1);
      expect(result).not.toBeNull();
      expect(result!.enableWebPush).toBe(true);
      expect(result!.enableApprise).toBe(true);
      expect(result!.notifyOnNewNode).toBe(true);
      expect(result!.notifyOnLowBattery).toBe(true);
      expect(result!.lowBatteryThreshold).toBe(15);
      expect(result!.appriseUrls).toEqual(['http://apprise.example.com']);
      expect(result!.monitoredNodes).toEqual(['!node1', '!node2']);
      expect(result!.enabledChannels).toEqual([0, 1]);
    });

    it('message templates (#5593) - default NULL, round-trip, cleared, and isolated per source', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));

      // A row saved without templates reads back NULL (the built-in default).
      await repo.saveUserPreferences(1, makeDefaultPrefs(), 'src-b');
      expect(await repo.getUserPreferences(1, 'src-b')).toMatchObject({
        messageTitleTemplate: null,
        messageBodyTemplate: null,
      });

      await repo.saveUserPreferences(1, makeDefaultPrefs({
        messageTitleTemplate: '{{ channelName }} · {{ sourceName }}',
        messageBodyTemplate: '{{ senderShortName }}:\n{{ text }}',
      }), 'src-a');
      expect(await repo.getUserPreferences(1, 'src-a')).toMatchObject({
        messageTitleTemplate: '{{ channelName }} · {{ sourceName }}',
        messageBodyTemplate: '{{ senderShortName }}:\n{{ text }}',
      });
      // Source B is untouched by source A's save.
      expect(await repo.getUserPreferences(1, 'src-b')).toMatchObject({
        messageTitleTemplate: null,
        messageBodyTemplate: null,
      });

      // Clearing writes NULL back, on the update path too.
      await repo.saveUserPreferences(1, makeDefaultPrefs({
        messageTitleTemplate: null,
        messageBodyTemplate: '{{ text }}',
      }), 'src-a');
      expect(await repo.getUserPreferences(1, 'src-a')).toMatchObject({
        messageTitleTemplate: null,
        messageBodyTemplate: '{{ text }}',
      });
    });

    it('message text length (#6278) - default NULL, round-trip, cleared, and isolated per source', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));

      await repo.saveUserPreferences(1, makeDefaultPrefs(), 'src-b');
      expect(await repo.getUserPreferences(1, 'src-b')).toMatchObject({
        messageTextMaxPush: null,
        messageTextMaxApprise: null,
      });

      await repo.saveUserPreferences(1, makeDefaultPrefs({ messageTextMaxPush: 250, messageTextMaxApprise: 1000 }), 'src-a');
      expect(await repo.getUserPreferences(1, 'src-a')).toMatchObject({
        messageTextMaxPush: 250,
        messageTextMaxApprise: 1000,
      });
      // Source B is untouched by source A's save.
      expect(await repo.getUserPreferences(1, 'src-b')).toMatchObject({
        messageTextMaxPush: null,
        messageTextMaxApprise: null,
      });

      // Clearing writes NULL back, on the update path too.
      await repo.saveUserPreferences(1, makeDefaultPrefs({ messageTextMaxPush: null, messageTextMaxApprise: 60 }), 'src-a');
      expect(await repo.getUserPreferences(1, 'src-a')).toMatchObject({
        messageTextMaxPush: null,
        messageTextMaxApprise: 60,
      });
    });

    it('saveUserPreferences - upserts on duplicate userId', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));

      await repo.saveUserPreferences(1, makeDefaultPrefs({ enableWebPush: true }));
      await repo.saveUserPreferences(1, makeDefaultPrefs({ enableWebPush: false, enableApprise: true }));

      const result = await repo.getUserPreferences(1);
      expect(result).not.toBeNull();
      expect(result!.enableWebPush).toBe(false);
      expect(result!.enableApprise).toBe(true);
    });

    it('getUserPreferences - returns null for nonexistent user', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      const result = await repo.getUserPreferences(999);
      expect(result).toBeNull();
    });

    it('getUserPreferences - returns null for invalid userId', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      const result = await repo.getUserPreferences(-1);
      expect(result).toBeNull();

      const result2 = await repo.getUserPreferences(0);
      expect(result2).toBeNull();
    });

    it('saveUserPreferences - returns false for invalid userId', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      const saved = await repo.saveUserPreferences(-1, makeDefaultPrefs());
      expect(saved).toBe(false);
    });
  });

  // ============ getUsersWithServiceEnabled ============

  describe('getUsersWithServiceEnabled', () => {
    it('returns user IDs with web_push enabled', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'user1'));
      await backend.exec(insertUserSql(backend, 2, 'user2'));
      await backend.exec(insertUserSql(backend, 3, 'user3'));

      await repo.saveUserPreferences(1, makeDefaultPrefs({ enableWebPush: true }));
      await repo.saveUserPreferences(2, makeDefaultPrefs({ enableWebPush: false }));
      await repo.saveUserPreferences(3, makeDefaultPrefs({ enableWebPush: true }));

      const userIds = await repo.getUsersWithServiceEnabled('web_push');
      expect(userIds).toContain(1);
      expect(userIds).not.toContain(2);
      expect(userIds).toContain(3);
    });

    it('returns user IDs with apprise enabled', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'user1'));
      await backend.exec(insertUserSql(backend, 2, 'user2'));

      await repo.saveUserPreferences(1, makeDefaultPrefs({ enableApprise: true }));
      await repo.saveUserPreferences(2, makeDefaultPrefs({ enableApprise: false }));

      const userIds = await repo.getUsersWithServiceEnabled('apprise');
      expect(userIds).toContain(1);
      expect(userIds).not.toContain(2);
    });

    it('returns empty array when no users have service enabled', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      const userIds = await repo.getUsersWithServiceEnabled('web_push');
      expect(userIds).toEqual([]);
    });
  });

  // ============ getUsersWithAppriseEnabled ============

  describe('getUsersWithAppriseEnabled', () => {
    it('returns user IDs with apprise enabled (convenience method)', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'user1'));
      await backend.exec(insertUserSql(backend, 2, 'user2'));

      await repo.saveUserPreferences(1, makeDefaultPrefs({ enableApprise: true }));
      await repo.saveUserPreferences(2, makeDefaultPrefs({ enableApprise: false }));

      const userIds = await repo.getUsersWithAppriseEnabled();
      expect(userIds).toContain(1);
      expect(userIds).not.toContain(2);
    });
  });

  // ============ getUsersWithLowBatteryNotifications ============

  describe('getUsersWithLowBatteryNotifications', () => {
    it('returns users with low-battery notifications and an active channel, including threshold and monitored nodes', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'user1'));
      await backend.exec(insertUserSql(backend, 2, 'user2'));
      await backend.exec(insertUserSql(backend, 3, 'user3'));

      // user1: enabled + web push on, custom threshold + monitored nodes
      await repo.saveUserPreferences(1, makeDefaultPrefs({
        enableWebPush: true,
        notifyOnLowBattery: true,
        lowBatteryThreshold: 10,
        monitoredNodes: ['!node1'],
      }));
      // user2: low battery on but no active channel (web push + apprise both off) —
      // #4020: still returned (eligibility = ANY flagged row exists for the user),
      // the caller/service layer decides whether the row has a usable channel.
      await repo.saveUserPreferences(2, makeDefaultPrefs({
        enableWebPush: false,
        enableApprise: false,
        notifyOnLowBattery: true,
      }));
      // user3: low battery off → excluded
      await repo.saveUserPreferences(3, makeDefaultPrefs({
        enableApprise: true,
        notifyOnLowBattery: false,
      }));

      const users = await repo.getUsersWithLowBatteryNotifications();
      const user1 = users.find((u) => u.userId === 1);
      expect(user1).toBeDefined();
      expect(user1!.sourceId).toBe('');
      expect(user1!.lowBatteryThreshold).toBe(10);
      expect(JSON.parse(user1!.monitoredNodes || '[]')).toEqual(['!node1']);
      expect(user1!.notifyOnLowBattery).toBe(true);
      expect(user1!.notifyOnMessage).toBe(true);
      expect(user1!.appriseUrlCount).toBe(0);

      const user2 = users.find((u) => u.userId === 2);
      expect(user2).toBeDefined();
      expect(user2!.notifyOnMessage).toBe(false);
      expect(user2!.appriseEnabled).toBe(false);

      expect(users.find((u) => u.userId === 3)).toBeUndefined();
    });

    // Regression for #3884: the reporter uses Apprise ONLY (no web push). The
    // entry query gates on `or(notifyOnMessage[=enableWebPush], appriseEnabled)`,
    // so an Apprise-only user with low battery enabled must still be returned —
    // the previous test only covered a web-push user, leaving this path unproven.
    it('includes an Apprise-only user (no web push) with low-battery enabled (#3884)', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'apprise_user'));
      await repo.saveUserPreferences(1, makeDefaultPrefs({
        enableWebPush: false,       // no web push subscription/channel
        enableApprise: true,        // ...but Apprise is active
        notifyOnLowBattery: true,
        lowBatteryVoltageThreshold: 4100,
        monitoredNodes: ['mc:src-a:deadbeefcafe'],
      }));

      const users = await repo.getUsersWithLowBatteryNotifications();
      const user = users.find((u) => u.userId === 1);
      expect(user).toBeDefined();
      expect(user!.lowBatteryVoltageThreshold).toBe(4100);
      expect(JSON.parse(user!.monitoredNodes || '[]')).toEqual(['mc:src-a:deadbeefcafe']);
    });

    // #4020: the regression this whole PR fixes — a user's flag lives on one
    // (userId, sourceId) row and their monitored nodes / channel config live
    // on a DIFFERENT row for the same user. Both rows must come back so the
    // service layer can merge them, instead of only the first-matched row.
    it('returns ALL rows for a flagged user across multiple sources, ordered by (userId, sourceId) ASC', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'split_row_user'));
      // Flag lives on the '' (default) row, with no monitored nodes and no channel.
      await repo.saveUserPreferences(1, makeDefaultPrefs({
        notifyOnLowBattery: true,
        enableWebPush: false,
        enableApprise: false,
      }), '');
      // Monitored nodes + a working Apprise channel live on a per-source row,
      // with the flag OFF on this row (#4020: eligibility must still hold).
      await repo.saveUserPreferences(1, makeDefaultPrefs({
        notifyOnLowBattery: false,
        enableApprise: true,
        appriseUrls: ['http://apprise.example.com/a'],
        monitoredNodes: ['mc:src-a:deadbeefcafe'],
      }), 'src-a');

      const users = await repo.getUsersWithLowBatteryNotifications();
      const rows = users.filter((u) => u.userId === 1);
      expect(rows).toHaveLength(2);
      // '' sorts before 'src-a' in every backend's ASC string ordering.
      expect(rows[0].sourceId).toBe('');
      expect(rows[0].notifyOnLowBattery).toBe(true);
      expect(rows[0].appriseUrlCount).toBe(0);
      expect(rows[1].sourceId).toBe('src-a');
      expect(rows[1].notifyOnLowBattery).toBe(false);
      expect(rows[1].appriseEnabled).toBe(true);
      expect(rows[1].appriseUrlCount).toBe(1);
      expect(JSON.parse(rows[1].monitoredNodes || '[]')).toEqual(['mc:src-a:deadbeefcafe']);
    });

    it('excludes a flag-only row with no channel from OTHER users, but a flagged user with no channel on any row is still returned', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'flag_no_channel'));
      await repo.saveUserPreferences(1, makeDefaultPrefs({
        notifyOnLowBattery: true,
        enableWebPush: false,
        enableApprise: false,
      }));

      const users = await repo.getUsersWithLowBatteryNotifications();
      const rows = users.filter((u) => u.userId === 1);
      expect(rows).toHaveLength(1);
      expect(rows[0].notifyOnMessage).toBe(false);
      expect(rows[0].appriseEnabled).toBe(false);
    });

    it('returns empty array when no users have low-battery notifications enabled', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      const users = await repo.getUsersWithLowBatteryNotifications();
      expect(users).toEqual([]);
    });
  });

  // ============ getUsersWithInactiveNodeNotifications ============

  describe('getUsersWithInactiveNodeNotifications', () => {
    it('returns users with inactive-node notifications and an active channel, including monitored nodes', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'user1'));
      await backend.exec(insertUserSql(backend, 2, 'user2'));

      await repo.saveUserPreferences(1, makeDefaultPrefs({
        enableWebPush: true,
        notifyOnInactiveNode: true,
        monitoredNodes: ['!node1'],
      }));
      await repo.saveUserPreferences(2, makeDefaultPrefs({
        notifyOnInactiveNode: false,
      }));

      const users = await repo.getUsersWithInactiveNodeNotifications();
      const user1 = users.find((u) => u.userId === 1);
      expect(user1).toBeDefined();
      expect(user1!.sourceId).toBe('');
      expect(JSON.parse(user1!.monitoredNodes || '[]')).toEqual(['!node1']);
      expect(user1!.notifyOnInactiveNode).toBe(true);
      expect(users.find((u) => u.userId === 2)).toBeUndefined();
    });

    // #4020: same split-row defect as low-battery — the flag and the
    // monitored-nodes/channel config can live on different (userId, sourceId)
    // rows for the same user. All rows must be returned.
    it('returns ALL rows for a flagged user across multiple sources, ordered by (userId, sourceId) ASC', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'split_row_user'));
      await repo.saveUserPreferences(1, makeDefaultPrefs({
        notifyOnInactiveNode: true,
        enableWebPush: false,
        enableApprise: false,
      }), '');
      await repo.saveUserPreferences(1, makeDefaultPrefs({
        notifyOnInactiveNode: false,
        enableApprise: true,
        appriseUrls: ['http://apprise.example.com/a'],
        monitoredNodes: ['mc:src-a:deadbeefcafe'],
      }), 'src-a');

      const users = await repo.getUsersWithInactiveNodeNotifications();
      const rows = users.filter((u) => u.userId === 1);
      expect(rows).toHaveLength(2);
      expect(rows[0].sourceId).toBe('');
      expect(rows[0].notifyOnInactiveNode).toBe(true);
      expect(rows[1].sourceId).toBe('src-a');
      expect(rows[1].appriseUrlCount).toBe(1);
      expect(JSON.parse(rows[1].monitoredNodes || '[]')).toEqual(['mc:src-a:deadbeefcafe']);
    });

    it('returns empty array when no users have inactive-node notifications enabled', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      const users = await repo.getUsersWithInactiveNodeNotifications();
      expect(users).toEqual([]);
    });
  });

  // ============ getUserPreferenceRows ============

  describe('getUserPreferenceRows', () => {
    it('returns all of a user\'s rows ordered with \'\' first', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'multi_row_user'));
      await repo.saveUserPreferences(1, makeDefaultPrefs({ enableApprise: true }), 'src-b');
      await repo.saveUserPreferences(1, makeDefaultPrefs({ enableWebPush: true }), '');
      await repo.saveUserPreferences(1, makeDefaultPrefs({ enableApprise: true }), 'src-a');

      const rows = await repo.getUserPreferenceRows(1);
      expect(rows.map((r) => r.sourceId)).toEqual(['', 'src-a', 'src-b']);
      expect(rows[0].prefs.enableWebPush).toBe(true);
      expect(rows[1].prefs.enableApprise).toBe(true);
    });

    it('returns an empty array for a user with no rows', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      const rows = await repo.getUserPreferenceRows(999);
      expect(rows).toEqual([]);
    });

    it('returns an empty array for an invalid userId', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      const rows = await repo.getUserPreferenceRows(-1);
      expect(rows).toEqual([]);
    });
  });

  // ============ getUserPreferences never crosses sources ============

  describe('getUserPreferences — exact source only, never another source\'s row', () => {
    // Every field set away from its default and away from the other row, so a
    // read that returned the wrong row would show in any one of them.
    const ROW_A: NotificationPreferences = {
      enableWebPush: false,
      enableApprise: true,
      enabledChannels: [0, 3],
      enableDirectMessages: false,
      notifyOnEmoji: false,
      notifyOnMqtt: false,
      notifyOnNewNode: false,
      notifyOnTraceroute: false,
      notifyOnInactiveNode: true,
      notifyOnLowBattery: true,
      lowBatteryThreshold: 7,
      lowBatteryVoltageThreshold: 3111,
      notifyOnServerEvents: true,
      notifyOnWaypoint: true,
      notifyOnMention: true,
      notifyOnAutoTrace: true,
      notifyOnReply: true,
      waypointRadiusKm: 42,
      waypointCenterLat: 12.5,
      waypointCenterLon: -45.25,
      prefixWithNodeName: true,
      monitoredNodes: ['!aaaa0001'],
      whitelist: ['alpha'],
      blacklist: ['spam-a'],
      appriseUrls: ['mailto://a@example.com'],
      mutedChannels: [{ channelId: 3, muteUntil: null }],
      mutedDMs: [{ nodeUuid: '!aaaa0002', muteUntil: null }],
      messageTitleTemplate: 'A {{ sender }}',
      messageBodyTemplate: 'A {{ text }}',
      messageTextMaxPush: 250,
      messageTextMaxApprise: null,
    };
    const ROW_B: NotificationPreferences = {
      enableWebPush: true,
      enableApprise: false,
      enabledChannels: [5],
      enableDirectMessages: true,
      notifyOnEmoji: true,
      notifyOnMqtt: true,
      notifyOnNewNode: true,
      notifyOnTraceroute: true,
      notifyOnInactiveNode: false,
      notifyOnLowBattery: false,
      lowBatteryThreshold: 33,
      lowBatteryVoltageThreshold: 3555,
      notifyOnServerEvents: false,
      notifyOnWaypoint: false,
      notifyOnMention: false,
      notifyOnAutoTrace: false,
      notifyOnReply: false,
      waypointRadiusKm: 9,
      waypointCenterLat: null,
      waypointCenterLon: null,
      prefixWithNodeName: false,
      monitoredNodes: ['!bbbb0001', '!bbbb0002'],
      whitelist: ['bravo'],
      blacklist: [],
      appriseUrls: [],
      mutedChannels: [],
      mutedDMs: [{ nodeUuid: '!bbbb0003', muteUntil: 4102444800000 }],
      messageTitleTemplate: null,
      messageBodyTemplate: 'B {{ text }}',
      messageTextMaxPush: null,
      messageTextMaxApprise: 500,
    };

    it('an empty or missing sourceId never returns a source\'s row', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'exact_user'));
      // The only row this user has belongs to a source. The old read dropped
      // the source filter for '' / undefined and handed this row back.
      await repo.saveUserPreferences(1, ROW_A, 'src-a');

      expect(await repo.getUserPreferences(1)).toBeNull();
      expect(await repo.getUserPreferences(1, undefined)).toBeNull();
      expect(await repo.getUserPreferences(1, '')).toBeNull();
      // A source the user never configured is a miss too, not A's row.
      expect(await repo.getUserPreferences(1, 'src-b')).toBeNull();
      // Same with rethrow set (the read-modify-write path).
      expect(await repo.getUserPreferences(1, '', { rethrow: true })).toBeNull();
      expect(await repo.getUserPreferences(1, 'src-a')).toEqual(ROW_A);
    });

    it('reads the unsourced \'\' row only when asked for it', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'legacy_user'));
      // Named-source row saved FIRST, so a query without the filter would be
      // tempted to return the lowest primary key.
      await repo.saveUserPreferences(1, ROW_A, 'src-a');
      await repo.saveUserPreferences(1, ROW_B, '');

      expect(await repo.getUserPreferences(1)).toEqual(ROW_B);
      expect(await repo.getUserPreferences(1, '')).toEqual(ROW_B);
      expect(await repo.getUserPreferences(1, 'src-a')).toEqual(ROW_A);
      // The '' row is not a fallback at this layer either.
      expect(await repo.getUserPreferences(1, 'src-b')).toBeNull();
    });

    it('keeps every preference field separate per source', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'two_source_user'));
      await repo.saveUserPreferences(1, ROW_A, 'src-a');
      await repo.saveUserPreferences(1, ROW_B, 'src-b');

      const readA = await repo.getUserPreferences(1, 'src-a');
      const readB = await repo.getUserPreferences(1, 'src-b');
      expect(readA).toEqual(ROW_A);
      expect(readB).toEqual(ROW_B);
      // The two fixtures differ in every field, so the two equalities above
      // cover each one.
      const same = (Object.keys(ROW_A) as Array<keyof NotificationPreferences>)
        .filter(k => JSON.stringify(ROW_A[k]) === JSON.stringify(ROW_B[k]));
      expect(same).toEqual([]);

      // Rewriting B leaves A alone, field for field.
      await repo.saveUserPreferences(1, { ...ROW_B, enabledChannels: [8], whitelist: ['changed'] }, 'src-b');
      expect(await repo.getUserPreferences(1, 'src-a')).toEqual(ROW_A);
    });

    it('does not hand one user another user\'s row for the same source', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'owner'));
      await backend.exec(insertUserSql(backend, 2, 'other'));
      await repo.saveUserPreferences(1, ROW_A, 'src-a');

      expect(await repo.getUserPreferences(2, 'src-a')).toBeNull();
      expect(await repo.getUserPreferences(2)).toBeNull();
    });
  });

  // ============ markChannelMessagesAsRead ============

  describe('getUnreadCountsByChannelAsync — excludeMqtt (#3787)', () => {
    it('counts MQTT messages by default but excludes them when excludeMqtt is set', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      // Two RF (non-MQTT) text messages and one MQTT-bridged message on channel 0.
      await backend.exec(insertMessageSql(backend, 'rf1', 0, 1, 1000));
      await backend.exec(insertMessageSql(backend, 'rf2', 0, 1, 2000));
      await backend.exec(insertMqttMessageSql(backend, 'mqtt1', 0, 3000));

      // Default: all three unread messages counted.
      const all = await repo.getUnreadCountsByChannelAsync(1, undefined, ALL_SOURCES, false);
      expect(all[0]).toBe(3);

      // excludeMqtt: the MQTT-bridged message is dropped from the count, so the
      // sidebar dot and per-channel badge stay in sync with the hidden-MQTT view.
      const rfOnly = await repo.getUnreadCountsByChannelAsync(1, undefined, ALL_SOURCES, true);
      expect(rfOnly[0]).toBe(2);
    });
  });

  // ============ Per-user read rows (#6505) ============

  describe('mark-read is per user (#6505)', () => {
    async function seedTwoUsers(backend: TestBackend) {
      await backend.exec(insertUserSql(backend, 1, 'user1'));
      await backend.exec(insertUserSql(backend, 2, 'user2'));
    }

    it('channel: user 2 can mark a message user 1 already read', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }
      const repo = new NotificationsRepository(backend.drizzleDb, backend.dbType);
      await seedTwoUsers(backend);
      await backend.exec(insertMessageSql(backend, 'c1', 0, 1, 1000));

      expect(await repo.markChannelMessagesAsRead(0, 1)).toBe(1);
      expect((await repo.getUnreadCountsByChannelAsync(2, undefined, ALL_SOURCES))[0]).toBe(1);

      expect(await repo.markChannelMessagesAsRead(0, 2)).toBe(1);
      expect((await repo.getUnreadCountsByChannelAsync(2, undefined, ALL_SOURCES))[0] ?? 0).toBe(0);
      expect((await repo.getUnreadCountsByChannelAsync(1, undefined, ALL_SOURCES))[0] ?? 0).toBe(0);

      // Marking again inserts nothing new.
      expect(await repo.markChannelMessagesAsRead(0, 2)).toBe(0);
    });

    it('DM: user 2 can mark a message user 1 already read', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }
      const repo = new NotificationsRepository(backend.drizzleDb, backend.dbType);
      await seedTwoUsers(backend);
      await backend.exec(insertMessageSql(backend, 'd1', -1, 1, 1000, '!remote', '!local'));

      expect(await repo.getUnreadDMCountAsync('!local', '!remote', 2, ALL_SOURCES)).toBe(1);
      expect(await repo.markDMMessagesAsRead('!local', '!remote', 1)).toBe(1);
      expect(await repo.getUnreadDMCountAsync('!local', '!remote', 2, ALL_SOURCES)).toBe(1);

      expect(await repo.markDMMessagesAsRead('!local', '!remote', 2)).toBe(1);
      expect(await repo.getUnreadDMCountAsync('!local', '!remote', 2, ALL_SOURCES)).toBe(0);
    });

    it('by id: user 2 can mark a message user 1 already read', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }
      const repo = new NotificationsRepository(backend.drizzleDb, backend.dbType);
      await seedTwoUsers(backend);
      await backend.exec(insertMessageSql(backend, 'i1', 0, 1, 1000));

      await repo.markMessagesAsReadByIds(['i1'], 1);
      expect((await repo.getUnreadCountsByChannelAsync(2, undefined, ALL_SOURCES))[0]).toBe(1);

      await repo.markMessagesAsReadByIds(['i1'], 2);
      expect((await repo.getUnreadCountsByChannelAsync(2, undefined, ALL_SOURCES))[0] ?? 0).toBe(0);
    });
  });

  // ============ getUnreadOwnReplyRowsAsync (#5254) ============

  describe('getUnreadOwnReplyRowsAsync — replies to own messages (#5254)', () => {
    it('finds unread replies whose parent this source\'s own node sent, on every backend', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      const setReply = (id: string, replyId: number) => backend.exec(
        backend.dbType === 'postgres'
          ? `UPDATE messages SET "replyId" = ${replyId} WHERE id = '${id}'`
          : `UPDATE messages SET replyId = ${replyId} WHERE id = '${id}'`,
      );

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      // Parents: ours (local node 10 on src) and someone else's. Packet ids
      // above 2^31 check the unsigned range survives the cast.
      await backend.exec(insertMessageWithSourceSql(backend, 'src_10_3000000000', 0, 1, 1000, 'src', '!local'));
      await backend.exec(insertMessageWithSourceSql(backend, 'src_20_600', 0, 1, 1000, 'src', '!other'));
      // Replies.
      await backend.exec(insertMessageWithSourceSql(backend, 'src_30_1', 2, 1, 2000, 'src', '!peer'));
      await setReply('src_30_1', 3000000000);
      await backend.exec(insertMessageWithSourceSql(backend, 'src_30_2', 0, 1, 2000, 'src', '!peer'));
      await setReply('src_30_2', 600);
      await backend.exec(insertMessageWithSourceSql(backend, 'src_10_3', 0, 1, 2000, 'src', '!local'));
      await setReply('src_10_3', 3000000000);
      await backend.exec(insertMessageWithSourceSql(backend, 'other_30_4', 0, 1, 2000, 'other', '!peer'));
      await setReply('other_30_4', 3000000000);

      expect(await repo.getUnreadOwnReplyRowsAsync('!local', 10, 1, 'src'))
        .toEqual([{ id: 'src_30_1', channel: 2 }]);

      await repo.markMessagesAsReadByIds(['src_30_1'], 1);
      expect(await repo.getUnreadOwnReplyRowsAsync('!local', 10, 1, 'src')).toEqual([]);
    });
  });

  // ============ getFirstUnreadTimestampsAsync (#4607) ============

  describe('getFirstUnreadTimestampsAsync — unread divider anchor (#4607)', () => {
    it('returns the OLDEST unread timestamp per channel, not the newest', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageSql(backend, 'a1', 0, 1, 3000));
      await backend.exec(insertMessageSql(backend, 'a2', 0, 1, 1000));
      await backend.exec(insertMessageSql(backend, 'a3', 0, 1, 2000));
      await backend.exec(insertMessageSql(backend, 'b1', 1, 1, 7000));

      const first = await repo.getFirstUnreadTimestampsAsync(1, undefined, ALL_SOURCES, false);
      // The divider goes ABOVE the first thing you haven't seen, so this must
      // be the minimum — a max would bury every unread message but the last.
      expect(first.channels[0]).toBe(1000);
      expect(first.channels[1]).toBe(7000);
    });

    it('advances the anchor past messages the user has already read', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageSql(backend, 'a1', 0, 1, 1000));
      await backend.exec(insertMessageSql(backend, 'a2', 0, 1, 2000));
      await backend.exec(insertMessageSql(backend, 'a3', 0, 1, 3000));

      await repo.markMessagesAsReadByIds(['a1', 'a2'], 1);

      const first = await repo.getFirstUnreadTimestampsAsync(1, undefined, ALL_SOURCES, false);
      expect(first.channels[0]).toBe(3000);
    });

    it('omits a channel entirely once everything in it is read', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageSql(backend, 'a1', 0, 1, 1000));
      await repo.markMessagesAsReadByIds(['a1'], 1);

      const first = await repo.getFirstUnreadTimestampsAsync(1, undefined, ALL_SOURCES, false);
      expect(first.channels[0]).toBeUndefined();
    });

    it('keeps read state per user — one user reading does not move another\'s anchor', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'userone'));
      await backend.exec(insertUserSql(backend, 2, 'usertwo'));
      await backend.exec(insertMessageSql(backend, 'a1', 0, 1, 1000));
      await backend.exec(insertMessageSql(backend, 'a2', 0, 1, 2000));

      await repo.markMessagesAsReadByIds(['a1'], 1);

      const one = await repo.getFirstUnreadTimestampsAsync(1, undefined, ALL_SOURCES, false);
      const two = await repo.getFirstUnreadTimestampsAsync(2, undefined, ALL_SOURCES, false);
      expect(one.channels[0]).toBe(2000);
      expect(two.channels[0]).toBe(1000);
    });

    it('mirrors the excludeMqtt filter used by the badge counts', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      // The oldest unread message on the channel is MQTT-bridged.
      await backend.exec(insertMqttMessageSql(backend, 'mqtt1', 0, 1000));
      await backend.exec(insertMessageSql(backend, 'rf1', 0, 1, 2000));

      const withMqtt = await repo.getFirstUnreadTimestampsAsync(1, undefined, ALL_SOURCES, false);
      expect(withMqtt.channels[0]).toBe(1000);

      // With MQTT hidden the divider must not point at a row the view will
      // never render — otherwise the line lands above nothing.
      const rfOnly = await repo.getFirstUnreadTimestampsAsync(1, undefined, ALL_SOURCES, true);
      expect(rfOnly.channels[0]).toBe(2000);
    });

    it('excludes our own outgoing messages when localNodeId is known', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageSql(backend, 'mine', 0, 1, 1000, '!me', '!node2'));
      await backend.exec(insertMessageSql(backend, 'theirs', 0, 1, 2000, '!them', '!me'));

      const first = await repo.getFirstUnreadTimestampsAsync(1, '!me', ALL_SOURCES, false);
      expect(first.channels[0]).toBe(2000);
    });

    it('returns DM anchors keyed by sender, and nothing when localNodeId is unknown', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      // channel -1 == DM
      await backend.exec(insertMessageSql(backend, 'dm1', -1, 1, 5000, '!peer', '!me'));
      await backend.exec(insertMessageSql(backend, 'dm2', -1, 1, 3000, '!peer', '!me'));
      await backend.exec(insertMessageSql(backend, 'dm3', -1, 1, 4000, '!other', '!me'));

      const known = await repo.getFirstUnreadTimestampsAsync(1, '!me', ALL_SOURCES, false);
      expect(known.directMessages['!peer']).toBe(3000);
      expect(known.directMessages['!other']).toBe(4000);
      // DMs are meaningless without knowing which node is "us".
      const unknown = await repo.getFirstUnreadTimestampsAsync(1, undefined, ALL_SOURCES, false);
      expect(unknown.directMessages).toEqual({});
    });

    it('scopes to a single source when one is given', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageWithSourceSql(backend, 's1', 0, 1, 1000, 'src-a'));
      await backend.exec(insertMessageWithSourceSql(backend, 's2', 0, 1, 2000, 'src-b'));

      const a = await repo.getFirstUnreadTimestampsAsync(1, undefined, 'src-a', false);
      const b = await repo.getFirstUnreadTimestampsAsync(1, undefined, 'src-b', false);
      expect(a.channels[0]).toBe(1000);
      expect(b.channels[0]).toBe(2000);
    });
  });

  describe('markChannelMessagesAsRead', () => {
    it('marks channel messages as read for a user', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      // Insert messages on channel 0 with portnum 1 (text messages)
      await backend.exec(insertMessageSql(backend, 'msg1', 0, 1, 1000));
      await backend.exec(insertMessageSql(backend, 'msg2', 0, 1, 2000));
      // Insert message on different channel
      await backend.exec(insertMessageSql(backend, 'msg3', 1, 1, 3000));
      // Insert message with different portnum (not text)
      await backend.exec(insertMessageSql(backend, 'msg4', 0, 2, 4000));

      const count = await repo.markChannelMessagesAsRead(0, 1);
      // Should mark msg1 and msg2 (channel 0, portnum 1)
      expect(count).toBe(2);
    });

    it('marks channel messages with beforeTimestamp filter', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageSql(backend, 'msg1', 0, 1, 1000));
      await backend.exec(insertMessageSql(backend, 'msg2', 0, 1, 2000));
      await backend.exec(insertMessageSql(backend, 'msg3', 0, 1, 3000));

      const count = await repo.markChannelMessagesAsRead(0, 1, 2000);
      // Should mark msg1 and msg2 (timestamp <= 2000)
      expect(count).toBe(2);
    });

    it('returns 0 when no messages match', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));

      const count = await repo.markChannelMessagesAsRead(99, 1);
      expect(count).toBe(0);
    });

    it('uses userId 0 when null is passed', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      // For SQLite, userId 0 doesn't need to exist (no FK constraint enforced by default)
      // For PG/MySQL, we need a user with id 0 or skip this specific behavior test
      // The method itself handles null -> 0 conversion, so we just verify no error
      await backend.exec(insertMessageSql(backend, 'msg1', 0, 1, 1000));

      // This should not throw, even with null userId
      // userId maps to 0 internally, which may or may not satisfy FK constraints
      const count = await repo.markChannelMessagesAsRead(0, null);
      expect(typeof count).toBe('number');
    });

    // #3712: marking a channel slot read must not bleed across sources that
    // share the same slot number (e.g. an MQTT bridge and a radio source both
    // using slot 2).
    it('is source-scoped — does not mark other sources\' messages read', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      // Two sources, same slot 2.
      await backend.exec(insertMessageWithSourceSql(backend, 'src-a-1', 2, 1, 1000, 'source-a'));
      await backend.exec(insertMessageWithSourceSql(backend, 'src-a-2', 2, 1, 2000, 'source-a'));
      await backend.exec(insertMessageWithSourceSql(backend, 'src-b-1', 2, 1, 3000, 'source-b'));

      const marked = await repo.markChannelMessagesAsRead(2, 1, undefined, 'source-a');
      // Only source-a's two messages are marked.
      expect(marked).toBe(2);

      // source-b's slot-2 message must remain unread (still markable).
      const markedB = await repo.markChannelMessagesAsRead(2, 1, undefined, 'source-b');
      expect(markedB).toBe(1);
    });

    it('without sourceId, marks across all sources (legacy behaviour)', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageWithSourceSql(backend, 'all-a', 3, 1, 1000, 'source-a'));
      await backend.exec(insertMessageWithSourceSql(backend, 'all-b', 3, 1, 2000, 'source-b'));

      const marked = await repo.markChannelMessagesAsRead(3, 1);
      expect(marked).toBe(2);
    });
  });

  // #6365: the same local/peer pair can exist on two sources (one node reached
  // over two links). Opening the conversation on one source must not mark the
  // other source's copy read.
  describe('markDMMessagesAsRead source scope', () => {
    it('with a sourceId, marks only that source\'s DMs for the pair', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageWithSourceSql(backend, 'dm-a-1', -1, 1, 1000, 'source-a', '!remote', '!local'));
      await backend.exec(insertMessageWithSourceSql(backend, 'dm-a-2', -1, 1, 2000, 'source-a', '!local', '!remote'));
      await backend.exec(insertMessageWithSourceSql(backend, 'dm-b-1', -1, 1, 3000, 'source-b', '!remote', '!local'));

      expect(await repo.markDMMessagesAsRead('!local', '!remote', 1, undefined, 'source-a')).toBe(2);
      // source-b's copy is still unread, so it is still markable.
      expect(await repo.markDMMessagesAsRead('!local', '!remote', 1, undefined, 'source-b')).toBe(1);
    });

    it('with a sourceId and beforeTimestamp, applies both', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageWithSourceSql(backend, 'dmt-a-1', -1, 1, 1000, 'source-a', '!remote', '!local'));
      await backend.exec(insertMessageWithSourceSql(backend, 'dmt-a-2', -1, 1, 3000, 'source-a', '!remote', '!local'));
      await backend.exec(insertMessageWithSourceSql(backend, 'dmt-b-1', -1, 1, 1000, 'source-b', '!remote', '!local'));

      expect(await repo.markDMMessagesAsRead('!local', '!remote', 1, 2000, 'source-a')).toBe(1);
      expect(await repo.markDMMessagesAsRead('!local', '!remote', 1, undefined, 'source-b')).toBe(1);
    });

    it('without sourceId, marks the pair on every source (legacy behaviour)', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageWithSourceSql(backend, 'dml-a', -1, 1, 1000, 'source-a', '!remote', '!local'));
      await backend.exec(insertMessageWithSourceSql(backend, 'dml-b', -1, 1, 2000, 'source-b', '!remote', '!local'));

      expect(await repo.markDMMessagesAsRead('!local', '!remote', 1)).toBe(2);
    });
  });

  // #6365 follow-up: /mark-read with allDMs on one source must not mark a
  // second source that shares the local node (TCP + MQTT).
  describe('markAllDMMessagesAsRead source scope', () => {
    it('with a sourceId, marks only that source\'s DMs', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageWithSourceSql(backend, 'adm-a-1', -1, 1, 1000, 'source-a', '!remote', '!local'));
      await backend.exec(insertMessageWithSourceSql(backend, 'adm-a-2', -1, 1, 2000, 'source-a', '!local', '!other'));
      await backend.exec(insertMessageWithSourceSql(backend, 'adm-b-1', -1, 1, 3000, 'source-b', '!remote', '!local'));

      expect(await repo.markAllDMMessagesAsRead('!local', 1, 'source-a')).toBe(2);
      // source-b's copy is still unread, so it is still markable.
      expect(await repo.markAllDMMessagesAsRead('!local', 1, 'source-b')).toBe(1);
    });

    it('without sourceId, marks every source (legacy behaviour)', async () => {
      const backend = getBackend();
      if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

      await backend.exec(insertUserSql(backend, 1, 'testuser'));
      await backend.exec(insertMessageWithSourceSql(backend, 'adml-a', -1, 1, 1000, 'source-a', '!remote', '!local'));
      await backend.exec(insertMessageWithSourceSql(backend, 'adml-b', -1, 1, 2000, 'source-b', '!remote', '!local'));

      expect(await repo.markAllDMMessagesAsRead('!local', 1)).toBe(2);
    });
  });
}

// --- SQLite Backend ---
describe('NotificationsRepository - SQLite Backend', () => {
  let backend: TestBackend;

  beforeEach(() => {
    const t = createTestDb();
    backend = {
      dbType: 'sqlite',
      drizzleDb: t.db,
      exec: async (sql: string) => { t.sqlite.exec(sql); },
      close: async () => { t.close(); },
      available: true,
    };
  });

  afterEach(async () => {
    await backend.close();
  });

  runNotificationsTests(() => backend);
});

// --- PostgreSQL Backend ---
describe.skipIf(!postgresAvailable)('NotificationsRepository - PostgreSQL Backend', () => {
  let backend: TestBackend;

  beforeAll(async () => {
    backend = await createPostgresBackend(POSTGRES_CREATE, 'r_notifications');
    if (backend.available) {
      console.log('✓ PostgreSQL connection established for notifications tests');
    } else {
      console.log(`⚠ ${backend.skipReason}`);
    }
  });

  afterAll(async () => {
    if (backend) {
      await backend.close();
    }
  });

  beforeEach(async () => {
    if (!backend.available) return;
    // Clear tables in dependency order
    await clearTable(backend, 'read_messages');
    await clearTable(backend, 'messages');
    await clearTable(backend, 'user_notification_preferences');
    await clearTable(backend, 'push_subscriptions');
    await clearTable(backend, 'users');
    await clearTable(backend, 'nodes');
  });

  runNotificationsTests(() => backend);
});

// --- MySQL Backend ---
describe.skipIf(!mysqlAvailable)('NotificationsRepository - MySQL Backend', () => {
  let backend: TestBackend;

  beforeAll(async () => {
    backend = await createMysqlBackend(MYSQL_CREATE, 'r_notifications');
    if (backend.available) {
      console.log('✓ MySQL connection established for notifications tests');
    } else {
      console.log(`⚠ ${backend.skipReason}`);
    }
  });

  afterAll(async () => {
    if (backend) {
      await backend.close();
    }
  });

  beforeEach(async () => {
    if (!backend.available) return;
    // Clear tables in dependency order - MySQL needs SET FOREIGN_KEY_CHECKS
    await backend.exec('SET FOREIGN_KEY_CHECKS = 0');
    await clearTable(backend, 'read_messages');
    await clearTable(backend, 'messages');
    await clearTable(backend, 'user_notification_preferences');
    await clearTable(backend, 'push_subscriptions');
    await clearTable(backend, 'users');
    await clearTable(backend, 'nodes');
    await backend.exec('SET FOREIGN_KEY_CHECKS = 1');
  });

  runNotificationsTests(() => backend);
});
