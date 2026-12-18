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
import { createPool, withTenantTx, withTx } from '../db/pool';
import { createWorkerPackingRunner } from '../services/packingWorker';

const hasLivePg = Boolean(
  process.env.TEST_DATABASE_ADMIN_URL && process.env.TEST_DATABASE_URL,
);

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
}

interface PersistedOrder {
  dest_country: string;
  shipping_line: string;
  plan_status: string;
  version: number;
}

interface PersistedUnit {
  unit_code: string;
  plan_status: string;
  current_plan_id: string | null;
  version: number;
}

function findPlacement(plan: Pick<LoadingPlanCandidate, 'containers'>, unitId: string) {
  for (const container of plan.containers) {
    const placement = container.placements.find((p) => p.unitId === unitId);
    if (placement) return { container, placement };
  }
  return null;
}

function checkThreshold(
  container: Pick<SolvedContainer, 'checks'>,
  code: string,
): string {
  const item = container.checks.items.find((entry) => entry.code === code);
  expect(item, `missing check ${code}`).toBeDefined();
  return item!.thresholdText;
}

describe.skipIf(!hasLivePg)(
  'Live PostgreSQL active-plan lock: order route inputs and unit codes (R4-P0-6)',
  () => {
    const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? '';
    const appUrl = process.env.TEST_DATABASE_URL ?? '';
    const adminPool = createPool(adminUrl);
    const appPool = createPool(appUrl);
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
          [`ACTIVE_LOCK_ORG_${suffix}`, 'Active Plan Lock Org'],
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
          [orgId, `planner_active_lock_${suffix}`, '有效方案锁定测试计划员', 'scrypt$test$00'],
        );
        plannerId = uRes.rows[0].id;
      });

      plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: `planner_active_lock_${suffix}` },
        env.JWT_SECRET,
      );
      app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
    });

    afterAll(async () => {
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
      route: { destCountry?: string; shippingLine?: string } = {},
    ): Promise<{ orderId: string; unitIds: string[] }> {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          orderNo,
          brandCode: 'GAC_AION',
          kdMode: 'SKD',
          destCountry: route.destCountry ?? 'TH',
          ...(route.shippingLine ? { shippingLine: route.shippingLine } : {}),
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

    async function fetchOrder(orderId: string): Promise<PersistedOrder> {
      return withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<PersistedOrder>(
          `SELECT dest_country, shipping_line, plan_status, version
           FROM kd_orders WHERE id = $1 AND organization_id = $2`,
          [orderId, orgId],
        );
        expect(res.rows[0]).toBeDefined();
        return res.rows[0];
      });
    }

    async function fetchUnit(unitId: string): Promise<PersistedUnit> {
      return withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<PersistedUnit>(
          `SELECT unit_code, plan_status, current_plan_id, version
           FROM loading_units WHERE id = $1 AND organization_id = $2`,
          [unitId, orgId],
        );
        expect(res.rows[0]).toBeDefined();
        return res.rows[0];
      });
    }

    async function solveAndSelect(
      orderIds: string[],
      findUnitId: string,
      requireSeparateContainersFor?: [string, string],
    ): Promise<{ candidate: LoadingPlanCandidate; selected: LoadingPlanCandidate }> {
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds, strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plans = solveRes.json().plans as LoadingPlanCandidate[];
      const candidate = plans.find((p) => {
        if (!findPlacement(p, findUnitId)) return false;
        if (!requireSeparateContainersFor) return true;
        const [unitA, unitB] = requireSeparateContainersFor;
        const ca = p.containers.find((c) => c.placements.some((pl) => pl.unitId === unitA));
        const cb = p.containers.find((c) => c.placements.some((pl) => pl.unitId === unitB));
        return Boolean(ca && cb && ca.id !== cb.id);
      });
      expect(candidate, 'no suitable candidate found').toBeDefined();

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(candidate!.id)}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: candidate!.version },
      });
      expect(selectRes.statusCode).toBe(200);
      return {
        candidate: candidate!,
        selected: selectRes.json().plan as LoadingPlanCandidate,
      };
    }

    it('rejects order route and unit code edits while occupied, then allows edits and revalidates after voiding', async () => {
      const suffix = `${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const { orderId, unitIds } = await createOrderWithUnits(`PG-ROUTE-LOCK-${suffix}`, [
        {
          unitCode: 'PLT-ROUTE-1',
          unitName: '航线锁定测试托盘',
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

      // 1. Normal edits before any active plan occupies the order/unit.
      const normalUnitEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          unitCode: 'PLT-ROUTE-1A',
          expectedVersion: 1,
          allowYaw90: false,
          allowSideLying: false,
        },
      });
      expect(normalUnitEdit.statusCode).toBe(200);
      expect(normalUnitEdit.json().unit.unitCode).toBe('PLT-ROUTE-1A');
      expect((await fetchUnit(unitId)).unit_code).toBe('PLT-ROUTE-1A');

      const normalOrderEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(orderId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { destCountry: 'TH', shippingLine: 'COSCO', expectedVersion: 1 },
      });
      expect(normalOrderEdit.statusCode).toBe(200);
      expect(normalOrderEdit.json().order).toMatchObject({
        destCountry: 'TH',
        shippingLine: 'COSCO',
        version: 2,
      });
      expect(await fetchOrder(orderId)).toMatchObject({
        dest_country: 'TH',
        shipping_line: 'COSCO',
        version: 2,
      });

      // 2. Select a candidate -> order route inputs and unit code are locked.
      const { candidate, selected } = await solveAndSelect([orderId], unitId);
      expect(findPlacement(candidate, unitId)!.placement.unitCode).toBe('PLT-ROUTE-1A');
      expect(checkThreshold(findPlacement(candidate, unitId)!.container, 'COG_ECCENTRIC')).toContain('600');
      expect(selected.planStatus).toBe('SELECTED');
      const activeContainer = findPlacement(selected, unitId)!.container;
      expect(findPlacement(selected, unitId)!.placement.unitCode).toBe('PLT-ROUTE-1A');

      const orderWhileOccupied = await fetchOrder(orderId);
      const unitWhileOccupied = await fetchUnit(unitId);

      for (const blockedOrderPatch of [
        { destCountry: 'IT' },
        { shippingLine: 'MSC' },
      ]) {
        const blockedOrder = await app.inject({
          method: 'PUT',
          url: `/api/v1/orders/${encodeURIComponent(orderId)}`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { ...blockedOrderPatch, expectedVersion: orderWhileOccupied.version },
        });
        expect(blockedOrder.statusCode).toBe(409);
        expect(blockedOrder.json().error.code).toBe('ORDER_ROUTE_LOCKED');
      }
      expect(await fetchOrder(orderId)).toMatchObject({
        dest_country: 'TH',
        shipping_line: 'COSCO',
        version: orderWhileOccupied.version,
      });

      const blockedUnitCode = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          unitCode: 'PLT-ROUTE-1X',
          expectedVersion: unitWhileOccupied.version,
          allowYaw90: false,
          allowSideLying: false,
        },
      });
      expect(blockedUnitCode.statusCode).toBe(409);
      expect(blockedUnitCode.json().error.code).toBe('UNIT_CODE_LOCKED');
      expect(await fetchUnit(unitId)).toMatchObject({
        unit_code: 'PLT-ROUTE-1A',
        version: unitWhileOccupied.version,
        current_plan_id: selected.id,
      });

      // 3. Void the affected container -> order route and unit code editable again.
      const voidRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(selected.id)}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [activeContainer.id], expectedVersion: selected.version },
      });
      expect(voidRes.statusCode).toBe(200);
      expect(voidRes.json().plan.planStatus).toBe('VOIDED');

      const orderAfterVoid = await fetchOrder(orderId);
      const unitAfterVoid = await fetchUnit(unitId);
      expect(unitAfterVoid).toMatchObject({ plan_status: 'UNPLANNED', current_plan_id: null });

      const routeAfterRelease = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(orderId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { destCountry: 'IT', shippingLine: 'MSC', expectedVersion: orderAfterVoid.version },
      });
      expect(routeAfterRelease.statusCode).toBe(200);
      expect(routeAfterRelease.json().order).toMatchObject({
        destCountry: 'IT',
        shippingLine: 'MSC',
      });
      expect(await fetchOrder(orderId)).toMatchObject({
        dest_country: 'IT',
        shipping_line: 'MSC',
      });

      const codeAfterRelease = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          unitCode: 'PLT-ROUTE-1B',
          expectedVersion: unitAfterVoid.version,
          allowYaw90: false,
          allowSideLying: false,
        },
      });
      expect(codeAfterRelease.statusCode).toBe(200);
      expect(codeAfterRelease.json().unit.unitCode).toBe('PLT-ROUTE-1B');
      expect((await fetchUnit(unitId)).unit_code).toBe('PLT-ROUTE-1B');

      // 4. Re-solve and select revalidate against the new route rule and unit code.
      const reSolveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [orderId], strategy: DEFAULT_STRATEGY },
      });
      expect(reSolveRes.statusCode).toBe(201);
      const reCandidate = (reSolveRes.json().plans as LoadingPlanCandidate[]).find((p) =>
        findPlacement(p, unitId),
      )!;
      expect(reCandidate).toBeDefined();
      const rePlacement = findPlacement(reCandidate, unitId)!;
      expect(rePlacement.placement.unitCode).toBe('PLT-ROUTE-1B');
      expect(checkThreshold(rePlacement.container, 'COG_ECCENTRIC')).toContain('500');

      const reSelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(reCandidate.id)}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: reCandidate.version },
      });
      expect(reSelectRes.statusCode).toBe(200);
      const reSelected = reSelectRes.json().plan as LoadingPlanCandidate;
      const reSelectedPlacement = findPlacement(reSelected, unitId)!;
      expect(reSelectedPlacement.placement.unitCode).toBe('PLT-ROUTE-1B');
      expect(checkThreshold(reSelectedPlacement.container, 'COG_ECCENTRIC')).toContain('500');
      expect(await fetchOrder(orderId)).toMatchObject({
        dest_country: 'IT',
        shipping_line: 'MSC',
      });
    }, 180_000);

    it('keeps order route and unit code locked in partial void until the affected container is voided', async () => {
      const suffix = `${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const orderA = await createOrderWithUnits(
        `PG-PART-ROUTE-A-${suffix}`,
        [
          {
            unitCode: 'PLT-PART-A',
            unitName: '部分作废航线托盘A',
            lengthMm: 1200,
            widthMm: 1000,
            heightMm: 900,
            grossWeightKg: 500,
            bearingLevel: 'A',
            allowYaw90: false,
            allowSideLying: false,
          },
        ],
        { shippingLine: 'COSCO' },
      );
      const orderB = await createOrderWithUnits(
        `PG-PART-ROUTE-B-${suffix}`,
        [
          {
            unitCode: 'PLT-PART-B',
            unitName: '部分作废航线托盘B',
            lengthMm: 1200,
            widthMm: 1000,
            heightMm: 900,
            grossWeightKg: 500,
            bearingLevel: 'A',
            allowYaw90: false,
            allowSideLying: false,
          },
        ],
        { shippingLine: 'COSCO' },
      );
      const unitA = orderA.unitIds[0];
      const unitB = orderB.unitIds[0];

      const { selected } = await solveAndSelect(
        [orderA.orderId, orderB.orderId],
        unitA,
        [unitA, unitB],
      );
      const containerA = findPlacement(selected, unitA)!.container;
      const containerB = findPlacement(selected, unitB)!.container;

      const orderABefore = await fetchOrder(orderA.orderId);
      const unitABefore = await fetchUnit(unitA);
      expect(unitABefore.current_plan_id).toBe(selected.id);

      // Both orders are occupied while the plan is SELECTED.
      const blockedOrderA = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(orderA.orderId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { destCountry: 'SA', expectedVersion: orderABefore.version },
      });
      expect(blockedOrderA.statusCode).toBe(409);
      expect(blockedOrderA.json().error.code).toBe('ORDER_ROUTE_LOCKED');

      const blockedUnitA = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitA)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          unitCode: 'PLT-PART-A-BLOCKED',
          expectedVersion: unitABefore.version,
          allowYaw90: false,
          allowSideLying: false,
        },
      });
      expect(blockedUnitA.statusCode).toBe(409);
      expect(blockedUnitA.json().error.code).toBe('UNIT_CODE_LOCKED');
      expect((await fetchUnit(unitA)).unit_code).toBe('PLT-PART-A');

      // Void only container A -> plan becomes PARTIAL_VOID, order/unit A released.
      const partialRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(selected.id)}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [containerA.id], expectedVersion: selected.version },
      });
      expect(partialRes.statusCode).toBe(200);
      const partial = partialRes.json().plan as LoadingPlanCandidate;
      expect(partial.planStatus).toBe('PARTIAL_VOID');

      const orderAAfter = await fetchOrder(orderA.orderId);
      const orderBAfter = await fetchOrder(orderB.orderId);
      const unitAAfter = await fetchUnit(unitA);
      const unitBAfter = await fetchUnit(unitB);
      expect(unitAAfter).toMatchObject({ plan_status: 'UNPLANNED', current_plan_id: null });
      expect(unitBAfter).toMatchObject({ plan_status: 'PLANNED', current_plan_id: selected.id });

      const releasedRouteEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(orderA.orderId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { destCountry: 'SA', shippingLine: 'MAERSK', expectedVersion: orderAAfter.version },
      });
      expect(releasedRouteEdit.statusCode).toBe(200);
      expect(releasedRouteEdit.json().order).toMatchObject({
        destCountry: 'SA',
        shippingLine: 'MAERSK',
      });

      const releasedCodeEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitA)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          unitCode: 'PLT-PART-A-NEW',
          expectedVersion: unitAAfter.version,
          allowYaw90: false,
          allowSideLying: false,
        },
      });
      expect(releasedCodeEdit.statusCode).toBe(200);
      expect(releasedCodeEdit.json().unit.unitCode).toBe('PLT-PART-A-NEW');

      // Order/unit B stay occupied by the active container and remain locked.
      const stillBlockedOrderB = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(orderB.orderId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { destCountry: 'SA', expectedVersion: orderBAfter.version },
      });
      expect(stillBlockedOrderB.statusCode).toBe(409);
      expect(stillBlockedOrderB.json().error.code).toBe('ORDER_ROUTE_LOCKED');
      expect(await fetchOrder(orderB.orderId)).toMatchObject({
        dest_country: 'TH',
        shipping_line: 'COSCO',
        version: orderBAfter.version,
      });

      const stillBlockedUnitCodeB = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitB)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          unitCode: 'PLT-PART-B-NEW',
          expectedVersion: unitBAfter.version,
          allowYaw90: false,
          allowSideLying: false,
        },
      });
      expect(stillBlockedUnitCodeB.statusCode).toBe(409);
      expect(stillBlockedUnitCodeB.json().error.code).toBe('UNIT_CODE_LOCKED');
      expect(await fetchUnit(unitB)).toMatchObject({
        unit_code: 'PLT-PART-B',
        version: unitBAfter.version,
      });

      // Void the remaining container -> order/unit B released and editable.
      const finalVoidRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(selected.id)}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [containerB.id], expectedVersion: partial.version },
      });
      expect(finalVoidRes.statusCode).toBe(200);
      expect(finalVoidRes.json().plan.planStatus).toBe('VOIDED');

      const orderBFinal = await fetchOrder(orderB.orderId);
      const unitBFinal = await fetchUnit(unitB);
      const finalRouteEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(orderB.orderId)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { shippingLine: 'MSC', expectedVersion: orderBFinal.version },
      });
      expect(finalRouteEdit.statusCode).toBe(200);
      expect(finalRouteEdit.json().order.shippingLine).toBe('MSC');

      const finalCodeEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitB)}`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          unitCode: 'PLT-PART-B-NEW',
          expectedVersion: unitBFinal.version,
          allowYaw90: false,
          allowSideLying: false,
        },
      });
      expect(finalCodeEdit.statusCode).toBe(200);
      expect(finalCodeEdit.json().unit.unitCode).toBe('PLT-PART-B-NEW');
    }, 180_000);
  },
);
