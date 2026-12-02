/**
 * User Management Routes Integration Tests
 *
 * Tests admin-only user management endpoints and permission boundaries
 *
 * AUDIT NOTE (#4416, PER_SOURCE_NODE_DISPLAY_PHASE6_SPEC.md §6.4 WP3): this
 * suite is BLIND to the settings-is-sourcey classification. Its DatabaseService
 * mock hand-rolls `getUserPermissionSetsBySourceAsync` to always return
 * `bySource: {}` (see the mock block below), and `checkPermissionAsync`
 * delegates to `PermissionTestHelper.check()`, which takes no sourceId at all.
 * Neither can distinguish "settings stored globally" from "settings stored
 * per-source" — the mock re-implements a shape that predates the split, so a
 * regression in the real `isSourceyResource`/split logic would pass here
 * unnoticed. The existing PUT/GET `/permissions` tests below never reference
 * `settings` and always pass an explicit `sourceId` when they touch any
 * sourcey resource, so they exercise none of the new 400/omission behavior
 * either. Do NOT extend this file to cover the sourcey split — real coverage
 * against the actual `isSourceyResource` branch and the live
 * `getUserPermissionSetsBySourceAsync` lives in
 * `userRoutes.permissions.perSource.test.ts` (uses `createRouteTestApp()`).
 * Kept as-is; it still legitimately covers the non-permission user-management
 * endpoints and the basic 200/400/403/404 shape of the permissions routes.
 */

import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from '../../db/schema/index.js';
import express, { Express } from 'express';
import session from 'express-session';
import request from 'supertest';
import { AuthRepository } from '../../db/repositories/auth.js';
import { PermissionTestHelper } from '../test-helpers/permissionTestHelper.js';
import { UserTestHelper } from '../test-helpers/userTestHelper.js';
import { migration as baselineMigration } from '../migrations/001_v37_baseline.js';
import { migration as sourceIdPermsMigration } from '../migrations/022_add_source_id_to_permissions.js';
import { migration as passkeysMigration } from '../migrations/207_create_user_passkeys.js';
import userRoutes from './userRoutes.js';
import authRoutes from './authRoutes.js';

// Mock the DatabaseService to prevent auto-initialization
vi.mock('../../services/database.js', () => ({
  default: {}
}));

import DatabaseService from '../../services/database.js';

describe('User Management Routes', () => {
  let app: Express;
  let db: Database.Database;
  let userModel: UserTestHelper;
  let permissionModel: PermissionTestHelper;
  let adminAgent: any;
  let userAgent: any;

  beforeAll(() => {
    // Setup express app for testing
    app = express();
    app.use(express.json());
    app.use(
      session({
        secret: 'test-secret',
        resave: false,
        saveUninitialized: false,
        cookie: { secure: false }
      })
    );

    // Setup in-memory database
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    // Run baseline migration (creates all tables)
    baselineMigration.up(db);
    // Add sourceId column to permissions (migration 022)
    sourceIdPermsMigration.up(db);
    // Passkey columns on users (migration 207, #5841)
    passkeysMigration.up(db);

    const drizzleDb = drizzle(db, { schema });
    const authRepo = new AuthRepository(drizzleDb, 'sqlite');
    userModel = new UserTestHelper(authRepo);
    permissionModel = new PermissionTestHelper(authRepo);

    // Mock database service
    // permissionModel wired via checkPermissionAsync / getUserPermissionSetAsync below
    (DatabaseService as any).auditLog = () => {};  // still used by localAuth.ts
    (DatabaseService as any).auditLogAsync = () => {};
    (DatabaseService as any).drizzleDbType = 'sqlite';

    // Add auth repository mock that delegates to real models
    (DatabaseService as any).auth = {
      revokeAllUserApiTokens: vi.fn().mockResolvedValue(0),
      getAllUsers: async () => {
        return userModel.findAll();
      },
      createUser: async (input: any) => {
        // Insert directly via SQL since UserTestHelper.create() hashes password again
        const stmt = db.prepare(`
          INSERT INTO users (username, email, display_name, auth_provider, is_admin, is_active, password_hash, password_locked, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const result = stmt.run(
          input.username,
          input.email || null,
          input.displayName || null,
          input.authMethod || input.authProvider || 'local',
          input.isAdmin ? 1 : 0,
          input.isActive !== undefined ? (input.isActive ? 1 : 0) : 1,
          input.passwordHash || null,
          input.passwordLocked ? 1 : 0,
          input.createdAt || Date.now()
        );
        return Number(result.lastInsertRowid);
      },
      updateUser: async (id: number, updates: any) => {
        // UserTestHelper.update() doesn't handle isAdmin, so handle it directly via SQL
        if (updates.isAdmin !== undefined) {
          db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(updates.isAdmin ? 1 : 0, id);
        }
        // Delegate remaining fields to userModel
        const { isAdmin, ...rest } = updates;
        if (Object.keys(rest).length > 0) {
          await userModel.update(id, rest);
        }
      },
      deleteUser: async (id: number) => {
        await userModel.delete(id);
        return true;
      },
      deletePermissionsForUser: async (userId: number) => {
        await permissionModel.revokeAll(userId);
        return 0;
      },
      deletePermissionsForUserByScope: async (userId: number, _sourceId: string | null) => {
        await permissionModel.revokeAll(userId);
        return 0;
      },
      createPermission: async (input: any) => {
        const perm = await permissionModel.grant({
          userId: input.userId,
          resource: input.resource,
          canViewOnMap: input.canViewOnMap ?? false,
          canRead: input.canRead,
          canWrite: input.canWrite,
          grantedBy: input.grantedBy,
          grantedAt: input.grantedAt
        });
        return perm.id;
      }
    };

    // Add async method mocks that delegate to sync methods
    (DatabaseService as any).findUserByIdAsync = async (id: number) => {
      return userModel.findById(id);
    };
    (DatabaseService as any).findUserByUsernameAsync = async (username: string) => {
      return userModel.findByUsername(username);
    };
    (DatabaseService as any).checkPermissionAsync = async (userId: number, resource: string, action: string) => {
      return permissionModel.check(userId, resource as any, action as any);
    };
    (DatabaseService as any).authenticateAsync = async (username: string, password: string) => {
      return userModel.authenticate(username, password);
    };
    (DatabaseService as any).updatePasswordAsync = async (userId: number, newPassword: string) => {
      return userModel.updatePassword(userId, newPassword);
    };
    // Passkeys (#5841): the users list counts them; an admin-set password
    // turns password login back on.
    (DatabaseService as any).countPasskeysByUserAsync = async () => new Map<number, number>();
    (DatabaseService as any).clearPasskeyOnlyAsync = async (userId: number) => authRepo.clearPasskeyOnly(userId);
    // Session invalidation on admin password reset (#6074).
    (DatabaseService as any).deleteSessionsByUserIdAsync = vi.fn().mockResolvedValue(0);
    (DatabaseService as any).getUserPermissionSetAsync = async (userId: number) => {
      return permissionModel.getUserPermissionSet(userId);
    };
    (DatabaseService as any).getUserPermissionSetsBySourceAsync = async (userId: number) => ({
      global: await permissionModel.getUserPermissionSet(userId),
      bySource: {},
    });
    (DatabaseService as any).clearUserMfaAsync = async (userId: number) => {
      return await userModel.update(userId, { mfaEnabled: false, mfaSecret: null, mfaBackupCodes: null } as any);
    };

    app.use('/api/auth', authRoutes);
    app.use('/api/users', userRoutes);
  });

  beforeEach(async () => {
    // Clear tables
    db.prepare('DELETE FROM users').run();
    db.prepare('DELETE FROM permissions').run();

    // Create admin user
    const admin = await userModel.create({
      username: 'admin',
      password: 'admin123',
      email: 'admin@example.com',
      authProvider: 'local',
      isAdmin: true
    });
    await permissionModel.grantDefaultPermissions(admin.id, true);

    // Create regular user
    const user = await userModel.create({
      username: 'user',
      password: 'user123',
      email: 'user@example.com',
      authProvider: 'local',
      isAdmin: false
    });
    await permissionModel.grantDefaultPermissions(user.id, false);

    // Create authenticated agents
    adminAgent = request.agent(app);
    await adminAgent
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' });

    userAgent = request.agent(app);
    await userAgent
      .post('/api/auth/login')
      .send({ username: 'user', password: 'user123' });
  });

  describe('GET /api/users', () => {
    it('should allow admin to list all users', async () => {
      const response = await adminAgent
        .get('/api/users')
        .expect(200);

      expect(response.body.users).toBeDefined();
      expect(response.body.users.length).toBeGreaterThan(0);
      expect(response.body.users[0].passwordHash).toBeUndefined();
    });

    it('should deny regular user access', async () => {
      await userAgent
        .get('/api/users')
        .expect(403);
    });

    it('should deny unauthenticated access', async () => {
      await request(app)
        .get('/api/users')
        .expect(401);
    });
  });

  describe('GET /api/users/:id', () => {
    it('should allow admin to get user by ID', async () => {
      const users = await userModel.findAll();
      const userId = users[0].id;

      const response = await adminAgent
        .get(`/api/users/${userId}`)
        .expect(200);

      expect(response.body.user).toBeDefined();
      expect(response.body.user.id).toBe(userId);
      expect(response.body.user.passwordHash).toBeUndefined();
    });

    it('should deny regular user access', async () => {
      const users = await userModel.findAll();
      const userId = users[0].id;

      await userAgent
        .get(`/api/users/${userId}`)
        .expect(403);
    });

    it('should return 404 for non-existent user', async () => {
      await adminAgent
        .get('/api/users/99999')
        .expect(404);
    });

    it('should return 400 for invalid user ID', async () => {
      await adminAgent
        .get('/api/users/invalid')
        .expect(400);
    });
  });

  describe('POST /api/users', () => {
    it('should allow admin to create new local user', async () => {
      const response = await adminAgent
        .post('/api/users')
        .send({
          username: 'newuser',
          password: 'newpassword123',
          email: 'newuser@example.com',
          displayName: 'New User',
          isAdmin: false
        })
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.user.username).toBe('newuser');
      expect(response.body.user.passwordHash).toBeUndefined();
    });

    it('should deny regular user from creating users', async () => {
      await userAgent
        .post('/api/users')
        .send({
          username: 'newuser',
          password: 'newpassword123'
        })
        .expect(403);
    });

    it('should reject user creation with missing required fields', async () => {
      await adminAgent
        .post('/api/users')
        .send({
          username: 'newuser'
          // Missing password
        })
        .expect(400);
    });

    it('should reject user creation with duplicate username', async () => {
      await adminAgent
        .post('/api/users')
        .send({
          username: 'admin', // Already exists
          password: 'password123'
        })
        .expect(400);
    });
  });

  describe('PUT /api/users/:id', () => {
    it('should allow admin to update user', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      const response = await adminAgent
        .put(`/api/users/${userId}`)
        .send({
          email: 'newemail@example.com',
          displayName: 'Updated Name'
        })
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.user.email).toBe('newemail@example.com');
      expect(response.body.user.displayName).toBe('Updated Name');
    });

    it('should deny regular user from updating users', async () => {
      const users = await userModel.findAll();
      const userId = users[0].id;

      await userAgent
        .put(`/api/users/${userId}`)
        .send({ email: 'newemail@example.com' })
        .expect(403);
    });

    it('should return 404 for non-existent user', async () => {
      await adminAgent
        .put('/api/users/99999')
        .send({ email: 'newemail@example.com' })
        .expect(404);
    });
  });

  describe('DELETE /api/users/:id', () => {
    it('should allow admin to deactivate user', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      const response = await adminAgent
        .delete(`/api/users/${userId}`)
        .expect(200);

      expect(response.body.success).toBe(true);

      // Verify user is deactivated
      const user = await userModel.findById(userId);
      expect(user?.isActive).toBe(false);
    });

    it('should prevent admin from deleting themselves', async () => {
      const users = await userModel.findAll();
      const adminId = users.find(u => u.username === 'admin')!.id;

      await adminAgent
        .delete(`/api/users/${adminId}`)
        .expect(400);
    });

    it('should deny regular user from deleting users', async () => {
      const users = await userModel.findAll();
      const userId = users[0].id;

      await userAgent
        .delete(`/api/users/${userId}`)
        .expect(403);
    });
  });

  describe('PUT /api/users/:id/admin', () => {
    it('should allow admin to promote user to admin', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      const response = await adminAgent
        .put(`/api/users/${userId}/admin`)
        .send({ isAdmin: true })
        .expect(200);

      expect(response.body.success).toBe(true);

      // Verify user is now admin
      const user = await userModel.findById(userId);
      expect(user?.isAdmin).toBe(true);
    });

    it('should allow admin to demote user from admin', async () => {
      // First create another admin
      const newAdmin = await userModel.create({
        username: 'admin2',
        password: 'admin123',
        authProvider: 'local',
        isAdmin: true
      });

      const response = await adminAgent
        .put(`/api/users/${newAdmin.id}/admin`)
        .send({ isAdmin: false })
        .expect(200);

      expect(response.body.success).toBe(true);

      // Verify user is no longer admin
      const user = await userModel.findById(newAdmin.id);
      expect(user?.isAdmin).toBe(false);
    });

    it('should prevent admin from removing own admin status', async () => {
      const users = await userModel.findAll();
      const adminId = users.find(u => u.username === 'admin')!.id;

      await adminAgent
        .put(`/api/users/${adminId}/admin`)
        .send({ isAdmin: false })
        .expect(400);
    });

    it('should deny regular user from changing admin status', async () => {
      const users = await userModel.findAll();
      const userId = users[0].id;

      await userAgent
        .put(`/api/users/${userId}/admin`)
        .send({ isAdmin: true })
        .expect(403);
    });

    it('should reject invalid isAdmin value', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      await adminAgent
        .put(`/api/users/${userId}/admin`)
        .send({ isAdmin: 'yes' })
        .expect(400);
    });
  });

  describe('POST /api/users/:id/reset-password', () => {
    it('should allow admin to reset user password', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      (DatabaseService as any).deleteSessionsByUserIdAsync.mockClear();

      const response = await adminAgent
        .post(`/api/users/${userId}/reset-password`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.password).toBeDefined();
      expect(response.body.password.length).toBeGreaterThan(0);

      // The reset must terminate the target user's active sessions (#6074).
      expect((DatabaseService as any).deleteSessionsByUserIdAsync).toHaveBeenCalledWith(userId, undefined);
    });

    it('should deny regular user from resetting passwords', async () => {
      const users = await userModel.findAll();
      const userId = users[0].id;

      await userAgent
        .post(`/api/users/${userId}/reset-password`)
        .expect(403);
    });

    it('should reject password reset for OIDC users', async () => {
      // Create OIDC user
      const oidcUser = await userModel.create({
        username: 'oidcuser',
        authProvider: 'oidc',
        oidcSubject: 'sub123',
        isAdmin: false
      });

      await adminAgent
        .post(`/api/users/${oidcUser.id}/reset-password`)
        .expect(400);
    });
  });

  describe('GET /api/users/:id/permissions', () => {
    it('should allow admin to view user permissions', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      const response = await adminAgent
        .get(`/api/users/${userId}/permissions`)
        .expect(200);

      expect(response.body.permissions).toBeDefined();
      expect(typeof response.body.permissions).toBe('object');
    });

    it('should deny regular user from viewing permissions', async () => {
      const users = await userModel.findAll();
      const userId = users[0].id;

      await userAgent
        .get(`/api/users/${userId}/permissions`)
        .expect(403);
    });
  });

  describe('PUT /api/users/:id/permissions', () => {
    it('should allow admin to update user permissions', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      // All permissions are per-source and require a sourceId
      const permissions = {
        dashboard: { read: true, write: true },
        nodes: { read: true, write: false },
        messages: { read: false, write: false }
      };

      const response = await adminAgent
        .put(`/api/users/${userId}/permissions`)
        .send({ permissions, sourceId: 'test-source' })
        .expect(200);
      expect(response.body.success).toBe(true);
    });

    it('should deny regular user from updating permissions', async () => {
      const users = await userModel.findAll();
      const userId = users[0].id;

      await userAgent
        .put(`/api/users/${userId}/permissions`)
        .send({
          permissions: {
            dashboard: { read: true, write: true }
          }
        })
        .expect(403);
    });

    it('should reject invalid permissions format', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      await adminAgent
        .put(`/api/users/${userId}/permissions`)
        .send({ permissions: 'invalid' })
        .expect(400);
    });

    it('should reject channel permissions with write=true and read=false', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      // This should be rejected because write requires read for channels
      const invalidPermissions = {
        channel_0: { viewOnMap: true, read: false, write: true }
      };

      const response = await adminAgent
        .put(`/api/users/${userId}/permissions`)
        .send({ permissions: invalidPermissions })
        .expect(400);

      expect(response.body.error).toContain('write permission requires read permission');
    });

    it('should accept channel permissions with viewOnMap, read, and write all true', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      const validPermissions = {
        channel_0: { viewOnMap: true, read: true, write: true }
      };

      const response = await adminAgent
        .put(`/api/users/${userId}/permissions`)
        .send({ permissions: validPermissions, sourceId: 'test-source' })
        .expect(200);

      expect(response.body.success).toBe(true);

      // Verify permissions were saved correctly
      const permissionSet = await permissionModel.getUserPermissionSet(userId);
      expect(permissionSet.channel_0).toEqual({ viewOnMap: true, read: true, write: true });
    });

    it('should accept channel permissions with viewOnMap=true, read=false, write=false', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      // User can see nodes on map but not read messages
      const validPermissions = {
        channel_0: { viewOnMap: true, read: false, write: false }
      };

      const response = await adminAgent
        .put(`/api/users/${userId}/permissions`)
        .send({ permissions: validPermissions, sourceId: 'test-source' })
        .expect(200);

      expect(response.body.success).toBe(true);

      const permissionSet = await permissionModel.getUserPermissionSet(userId);
      expect(permissionSet.channel_0).toEqual({ viewOnMap: true, read: false, write: false });
    });

    it('should accept channel permissions with viewOnMap=false, read=true, write=false', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      // User can read messages but not see nodes on map
      const validPermissions = {
        channel_0: { viewOnMap: false, read: true, write: false }
      };

      const response = await adminAgent
        .put(`/api/users/${userId}/permissions`)
        .send({ permissions: validPermissions, sourceId: 'test-source' })
        .expect(200);

      expect(response.body.success).toBe(true);

      const permissionSet = await permissionModel.getUserPermissionSet(userId);
      expect(permissionSet.channel_0).toEqual({ viewOnMap: false, read: true, write: false });
    });

    it('should NOT validate write-requires-read for non-channel resources', async () => {
      const users = await userModel.findAll();
      const userId = users.find(u => u.username === 'user')!.id;

      // Non-channel resources don't have the viewOnMap concept
      // and the write-requires-read validation doesn't apply
      const permissions = {
        dashboard: { read: true, write: true }
      };

      const response = await adminAgent
        .put(`/api/users/${userId}/permissions`)
        .send({ permissions, sourceId: 'test-source' })
        .expect(200);

      expect(response.body.success).toBe(true);
    });
  });

  describe('Permission Boundary Tests', () => {
    it('should enforce admin-only access across all endpoints', async () => {
      const endpoints = [
        { method: 'get', path: '/api/users' },
        { method: 'post', path: '/api/users' },
        { method: 'get', path: '/api/users/1' },
        { method: 'put', path: '/api/users/1' },
        { method: 'delete', path: '/api/users/1' },
        { method: 'put', path: '/api/users/1/admin' },
        { method: 'post', path: '/api/users/1/reset-password' },
        { method: 'get', path: '/api/users/1/permissions' },
        { method: 'put', path: '/api/users/1/permissions' }
      ];

      for (const endpoint of endpoints) {
        const response = await (userAgent as any)[endpoint.method](endpoint.path);
        expect(response.status).toBe(403);
      }
    });

    it('should require authentication for all endpoints', async () => {
      const endpoints = [
        { method: 'get', path: '/api/users' },
        { method: 'post', path: '/api/users' },
        { method: 'get', path: '/api/users/1' },
        { method: 'put', path: '/api/users/1' },
        { method: 'delete', path: '/api/users/1' },
        { method: 'put', path: '/api/users/1/admin' },
        { method: 'post', path: '/api/users/1/reset-password' },
        { method: 'get', path: '/api/users/1/permissions' },
        { method: 'put', path: '/api/users/1/permissions' }
      ];

      for (const endpoint of endpoints) {
        const response = await (request(app) as any)[endpoint.method](endpoint.path);
        expect(response.status).toBe(401);
      }
    });
  });
});
