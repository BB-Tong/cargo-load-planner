import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { signAccessToken, type AppRoleCode } from '../auth/jwt';
import { loadEnv } from '../config/env';
import type { DbClient, DbPool, QueryResultLike } from '../db/pool';

interface StoredUser {
  id: string;
  organization_id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role_code: AppRoleCode;
  allowed_brands: string[];
  status: 'ACTIVE' | 'DISABLED';
  must_change_password: boolean;
  last_login_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

function createAdminTestPool(orgId: string, initialUsers: StoredUser[]) {
  const users = [...initialUsers];
  const revokedUserIds = new Set<string>();
  const thresholds = {
    organization_id: orgId,
    max_pallets_per_solve: 300,
    solve_timeout_sec: 30,
    max_csv_file_mb: 5,
    max_csv_rows: 1000,
    max_plan_versions: 20,
    version: 1,
    updated_by: null as string | null,
    updated_at: new Date().toISOString(),
  };
  const demoOrders = new Set<string>();
  const demoUnits = new Set<string>();
  const demoPlans = new Set<string>();
  const audits: Array<{
    id: string;
    organization_id: string;
    actor_username: string;
    action: string;
    resource_type: string;
    resource_id: string | null;
    summary: string;
    created_at: string;
  }> = [];

  const runQuery = async <T = Record<string, unknown>>(
    sql: string,
    values: unknown[] = [],
  ): Promise<QueryResultLike<T>> => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK' || q.startsWith("SELECT set_config('app.current_org_id'")) {
      return { rows: [], rowCount: 0 };
    }
    if (q.includes('FROM users WHERE id = $1 AND organization_id = $2')) {
      const found = users.filter((u) => u.id === values[0] && u.organization_id === values[1]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.includes('FROM users WHERE organization_id = $1 ORDER BY created_at ASC')) {
      const found = users.filter((u) => u.organization_id === values[0]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.startsWith('INSERT INTO users')) {
      const [uOrgId, username, displayName, passwordHash, roleCode, allowedBrands] = values as [
        string,
        string,
        string,
        string,
        AppRoleCode,
        string[],
      ];
      if (users.some((u) => u.organization_id === uOrgId && u.username === username)) {
        const dupErr = Object.assign(new Error('duplicate username'), { code: '23505' });
        throw dupErr;
      }
      const created: StoredUser = {
        id: crypto.randomUUID(),
        organization_id: uOrgId,
        username,
        display_name: displayName,
        password_hash: passwordHash,
        role_code: roleCode,
        allowed_brands: allowedBrands,
        status: 'ACTIVE',
        must_change_password: true,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      users.push(created);
      return { rows: [created] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE users SET display_name = $1')) {
      const [displayName, roleCode, allowedBrands, status, targetId, uOrgId, expectedVersion] = values as [
        string,
        AppRoleCode,
        string[],
        'ACTIVE' | 'DISABLED',
        string,
        string,
        number,
      ];
      const u = users.find((x) => x.id === targetId && x.organization_id === uOrgId && x.version === expectedVersion);
      if (!u) return { rows: [], rowCount: 0 };
      u.display_name = displayName;
      u.role_code = roleCode;
      u.allowed_brands = allowedBrands;
      u.status = status;
      u.version += 1;
      u.updated_at = new Date().toISOString();
      return { rows: [u] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE users SET password_hash = $1, must_change_password = TRUE')) {
      const [hash, targetId, uOrgId] = values as [string, string, string];
      const u = users.find((x) => x.id === targetId && x.organization_id === uOrgId);
      if (!u) return { rows: [], rowCount: 0 };
      u.password_hash = hash;
      u.must_change_password = true;
      u.version += 1;
      return { rows: [u] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1')) {
      revokedUserIds.add(String(values[0]));
      return { rows: [], rowCount: 1 };
    }
    if (q.includes('FROM system_thresholds WHERE organization_id = $1')) {
      return { rows: [thresholds] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE system_thresholds SET max_pallets_per_solve = $1')) {
      const [maxPallets, timeoutSec, maxCsvMb, maxCsvRows, maxVersions, updatedBy, tOrgId, expectedVersion] =
        values as [number, number, number, number, number, string, string, number];
      if (thresholds.organization_id !== tOrgId || thresholds.version !== expectedVersion) {
        return { rows: [], rowCount: 0 };
      }
      thresholds.max_pallets_per_solve = maxPallets;
      thresholds.solve_timeout_sec = timeoutSec;
      thresholds.max_csv_file_mb = maxCsvMb;
      thresholds.max_csv_rows = maxCsvRows;
      thresholds.max_plan_versions = maxVersions;
      thresholds.version += 1;
      thresholds.updated_by = updatedBy;
      thresholds.updated_at = new Date().toISOString();
      return { rows: [thresholds] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO kd_orders')) {
      const id = String(values[0]);
      if (demoOrders.has(id)) return { rows: [], rowCount: 0 };
      demoOrders.add(id);
      return { rows: [{ id }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO kd_order_items')) {
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO loading_units')) {
      const id = String(values[0]);
      if (demoUnits.has(id)) return { rows: [], rowCount: 0 };
      demoUnits.add(id);
      return { rows: [{ id }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO loading_plans')) {
      const id = String(values[0]);
      if (demoPlans.has(id)) return { rows: [], rowCount: 0 };
      demoPlans.add(id);
      return { rows: [{ id }] as unknown as T[], rowCount: 1 };
    }
    if (
      q.startsWith('INSERT INTO loading_plan_versions') ||
      q.startsWith('INSERT INTO inbound_logs') ||
      q.startsWith('INSERT INTO esb_outbound_logs') ||
      q.startsWith('INSERT INTO actual_loading_records')
    ) {
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO audit_logs')) {
      audits.unshift({
        id: crypto.randomUUID(),
        organization_id: String(values[0]),
        actor_username: String(values[2]),
        action: String(values[3]),
        resource_type: String(values[4]),
        resource_id: values[5] ? String(values[5]) : null,
        summary: String(values[6]),
        created_at: new Date().toISOString(),
      });
      return { rows: [], rowCount: 1 };
    }
    if (q.includes('FROM audit_logs WHERE organization_id = $1')) {
      const limit = Number(values[1] ?? 50);
      return { rows: audits.slice(0, limit) as unknown as T[], rowCount: audits.length };
    }
    throw new Error(`Unhandled query in admin test mock: ${q}`);
  };

  const pool: DbPool = {
    query: runQuery,
    async connect(): Promise<DbClient> {
      return {
        query: runQuery,
        release() {},
      };
    },
  };

  return { pool, revokedUserIds };
}

describe('admin routes, RBAC, thresholds & optimistic locking', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const adminId = '22222222-2222-4222-8222-222222222222';
  const plannerId = '33333333-3333-4333-8333-333333333333';
  const packEngId = '44444444-4444-4444-8444-444444444444';
  const operatorId = '55555555-5555-4555-8555-555555555555';

  const makeUsers = (): StoredUser[] => [
    {
      id: adminId,
      organization_id: orgId,
      username: 'admin',
      display_name: '系统管理员',
      password_hash: 'h',
      role_code: 'BIZ_ADMIN',
      allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
      status: 'ACTIVE',
      must_change_password: false,
      last_login_at: null,
      version: 1,
      created_at: '2026-12-07T00:00:00Z',
      updated_at: '2026-12-07T00:00:00Z',
    },
    {
      id: plannerId,
      organization_id: orgId,
      username: 'planner_aion',
      display_name: '埃安计划员',
      password_hash: 'h',
      role_code: 'LOAD_PLANNER',
      allowed_brands: ['GAC_AION'],
      status: 'ACTIVE',
      must_change_password: false,
      last_login_at: null,
      version: 1,
      created_at: '2026-12-07T00:00:01Z',
      updated_at: '2026-12-07T00:00:01Z',
    },
    {
      id: packEngId,
      organization_id: orgId,
      username: 'pack_eng',
      display_name: '包装工程师',
      password_hash: 'h',
      role_code: 'PACK_ENG',
      allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
      status: 'ACTIVE',
      must_change_password: false,
      last_login_at: null,
      version: 1,
      created_at: '2026-12-07T00:00:02Z',
      updated_at: '2026-12-07T00:00:02Z',
    },
    {
      id: operatorId,
      organization_id: orgId,
      username: 'operator_1',
      display_name: '现场作业',
      password_hash: 'h',
      role_code: 'OPERATOR',
      allowed_brands: ['GAC_AION'],
      status: 'ACTIVE',
      must_change_password: false,
      last_login_at: null,
      version: 1,
      created_at: '2026-12-07T00:00:03Z',
      updated_at: '2026-12-07T00:00:03Z',
    },
  ];

  it('blocks non-BIZ_ADMIN roles with 403 and ignores forged client org/role headers or body fields', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool } = createAdminTestPool(orgId, makeUsers());
    const app = await buildApp({ env, pool, logger: false });

    try {
      for (const [id, role, username] of [
        [plannerId, 'LOAD_PLANNER', 'planner_aion'],
        [packEngId, 'PACK_ENG', 'pack_eng'],
        [operatorId, 'OPERATOR', 'operator_1'],
      ] as const) {
        const token = await signAccessToken({ sub: id, orgId, role, username }, env.JWT_SECRET);
        const usersRes = await app.inject({
          method: 'GET',
          url: '/api/v1/admin/users',
          headers: { authorization: `Bearer ${token}` },
        });
        expect(usersRes.statusCode).toBe(403);

        const thresholdsRes = await app.inject({
          method: 'PUT',
          url: '/api/v1/admin/thresholds',
          headers: { authorization: `Bearer ${token}` },
          payload: {
            maxPalletsPerSolve: 100,
            solveTimeoutSec: 20,
            maxCsvFileMb: 5,
            maxCsvRows: 500,
            maxPlanVersions: 10,
            expectedVersion: 1,
          },
        });
        expect(thresholdsRes.statusCode).toBe(403);

        const seedRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/seed-demo',
          headers: { authorization: `Bearer ${token}` },
        });
        expect(seedRes.statusCode).toBe(403);
      }

      // Spoofed orgId/role in JWT payload cannot escalate because DB user row is authoritative
      const forgedToken = await signAccessToken(
        { sub: operatorId, orgId, role: 'BIZ_ADMIN', username: 'operator_1' },
        env.JWT_SECRET,
      );
      const forgedRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { authorization: `Bearer ${forgedToken}` },
      });
      expect(forgedRes.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('manages users, enforces optimistic locks, threshold hard caps, idempotent demo seed & audit logs', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, revokedUserIds } = createAdminTestPool(orgId, makeUsers());
    const app = await buildApp({ env, pool, logger: false });

    try {
      const adminToken = await signAccessToken(
        { sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'admin' },
        env.JWT_SECRET,
      );

      // Create user (forged organizationId in payload is ignored)
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          organizationId: '99999999-9999-4999-8999-999999999999',
          username: 'planner_trumpchi',
          displayName: '传祺计划员',
          password: 'User@123456',
          role: 'LOAD_PLANNER',
          allowedBrands: ['GAC_TRUMPCHI'],
        },
      });
      expect(createRes.statusCode).toBe(201);
      const createdUser = createRes.json().user;
      expect(createdUser.organizationId).toBe(orgId);

      // Duplicate username -> 409
      const dupRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          username: 'planner_trumpchi',
          displayName: '传祺计划员',
          password: 'User@123456',
          role: 'LOAD_PLANNER',
          allowedBrands: ['GAC_TRUMPCHI'],
        },
      });
      expect(dupRes.statusCode).toBe(409);

      // Cannot disable self
      const selfDisableRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/users/${adminId}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { status: 'DISABLED', expectedVersion: 1 },
      });
      expect(selfDisableRes.statusCode).toBe(400);

      // Disable target user revokes tokens and bumps version
      const disableRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/users/${createdUser.id}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { status: 'DISABLED', expectedVersion: 1 },
      });
      expect(disableRes.statusCode).toBe(200);
      expect(disableRes.json().user.version).toBe(2);
      expect(revokedUserIds.has(createdUser.id)).toBe(true);

      // Stale version -> 409
      const staleUserRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/users/${createdUser.id}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { status: 'ACTIVE', expectedVersion: 1 },
      });
      expect(staleUserRes.statusCode).toBe(409);

      // Thresholds: exceed hard cap -> 400
      const badThreshRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/admin/thresholds',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          maxPalletsPerSolve: 9999,
          solveTimeoutSec: 30,
          maxCsvFileMb: 5,
          maxCsvRows: 1000,
          maxPlanVersions: 20,
          expectedVersion: 1,
        },
      });
      expect(badThreshRes.statusCode).toBe(400);

      // Thresholds valid update & optimistic lock conflict
      const okThreshRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/admin/thresholds',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          maxPalletsPerSolve: 150,
          solveTimeoutSec: 45,
          maxCsvFileMb: 8,
          maxCsvRows: 1500,
          maxPlanVersions: 30,
          expectedVersion: 1,
        },
      });
      expect(okThreshRes.statusCode).toBe(200);
      expect(okThreshRes.json().thresholds).toMatchObject({
        maxPalletsPerSolve: 150,
        version: 2,
      });

      const staleThreshRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/admin/thresholds',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          maxPalletsPerSolve: 200,
          solveTimeoutSec: 30,
          maxCsvFileMb: 5,
          maxCsvRows: 1000,
          maxPlanVersions: 20,
          expectedVersion: 1,
        },
      });
      expect(staleThreshRes.statusCode).toBe(409);

      // Demo seed idempotent
      const seed1 = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/seed-demo',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(seed1.statusCode).toBe(200);
      expect(seed1.json().summary.insertedOrders).toBeGreaterThan(0);

      const seed2 = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/seed-demo',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(seed2.statusCode).toBe(200);
      expect(seed2.json().summary.insertedOrders).toBe(0);

      // Audit logs populated
      const auditRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/audit-logs?limit=10',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(auditRes.statusCode).toBe(200);
      expect(auditRes.json().logs.length).toBeGreaterThanOrEqual(4);
    } finally {
      await app.close();
    }
  });
});
