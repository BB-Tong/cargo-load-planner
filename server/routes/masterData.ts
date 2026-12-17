import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  ContainerTypeSpec,
  LoadingRuleConfig,
  OceanDestRule,
  PartLoadingAttr,
  RepackConfig,
} from '../../src/smartpack/types';
import type { AppEnv } from '../config/env';
import { withTenantTx, type DbClient, type DbPool } from '../db/pool';
import { AppHttpError, type AuthGuards } from '../middleware/auth';
import { recordAuditLog } from '../services/audit';

/**
 * R6-P0-5: share a transaction-scoped advisory lock between master-data writes that
 * feed the solver inputs and plan commit transactions (solve / repack-order), so a
 * rule or container-spec update can never commit between the final fingerprint check
 * and the plan write.
 */
export async function acquireMasterDataCommitLock(
  client: DbClient,
  organizationId: string,
): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    `${organizationId}:master-data`,
  ]);
}

const containerPatchSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  innerLengthMm: z.number().int().min(1000).max(20000).optional(),
  innerWidthMm: z.number().int().min(1000).max(5000).optional(),
  innerHeightMm: z.number().int().min(1000).max(5000).optional(),
  doorWidthMm: z.number().int().min(1000).max(5000).optional(),
  doorHeightMm: z.number().int().min(1000).max(5000).optional(),
  maxPayloadKg: z.number().min(1000).max(100000).optional(),
  maxGrossVgmKg: z.number().min(1000).max(120000).optional(),
  unitLengthLoadKgPerM: z.number().min(500).max(50000).optional(),
  targetLoadMinPct: z.number().min(1).max(100).optional(),
  targetLoadMaxPct: z.number().min(1).max(100).optional(),
  endMaxSharePct: z.number().min(10).max(100).optional(),
  expectedVersion: z.number().int().min(1),
});

const partCreateSchema = z.object({
  partNo: z.string().trim().min(1).max(64),
  partName: z.string().trim().min(1).max(128),
  brandCode: z.enum(['GAC_AION', 'GAC_TRUMPCHI']),
  kdMode: z.enum(['DKD', 'SKD', 'CKD']),
  lengthMm: z.number().int().min(50).max(15000),
  widthMm: z.number().int().min(50).max(15000),
  heightMm: z.number().int().min(50).max(15000),
  netWeightKg: z.number().min(0.1).max(30000),
  bearingLevel: z.enum(['A', 'B', 'C', 'D']),
  allowYaw90: z.boolean(),
  allowSideLying: z.boolean(),
  maxLoadOnTopKg: z.number().min(0).max(30000).optional(),
  loadPriority: z.number().int().min(1).max(99),
  isHazmat: z.boolean(),
  hazmatClass: z.string().trim().max(16).optional(),
  unNumber: z.string().trim().max(16).optional(),
});

const partPatchSchema = partCreateSchema.omit({ partNo: true }).partial().extend({
  expectedVersion: z.number().int().min(1),
});

const rulesUpdateSchema = z.object({
  loadingRule: z
    .object({
      flatFirst: z.boolean().optional(),
      stepStack: z.boolean().optional(),
      defaultGapMm: z.number().int().min(0).max(500).optional(),
      cogOffsetXMaxPct: z.number().min(1).max(30).optional(),
      cogOffsetYMaxPct: z.number().min(1).max(30).optional(),
      maxOverhangPct: z.number().min(0).max(40).optional(),
      noBigOnSmall: z.boolean().optional(),
      stackCompatMode: z.enum(['FREE', 'SAME_FOOTPRINT']).optional(),
      voidBraceWarnMm: z.number().int().min(50).max(3000).optional(),
      highwayAxleMode: z.enum(['WARN', 'HARD']).optional(),
    })
    .optional(),
  repackConfig: z
    .object({
      minSupportRatioPct: z.number().min(50).max(100).optional(),
      maxCenterOffsetPct: z.number().min(1).max(50).optional(),
      minCtnLoadPct: z.number().min(10).max(100).optional(),
      triggerFaceRatio: z.number().min(0.1).max(1).optional(),
      endWeightPassPct: z.number().min(10).max(100).optional(),
      endWeightTolPct: z.number().min(10).max(100).optional(),
      cogXPassPct: z.number().min(1).max(30).optional(),
      cogXTolPct: z.number().min(1).max(30).optional(),
      cogYPassPct: z.number().min(1).max(30).optional(),
      cogYTolPct: z.number().min(1).max(30).optional(),
      maxRepackRounds: z.number().int().min(1).max(50).optional(),
    })
    .optional(),
  expectedVersion: z.number().int().min(1),
});

const oceanRuleCreateSchema = z.object({
  destCountry: z.string().trim().min(1).max(16),
  destCountryName: z.string().trim().min(1).max(64),
  shippingLine: z.string().trim().min(1).max(64),
  containerCode: z.string().trim().min(1).max(32),
  maxVgmOverrideKg: z.number().min(1000).max(120000).nullable(),
  maxCogEccentricMm: z.number().min(50).max(5000).nullable(),
  allowCoLoad: z.boolean(),
  allowAboveRack: z.boolean(),
  ippcWoodNotice: z.string().trim().max(500).default(''),
});

const oceanRulePatchSchema = oceanRuleCreateSchema.partial().extend({
  expectedVersion: z.number().int().min(1),
});

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

export function registerMasterDataRoutes(
  app: FastifyInstance,
  deps: { env: AppEnv; pool: DbPool; guards: AuthGuards },
): void {
  const { pool, guards } = deps;
  const masterWriteGuard = [guards.requireAuth, guards.requireRoles('BIZ_ADMIN', 'PACK_ENG')];

  app.get('/api/v1/master-data', { preHandler: [guards.requireAuth] }, async (req, reply) => {
    const auth = req.auth!;
    const data = await withTenantTx(pool, auth.organizationId, async (client) => {
      const [cRes, pRes, oRes, rRes, tRes] = await Promise.all([
        client.query<{ code: string; spec_json: ContainerTypeSpec; version: number }>(
          'SELECT code, spec_json, version FROM container_type_specs WHERE organization_id = $1 ORDER BY code ASC',
          [auth.organizationId],
        ),
        client.query<{ attr_json: PartLoadingAttr; version: number }>(
          'SELECT attr_json, version FROM part_loading_attrs WHERE organization_id = $1 ORDER BY part_no ASC',
          [auth.organizationId],
        ),
        client.query<{ rule_json: OceanDestRule; version: number }>(
          'SELECT rule_json, version FROM ocean_dest_rules WHERE organization_id = $1 ORDER BY dest_country ASC',
          [auth.organizationId],
        ),
        client.query<{
          loading_rule_json: LoadingRuleConfig;
          repack_config_json: RepackConfig;
          version: number;
        }>(
          'SELECT loading_rule_json, repack_config_json, version FROM org_rule_configs WHERE organization_id = $1',
          [auth.organizationId],
        ),
        client.query<{
          max_pallets_per_solve: number;
          solve_timeout_sec: number;
          max_csv_file_mb: number;
          max_csv_rows: number;
          max_plan_versions: number;
          version: number;
          updated_at: string;
        }>(
          `SELECT max_pallets_per_solve, solve_timeout_sec, max_csv_file_mb,
                  max_csv_rows, max_plan_versions, version, updated_at
           FROM system_thresholds WHERE organization_id = $1`,
          [auth.organizationId],
        ),
      ]);

      const ruleRow = rRes.rows[0];
      const thRow = tRes.rows[0];

      return {
        containers: cRes.rows.map((r) => ({ ...r.spec_json, version: r.version })),
        parts: pRes.rows.map((r) => ({ ...r.attr_json, version: r.version })),
        oceanRules: oRes.rows.map((r) => ({ ...r.rule_json, version: r.version })),
        loadingRule: ruleRow?.loading_rule_json ?? null,
        repackConfig: ruleRow?.repack_config_json ?? null,
        ruleConfigVersion: ruleRow?.version ?? 1,
        thresholds: thRow
          ? {
              maxPalletsPerSolve: thRow.max_pallets_per_solve,
              solveTimeoutSec: thRow.solve_timeout_sec,
              maxCsvFileMb: thRow.max_csv_file_mb,
              maxCsvRows: thRow.max_csv_rows,
              maxPlanVersions: thRow.max_plan_versions,
              version: thRow.version,
              updatedAt: thRow.updated_at,
            }
          : null,
      };
    });

    return reply.status(200).send(data);
  });

  app.put<{ Params: { code: string } }>(
    '/api/v1/master-data/containers/:code',
    { preHandler: masterWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = containerPatchSchema.parse(req.body);
      const { expectedVersion, ...patch } = body;

      const updated = await withTenantTx(pool, auth.organizationId, async (client) => {
        await acquireMasterDataCommitLock(client, auth.organizationId);
        const curRes = await client.query<{ spec_json: ContainerTypeSpec; version: number }>(
          'SELECT spec_json, version FROM container_type_specs WHERE organization_id = $1 AND code = $2',
          [auth.organizationId, req.params.code],
        );
        const cur = curRes.rows[0];
        if (!cur) {
          throw new AppHttpError(404, 'CONTAINER_NOT_FOUND', `未找到柜型 ${req.params.code}`);
        }
        if (cur.version !== expectedVersion) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '柜型规格已被他人更新，请刷新后重试');
        }
        const merged: ContainerTypeSpec = { ...cur.spec_json, ...patch };
        const updRes = await client.query<{ spec_json: ContainerTypeSpec; version: number }>(
          `UPDATE container_type_specs
           SET spec_json = $1::jsonb, version = version + 1, updated_by = $2, updated_at = NOW()
           WHERE organization_id = $3 AND code = $4 AND version = $5
           RETURNING spec_json, version`,
          [JSON.stringify(merged), auth.userId, auth.organizationId, req.params.code, expectedVersion],
        );
        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '柜型规格已被他人更新，请刷新后重试');
        }
        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'UPDATE_CONTAINER_SPEC',
          resourceType: 'CONTAINER_SPEC',
          resourceId: req.params.code,
          summary: `更新柜型 ${req.params.code} 规格参数`,
        });
        return { ...updRes.rows[0].spec_json, version: updRes.rows[0].version };
      });

      return reply.status(200).send({ container: updated });
    },
  );

  app.post('/api/v1/master-data/parts', { preHandler: masterWriteGuard }, async (req, reply) => {
    const auth = req.auth!;
    const body = partCreateSchema.parse(req.body);
    const attr: PartLoadingAttr = { ...body };

    try {
      const part = await withTenantTx(pool, auth.organizationId, async (client) => {
        const res = await client.query<{ attr_json: PartLoadingAttr; version: number }>(
          `INSERT INTO part_loading_attrs (organization_id, part_no, brand_code, attr_json, updated_by)
           VALUES ($1, $2, $3, $4::jsonb, $5)
           RETURNING attr_json, version`,
          [auth.organizationId, attr.partNo, attr.brandCode, JSON.stringify(attr), auth.userId],
        );
        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'CREATE_PART_ATTR',
          resourceType: 'PART_ATTR',
          resourceId: attr.partNo,
          summary: `新增零件装载属性 ${attr.partNo} (${attr.partName})`,
        });
        return { ...res.rows[0].attr_json, version: res.rows[0].version };
      });
      return reply.status(201).send({ part });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppHttpError(409, 'PART_EXISTS', `零件号 ${body.partNo} 已存在`);
      }
      throw err;
    }
  });

  app.put<{ Params: { partNo: string } }>(
    '/api/v1/master-data/parts/:partNo',
    { preHandler: masterWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = partPatchSchema.parse(req.body);
      const { expectedVersion, ...patch } = body;

      const part = await withTenantTx(pool, auth.organizationId, async (client) => {
        const curRes = await client.query<{ attr_json: PartLoadingAttr; version: number }>(
          'SELECT attr_json, version FROM part_loading_attrs WHERE organization_id = $1 AND part_no = $2',
          [auth.organizationId, req.params.partNo],
        );
        const cur = curRes.rows[0];
        if (!cur) {
          throw new AppHttpError(404, 'PART_NOT_FOUND', `未找到零件 ${req.params.partNo}`);
        }
        if (cur.version !== expectedVersion) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '零件主数据已被他人更新，请刷新后重试');
        }
        const merged: PartLoadingAttr = { ...cur.attr_json, ...patch };
        const updRes = await client.query<{ attr_json: PartLoadingAttr; version: number }>(
          `UPDATE part_loading_attrs
           SET brand_code = $1, attr_json = $2::jsonb, version = version + 1, updated_by = $3, updated_at = NOW()
           WHERE organization_id = $4 AND part_no = $5 AND version = $6
           RETURNING attr_json, version`,
          [
            merged.brandCode,
            JSON.stringify(merged),
            auth.userId,
            auth.organizationId,
            req.params.partNo,
            expectedVersion,
          ],
        );
        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '零件主数据已被他人更新，请刷新后重试');
        }
        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'UPDATE_PART_ATTR',
          resourceType: 'PART_ATTR',
          resourceId: req.params.partNo,
          summary: `更新零件 ${req.params.partNo} 装载属性`,
        });
        return { ...updRes.rows[0].attr_json, version: updRes.rows[0].version };
      });

      return reply.status(200).send({ part });
    },
  );

  app.put('/api/v1/master-data/rules', { preHandler: masterWriteGuard }, async (req, reply) => {
    const auth = req.auth!;
    const body = rulesUpdateSchema.parse(req.body);

    const updated = await withTenantTx(pool, auth.organizationId, async (client) => {
      await acquireMasterDataCommitLock(client, auth.organizationId);
      const curRes = await client.query<{
        loading_rule_json: LoadingRuleConfig;
        repack_config_json: RepackConfig;
        version: number;
      }>(
        'SELECT loading_rule_json, repack_config_json, version FROM org_rule_configs WHERE organization_id = $1',
        [auth.organizationId],
      );
      const cur = curRes.rows[0];
      if (!cur) {
        throw new AppHttpError(404, 'RULES_NOT_FOUND', '未找到组织规则配置');
      }
      if (cur.version !== body.expectedVersion) {
        throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '装柜规则已被他人更新，请刷新后重试');
      }

      const nextLoadingRule: LoadingRuleConfig = {
        ...cur.loading_rule_json,
        ...(body.loadingRule ?? {}),
      };
      const nextRepackConfig: RepackConfig = {
        ...cur.repack_config_json,
        ...(body.repackConfig ?? {}),
      };

      const updRes = await client.query<{
        loading_rule_json: LoadingRuleConfig;
        repack_config_json: RepackConfig;
        version: number;
      }>(
        `UPDATE org_rule_configs
         SET loading_rule_json = $1::jsonb, repack_config_json = $2::jsonb,
             version = version + 1, updated_by = $3, updated_at = NOW()
         WHERE organization_id = $4 AND version = $5
         RETURNING loading_rule_json, repack_config_json, version`,
        [
          JSON.stringify(nextLoadingRule),
          JSON.stringify(nextRepackConfig),
          auth.userId,
          auth.organizationId,
          body.expectedVersion,
        ],
      );
      if (updRes.rows.length === 0) {
        throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '装柜规则已被他人更新，请刷新后重试');
      }

      await recordAuditLog(client, {
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'UPDATE_RULES',
        resourceType: 'ORG_RULES',
        resourceId: auth.organizationId,
        summary: '更新装柜约束与 18 条重排参数配置',
      });

      return {
        loadingRule: updRes.rows[0].loading_rule_json,
        repackConfig: updRes.rows[0].repack_config_json,
        ruleConfigVersion: updRes.rows[0].version,
      };
    });

    return reply.status(200).send(updated);
  });

  app.post('/api/v1/master-data/ocean-rules', { preHandler: masterWriteGuard }, async (req, reply) => {
    const auth = req.auth!;
    const body = oceanRuleCreateSchema.parse(req.body);
    const id = `${auth.organizationId}:ocean-${crypto.randomUUID().slice(0, 8)}`;
    const rule: OceanDestRule = { id, ...body };

    const created = await withTenantTx(pool, auth.organizationId, async (client) => {
      await acquireMasterDataCommitLock(client, auth.organizationId);
      const res = await client.query<{ rule_json: OceanDestRule; version: number }>(
        `INSERT INTO ocean_dest_rules (
           id, organization_id, dest_country, shipping_line, container_code, rule_json, updated_by
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         RETURNING rule_json, version`,
        [
          id,
          auth.organizationId,
          rule.destCountry,
          rule.shippingLine,
          rule.containerCode,
          JSON.stringify(rule),
          auth.userId,
        ],
      );
      await recordAuditLog(client, {
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'CREATE_OCEAN_RULE',
        resourceType: 'OCEAN_RULE',
        resourceId: id,
        summary: `新增海运目的国规则 ${rule.destCountryName} (${rule.containerCode})`,
      });
      return { ...res.rows[0].rule_json, version: res.rows[0].version };
    });

    return reply.status(201).send({ oceanRule: created });
  });

  app.put<{ Params: { id: string } }>(
    '/api/v1/master-data/ocean-rules/:id',
    { preHandler: masterWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = oceanRulePatchSchema.parse(req.body);
      const { expectedVersion, ...patch } = body;

      const updated = await withTenantTx(pool, auth.organizationId, async (client) => {
        await acquireMasterDataCommitLock(client, auth.organizationId);
        const curRes = await client.query<{ rule_json: OceanDestRule; version: number }>(
          'SELECT rule_json, version FROM ocean_dest_rules WHERE organization_id = $1 AND id = $2',
          [auth.organizationId, req.params.id],
        );
        const cur = curRes.rows[0];
        if (!cur) {
          throw new AppHttpError(404, 'OCEAN_RULE_NOT_FOUND', '未找到对应海运目的国规则');
        }
        if (cur.version !== expectedVersion) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '海运规则已被他人更新，请刷新后重试');
        }
        const merged: OceanDestRule = { ...cur.rule_json, ...patch };
        const updRes = await client.query<{ rule_json: OceanDestRule; version: number }>(
          `UPDATE ocean_dest_rules
           SET dest_country = $1, shipping_line = $2, container_code = $3,
               rule_json = $4::jsonb, version = version + 1, updated_by = $5, updated_at = NOW()
           WHERE organization_id = $6 AND id = $7 AND version = $8
           RETURNING rule_json, version`,
          [
            merged.destCountry,
            merged.shippingLine,
            merged.containerCode,
            JSON.stringify(merged),
            auth.userId,
            auth.organizationId,
            req.params.id,
            expectedVersion,
          ],
        );
        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '海运规则已被他人更新，请刷新后重试');
        }
        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'UPDATE_OCEAN_RULE',
          resourceType: 'OCEAN_RULE',
          resourceId: req.params.id,
          summary: `更新海运目的国规则 ${merged.destCountryName}`,
        });
        return { ...updRes.rows[0].rule_json, version: updRes.rows[0].version };
      });

      return reply.status(200).send({ oceanRule: updated });
    },
  );
}
