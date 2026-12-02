/**
 * Local Authentication Module
 *
 * Handles username/password authentication
 */

import { randomInt } from 'node:crypto';
import { User } from '../../types/auth.js';
import { DEFAULT_NEW_USER_RESOURCES } from '../../types/permission.js';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';

/**
 * Authenticate a user with username and password
 */
export async function authenticateLocal(
  username: string,
  password: string
): Promise<User | null> {
  try {
    logger.debug(`🔐 Local auth attempt for user: ${username}`);

    // Use async authentication method (works with both SQLite and PostgreSQL)
    const user = await databaseService.authenticateAsync(username, password);

    if (!user) {
      logger.debug(`❌ Authentication failed for user: ${username}`);
      return null;
    }

    if (!user.isActive) {
      logger.debug(`❌ User ${username} is inactive`);
      return null;
    }

    // Passkey-only account (#5841). authenticateAsync already refuses it; this
    // keeps the rule if that ever changes. The caller sends the same 401 as a
    // wrong password, so the switch is not revealed.
    if (user.passwordLoginDisabled) {
      logger.debug(`❌ Password login is off for user: ${username}`);
      return null;
    }

    logger.debug(`✅ Authentication successful for user: ${username}`);
    return user;
  } catch (error) {
    logger.error('Local authentication error:', error);
    return null;
  }
}

/**
 * Create a new local user
 */
export async function createLocalUser(
  username: string,
  password: string,
  email?: string,
  displayName?: string,
  isAdmin: boolean = false,
  createdBy?: number
): Promise<User> {
  try {
    // Validate password strength
    if (password.length < 8) {
      throw new Error('Password must be at least 8 characters long');
    }

    // Check if username already exists - use async method for PostgreSQL
    const existing = await databaseService.findUserByUsernameAsync(username);
    if (existing) {
      throw new Error('Username already exists');
    }

    // Create user via AuthRepository
    const bcrypt = await import('bcrypt');
    const passwordHash = await bcrypt.hash(password, 10);

    const userId = await databaseService.auth.createUser({
      username,
      email: email || null,
      displayName: displayName || null,
      authMethod: 'local',
      isAdmin,
      isActive: true,
      passwordHash,
      passwordLocked: false,
      createdAt: Date.now()
    });
    const user = await databaseService.findUserByIdAsync(userId) as User;

    // Grant default permissions. Global-scope resources only — see
    // DEFAULT_NEW_USER_RESOURCES (#4448). Per-source resources seeded here
    // write rows that authorize nothing.
    for (const resource of DEFAULT_NEW_USER_RESOURCES) {
      await databaseService.auth.createPermission({
        userId,
        resource,
        canRead: true,
        canWrite: isAdmin,
        grantedBy: createdBy || null,
        grantedAt: Date.now()
      });
    }
    // Admin gets additional permissions
    if (isAdmin) {
      const adminResources = ['configuration', 'automation', 'connection', 'audit', 'security', 'themes', 'nodes_private', 'packetmonitor'];
      for (const resource of adminResources) {
        await databaseService.auth.createPermission({
          userId,
          resource,
          canRead: true,
          canWrite: true,
          grantedBy: createdBy || null,
          grantedAt: Date.now()
        });
      }
    }

    logger.debug(`✅ Created new local user: ${username} (admin: ${isAdmin})`);

    // Audit log
    void databaseService.auditLogAsync(
      createdBy || null,
      'user_created',
      'users',
      JSON.stringify({ userId: user.id, username, isAdmin }),
      null
    );

    return user;
  } catch (error) {
    logger.error('Failed to create local user:', error);
    throw error;
  }
}

/** Thrown when a passkey-only account tries to use or change its password (#5841). */
export class PasswordLoginDisabledError extends Error {
  constructor() {
    super('Password sign-in is turned off for this account. Turn it back on from Passkeys first.');
    this.name = 'PasswordLoginDisabledError';
  }
}

/**
 * Cut off a user's other ways in after a password change (#6074, #6077, #6652):
 * delete their sessions (all but `keepSid`, the caller's own session on a
 * self-service change) and revoke their API tokens, so a stolen cookie or
 * token stops working when the password changes. Failures are logged, not
 * thrown: the password is already changed by the time this runs.
 */
export async function revokeUserAccessAfterPasswordChange(
  userId: number,
  revokedBy: number,
  keepSid?: string
): Promise<void> {
  try {
    await databaseService.deleteSessionsByUserIdAsync(userId, keepSid);
  } catch (err) {
    logger.warn('Failed to invalidate sessions after password change:', err);
  }
  try {
    const revoked = await databaseService.auth.revokeAllUserApiTokens(userId, revokedBy);
    if (revoked > 0) {
      logger.info(`🔑 Revoked ${revoked} API token(s) for user ${userId} after password change`);
    }
  } catch (err) {
    logger.warn('Failed to revoke API tokens after password change:', err);
  }
}

/**
 * Set a new password for a user who signed in with a passkey recovery code
 * (#5841). No current password: they may not have it. Callers must only use
 * this for the session that redeemed the code.
 */
export async function setPasswordAfterRecovery(userId: number, newPassword: string): Promise<void> {
  const user = await databaseService.findUserByIdAsync(userId);
  if (!user) throw new Error('User not found');
  if (user.authProvider !== 'local') throw new Error('Cannot change password for non-local user');
  if (user.passwordLoginDisabled) throw new PasswordLoginDisabledError();
  if (newPassword.length < 8) throw new Error('New password must be at least 8 characters long');

  await databaseService.updatePasswordAsync(userId, newPassword);
  void databaseService.auditLogAsync(
    userId,
    'password_changed',
    'users',
    JSON.stringify({ userId, afterPasskeyRecovery: true }),
    null
  );
}

/**
 * Change user password
 */
export async function changePassword(
  userId: number,
  currentPassword: string,
  newPassword: string
): Promise<void> {
  try {
    // Use async method that works with both SQLite and PostgreSQL
    const user = await databaseService.findUserByIdAsync(userId);
    if (!user) {
      throw new Error('User not found');
    }

    if (user.authProvider !== 'local') {
      throw new Error('Cannot change password for non-local user');
    }

    // Passkey-only account (#5841): the password cannot be checked or changed.
    if (user.passwordLoginDisabled) {
      throw new PasswordLoginDisabledError();
    }

    // Verify current password
    if (!user.passwordHash) {
      throw new Error('User has no password set');
    }

    const bcryptLib = await import('bcrypt');
    const isValid = await bcryptLib.compare(currentPassword, user.passwordHash);

    if (!isValid) {
      throw new Error('Current password is incorrect');
    }

    // Validate new password
    if (newPassword.length < 8) {
      throw new Error('New password must be at least 8 characters long');
    }

    // Update password - use async method for PostgreSQL
    await databaseService.updatePasswordAsync(userId, newPassword);

    logger.debug(`✅ Password changed for user: ${user.username}`);

    // Audit log
    void databaseService.auditLogAsync(
      userId,
      'password_changed',
      'users',
      JSON.stringify({ userId }),
      null
    );
  } catch (error) {
    logger.error('Failed to change password:', error);
    throw error;
  }
}

/**
 * Reset user password (admin only)
 */
export async function resetUserPassword(
  userId: number,
  adminUserId: number
): Promise<string> {
  try {
    // Use async method that works with both SQLite and PostgreSQL
    const user = await databaseService.findUserByIdAsync(userId);
    if (!user) {
      throw new Error('User not found');
    }

    if (user.authProvider !== 'local') {
      throw new Error('Cannot reset password for non-local user');
    }

    if (user.passwordLocked) {
      throw new Error('Password changes are locked for this account');
    }

    // Generate random password
    const newPassword = generateRandomPassword();

    // Update password - use async method for PostgreSQL
    await databaseService.updatePasswordAsync(userId, newPassword);
    // An admin-set password is how a locked-out passkey-only user gets back
    // in (#5841): password login turns back on and the recovery codes go.
    await databaseService.clearPasskeyOnlyAsync(userId);

    // Terminate the target user's sessions (#6074) and API tokens (#6652). A
    // reset is an incident-response action, so a stolen cookie or token must
    // stop working now rather than surviving. The admin runs under a different
    // user, so their own session is untouched.
    await revokeUserAccessAfterPasswordChange(userId, adminUserId);

    logger.debug(`✅ Password reset for user: ${user.username}`);

    // Audit log
    void databaseService.auditLogAsync(
      adminUserId,
      'password_reset',
      'users',
      JSON.stringify({ userId, resetBy: adminUserId }),
      null
    );

    return newPassword;
  } catch (error) {
    logger.error('Failed to reset user password:', error);
    throw error;
  }
}

/**
 * Set user password to a specific value (admin only)
 */
export async function setUserPassword(
  userId: number,
  newPassword: string,
  adminUserId: number
): Promise<void> {
  try {
    // Use async method that works with both SQLite and PostgreSQL
    const user = await databaseService.findUserByIdAsync(userId);
    if (!user) {
      throw new Error('User not found');
    }

    if (user.authProvider !== 'local') {
      throw new Error('Cannot set password for non-local user');
    }

    if (user.passwordLocked) {
      throw new Error('Password changes are locked for this account');
    }

    // Validate password
    if (!newPassword || newPassword.length < 8) {
      throw new Error('Password must be at least 8 characters');
    }

    // Update password - use async method for PostgreSQL
    await databaseService.updatePasswordAsync(userId, newPassword);
    // Admin recovery for a passkey-only user (#5841): password login back on.
    await databaseService.clearPasskeyOnlyAsync(userId);
    // Same as a reset (#6652): end the user's sessions and revoke their API
    // tokens so a stolen credential does not outlive the new password.
    await revokeUserAccessAfterPasswordChange(userId, adminUserId);

    logger.debug(`✅ Password set for user: ${user.username}`);

    // Audit log
    void databaseService.auditLogAsync(
      adminUserId,
      'password_set',
      'users',
      JSON.stringify({ userId, setBy: adminUserId }),
      null
    );
  } catch (error) {
    logger.error('Failed to set user password:', error);
    throw error;
  }
}

/**
 * Generate a cryptographically random password.
 * Uses node:crypto.randomInt for unbiased selection and Fisher-Yates shuffle.
 */
function generateRandomPassword(): string {
  const length = 16;
  const lowers = 'abcdefghijklmnopqrstuvwxyz';
  const uppers = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const digits = '0123456789';
  const symbols = '!@#$%^&*';
  const charset = lowers + uppers + digits + symbols;

  const chars: string[] = [
    lowers[randomInt(lowers.length)],
    uppers[randomInt(uppers.length)],
    digits[randomInt(digits.length)],
    symbols[randomInt(symbols.length)],
  ];
  while (chars.length < length) {
    chars.push(charset[randomInt(charset.length)]);
  }

  // Fisher-Yates shuffle with crypto-randomness.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
