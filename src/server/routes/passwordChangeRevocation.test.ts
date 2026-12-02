/**
 * Password changes end the user's other credentials (#6652, N17 + N13).
 *
 * change-password, admin reset-password and admin set-password must all:
 * - delete the target user's sessions (change-password keeps the caller's own), and
 * - revoke the target user's API tokens,
 * so a stolen cookie or token does not outlive the new password.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import userRoutes from './userRoutes.js';
import authRoutes from './authRoutes.js';
import databaseService from '../../services/database.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

describe('password changes revoke sessions and API tokens (#6652)', () => {
  let harness: RouteTestHarness;
  let deleteSessionsSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: app => {
        app.use('/api/users', userRoutes);
        app.use('/api/auth', authRoutes);
      },
    });
    deleteSessionsSpy = vi.spyOn(databaseService, 'deleteSessionsByUserIdAsync');
  });

  afterEach(async () => {
    deleteSessionsSpy.mockRestore();
    await harness.cleanup();
  });

  const activeToken = (userId: number) => harness.db.auth.getUserActiveApiToken(userId);

  it('admin set-password deletes all the user\'s sessions and revokes their API token', async () => {
    await harness.tokenFor(harness.limited);
    expect(await activeToken(harness.limited.id)).not.toBeNull();

    const admin = await harness.loginAs(harness.admin);
    await admin
      .post(`/api/users/${harness.limited.id}/set-password`)
      .send({ newPassword: 'brand-new-password-1' })
      .expect(200);

    // N17: every session of the target user goes (no sid kept).
    expect(deleteSessionsSpy).toHaveBeenCalledWith(harness.limited.id, undefined);
    // N13: the user's API token no longer works.
    expect(await activeToken(harness.limited.id)).toBeNull();
  });

  it('admin reset-password revokes the user\'s API token', async () => {
    await harness.tokenFor(harness.limited);

    const admin = await harness.loginAs(harness.admin);
    await admin.post(`/api/users/${harness.limited.id}/reset-password`).expect(200);

    expect(deleteSessionsSpy).toHaveBeenCalledWith(harness.limited.id, undefined);
    expect(await activeToken(harness.limited.id)).toBeNull();
  });

  it('self-service change-password revokes the API token and keeps only the current session', async () => {
    await harness.db.updatePasswordAsync(harness.limited.id, 'old-password-123');
    await harness.tokenFor(harness.limited);

    const agent = await harness.loginAs(harness.limited);
    await agent
      .post('/api/auth/change-password')
      .send({ currentPassword: 'old-password-123', newPassword: 'new-password-456' })
      .expect(200);

    expect(deleteSessionsSpy).toHaveBeenCalledTimes(1);
    const [userId, keepSid] = deleteSessionsSpy.mock.calls[0];
    expect(userId).toBe(harness.limited.id);
    expect(typeof keepSid).toBe('string');
    expect(await activeToken(harness.limited.id)).toBeNull();
  });

  it('leaves other users\' API tokens alone', async () => {
    await harness.tokenFor(harness.admin);

    const admin = await harness.loginAs(harness.admin);
    await admin
      .post(`/api/users/${harness.limited.id}/set-password`)
      .send({ newPassword: 'brand-new-password-1' })
      .expect(200);

    expect(await activeToken(harness.admin.id)).not.toBeNull();
  });
});
