import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createInitialSeedState,
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import type { LoadingPlanCandidate, SolvedContainer } from '../../src/smartpack/types';
import { buildApp } from '../app';
import { signAccessToken, type AppRoleCode } from '../auth/jwt';
import { loadEnv } from '../config/env';
import type { DbClient, DbPool, QueryResultLike } from '../db/pool';
import { AppHttpError } from '../middleware/auth';
import { createWorkerPackingRunner, type PackingRunner } from '../services/packingWorker';

interface MockUser {
  id: string;
  organization_id: string;
  username: string;
  display_name: string;
  role_code: AppRoleCode;
  allowed_brands: string[];
  status: 'ACTIVE' | 'DISABLED';
  must_change_password: boolean;
}

function createPlansTestPool(users: MockUser[]) {
  const seed = createInitialSeedState();
  const readyOrder = seed.orders.find((o) => o.id === 'ord-aion-001')!;
  const trumpchiOrder = seed.orders.find((o) => o.id === 'ord-gs8-003')!;
  const seedOrders = [readyOrder, trumpchiOrder];
  const seedOrderIds = new Set(seedOrders.map((o) => o.id));
  const readyItems = seed.items.filter((i) => seedOrderIds.has(i.orderId));
  const readyUnits = seed.units.filter((u) => seedOrderIds.has(u.orderId));

  const thresholds = {
    max_pallets_per_solve: 300,
    solve_timeout_sec: 30,
    max_csv_file_mb: 5,
    max_csv_rows: 1000,
    max_plan_versions: 20,
    version: 1,
  };

  const orders = seedOrders.map((ord) => ({
    id: ord.id,
    order_no: ord.orderNo,
    order_batch_no: ord.orderBatchNo,
    prod_batch_no: ord.prodBatchNo,
    ship_batch_no: ord.shipBatchNo,
    brand_code: ord.brandCode,
    kd_mode: ord.kdMode,
    dest_country: ord.destCountry,
    dest_country_name: ord.destCountryName,
    shipping_line: ord.shippingLine,
    vehicle_model: ord.vehicleModel,
    set_qty: ord.setQty,
    etd_date: ord.etdDate,
    plan_status: 'UNPLANNED',
    version: 1,
  }));
  const items = readyItems.map((it) => ({
    id: it.id,
    order_id: it.orderId,
    line_no: it.lineNo,
    part_no: it.partNo,
    part_name: it.partName,
    req_qty: it.reqQty,
    packed_qty: it.packedQty,
    pallet_no: it.palletNo,
    loading_unit_id: it.loadingUnitId,
    with_rack_flag: it.withRackFlag,
    bearing_level: it.bearingLevel,
    is_hazmat: it.isHazmat,
    hazmat_class: it.hazmatClass ?? null,
    plan_status: it.planStatus,
  }));
  const units = readyUnits.map((u) => ({
    id: u.id,
    order_id: u.orderId,
    order_no: u.orderNo,
    unit_code: u.unitCode,
    unit_name: u.unitName,
    part_summary: u.partSummary,
    length_mm: u.lengthMm,
    width_mm: u.widthMm,
    height_mm: u.heightMm,
    gross_weight_kg: u.grossWeightKg,
    bearing_level: u.bearingLevel,
    bearing_source: u.bearingSource,
    max_load_on_top_kg: u.maxLoadOnTopKg ?? null,
    allow_yaw_90: u.allowYaw90,
    allow_side_lying: u.allowSideLying,
    load_priority: u.loadPriority,
    is_hazmat: u.isHazmat,
    hazmat_class: u.hazmatClass ?? null,
    un_number: u.unNumber ?? null,
    is_irregular: u.isIrregular,
    plan_status: 'UNPLANNED',
    current_plan_id: null as string | null,
    current_container_id: null as string | null,
  }));

  const solveTasks: Array<{ id: string; task_no: string; order_ids: string[]; status: string }> = [];
  const plans: Array<Record<string, unknown>> = [];
  const versions: Array<Record<string, unknown>> = [];

  const runQuery = async <T = Record<string, unknown>>(
    sql: string,
    values: unknown[] = [],
  ): Promise<QueryResultLike<T>> => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (
      q === 'BEGIN' ||
      q === 'COMMIT' ||
      q === 'ROLLBACK' ||
      q.startsWith("SELECT set_config('app.current_org_id'") ||
      q.startsWith('SELECT pg_advisory_xact_lock') ||
      q.startsWith('INSERT INTO audit_logs') ||
      q.startsWith('INSERT INTO esb_outbound_logs')
    ) {
      return { rows: [], rowCount: 0 };
    }
    if (q.includes('FROM users WHERE id = $1 AND organization_id = $2')) {
      const found = users.filter((u) => u.id === values[0] && u.organization_id === values[1]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.startsWith('SELECT spec_json FROM container_type_specs')) {
      return {
        rows: SEED_CONTAINERS.map((s) => ({ spec_json: s })) as unknown as T[],
        rowCount: SEED_CONTAINERS.length,
      };
    }
    if (q.startsWith('SELECT rule_json FROM ocean_dest_rules')) {
      return {
        rows: SEED_OCEAN_RULES.map((r) => ({ rule_json: r })) as unknown as T[],
        rowCount: SEED_OCEAN_RULES.length,
      };
    }
    if (q.startsWith('SELECT loading_rule_json, repack_config_json FROM org_rule_configs')) {
      return {
        rows: [{ loading_rule_json: SEED_LOADING_RULE, repack_config_json: SEED_REPACK_CONFIG }] as unknown as T[],
        rowCount: 1,
      };
    }
    if (q.startsWith('SELECT max_pallets_per_solve, solve_timeout_sec, max_plan_versions FROM system_thresholds')) {
      return { rows: [thresholds] as unknown as T[], rowCount: 1 };
    }
    if (q.includes('FROM kd_orders WHERE organization_id = $1 AND id = ANY($2::text[])')) {
      const ids = values[1] as string[];
      const rows = orders.filter((o) => ids.includes(o.id));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (q.includes('FROM loading_units WHERE organization_id = $1 AND order_id = ANY($2::text[])')) {
      const ids = values[1] as string[];
      const rows = units.filter((u) => ids.includes(u.order_id));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (q.includes('FROM kd_order_items WHERE organization_id = $1 AND order_id = ANY($2::text[])')) {
      const ids = values[1] as string[];
      const rows = items.filter((i) => ids.includes(i.order_id));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (q.startsWith('SELECT id, task_no FROM solve_tasks')) {
      const targetOrderIds = values[1] as string[];
      const running = solveTasks.filter(
        (t) => t.status === 'RUNNING' && t.order_ids.some((id) => targetOrderIds.includes(id)),
      );
      return { rows: running as unknown as T[], rowCount: running.length };
    }
    if (q.startsWith('INSERT INTO solve_tasks')) {
      const id = crypto.randomUUID();
      solveTasks.push({
        id,
        task_no: String(values[1]),
        order_ids: values[3] as string[],
        status: 'RUNNING',
      });
      return { rows: [{ id }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE solve_tasks SET status =')) {
      const t = solveTasks.find((x) => x.id === values[values.length - 1]);
      if (t) t.status = String(values[0]);
      return { rows: [], rowCount: t ? 1 : 0 };
    }
    if (q.startsWith('INSERT INTO loading_plans')) {
      const row: Record<string, unknown> = {
        id: values[0],
        plan_no: values[2],
        task_no: values[3],
        brand_code: values[4],
        kd_mode: values[5],
        dest_country: values[6],
        order_ids: values[7],
        order_nos: values[8],
        candidate_idx: values[9],
        strategy_code: values[10],
        strategy_label: values[11],
        is_recommended: values[12],
        veto_flag: values[13],
        veto_reason: values[14],
        plan_status: 'CANDIDATE',
        total_containers: values[15],
        total_teu: values[16],
        weighted_load_pct: values[17],
        min_ctn_load_pct: values[18],
        total_cargo_kg: values[19],
        unplaced_count: values[20],
        unplaced_unit_ids: values[21],
        containers_json: JSON.parse(String(values[22])),
        rule_hits_json: JSON.parse(String(values[23])),
        strategy_snapshot_json: JSON.parse(String(values[24])),
        current_version_no: 1,
        version: 1,
        created_at: new Date().toISOString(),
      };
      plans.push(row);
      return { rows: [row] as T[], rowCount: 1 };
    }
    if (q.includes('FROM loading_plans WHERE organization_id = $1 AND brand_code = ANY($2::text[])')) {
      const brands = values[1] as string[];
      const onlySelected = q.includes("plan_status = 'SELECTED'");
      const rows = plans.filter(
        (p) => brands.includes(String(p.brand_code)) && (!onlySelected || p.plan_status === 'SELECTED'),
      );
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM loading_plans WHERE id = $1 AND organization_id = $2')) {
      const rows = plans.filter((p) => p.id === values[0]);
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.startsWith('UPDATE loading_plans SET containers_json = $1::jsonb, total_containers = $2')) {
      const p = plans.find((x) => x.id === values[10] && x.version === values[12]);
      if (!p) return { rows: [], rowCount: 0 };
      p.containers_json = JSON.parse(String(values[0]));
      p.total_containers = values[1];
      p.total_teu = values[2];
      p.weighted_load_pct = values[3];
      p.min_ctn_load_pct = values[4];
      p.total_cargo_kg = values[5];
      p.unplaced_count = values[6];
      p.unplaced_unit_ids = values[7];
      p.current_version_no = values[8];
      p.version = Number(p.version) + 1;
      return { rows: [p] as T[], rowCount: 1 };
    }
    if (q.startsWith("UPDATE loading_plans SET plan_status = 'SELECTED'")) {
      const p = plans.find((x) => x.id === values[3] && x.version === values[5]);
      if (!p) return { rows: [], rowCount: 0 };
      p.plan_status = 'SELECTED';
      p.containers_json = JSON.parse(String(values[0]));
      p.current_version_no = values[1];
      p.version = Number(p.version) + 1;
      return { rows: [p] as T[], rowCount: 1 };
    }
    if (q.startsWith("UPDATE loading_plans SET plan_status = 'UNSELECTED'")) {
      for (const p of plans) {
        if (p.task_no === values[2] && p.id !== values[3] && p.plan_status === 'CANDIDATE') {
          p.plan_status = 'UNSELECTED';
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('UPDATE kd_orders SET plan_status =')) {
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith("UPDATE loading_units SET plan_status = 'PLANNED'")) {
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO loading_plan_versions')) {
      const isInitial = values.length === 9;
      const row: Record<string, unknown> = isInitial
        ? {
            id: crypto.randomUUID(),
            plan_id: values[1],
            version_no: 1,
            change_type: 'INITIAL_SOLVE',
            change_summary: values[3],
            metrics_json: JSON.parse(String(values[4])),
            containers_json: JSON.parse(String(values[5])),
            unplaced_unit_ids: values[6],
            created_by_name: values[8],
            created_at: new Date().toISOString(),
          }
        : {
            id: crypto.randomUUID(),
            plan_id: values[1],
            version_no: values[3],
            change_type: values[4],
            change_summary: values[5],
            metrics_json: JSON.parse(String(values[6])),
            containers_json: JSON.parse(String(values[7])),
            unplaced_unit_ids: values[8],
            created_by_name: values[10],
            created_at: new Date().toISOString(),
          };
      versions.push(row);
      return { rows: [row] as T[], rowCount: 1 };
    }
    if (q.startsWith('DELETE FROM loading_plan_versions')) {
      return { rows: [], rowCount: 0 };
    }
    if (q.includes('FROM loading_plan_versions WHERE plan_id = $1 AND organization_id = $2 AND version_no = $3')) {
      const rows = versions.filter((v) => v.plan_id === values[0] && v.version_no === values[2]);
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM loading_plan_versions WHERE plan_id = $1 AND organization_id = $2 ORDER BY version_no DESC')) {
      const rows = versions
        .filter((v) => v.plan_id === values[0])
        .sort((a, b) => Number(b.version_no) - Number(a.version_no));
      return { rows: rows as T[], rowCount: rows.length };
    }
    throw new Error(`Unhandled query in plans test mock: ${q}`);
  };

  const pool: DbPool = {
    query: runQuery,
    async connect(): Promise<DbClient> {
      return { query: runQuery, release() {} };
    },
  };

  return { pool, thresholds, solveTasks, plans, readyOrder, trumpchiOrder };
}

describe('plans solver worker, 3D revalidation, versioning, rollback & RBAC', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const adminId = '22222222-2222-4222-8222-222222222222';
  const plannerId = '33333333-3333-4333-8333-333333333333';
  const operatorId = '55555555-5555-4555-8555-555555555555';

  const users: MockUser[] = [
    {
      id: adminId,
      organization_id: orgId,
      username: 'admin',
      display_name: '系统管理员',
      role_code: 'BIZ_ADMIN',
      allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
      status: 'ACTIVE',
      must_change_password: false,
    },
    {
      id: plannerId,
      organization_id: orgId,
      username: 'planner_aion',
      display_name: '埃安计划员',
      role_code: 'LOAD_PLANNER',
      allowed_brands: ['GAC_AION'],
      status: 'ACTIVE',
      must_change_password: false,
    },
    {
      id: operatorId,
      organization_id: orgId,
      username: 'operator_aion',
      display_name: '现场作业',
      role_code: 'OPERATOR',
      allowed_brands: ['GAC_AION'],
      status: 'ACTIVE',
      must_change_password: false,
    },
  ];

  it('executes real Node worker_threads packing runner cleanly', async () => {
    const seed = createInitialSeedState();
    const orderUnits = seed.units.filter((u) => u.orderId === 'ord-aion-001').slice(0, 4);
    const runner = createWorkerPackingRunner();
    const res = await runner.repackSingle(
      {
        units: orderUnits,
        containerSpec: SEED_CONTAINERS[0],
        rule: SEED_LOADING_RULE,
        repack: SEED_REPACK_CONFIG,
        crossPalletSupport: true,
      },
      15_000,
    );
    expect(res.placements.length).toBeGreaterThan(0);
    expect(res.evalResult.cargoWeightKg).toBeGreaterThan(0);
  }, 15_000);

  it('solves, validates 3D draft, manages versions/rollback, locks on select & enforces RBAC + thresholds', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, thresholds, solveTasks, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const opToken = await signAccessToken(
        { sub: operatorId, orgId, role: 'OPERATOR', username: 'operator_aion' },
        env.JWT_SECRET,
      );

      // 1. Dynamic pallet limit threshold
      thresholds.max_pallets_per_solve = 5;
      const limitRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(limitRes.statusCode).toBe(400);
      expect(limitRes.json().error.code).toBe('PALLET_LIMIT_EXCEEDED');

      // 2. Duplicate running solve guard
      thresholds.max_pallets_per_solve = 300;
      solveTasks.push({
        id: crypto.randomUUID(),
        task_no: 'TASK-BUSY',
        order_ids: [readyOrder.id],
        status: 'RUNNING',
      });
      const dupRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(dupRes.statusCode).toBe(409);
      expect(dupRes.json().error.code).toBe('SOLVE_ALREADY_RUNNING');
      solveTasks.length = 0;

      // 3. Solve happy path -> 3 candidate plans with v1
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      expect(solvedPlans.length).toBeGreaterThanOrEqual(1);
      const targetPlan = solvedPlans[0];
      expect(targetPlan.currentVersionNo).toBe(1);

      // OPERATOR cannot see CANDIDATE plans
      const opListBefore = await app.inject({
        method: 'GET',
        url: '/api/v1/plans',
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opListBefore.statusCode).toBe(200);
      expect(opListBefore.json().plans).toHaveLength(0);

      // 4. Server-side physical revalidation rejects out-of-bounds placement (422)
      const invalidContainers: SolvedContainer[] = JSON.parse(JSON.stringify(targetPlan.containers));
      invalidContainers[0].placements[0].posXMm = 99999;
      const badDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${targetPlan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: invalidContainers, expectedVersion: 1 },
      });
      expect(badDraftRes.statusCode).toBe(422);
      expect(badDraftRes.json().error.code).toBe('PHYSICAL_VALIDATION_FAILED');

      // 5. Valid draft save creates v2, bumps version to 2
      const validContainers: SolvedContainer[] = JSON.parse(JSON.stringify(targetPlan.containers));
      const saveDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${targetPlan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containers: validContainers,
          changeSummary: '手工微调第 1 柜托盘顺序',
          expectedVersion: 1,
        },
      });
      expect(saveDraftRes.statusCode).toBe(200);
      expect(saveDraftRes.json().plan.currentVersionNo).toBe(2);
      expect(saveDraftRes.json().plan.version).toBe(2);

      // Stale optimistic lock rejected (409)
      const staleSaveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${targetPlan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: validContainers, expectedVersion: 1 },
      });
      expect(staleSaveRes.statusCode).toBe(409);

      // 6. List versions & rollback to v1 -> creates v3
      const versRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${targetPlan.id}/versions`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(versRes.statusCode).toBe(200);
      expect(versRes.json().versions).toHaveLength(2);

      const rollbackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${targetPlan.id}/versions/1/rollback`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: 2 },
      });
      expect(rollbackRes.statusCode).toBe(200);
      expect(rollbackRes.json().plan.currentVersionNo).toBe(3);
      expect(rollbackRes.json().plan.version).toBe(3);

      // 7. Select plan -> locks plan & exposes to OPERATOR + CSV steps download
      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${targetPlan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: 3 },
      });
      expect(selectRes.statusCode).toBe(200);
      expect(selectRes.json().plan.planStatus).toBe('SELECTED');

      const lockedEditRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${targetPlan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: validContainers, expectedVersion: 4 },
      });
      expect(lockedEditRes.statusCode).toBe(409);
      expect(lockedEditRes.json().error.code).toBe('PLAN_LOCKED');

      const opListAfter = await app.inject({
        method: 'GET',
        url: '/api/v1/plans',
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opListAfter.json().plans).toHaveLength(1);

      const ctnId = selectRes.json().plan.containers[0].id;
      const csvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${targetPlan.id}/containers/${ctnId}/steps.csv`,
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.payload).toContain('SmartPack 装柜作业指导书');

      // OPERATOR cannot trigger solve or select
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/plans/solve',
            headers: { authorization: `Bearer ${opToken}` },
            payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('returns 504 SOLVE_TIMEOUT when packing worker exceeds timeout threshold', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, readyOrder } = createPlansTestPool(users);
    const timeoutRunner: PackingRunner = {
      async solveBatch3() {
        throw new AppHttpError(504, 'SOLVE_TIMEOUT', '算柜超时');
      },
      async repackSingle() {
        throw new AppHttpError(504, 'SOLVE_TIMEOUT', '重排超时');
      },
    };
    const app = await buildApp({ env, pool, logger: false, packingRunner: timeoutRunner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(res.statusCode).toBe(504);
      expect(res.json().error.code).toBe('SOLVE_TIMEOUT');
    } finally {
      await app.close();
    }
  });

  it('rejects mixed-brand batch solve and repack-order even for dual-brand users (P0 #2)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, solveTasks, plans, readyOrder, trumpchiOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const adminToken = await signAccessToken(
        { sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'admin' },
        env.JWT_SECRET,
      );

      const mixedSolveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          orderIds: [readyOrder.id, trumpchiOrder.id],
          strategy: DEFAULT_STRATEGY,
        },
      });
      expect(mixedSolveRes.statusCode).toBe(422);
      expect(mixedSolveRes.json().error.code).toBe('MIXED_BRAND_BATCH_FORBIDDEN');
      expect(solveTasks).toHaveLength(0);
      expect(plans).toHaveLength(0);

      // Even if a legacy mixed-brand plan exists, repack-order must reject it
      const legacyMixedPlanId = '11111111-1111-4111-8111-111111111111:plan-mixed-legacy';
      plans.push({
        id: legacyMixedPlanId,
        plan_no: 'PLAN-MIXED-LEGACY',
        task_no: 'TASK-MIXED',
        brand_code: 'GAC_AION',
        kd_mode: 'SKD',
        dest_country: 'TH',
        order_ids: [readyOrder.id, trumpchiOrder.id],
        order_nos: [readyOrder.orderNo, trumpchiOrder.orderNo],
        candidate_idx: 1,
        strategy_code: 'BALANCED',
        strategy_label: '均衡',
        is_recommended: true,
        veto_flag: false,
        veto_reason: null,
        plan_status: 'CANDIDATE',
        total_containers: 1,
        total_teu: 2,
        weighted_load_pct: 50,
        min_ctn_load_pct: 50,
        total_cargo_kg: 1000,
        unplaced_count: 0,
        unplaced_unit_ids: [],
        containers_json: [],
        rule_hits_json: [],
        strategy_snapshot_json: DEFAULT_STRATEGY,
        current_version_no: 1,
        version: 1,
        created_at: new Date().toISOString(),
      });

      const mixedRepackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(legacyMixedPlanId)}/repack-order`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { expectedVersion: 1 },
      });
      expect(mixedRepackRes.statusCode).toBe(422);
      expect(mixedRepackRes.json().error.code).toBe('MIXED_BRAND_BATCH_FORBIDDEN');
    } finally {
      await app.close();
    }
  });
});
