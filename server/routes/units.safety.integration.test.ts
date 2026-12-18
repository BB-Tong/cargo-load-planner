import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import type { LoadingPlanCandidate, SolvedContainer } from '../../src/smartpack/types';
import { buildApp } from '../app';
import { signAccessToken } from '../auth/jwt';
import { loadEnv } from '../config/env';
import { runMigrations } from '../db/migrate';
import { createPool, withTenantTx, withTx, type DbClient, type DbPool, type QueryResultLike } from '../db/pool';
import { createWorkerPackingRunner } from '../services/packingWorker';

const hasLivePg = Boolean(
  process.env.TEST_DATABASE_ADMIN_URL && process.env.TEST_DATABASE_URL,
);

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface PgHookContext {
  pid: number;
  sql: string;
  values: unknown[];
}

interface PgPoolHooks {
  beforeQuery?: (ctx: PgHookContext) => Promise<void> | void;
  afterQuery?: (ctx: PgHookContext) => Promise<void> | void;
}

function createInstrumentedPool(basePool: DbPool, hooks: PgPoolHooks): DbPool {
  return {
    query: (text, values) => basePool.query(text, values),
    async connect(): Promise<DbClient> {
      const client = await basePool.connect();
      const pidRes = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const pid = pidRes.rows[0].pid;

      return {
        async query<T = Record<string, unknown>>(
          text: string,
          values: unknown[] = [],
        ): Promise<QueryResultLike<T>> {
          const normalized = text.replace(/\s+/g, ' ').trim();
          await hooks.beforeQuery?.({ pid, sql: normalized, values });
          const res = await client.query<T>(text, values);
          await hooks.afterQuery?.({ pid, sql: normalized, values });
          return res;
        },
        release() {
          client.release();
        },
      };
    },
    end: () => basePool.end?.() ?? Promise.resolve(),
  };
}

async function waitForPgLockOrGate(
  adminPool: DbPool,
  getBlockedPid: () => number | null,
  gatePromise: Promise<void>,
  timeoutMs = 15_000,
): Promise<'locked' | 'gate'> {
  const deadline = Date.now() + timeoutMs;
  let gateHit = false;
  void gatePromise.then(() => {
    gateHit = true;
  });

  while (!gateHit) {
    const pid = getBlockedPid();
    if (pid !== null) {
      const res = await adminPool.query<{ waiting: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted) AS waiting',
        [pid],
      );
      if (res.rows[0]?.waiting) {
        return 'locked';
      }
    }
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for PostgreSQL lock or pre-fix gate');
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
  }
  return 'gate';
}

interface UnitInputPayload {
  unitCode: string;
  unitName: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  grossWeightKg: number;
  bearingLevel: 'A' | 'B' | 'C' | 'D';
  allowYaw90?: boolean;
  allowSideLying?: boolean;
  isHazmat?: boolean;
  hazmatClass?: string;
}

interface PersistedUnit {
  id: string;
  plan_status: string;
  current_plan_id: string | null;
  current_container_id: string | null;
  version: number;
  length_mm: number;
  width_mm: number;
  height_mm: number;
  gross_weight_kg: number;
  bearing_level: string;
  max_load_on_top_kg: number | null;
  allow_yaw_90: boolean;
  allow_side_lying: boolean;
  is_hazmat: boolean;
  hazmat_class: string | null;
}

interface PersistedPlan {
  id: string;
  plan_status: string;
  version: number;
  containers_json: SolvedContainer[];
}

function findPlacement(plan: LoadingPlanCandidate, unitId: string) {
  for (const container of plan.containers) {
    const placement = container.placements.find((p) => p.unitId === unitId);
    if (placement) return { container, placement };
  }
  return null;
}

describe.skipIf(!hasLivePg)(
  'Live PostgreSQL unit safety attributes lock while occupied by active plan (R3-P0-6)',
  () => {
    const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? '';
    const appUrl = process.env.TEST_DATABASE_URL ?? '';
    const adminPool = createPool(adminUrl);
    const appPool = createPool(appUrl);
    const hooks: PgPoolHooks = {};
    const instrumentedPool = createInstrumentedPool(appPool, hooks);
    const env = loadEnv({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: appUrl,
      DATABASE_ADMIN_URL: adminUrl,
    });

    let orgId = '';
    let plannerId = '';
    let plannerToken = '';
    let app: Awaited<ReturnType<typeof buildApp>>;

    beforeAll(async () => {
      await runMigrations(adminPool);
      const suffix = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      orgId = await withTx(adminPool, async (client) => {
        const res = await client.query<{ id: string }>(
          'INSERT INTO organizations (code, name) VALUES ($1, $2) RETURNING id',
          [`UNITS_SAFETY_ORG_${suffix}`, 'Unit Safety Org'],
        );
        return res.rows[0].id;
      });

      await withTenantTx(adminPool, orgId, async (client) => {
        await client.query(
          'INSERT INTO system_thresholds (organization_id, solve_timeout_sec) VALUES ($1, 30) ON CONFLICT (organization_id) DO NOTHING',
          [orgId],
        );
        for (const c of SEED_CONTAINERS) {
          await client.query(
            `INSERT INTO container_type_specs (organization_id, code, spec_json)
             VALUES ($1, $2, $3::jsonb) ON CONFLICT (organization_id, code) DO NOTHING`,
            [orgId, c.code, JSON.stringify(c)],
          );
        }
        for (const r of SEED_OCEAN_RULES) {
          await client.query(
            `INSERT INTO ocean_dest_rules (id, organization_id, dest_country, shipping_line, container_code, rule_json)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
            [`${orgId}:${r.id}`, orgId, r.destCountry, r.shippingLine, r.containerCode, JSON.stringify(r)],
          );
        }
        await client.query(
          `INSERT INTO org_rule_configs (organization_id, loading_rule_json, repack_config_json)
           VALUES ($1, $2::jsonb, $3::jsonb) ON CONFLICT (organization_id) DO NOTHING`,
          [orgId, JSON.stringify(SEED_LOADING_RULE), JSON.stringify(SEED_REPACK_CONFIG)],
        );

        const uRes = await client.query<{ id: string }>(
          `INSERT INTO users (
             organization_id, username, display_name, password_hash,
             role_code, allowed_brands, status, must_change_password
           ) VALUES ($1, $2, $3, $4, 'LOAD_PLANNER', ARRAY['GAC_AION']::TEXT[], 'ACTIVE', FALSE)
           RETURNING id`,
          [orgId, `planner_units_safety_${suffix}`, '托盘安全属性测试计划员', 'scrypt$test$00'],
        );
        plannerId = uRes.rows[0].id;
      });

      plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: `planner_units_safety_${suffix}` },
        env.JWT_SECRET,
      );
      app = await buildApp({
        env,
        pool: instrumentedPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
    });

    afterAll(async () => {
      hooks.beforeQuery = undefined;
      hooks.afterQuery = undefined;
      if (app) {
        await app.close();
      }
      if (orgId) {
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query('DELETE FROM esb_outbound_logs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM loading_plan_versions WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM loading_plans WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM solve_tasks WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM kd_order_items WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM loading_units WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM kd_orders WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM ocean_dest_rules WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM container_type_specs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM org_rule_configs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM audit_logs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM system_thresholds WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM users WHERE organization_id = $1', [orgId]);
        });
        await withTx(adminPool, async (client) => {
          await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
        });
      }
      await appPool.end();
      await adminPool.end();
    });

    async function createOrderWithUnits(
      orderNo: string,
      units: UnitInputPayload[],
    ): Promise<{ orderId: string; unitIds: string[] }> {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          orderNo,
          brandCode: 'GAC_AION',
          kdMode: 'SKD',
          destCountry: 'TH',
          vehicleModel: 'AION Y',
          setQty: 20,
          etdDate: '2026-12-30',
          units,
        },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      return {
        orderId: body.order.id as string,
        unitIds: (body.units as Array<{ id: string }>).map((u) => u.id),
      };
    }

    async function fetchUnit(unitId: string): Promise<PersistedUnit> {
      return withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<PersistedUnit>(
          `SELECT id, plan_status, current_plan_id, current_container_id, version,
                  length_mm, width_mm, height_mm, gross_weight_kg, bearing_level,
                  max_load_on_top_kg, allow_yaw_90, allow_side_lying, is_hazmat, hazmat_class
           FROM loading_units WHERE id = $1 AND organization_id = $2`,
          [unitId, orgId],
        );
        expect(res.rows[0]).toBeDefined();
        return res.rows[0];
      });
    }

    async function fetchPlan(planId: string): Promise<PersistedPlan> {
      return withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<PersistedPlan>(
          `SELECT id, plan_status, version, containers_json
           FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [planId, orgId],
        );
        expect(res.rows[0]).toBeDefined();
        return res.rows[0];
      });
    }

    function expectPlacementMatchesUnit(
      plan: LoadingPlanCandidate,
      unitId: string,
      unit: PersistedUnit,
    ): void {
      const found = findPlacement(plan, unitId);
      expect(found).toBeDefined();
      expect(found!.placement).toMatchObject({
        unitId,
        sizeXMm: unit.length_mm,
        sizeYMm: unit.width_mm,
        sizeZMm: unit.height_mm,
        grossWeightKg: unit.gross_weight_kg,
        bearingLevel: unit.bearing_level,
        isHazmat: unit.is_hazmat,
      });
    }

    it('rejects safety edits while occupied, syncs the selected snapshot to persisted attributes, and unlocks after voiding', async () => {
      const suffix = `${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const { orderId, unitIds } = await createOrderWithUnits(`PG-SAFETY-${suffix}`, [
        {
          unitCode: 'PLT-SAFE-1',
          unitName: '安全属性测试托盘',
          lengthMm: 1200,
          widthMm: 1000,
          heightMm: 900,
          grossWeightKg: 500,
          bearingLevel: 'A',
          allowYaw90: false,
          allowSideLying: false,
        },
      ]);
      const [unitId] = unitIds;

      // 1. Normal edit before any plan occupies the unit.
      const normalEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { grossWeightKg: 560, expectedVersion: 1 },
      });
      expect(normalEdit.statusCode).toBe(200);
      expect(normalEdit.json().unit.version).toBe(2);
      expect((await fetchUnit(unitId)).gross_weight_kg).toBe(560);

      // 2. Solve to CANDIDATE; edit again while not yet occupied; selecting
      // must revalidate against live unit attributes and persist them.
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [orderId], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plans = solveRes.json().plans as LoadingPlanCandidate[];
      const candidate = plans.find((p) => findPlacement(p, unitId))!;
      expect(candidate).toBeDefined();

      const candidateEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { grossWeightKg: 620, expectedVersion: 2 },
      });
      expect(candidateEdit.statusCode).toBe(200);
      expect(candidateEdit.json().unit.version).toBe(3);

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(candidate.id)}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: candidate.version },
      });
      expect(selectRes.statusCode).toBe(200);
      const selected = selectRes.json().plan as LoadingPlanCandidate;
      expect(selected.planStatus).toBe('SELECTED');
      expectPlacementMatchesUnit(selected, unitId, await fetchUnit(unitId));
      const afterSelectUnit = await fetchUnit(unitId);
      expect(afterSelectUnit).toMatchObject({
        plan_status: 'PLANNED',
        current_plan_id: selected.id,
        version: 4,
        gross_weight_kg: 620,
      });
      const activeContainer = findPlacement(selected, unitId)!.container;

      // 3. Safety attribute changes are rejected while occupied; persisted
      // unit and selected snapshot both remain unchanged and aligned.
      const blockedPayloads: Array<Record<string, unknown>> = [
        { lengthMm: 1300 },
        { widthMm: 1100 },
        { heightMm: 1000 },
        { grossWeightKg: 700 },
        { bearingLevel: 'B' },
        { maxLoadOnTopKg: 0 },
        { isHazmat: true, hazmatClass: '3' },
      ];
      for (const blockedPatch of blockedPayloads) {
        const blocked = await app.inject({
          method: 'PUT',
          url: `/api/v1/units/${encodeURIComponent(unitId)}`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { ...blockedPatch, expectedVersion: afterSelectUnit.version },
        });
        expect(blocked.statusCode).toBe(409);
        expect(blocked.json().error.code).toBe('UNIT_SAFETY_LOCKED');
      }
      const afterBlocked = await fetchUnit(unitId);
      expect(afterBlocked).toMatchObject({
        length_mm: 1200,
        width_mm: 1000,
        height_mm: 900,
        gross_weight_kg: 620,
        bearing_level: 'A',
        is_hazmat: false,
        version: afterSelectUnit.version,
      });
      const planAfterBlocked = await fetchPlan(selected.id);
      expect(planAfterBlocked.plan_status).toBe('SELECTED');
      const snapshotPlacement = findPlacement(
        { ...selected, containers: planAfterBlocked.containers_json },
        unitId,
      )!.placement;
      expect(snapshotPlacement).toMatchObject({
        grossWeightKg: afterBlocked.gross_weight_kg,
        sizeXMm: afterBlocked.length_mm,
        sizeYMm: afterBlocked.width_mm,
        sizeZMm: afterBlocked.height_mm,
        isHazmat: afterBlocked.is_hazmat,
      });

      // 4. Void the affected container -> unit is released and editable.
      const voidRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(selected.id)}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [activeContainer.id], expectedVersion: selected.version },
      });
      expect(voidRes.statusCode).toBe(200);
      expect(voidRes.json().plan.planStatus).toBe('VOIDED');
      const afterVoid = await fetchUnit(unitId);
      expect(afterVoid).toMatchObject({
        plan_status: 'UNPLANNED',
        current_plan_id: null,
        current_container_id: null,
        version: 5,
      });

      const releasedEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { grossWeightKg: 700, expectedVersion: afterVoid.version },
      });
      expect(releasedEdit.statusCode).toBe(200);
      expect(releasedEdit.json().unit.version).toBe(6);
      expect((await fetchUnit(unitId)).gross_weight_kg).toBe(700);

      // 5. Re-solve and select -> new snapshot matches the persisted attributes.
      const reSolveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [orderId], strategy: DEFAULT_STRATEGY },
      });
      expect(reSolveRes.statusCode).toBe(201);
      const rePlans = reSolveRes.json().plans as LoadingPlanCandidate[];
      const reCandidate = rePlans.find((p) => findPlacement(p, unitId))!;
      expect(reCandidate).toBeDefined();
      const reSelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(reCandidate.id)}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: reCandidate.version },
      });
      expect(reSelectRes.statusCode).toBe(200);
      const reSelected = reSelectRes.json().plan as LoadingPlanCandidate;
      expectPlacementMatchesUnit(reSelected, unitId, await fetchUnit(unitId));
      expect(findPlacement(reSelected, unitId)!.placement.grossWeightKg).toBe(700);
    }, 180_000);

    it('keeps active containers locked and released containers editable after partial void', async () => {
      const suffix = `${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const orderA = await createOrderWithUnits(`PG-PVOID-A-${suffix}`, [
        {
          unitCode: 'PLT-PVOID-A',
          unitName: '部分作废托盘A',
          lengthMm: 1200,
          widthMm: 1000,
          heightMm: 900,
          grossWeightKg: 500,
          bearingLevel: 'A',
          allowYaw90: false,
          allowSideLying: false,
        },
      ]);
      const orderB = await createOrderWithUnits(`PG-PVOID-B-${suffix}`, [
        {
          unitCode: 'PLT-PVOID-B',
          unitName: '部分作废托盘B',
          lengthMm: 1200,
          widthMm: 1000,
          heightMm: 900,
          grossWeightKg: 500,
          bearingLevel: 'A',
          allowYaw90: false,
          allowSideLying: false,
        },
      ]);
      const unitA = orderA.unitIds[0];
      const unitB = orderB.unitIds[0];

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [orderA.orderId, orderB.orderId], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plans = solveRes.json().plans as LoadingPlanCandidate[];
      const candidate = plans.find((p) => {
        const ca = p.containers.find((c) => c.placements.some((pl) => pl.unitId === unitA));
        const cb = p.containers.find((c) => c.placements.some((pl) => pl.unitId === unitB));
        return Boolean(ca && cb && ca.id !== cb.id);
      });
      expect(candidate).toBeDefined();

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(candidate!.id)}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: candidate!.version },
      });
      expect(selectRes.statusCode).toBe(200);
      const selected = selectRes.json().plan as LoadingPlanCandidate;
      const containerA = findPlacement(selected, unitA)!.container;
      const containerB = findPlacement(selected, unitB)!.container;
      expect(containerA.id).not.toBe(containerB.id);

      const partialRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(selected.id)}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [containerA.id], expectedVersion: selected.version },
      });
      expect(partialRes.statusCode).toBe(200);
      const partial = partialRes.json().plan as LoadingPlanCandidate;
      expect(partial.planStatus).toBe('PARTIAL_VOID');

      const releasedUnitA = await fetchUnit(unitA);
      expect(releasedUnitA).toMatchObject({ current_plan_id: null, plan_status: 'UNPLANNED' });
      const activeUnitB = await fetchUnit(unitB);
      expect(activeUnitB).toMatchObject({ current_plan_id: selected.id, plan_status: 'PLANNED' });

      const editReleasedA = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitA)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { grossWeightKg: 610, expectedVersion: releasedUnitA.version },
      });
      expect(editReleasedA.statusCode).toBe(200);
      expect(editReleasedA.json().unit.grossWeightKg).toBe(610);

      const editActiveB = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitB)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { grossWeightKg: 610, expectedVersion: activeUnitB.version },
      });
      expect(editActiveB.statusCode).toBe(409);
      expect(editActiveB.json().error.code).toBe('UNIT_SAFETY_LOCKED');
      expect((await fetchUnit(unitB)).gross_weight_kg).toBe(500);

      const finalVoidRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(selected.id)}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [containerB.id], expectedVersion: partial.version },
      });
      expect(finalVoidRes.statusCode).toBe(200);
      expect(finalVoidRes.json().plan.planStatus).toBe('VOIDED');

      const releasedB = await fetchUnit(unitB);
      expect(releasedB).toMatchObject({ current_plan_id: null, plan_status: 'UNPLANNED' });
      const editReleasedB = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitB)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { grossWeightKg: 610, expectedVersion: releasedB.version },
      });
      expect(editReleasedB.statusCode).toBe(200);
      expect(editReleasedB.json().unit.grossWeightKg).toBe(610);
    }, 180_000);

    it('serializes a unit safety update that commits before selection and snapshots the new values', async () => {
      const suffix = `${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const { orderId, unitIds } = await createOrderWithUnits(`PG-CONC-UPD-FIRST-${suffix}`, [
        {
          unitCode: 'PLT-CONC-UPD',
          unitName: '并发更新先行托盘',
          lengthMm: 1200,
          widthMm: 1000,
          heightMm: 900,
          grossWeightKg: 500,
          bearingLevel: 'A',
          allowYaw90: false,
          allowSideLying: false,
        },
      ]);
      const unitId = unitIds[0];

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [orderId], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const candidate = (solveRes.json().plans as LoadingPlanCandidate[]).find((p) =>
        findPlacement(p, unitId),
      )!;
      expect(candidate).toBeDefined();

      const updateHoldingLock = createDeferred();
      const allowUpdateCommit = createDeferred();
      const allowSelectPid = createDeferred();
      let updatePaused = false;
      let selectPid: number | null = null;

      hooks.afterQuery = async ({ pid, sql }) => {
        if (
          !updatePaused &&
          sql.includes('FROM loading_units u INNER JOIN kd_orders o') &&
          sql.includes('FOR UPDATE OF u, o')
        ) {
          updatePaused = true;
          updateHoldingLock.resolve();
          await allowUpdateCommit.promise;
        }
        if (
          sql.includes('FROM loading_plans WHERE id = $1 AND organization_id = $2') &&
          sql.includes('task_no') &&
          !sql.includes('FOR UPDATE')
        ) {
          selectPid = pid;
        }
      };

      try {
        const updatePromise = app.inject({
          method: 'PUT',
          url: `/api/v1/units/${encodeURIComponent(unitId)}`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { grossWeightKg: 640, expectedVersion: 1 },
        });
        await updateHoldingLock.promise;

        const selectPromise = app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(candidate.id)}/select`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { expectedVersion: candidate.version },
        });

        const waited = await waitForPgLockOrGate(adminPool, () => selectPid, allowSelectPid.promise);
        expect(waited).toBe('locked');

        allowSelectPid.resolve();
        allowUpdateCommit.resolve();
        const [updateRes, selectRes] = await Promise.all([updatePromise, selectPromise]);
        expect(updateRes.statusCode).toBe(200);
        expect(selectRes.statusCode).toBe(200);

        const selected = selectRes.json().plan as LoadingPlanCandidate;
        expectPlacementMatchesUnit(selected, unitId, await fetchUnit(unitId));
        expect(findPlacement(selected, unitId)!.placement.grossWeightKg).toBe(640);
        expect((await fetchUnit(unitId)).gross_weight_kg).toBe(640);
      } finally {
        hooks.afterQuery = undefined;
        allowSelectPid.resolve();
        allowUpdateCommit.resolve();
      }
    }, 180_000);

    it('rejects a safety update racing with selection once the plan becomes SELECTED', async () => {
      const suffix = `${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const { orderId, unitIds } = await createOrderWithUnits(`PG-CONC-SEL-FIRST-${suffix}`, [
        {
          unitCode: 'PLT-CONC-SEL',
          unitName: '并发选定先行托盘',
          lengthMm: 1200,
          widthMm: 1000,
          heightMm: 900,
          grossWeightKg: 500,
          bearingLevel: 'A',
          allowYaw90: false,
          allowSideLying: false,
        },
      ]);
      const unitId = unitIds[0];

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [orderId], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const candidate = (solveRes.json().plans as LoadingPlanCandidate[]).find((p) =>
        findPlacement(p, unitId),
      )!;
      expect(candidate).toBeDefined();

      const selectPausedOnUpdate = createDeferred();
      const allowSelectCommit = createDeferred();
      const allowSelectGate = createDeferred();
      let selectPaused = false;
      let updatePid: number | null = null;

      hooks.beforeQuery = ({ pid, sql }) => {
        if (sql.startsWith('SELECT id, order_id FROM loading_units WHERE id = $1 AND organization_id = $2')) {
          updatePid = pid;
        }
      };
      hooks.afterQuery = async ({ sql }) => {
        if (!selectPaused && sql.startsWith("UPDATE loading_plans SET plan_status = 'SELECTED'")) {
          selectPaused = true;
          selectPausedOnUpdate.resolve();
          await allowSelectCommit.promise;
        }
      };

      try {
        const selectPromise = app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(candidate.id)}/select`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { expectedVersion: candidate.version },
        });
        await selectPausedOnUpdate.promise;

        const updatePromise = app.inject({
          method: 'PUT',
          url: `/api/v1/units/${encodeURIComponent(unitId)}`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { grossWeightKg: 690, expectedVersion: 1 },
        });

        const waited = await waitForPgLockOrGate(adminPool, () => updatePid, allowSelectGate.promise);
        expect(waited).toBe('locked');

        allowSelectGate.resolve();
        allowSelectCommit.resolve();
        const [selectRes, updateRes] = await Promise.all([selectPromise, updatePromise]);
        expect(selectRes.statusCode).toBe(200);

        expect(updateRes.statusCode).toBe(409);
        expect(updateRes.json().error.code).toBe('UNIT_SAFETY_LOCKED');

        const selected = selectRes.json().plan as LoadingPlanCandidate;
        expect(selected.planStatus).toBe('SELECTED');
        const persisted = await fetchUnit(unitId);
        expect(persisted).toMatchObject({
          gross_weight_kg: 500,
          current_plan_id: selected.id,
          plan_status: 'PLANNED',
        });
        expectPlacementMatchesUnit(selected, unitId, persisted);
        expect(findPlacement(selected, unitId)!.placement.grossWeightKg).toBe(500);
      } finally {
        hooks.beforeQuery = undefined;
        hooks.afterQuery = undefined;
        allowSelectGate.resolve();
        allowSelectCommit.resolve();
      }
    }, 180_000);
  },
);
