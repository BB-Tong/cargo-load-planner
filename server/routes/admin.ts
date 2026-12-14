import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createInitialSeedState } from '../../src/smartpack/seedData';
import { hashPassword } from '../auth/password';
import { lockSessionUser, revokeAllRefreshTokens } from '../auth/session';
import type { AppEnv } from '../config/env';
import { UUID_RE, withTenantTx, type DbPool } from '../db/pool';
import { AppHttpError, normalizeAllowedBrands, type AuthGuards } from '../middleware/auth';
import { recordAuditLog } from '../services/audit';

export const THRESHOLD_BOUNDS = {
  maxPalletsPerSolve: { min: 10, max: 1000, defaultValue: 300 },
  solveTimeoutSec: { min: 5, max: 120, defaultValue: 30 },
  maxCsvFileMb: { min: 1, max: 20, defaultValue: 5 },
  maxCsvRows: { min: 10, max: 5000, defaultValue: 1000 },
  maxPlanVersions: { min: 1, max: 100, defaultValue: 20 },
} as const;

export interface SystemThresholdsDto {
  maxPalletsPerSolve: number;
  solveTimeoutSec: number;
  maxCsvFileMb: number;
  maxCsvRows: number;
  maxPlanVersions: number;
  version: number;
  updatedAt: string;
}

const roleSchema = z.enum(['BIZ_ADMIN', 'LOAD_PLANNER', 'PACK_ENG', 'OPERATOR']);
const brandSchema = z.enum(['GAC_AION', 'GAC_TRUMPCHI']);

const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2, '账号至少 2 个字符')
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, '账号仅允许字母、数字、点、下划线与连字符'),
  displayName: z.string().trim().min(1, '请输入显示名称').max(64),
  password: z.string().min(8, '初始密码长度至少 8 位').max(128),
  role: roleSchema,
  allowedBrands: z.array(brandSchema).min(1, '至少选择一个授权品牌'),
});

const patchUserSchema = z.object({
  displayName: z.string().trim().min(1).max(64).optional(),
  role: roleSchema.optional(),
  allowedBrands: z.array(brandSchema).min(1, '至少选择一个授权品牌').optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  expectedVersion: z.number().int().min(1),
});

const resetPasswordSchema = z.object({
  newPassword: z.string().min(8, '新密码长度至少 8 位').max(128),
});

const updateThresholdsSchema = z.object({
  maxPalletsPerSolve: z
    .number()
    .int()
    .min(THRESHOLD_BOUNDS.maxPalletsPerSolve.min, '单批最大托盘数不能低于 10')
    .max(THRESHOLD_BOUNDS.maxPalletsPerSolve.max, '单批最大托盘数不能超过硬上限 1000'),
  solveTimeoutSec: z
    .number()
    .int()
    .min(THRESHOLD_BOUNDS.solveTimeoutSec.min, '算柜超时不能低于 5 秒')
    .max(THRESHOLD_BOUNDS.solveTimeoutSec.max, '算柜超时不能超过硬上限 120 秒'),
  maxCsvFileMb: z
    .number()
    .int()
    .min(THRESHOLD_BOUNDS.maxCsvFileMb.min, 'CSV 单文件大小上限不能低于 1 MB')
    .max(THRESHOLD_BOUNDS.maxCsvFileMb.max, 'CSV 单文件大小上限不能超过硬上限 20 MB'),
  maxCsvRows: z
    .number()
    .int()
    .min(THRESHOLD_BOUNDS.maxCsvRows.min, 'CSV 最大行数不能低于 10')
    .max(THRESHOLD_BOUNDS.maxCsvRows.max, 'CSV 最大行数不能超过硬上限 5000'),
  maxPlanVersions: z
    .number()
    .int()
    .min(THRESHOLD_BOUNDS.maxPlanVersions.min, '版本保留上限不能低于 1')
    .max(THRESHOLD_BOUNDS.maxPlanVersions.max, '版本保留上限不能超过硬上限 100'),
  expectedVersion: z.number().int().min(1),
});

const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

interface AdminUserRow {
  id: string;
  organization_id: string;
  username: string;
  display_name: string;
  role_code: 'BIZ_ADMIN' | 'LOAD_PLANNER' | 'PACK_ENG' | 'OPERATOR';
  allowed_brands: string[];
  status: 'ACTIVE' | 'DISABLED';
  must_change_password: boolean;
  last_login_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

function mapAdminUser(row: AdminUserRow) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role_code,
    allowedBrands: normalizeAllowedBrands(row.allowed_brands),
    status: row.status,
    mustChangePassword: row.must_change_password,
    lastLoginAt: row.last_login_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface ThresholdRow {
  max_pallets_per_solve: number;
  solve_timeout_sec: number;
  max_csv_file_mb: number;
  max_csv_rows: number;
  max_plan_versions: number;
  version: number;
  updated_at: string;
}

function mapThresholds(row: ThresholdRow): SystemThresholdsDto {
  return {
    maxPalletsPerSolve: row.max_pallets_per_solve,
    solveTimeoutSec: row.solve_timeout_sec,
    maxCsvFileMb: row.max_csv_file_mb,
    maxCsvRows: row.max_csv_rows,
    maxPlanVersions: row.max_plan_versions,
    version: row.version,
    updatedAt: row.updated_at,
  };
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

export function registerAdminRoutes(
  app: FastifyInstance,
  deps: { env: AppEnv; pool: DbPool; guards: AuthGuards },
): void {
  const { pool, guards } = deps;
  const adminOnly = [guards.requireAuth, guards.requireRoles('BIZ_ADMIN')];

  app.get('/api/v1/admin/users', { preHandler: adminOnly }, async (req, reply) => {
    const auth = req.auth!;
    const users = await withTenantTx(pool, auth.organizationId, async (client) => {
      const res = await client.query<AdminUserRow>(
        `SELECT id, organization_id, username, display_name, role_code, allowed_brands,
                status, must_change_password, last_login_at, version, created_at, updated_at
         FROM users
         WHERE organization_id = $1
         ORDER BY created_at ASC`,
        [auth.organizationId],
      );
      return res.rows.map(mapAdminUser);
    });
    return reply.status(200).send({ users });
  });

  app.post('/api/v1/admin/users', { preHandler: adminOnly }, async (req, reply) => {
    const auth = req.auth!;
    const body = createUserSchema.parse(req.body);
    const uniqueBrands = Array.from(new Set(body.allowedBrands));
    const passwordHash = await hashPassword(body.password);

    try {
      const user = await withTenantTx(pool, auth.organizationId, async (client) => {
        const res = await client.query<AdminUserRow>(
          `INSERT INTO users (
             organization_id, username, display_name, password_hash,
             role_code, allowed_brands, status, must_change_password
           ) VALUES ($1, $2, $3, $4, $5, $6::text[], 'ACTIVE', TRUE)
           RETURNING id, organization_id, username, display_name, role_code, allowed_brands,
                     status, must_change_password, last_login_at, version, created_at, updated_at`,
          [auth.organizationId, body.username, body.displayName, passwordHash, body.role, uniqueBrands],
        );
        const created = mapAdminUser(res.rows[0]);
        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'ADMIN_CREATE_USER',
          resourceType: 'USER',
          resourceId: created.id,
          summary: `创建账号 ${created.username}（角色：${created.role}，品牌：${created.allowedBrands.join(',')}）`,
        });
        return created;
      });
      return reply.status(201).send({ user });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppHttpError(409, 'USERNAME_EXISTS', `账号 ${body.username} 已存在`);
      }
      throw err;
    }
  });

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/users/:id',
    { preHandler: adminOnly },
    async (req, reply) => {
      const auth = req.auth!;
      const targetId = req.params.id;
      if (!UUID_RE.test(targetId)) {
        throw new AppHttpError(400, 'INVALID_USER_ID', '无效的用户 ID');
      }
      const body = patchUserSchema.parse(req.body);

      if (targetId === auth.userId && body.status === 'DISABLED') {
        throw new AppHttpError(400, 'CANNOT_DISABLE_SELF', '不能禁用当前正在登录的管理员账号');
      }
      if (targetId === auth.userId && body.role && body.role !== 'BIZ_ADMIN') {
        throw new AppHttpError(400, 'CANNOT_DEMOTE_SELF', '不能降级当前正在登录的管理员角色');
      }

      const updatedUser = await withTenantTx(pool, auth.organizationId, async (client) => {
        // R3-P0-2: take the same per-user row lock as login / refresh /
        // change-password before validating the expected version, so a
        // concurrent session rotation cannot slip a successor token past the
        // revocation below when this update disables the account.
        const currentRes = await client.query<AdminUserRow>(
          `SELECT id, organization_id, username, display_name, role_code, allowed_brands,
                  status, must_change_password, last_login_at, version, created_at, updated_at
           FROM users WHERE id = $1 AND organization_id = $2
           FOR UPDATE`,
          [targetId, auth.organizationId],
        );
        const current = currentRes.rows[0];
        if (!current) {
          throw new AppHttpError(404, 'USER_NOT_FOUND', '目标账号不存在');
        }
        if (current.version !== body.expectedVersion) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '账号数据已被他人更新，请刷新后重试');
        }

        const nextDisplayName = body.displayName ?? current.display_name;
        const nextRole = body.role ?? current.role_code;
        const nextBrands = body.allowedBrands
          ? Array.from(new Set(body.allowedBrands))
          : current.allowed_brands;
        const nextStatus = body.status ?? current.status;

        const updateRes = await client.query<AdminUserRow>(
          `UPDATE users
           SET display_name = $1, role_code = $2, allowed_brands = $3::text[],
               status = $4, version = version + 1, updated_at = NOW()
           WHERE id = $5 AND organization_id = $6 AND version = $7
           RETURNING id, organization_id, username, display_name, role_code, allowed_brands,
                     status, must_change_password, last_login_at, version, created_at, updated_at`,
          [
            nextDisplayName,
            nextRole,
            nextBrands,
            nextStatus,
            targetId,
            auth.organizationId,
            body.expectedVersion,
          ],
        );
        if (updateRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '账号数据已被他人更新，请刷新后重试');
        }

        if (nextStatus === 'DISABLED') {
          await revokeAllRefreshTokens(client, targetId);
        }

        const updated = mapAdminUser(updateRes.rows[0]);
        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'ADMIN_UPDATE_USER',
          resourceType: 'USER',
          resourceId: updated.id,
          summary: `更新账号 ${updated.username}（角色：${updated.role}，状态：${updated.status}）`,
        });
        return updated;
      });

      return reply.status(200).send({ user: updatedUser });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/users/:id/reset-password',
    { preHandler: adminOnly },
    async (req, reply) => {
      const auth = req.auth!;
      const targetId = req.params.id;
      if (!UUID_RE.test(targetId)) {
        throw new AppHttpError(400, 'INVALID_USER_ID', '无效的用户 ID');
      }
      const body = resetPasswordSchema.parse(req.body);
      const nextHash = await hashPassword(body.newPassword);

      const user = await withTenantTx(pool, auth.organizationId, async (client) => {
        // R3-P0-2: lock the target user row first (users -> auth_refresh_tokens),
        // then re-read it under the lock so the reset cannot interleave with a
        // login or refresh that is about to issue a successor token.
        const locked = await lockSessionUser(client, targetId, auth.organizationId);
        if (!locked) {
          throw new AppHttpError(404, 'USER_NOT_FOUND', '目标账号不存在');
        }
        const res = await client.query<AdminUserRow>(
          `UPDATE users
           SET password_hash = $1, must_change_password = TRUE, version = version + 1, updated_at = NOW()
           WHERE id = $2 AND organization_id = $3
           RETURNING id, organization_id, username, display_name, role_code, allowed_brands,
                     status, must_change_password, last_login_at, version, created_at, updated_at`,
          [nextHash, targetId, auth.organizationId],
        );
        if (res.rows.length === 0) {
          throw new AppHttpError(404, 'USER_NOT_FOUND', '目标账号不存在');
        }
        await revokeAllRefreshTokens(client, targetId);
        const mapped = mapAdminUser(res.rows[0]);
        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'ADMIN_RESET_PASSWORD',
          resourceType: 'USER',
          resourceId: mapped.id,
          summary: `重置账号 ${mapped.username} 登录密码`,
        });
        return mapped;
      });

      return reply.status(200).send({ ok: true, user });
    },
  );

  app.get('/api/v1/admin/thresholds', { preHandler: adminOnly }, async (req, reply) => {
    const auth = req.auth!;
    const thresholds = await withTenantTx(pool, auth.organizationId, async (client) => {
      const res = await client.query<ThresholdRow>(
        `SELECT max_pallets_per_solve, solve_timeout_sec, max_csv_file_mb,
                max_csv_rows, max_plan_versions, version, updated_at
         FROM system_thresholds
         WHERE organization_id = $1`,
        [auth.organizationId],
      );
      if (res.rows.length === 0) {
        const inserted = await client.query<ThresholdRow>(
          `INSERT INTO system_thresholds (organization_id)
           VALUES ($1)
           ON CONFLICT (organization_id) DO UPDATE SET organization_id = EXCLUDED.organization_id
           RETURNING max_pallets_per_solve, solve_timeout_sec, max_csv_file_mb,
                     max_csv_rows, max_plan_versions, version, updated_at`,
          [auth.organizationId],
        );
        return mapThresholds(inserted.rows[0]);
      }
      return mapThresholds(res.rows[0]);
    });

    return reply.status(200).send({ thresholds, bounds: THRESHOLD_BOUNDS });
  });

  app.put('/api/v1/admin/thresholds', { preHandler: adminOnly }, async (req, reply) => {
    const auth = req.auth!;
    const body = updateThresholdsSchema.parse(req.body);

    const thresholds = await withTenantTx(pool, auth.organizationId, async (client) => {
      const res = await client.query<ThresholdRow>(
        `UPDATE system_thresholds
         SET max_pallets_per_solve = $1,
             solve_timeout_sec = $2,
             max_csv_file_mb = $3,
             max_csv_rows = $4,
             max_plan_versions = $5,
             version = version + 1,
             updated_by = $6,
             updated_at = NOW()
         WHERE organization_id = $7 AND version = $8
         RETURNING max_pallets_per_solve, solve_timeout_sec, max_csv_file_mb,
                   max_csv_rows, max_plan_versions, version, updated_at`,
        [
          body.maxPalletsPerSolve,
          body.solveTimeoutSec,
          body.maxCsvFileMb,
          body.maxCsvRows,
          body.maxPlanVersions,
          auth.userId,
          auth.organizationId,
          body.expectedVersion,
        ],
      );

      if (res.rows.length === 0) {
        throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '系统阈值已被其他管理员修改，请刷新后重试');
      }

      const mapped = mapThresholds(res.rows[0]);
      await recordAuditLog(client, {
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'ADMIN_UPDATE_THRESHOLDS',
        resourceType: 'SYSTEM_THRESHOLDS',
        resourceId: auth.organizationId,
        summary: `更新系统运行阈值（单批托盘上限=${mapped.maxPalletsPerSolve}，超时=${mapped.solveTimeoutSec}s，CSV=${mapped.maxCsvFileMb}MB/${mapped.maxCsvRows}行，版本=${mapped.maxPlanVersions}）`,
        payload: { ...mapped },
      });
      return mapped;
    });

    return reply.status(200).send({ thresholds, bounds: THRESHOLD_BOUNDS });
  });

  app.post('/api/v1/admin/seed-demo', { preHandler: adminOnly }, async (req, reply) => {
    const auth = req.auth!;
    const orgId = auth.organizationId;
    const seed = createInitialSeedState();

    const scopeId = (rawId: string) => `${orgId}:${rawId}`;

    const summary = await withTenantTx(pool, orgId, async (client) => {
      let insertedOrders = 0;
      for (const o of seed.orders) {
        const res = await client.query<{ id: string }>(
          `INSERT INTO kd_orders (
             id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
             brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
             vehicle_model, set_qty, etd_date, plan_status, created_by, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)
           ON CONFLICT (organization_id, order_no) DO NOTHING
           RETURNING id`,
          [
            scopeId(o.id),
            orgId,
            o.orderNo,
            o.orderBatchNo,
            o.prodBatchNo,
            o.shipBatchNo,
            o.brandCode,
            o.kdMode,
            o.destCountry,
            o.destCountryName,
            o.shippingLine,
            o.vehicleModel,
            o.setQty,
            o.etdDate,
            o.planStatus,
            auth.userId,
          ],
        );
        if ((res.rowCount ?? res.rows.length) > 0) insertedOrders++;
      }

      const orderBrandMap = new Map(seed.orders.map((o) => [o.id, o.brandCode]));

      for (const it of seed.items) {
        const brandCode = orderBrandMap.get(it.orderId) ?? 'GAC_AION';
        await client.query(
          `INSERT INTO kd_order_items (
             id, organization_id, order_id, brand_code, line_no, part_no, part_name,
             req_qty, packed_qty, pallet_no, loading_unit_id, with_rack_flag,
             bearing_level, is_hazmat, hazmat_class, plan_status
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
           ON CONFLICT (id) DO NOTHING`,
          [
            scopeId(it.id),
            orgId,
            scopeId(it.orderId),
            brandCode,
            it.lineNo,
            it.partNo,
            it.partName,
            it.reqQty,
            it.packedQty,
            it.palletNo,
            it.loadingUnitId ? scopeId(it.loadingUnitId) : null,
            it.withRackFlag,
            it.bearingLevel,
            it.isHazmat,
            it.hazmatClass ?? null,
            it.planStatus,
          ],
        );
      }

      let insertedUnits = 0;
      for (const u of seed.units) {
        const brandCode = orderBrandMap.get(u.orderId) ?? 'GAC_AION';
        const res = await client.query<{ id: string }>(
          `INSERT INTO loading_units (
             id, organization_id, order_id, order_no, brand_code, unit_code, unit_name,
             part_summary, length_mm, width_mm, height_mm, gross_weight_kg,
             bearing_level, bearing_source, max_load_on_top_kg, allow_yaw_90, allow_side_lying,
             load_priority, is_hazmat, hazmat_class, un_number, is_irregular,
             plan_status, current_plan_id, current_container_id, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
           ON CONFLICT (id) DO NOTHING
           RETURNING id`,
          [
            scopeId(u.id),
            orgId,
            scopeId(u.orderId),
            u.orderNo,
            brandCode,
            u.unitCode,
            u.unitName,
            u.partSummary,
            u.lengthMm,
            u.widthMm,
            u.heightMm,
            u.grossWeightKg,
            u.bearingLevel,
            u.bearingSource,
            u.maxLoadOnTopKg ?? null,
            u.allowYaw90,
            u.allowSideLying,
            u.loadPriority,
            u.isHazmat,
            u.hazmatClass ?? null,
            u.unNumber ?? null,
            u.isIrregular,
            u.planStatus,
            u.currentPlanId ? scopeId(u.currentPlanId) : null,
            u.currentContainerId ?? null,
            auth.userId,
          ],
        );
        if ((res.rowCount ?? res.rows.length) > 0) insertedUnits++;
      }

      let insertedPlans = 0;
      for (const p of seed.plans) {
        const scopedPlanId = scopeId(p.id);
        const scopedOrderIds = p.orderIds.map(scopeId);
        const res = await client.query<{ id: string }>(
          `INSERT INTO loading_plans (
             id, organization_id, plan_no, task_no, brand_code, kd_mode, dest_country,
             order_ids, order_nos, candidate_idx, strategy_code, strategy_label,
             is_recommended, veto_flag, veto_reason, plan_status, total_containers,
             total_teu, weighted_load_pct, min_ctn_load_pct, total_cargo_kg,
             unplaced_count, unplaced_unit_ids, containers_json, rule_hits_json,
             strategy_snapshot_json, current_version_no, created_by, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text[],$9::text[],$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::text[],$24::jsonb,$25::jsonb,$26::jsonb,1,$27,$27)
           ON CONFLICT (id) DO NOTHING
           RETURNING id`,
          [
            scopedPlanId,
            orgId,
            p.planNo,
            p.taskNo,
            p.brandCode,
            p.kdMode,
            p.destCountry,
            scopedOrderIds,
            p.orderNos,
            p.candidateIdx,
            p.strategyCode,
            p.strategyLabel,
            p.isRecommended,
            p.vetoFlag,
            p.vetoReason ?? null,
            p.planStatus,
            p.totalContainers,
            p.totalTeu,
            p.weightedLoadPct,
            p.minCtnLoadPct,
            p.totalCargoKg,
            p.unplacedCount,
            p.unplacedUnitIds,
            JSON.stringify(p.containers),
            JSON.stringify(p.ruleHits),
            JSON.stringify(p.strategySnapshot),
            auth.userId,
          ],
        );
        if ((res.rowCount ?? res.rows.length) > 0) {
          insertedPlans++;
          await client.query(
            `INSERT INTO loading_plan_versions (
               organization_id, plan_id, brand_code, version_no, change_type, change_summary,
               metrics_json, containers_json, unplaced_unit_ids, created_by, created_by_name
             ) VALUES ($1,$2,$3,1,'INITIAL_SOLVE','演示数据初始化方案 v1',$4::jsonb,$5::jsonb,$6::text[],$7,$8)
             ON CONFLICT (plan_id, version_no) DO NOTHING`,
            [
              orgId,
              scopedPlanId,
              p.brandCode,
              JSON.stringify({
                totalContainers: p.totalContainers,
                totalTeu: p.totalTeu,
                weightedLoadPct: p.weightedLoadPct,
                minCtnLoadPct: p.minCtnLoadPct,
                totalCargoKg: p.totalCargoKg,
                unplacedCount: p.unplacedCount,
              }),
              JSON.stringify(p.containers),
              p.unplacedUnitIds,
              auth.userId,
              auth.displayName,
            ],
          );
        }
      }

      for (const l of seed.inboundLogs) {
        await client.query(
          `INSERT INTO inbound_logs (
             id, organization_id, brand_code, trace_id, source_sys, biz_type,
             order_no, process_status, summary
           ) VALUES ($1,$2,'GAC_AION',$3,$4,$5,$6,$7,$8)
           ON CONFLICT (id) DO NOTHING`,
          [scopeId(l.id), orgId, l.traceId, l.sourceSys, l.bizType, l.orderNo, l.processStatus, l.summary],
        );
      }

      for (const l of seed.outboundLogs) {
        await client.query(
          `INSERT INTO esb_outbound_logs (
             id, organization_id, brand_code, trace_id, biz_type, biz_ref_no, send_status, summary
           ) VALUES ($1,$2,'GAC_AION',$3,$4,$5,$6,$7)
           ON CONFLICT (id) DO NOTHING`,
          [scopeId(l.id), orgId, l.traceId, l.bizType, l.bizRefNo, l.sendStatus, l.summary],
        );
      }

      for (const r of seed.actualRecords) {
        await client.query(
          `INSERT INTO actual_loading_records (
             id, organization_id, brand_code, virtual_ctn_no, real_ctn_no, container_code,
             planned_load_pct, actual_load_pct, diff_reason_code, diff_note, created_by
           ) VALUES ($1,$2,'GAC_AION',$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (id) DO NOTHING`,
          [
            scopeId(r.id),
            orgId,
            r.virtualCtnNo,
            r.realCtnNo,
            r.containerCode,
            r.plannedLoadPct,
            r.actualLoadPct,
            r.diffReasonCode,
            r.diffNote,
            auth.userId,
          ],
        );
      }

      await recordAuditLog(client, {
        organizationId: orgId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'ADMIN_SEED_DEMO',
        resourceType: 'DEMO_DATA',
        resourceId: orgId,
        summary: `加载演示业务数据（新增订单 ${insertedOrders}、托盘 ${insertedUnits}、方案 ${insertedPlans}）`,
      });

      return { insertedOrders, insertedUnits, insertedPlans };
    });

    return reply.status(200).send({ ok: true, summary });
  });

  app.get('/api/v1/admin/audit-logs', { preHandler: adminOnly }, async (req, reply) => {
    const auth = req.auth!;
    const query = auditQuerySchema.parse(req.query);

    const logs = await withTenantTx(pool, auth.organizationId, async (client) => {
      const res = await client.query<{
        id: string;
        actor_username: string;
        action: string;
        resource_type: string;
        resource_id: string | null;
        summary: string;
        created_at: string;
      }>(
        `SELECT id, actor_username, action, resource_type, resource_id, summary, created_at
         FROM audit_logs
         WHERE organization_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [auth.organizationId, query.limit],
      );
      return res.rows.map((r) => ({
        id: r.id,
        actorUsername: r.actor_username,
        action: r.action,
        resourceType: r.resource_type,
        resourceId: r.resource_id,
        summary: r.summary,
        createdAt: r.created_at,
      }));
    });

    return reply.status(200).send({ logs });
  });
}
