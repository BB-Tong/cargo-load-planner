import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import type { LoadingPlanCandidate } from '../../src/smartpack/types';
import { buildApp } from '../app';
import { signAccessToken } from '../auth/jwt';
import { loadEnv } from '../config/env';
import { runMigrations } from '../db/migrate';
import { createPool, withTenantTx, withTx, type DbClient, type DbPool } from '../db/pool';
import { createWorkerPackingRunner } from '../services/packingWorker';

const hasLivePg = Boolean(
  process.env.TEST_DATABASE_ADMIN_URL && process.env.TEST_DATABASE_URL,
);

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe.skipIf(!hasLivePg)(
  'Live PostgreSQL order/plan/unit occupancy after select and void (R2-P0-7)',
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
    let operatorId = '';
    let operatorToken = '';
    let order1Id = '';
    let order2Id = '';
    const order1Units: string[] = [];
    const order2Units: string[] = [];

    beforeAll(async () => {
      await runMigrations(adminPool);
      const suffix = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      orgId = await withTx(adminPool, async (client) => {
        const res = await client.query<{ id: string }>(
          'INSERT INTO organizations (code, name) VALUES ($1, $2) RETURNING id',
          [`OCC_ORG_${suffix}`, 'Occupancy Org'],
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
          [orgId, `planner_occ_${suffix}`, '占用测试计划员', 'scrypt$test$00'],
        );
        plannerId = uRes.rows[0].id;

        const opRes = await client.query<{ id: string }>(
          `INSERT INTO users (
             organization_id, username, display_name, password_hash,
             role_code, allowed_brands, status, must_change_password
           ) VALUES ($1, $2, $3, $4, 'OPERATOR', ARRAY['GAC_AION']::TEXT[], 'ACTIVE', FALSE)
           RETURNING id`,
          [orgId, `operator_occ_${suffix}`, '占用测试现场作业', 'scrypt$test$00'],
        );
        operatorId = opRes.rows[0].id;

        const specs = [
          { idx: 1, priority: 1, list: order1Units },
          { idx: 2, priority: 2, list: order2Units },
        ];
        for (const { idx, priority, list } of specs) {
          const oid = `${orgId}:ord-${idx}`;
          const oNo = `PG-OCC-${suffix}-${idx}`;
          if (idx === 1) order1Id = oid;
          else order2Id = oid;

          await client.query(
            `INSERT INTO kd_orders (
               id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
               brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
               vehicle_model, set_qty, etd_date, plan_status
             ) VALUES ($1,$2,$3,$4,$5,$6,'GAC_AION','SKD','KH','柬埔寨','*','AION Y',20,'2026-12-30','UNPLANNED')`,
            [oid, orgId, oNo, `OB-${idx}`, `PB-${idx}`, `SB-${idx}`],
          );

          for (const k of [1, 2, 3]) {
            const uid = `${orgId}:unit-${idx}-${k}`;
            const code = `PLT-OCC-${idx}-${k}`;
            list.push(uid);
            await client.query(
              `INSERT INTO loading_units (
                 id, organization_id, order_id, order_no, brand_code, unit_code, unit_name,
                 part_summary, length_mm, width_mm, height_mm, gross_weight_kg,
                 bearing_level, bearing_source, allow_yaw_90, allow_side_lying, load_priority, is_hazmat
               ) VALUES ($1,$2,$3,$4,'GAC_AION',$5,'大型托盘','部件',3100,1800,1500,2500,'A','MANUAL',FALSE,FALSE,$6,FALSE)`,
              [uid, orgId, oid, oNo, code, priority],
            );
            await client.query(
              `INSERT INTO kd_order_items (
                 id, organization_id, order_id, brand_code, line_no, part_no, part_name,
                 req_qty, packed_qty, pallet_no, loading_unit_id, with_rack_flag, bearing_level, is_hazmat
               ) VALUES ($1,$2,$3,'GAC_AION','10',$4,'大型托盘',1,1,$4,$5,FALSE,'A',FALSE)`,
              [`${orgId}:item-${idx}-${k}`, orgId, oid, code, uid],
            );
          }
        }
      });

      plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: `planner_occ_${suffix}` },
        env.JWT_SECRET,
      );
      operatorToken = await signAccessToken(
        { sub: operatorId, orgId, role: 'OPERATOR', username: `operator_occ_${suffix}` },
        env.JWT_SECRET,
      );
    });

    afterAll(async () => {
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

    async function resetState() {
      await withTenantTx(adminPool, orgId, async (client) => {
        await client.query('DELETE FROM loading_plans WHERE organization_id = $1', [orgId]);
        await client.query('DELETE FROM solve_tasks WHERE organization_id = $1', [orgId]);
        await client.query(
          `UPDATE kd_orders SET plan_status = 'UNPLANNED', version = 1 WHERE organization_id = $1 AND id = ANY($2::text[])`,
          [orgId, [order1Id, order2Id]],
        );
        await client.query(
          `UPDATE loading_units SET plan_status = 'UNPLANNED', current_plan_id = NULL, current_container_id = NULL WHERE organization_id = $1 AND order_id = ANY($2::text[])`,
          [orgId, [order1Id, order2Id]],
        );
      });
    }

    async function fetchOrderStates() {
      return withTenantTx(adminPool, orgId, async (client) => {
        const ordRes = await client.query<{ id: string; plan_status: string }>(
          'SELECT id, plan_status FROM kd_orders WHERE organization_id = $1 ORDER BY id',
          [orgId],
        );
        const unitRes = await client.query<{
          id: string;
          order_id: string;
          plan_status: string;
          current_plan_id: string | null;
          current_container_id: string | null;
        }>(
          'SELECT id, order_id, plan_status, current_plan_id, current_container_id FROM loading_units WHERE organization_id = $1 ORDER BY id',
          [orgId],
        );
        return { orders: ordRes.rows, units: unitRes.rows };
      });
    }

    async function setMaxPlanVersions(value: number) {
      await withTenantTx(adminPool, orgId, async (client) => {
        await client.query(
          'UPDATE system_thresholds SET max_plan_versions = $1 WHERE organization_id = $2',
          [value, orgId],
        );
      });
    }

    async function fetchPlanVersionRows(planId: string) {
      return withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          version_no: number;
          change_type: string;
          change_summary: string;
          containers_json: Array<{
            id: string;
            status?: string;
            placements: Array<{ unitId: string; [key: string]: unknown }>;
            [key: string]: unknown;
          }>;
          unplaced_unit_ids: string[];
        }>(
          `SELECT version_no, change_type, change_summary, containers_json, unplaced_unit_ids
           FROM loading_plan_versions
           WHERE organization_id = $1 AND plan_id = $2
           ORDER BY version_no`,
          [orgId, planId],
        );
        return res.rows;
      });
    }

    async function countVoidLogs() {
      return withTenantTx(adminPool, orgId, async (client) => {
        const auditRes = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM audit_logs
           WHERE organization_id = $1 AND action = 'VOID_CONTAINERS'`,
          [orgId],
        );
        const esbRes = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM esb_outbound_logs
           WHERE organization_id = $1 AND biz_type = 'PLAN_VOIDED'`,
          [orgId],
        );
        return {
          audit: Number(auditRes.rows[0]?.cnt ?? 0),
          esb: Number(esbRes.rows[0]?.cnt ?? 0),
        };
      });
    }

    async function fetchPlanPersistedState(planId: string) {
      return withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          plan_status: string;
          version: number;
          current_version_no: number;
          containers_json: Array<{ id: string }>;
          unplaced_unit_ids: string[];
        }>(
          `SELECT plan_status, version, current_version_no, containers_json, unplaced_unit_ids
           FROM loading_plans
           WHERE organization_id = $1 AND id = $2`,
          [orgId, planId],
        );
        return res.rows[0];
      });
    }

    it('releases all orders and units on multi-order void-plans, handles partial vs full void-containers, and preserves other SELECTED plans on voiding UNSELECTED/repeated ops', async () => {
      await resetState();
      const runner = createWorkerPackingRunner();
      const app = await buildApp({ env, pool: appPool, logger: false, packingRunner: runner });

      try {
        // 1. Multi-order batch solve + select -> void-plans on order1 must release both order1 & order2
        const batchSolveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [order1Id, order2Id], strategy: DEFAULT_STRATEGY },
        });
        expect(batchSolveRes.statusCode).toBe(201);
        const batchPlans = batchSolveRes.json().plans as LoadingPlanCandidate[];
        const twoCtnBatchPlan =
          batchPlans.find((p) => p.containers.length === 2 && p.unplacedCount === 0) ??
          batchPlans.find((p) => p.containers.length >= 2)!;
        expect(twoCtnBatchPlan).toBeDefined();

        const selBatchRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${twoCtnBatchPlan.id}/select`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { expectedVersion: twoCtnBatchPlan.version },
        });
        expect(selBatchRes.statusCode).toBe(200);
        const selectedBatch = selBatchRes.json().plan as LoadingPlanCandidate;

        // Verify current_plan_id and current_container_id persisted per container
        const afterSelState = await fetchOrderStates();
        for (const c of selectedBatch.containers) {
          for (const p of c.placements) {
            const u = afterSelState.units.find((row) => row.id === p.unitId);
            expect(u?.plan_status).toBe('PLANNED');
            expect(u?.current_plan_id).toBe(selectedBatch.id);
            expect(u?.current_container_id).toBe(c.id);
          }
        }

        // Order 2 is locked
        const blockedOrd2 = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [order2Id], strategy: DEFAULT_STRATEGY },
        });
        expect(blockedOrd2.statusCode).toBe(409);
        expect(blockedOrd2.json().error.code).toBe('ORDER_ALREADY_SELECTED');

        // Void-plans on order1 -> releases BOTH order1 and order2 + zeroes plan containers/metrics
        const voidBatchRes = await app.inject({
          method: 'POST',
          url: `/api/v1/orders/${order1Id}/void-plans`,
          headers: { authorization: `Bearer ${plannerToken}` },
        });
        expect(voidBatchRes.statusCode).toBe(200);

        const afterVoidBatch = await fetchOrderStates();
        expect(afterVoidBatch.orders.every((o) => o.plan_status === 'VOIDED')).toBe(true);
        expect(
          afterVoidBatch.units.every(
            (u) => u.plan_status === 'UNPLANNED' && u.current_plan_id === null && u.current_container_id === null,
          ),
        ).toBe(true);

        const voidedPlanRow = await withTenantTx(adminPool, orgId, async (client) => {
          const r = await client.query<{
            plan_status: string;
            total_containers: number;
            total_cargo_kg: number;
            containers_json: Array<{ status: string }>;
          }>(
            'SELECT plan_status, total_containers, total_cargo_kg, containers_json FROM loading_plans WHERE id = $1',
            [selectedBatch.id],
          );
          return r.rows[0];
        });
        expect(voidedPlanRow.plan_status).toBe('VOIDED');
        expect(voidedPlanRow.total_containers).toBe(0);
        expect(voidedPlanRow.total_cargo_kg).toBe(0);
        expect(voidedPlanRow.containers_json.every((c) => c.status === 'VOIDED')).toBe(true);

        // Order 2 can immediately re-solve
        const reSolveOrd2 = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [order2Id], strategy: DEFAULT_STRATEGY },
        });
        expect(reSolveOrd2.statusCode).toBe(201);

        // 2. Partial void -> remaining active order stays locked; voiding last container -> releases & allows re-solve
        await resetState();
        const batchSolve2Res = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [order1Id, order2Id], strategy: DEFAULT_STRATEGY },
        });
        expect(batchSolve2Res.statusCode).toBe(201);
        const batch2Plans = batchSolve2Res.json().plans as LoadingPlanCandidate[];
        const twoCtnPlan2 =
          batch2Plans.find((p) => p.containers.length === 2 && p.unplacedCount === 0) ??
          batch2Plans.find((p) => p.containers.length >= 2)!;
        const unselectedBatchPlan =
          batch2Plans.find((p) => p.id !== twoCtnPlan2.id && p.containers.length >= 2) ??
          batch2Plans.find((p) => p.id !== twoCtnPlan2.id)!;

        const sel2Res = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${twoCtnPlan2.id}/select`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { expectedVersion: twoCtnPlan2.version },
        });
        expect(sel2Res.statusCode).toBe(200);
        const sel2 = sel2Res.json().plan as LoadingPlanCandidate;

        // Unknown container ID -> 404
        const badVoidCtnRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${sel2.id}/void-containers`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { containerIds: ['nonexistent-ctn'], expectedVersion: sel2.version },
        });
        expect(badVoidCtnRes.statusCode).toBe(404);

        // Voiding container on UNSELECTED plan (fetch latest version bumped during select) must NOT clear units owned by sel2!
        const plansAfterSelectRes = await app.inject({
          method: 'GET',
          url: '/api/v1/plans?brand=GAC_AION',
          headers: { authorization: `Bearer ${plannerToken}` },
        });
        expect(plansAfterSelectRes.statusCode).toBe(200);
        const latestUnselected = (plansAfterSelectRes.json().plans as LoadingPlanCandidate[]).find(
          (p) => p.id === unselectedBatchPlan.id,
        )!;
        expect(latestUnselected.planStatus).toBe('UNSELECTED');

        const voidUnselectedCtnRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${unselectedBatchPlan.id}/void-containers`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: {
            containerIds: [latestUnselected.containers[0].id],
            expectedVersion: latestUnselected.version,
          },
        });
        expect(voidUnselectedCtnRes.statusCode).toBe(200);

        const afterUnselectedVoid = await fetchOrderStates();
        expect(afterUnselectedVoid.units.every((u) => u.current_plan_id === sel2.id && u.plan_status === 'PLANNED')).toBe(true);
        expect(afterUnselectedVoid.orders.every((o) => o.plan_status === 'SELECTED')).toBe(true);

        // Candidate partially voided must not become an operational plan for OPERATOR.
        if (latestUnselected.containers.length >= 2) {
          const unselectedPartial = voidUnselectedCtnRes.json().plan as LoadingPlanCandidate;
          expect(unselectedPartial.planStatus).toBe('PARTIAL_VOID');
          const opListBeforeSelPartial = await app.inject({
            method: 'GET',
            url: '/api/v1/plans',
            headers: { authorization: `Bearer ${operatorToken}` },
          });
          expect(opListBeforeSelPartial.statusCode).toBe(200);
          expect(
            (opListBeforeSelPartial.json().plans as LoadingPlanCandidate[]).some(
              (p) => p.id === unselectedBatchPlan.id,
            ),
          ).toBe(false);
          const unselectedActiveCtn = unselectedPartial.containers.find((c) => c.status !== 'VOIDED')!;
          const opUnselectedCsv = await app.inject({
            method: 'GET',
            url: `/api/v1/plans/${unselectedBatchPlan.id}/containers/${encodeURIComponent(unselectedActiveCtn.id)}/steps.csv`,
            headers: { authorization: `Bearer ${operatorToken}` },
          });
          expect(opUnselectedCsv.statusCode).toBe(403);
          expect(opUnselectedCsv.json().error.code).toBe('FORBIDDEN');
        }

        // Partial void on sel2 (all containers except last)
        const ctnToVoidFirst = sel2.containers.slice(0, -1).map((c) => c.id);
        const lastCtn = sel2.containers[sel2.containers.length - 1];
        const partialRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${sel2.id}/void-containers`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { containerIds: ctnToVoidFirst, expectedVersion: sel2.version },
        });
        expect(partialRes.statusCode).toBe(200);
        const partialPlan = partialRes.json().plan as LoadingPlanCandidate;
        expect(partialPlan.planStatus).toBe('PARTIAL_VOID');

        // Occupancy: remaining active container keeps units occupied; voided containers release theirs.
        const afterPartialStates = await fetchOrderStates();
        const remainingUnitIds = new Set(lastCtn.placements.map((p) => p.unitId));
        const releasedUnitIds = new Set(
          sel2.containers.slice(0, -1).flatMap((c) => c.placements.map((p) => p.unitId)),
        );
        for (const u of afterPartialStates.units) {
          if (remainingUnitIds.has(u.id)) {
            expect(u.plan_status).toBe('PLANNED');
            expect(u.current_plan_id).toBe(sel2.id);
          }
          if (releasedUnitIds.has(u.id)) {
            expect(u.plan_status).toBe('UNPLANNED');
            expect(u.current_plan_id).toBeNull();
          }
        }

        // OPERATOR sees the remaining effective container of the selected-origin partial plan.
        const opListPartial = await app.inject({
          method: 'GET',
          url: '/api/v1/plans',
          headers: { authorization: `Bearer ${operatorToken}` },
        });
        expect(opListPartial.statusCode).toBe(200);
        const opPartialPlans = opListPartial.json().plans as LoadingPlanCandidate[];
        const opPartialPlan = opPartialPlans.find((p) => p.id === sel2.id);
        expect(opPartialPlan).toBeDefined();
        expect(opPartialPlan!.planStatus).toBe('PARTIAL_VOID');
        expect(opPartialPlan!.containers.every((c) => c.status !== 'VOIDED')).toBe(true);
        expect(opPartialPlan!.containers.map((c) => c.id)).toContain(lastCtn.id);
        for (const voidedCtnId of ctnToVoidFirst) {
          expect(opPartialPlan!.containers.map((c) => c.id)).not.toContain(voidedCtnId);
        }

        const opActiveCsv = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${sel2.id}/containers/${encodeURIComponent(lastCtn.id)}/steps.csv`,
          headers: { authorization: `Bearer ${operatorToken}` },
        });
        expect(opActiveCsv.statusCode).toBe(200);
        const opVoidedCsv = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${sel2.id}/containers/${encodeURIComponent(ctnToVoidFirst[0])}/steps.csv`,
          headers: { authorization: `Bearer ${operatorToken}` },
        });
        expect(opVoidedCsv.statusCode).toBe(409);
        expect(opVoidedCsv.json().error.code).toBe('CONTAINER_VOIDED');
        const opVersionsRes = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${sel2.id}/versions`,
          headers: { authorization: `Bearer ${operatorToken}` },
        });
        expect(opVersionsRes.statusCode).toBe(200);

        // Planner cannot edit a partially voided selected-origin plan.
        const lockedPartialDraft = await app.inject({
          method: 'PUT',
          url: `/api/v1/plans/${sel2.id}/draft`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { containers: partialPlan.containers, expectedVersion: partialPlan.version },
        });
        expect(lockedPartialDraft.statusCode).toBe(409);
        expect(lockedPartialDraft.json().error.code).toBe('PLAN_LOCKED');

        // Active order(s) in remaining container must still be blocked with 409 ORDER_ALREADY_SELECTED
        const activeOrderId = order2Units.some((id) => remainingUnitIds.has(id)) ? order2Id : order1Id;
        const blockedPartial = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [activeOrderId], strategy: DEFAULT_STRATEGY },
        });
        expect(blockedPartial.statusCode).toBe(409);
        expect(blockedPartial.json().error.code).toBe('ORDER_ALREADY_SELECTED');

        // Void the last container -> plan and orders become VOIDED, units released, re-solve returns 201
        const finalVoidRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${sel2.id}/void-containers`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { containerIds: [lastCtn.id], expectedVersion: partialPlan.version },
        });
        expect(finalVoidRes.statusCode).toBe(200);
        const finalVoided = finalVoidRes.json().plan as LoadingPlanCandidate;
        expect(finalVoided.planStatus).toBe('VOIDED');

        const afterFullVoid = await fetchOrderStates();
        expect(afterFullVoid.orders.every((o) => o.plan_status === 'VOIDED')).toBe(true);
        expect(
          afterFullVoid.units.every(
            (u) => u.plan_status === 'UNPLANNED' && u.current_plan_id === null && u.current_container_id === null,
          ),
        ).toBe(true);

        const reSolveActiveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [activeOrderId], strategy: DEFAULT_STRATEGY },
        });
        expect(reSolveActiveRes.statusCode).toBe(201);

        // 3. Repeated void ops must preserve another SELECTED order's occupancy even when an UNSELECTED/CANDIDATE batch plan referenced both orders
        await resetState();
        // Solve [order1, order2] -> batchCandidate (not selected)
        const overlapSolve = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [order1Id, order2Id], strategy: DEFAULT_STRATEGY },
        });
        expect(overlapSolve.statusCode).toBe(201);

        // Solve [order2] alone and select planD
        const ord2Solve = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [order2Id], strategy: DEFAULT_STRATEGY },
        });
        expect(ord2Solve.statusCode).toBe(201);
        const ord2Candidate = (ord2Solve.json().plans as LoadingPlanCandidate[])[0];
        const ord2Select = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${ord2Candidate.id}/select`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { expectedVersion: ord2Candidate.version },
        });
        expect(ord2Select.statusCode).toBe(200);
        const planD = ord2Select.json().plan as LoadingPlanCandidate;

        // Void order1's plans twice -> must NEVER release order2's units or unlock order2!
        const voidOrd1First = await app.inject({
          method: 'POST',
          url: `/api/v1/orders/${order1Id}/void-plans`,
          headers: { authorization: `Bearer ${plannerToken}` },
        });
        expect(voidOrd1First.statusCode).toBe(200);

        const voidOrd1Second = await app.inject({
          method: 'POST',
          url: `/api/v1/orders/${order1Id}/void-plans`,
          headers: { authorization: `Bearer ${plannerToken}` },
        });
        expect(voidOrd1Second.statusCode).toBe(200);

        const afterRepeatedVoid = await fetchOrderStates();
        const o1Row = afterRepeatedVoid.orders.find((o) => o.id === order1Id);
        const o2Row = afterRepeatedVoid.orders.find((o) => o.id === order2Id);
        expect(o1Row?.plan_status).toBe('VOIDED');
        expect(o2Row?.plan_status).toBe('SELECTED');

        const ord2UnitRows = afterRepeatedVoid.units.filter((u) => u.order_id === order2Id);
        expect(ord2UnitRows.every((u) => u.plan_status === 'PLANNED' && u.current_plan_id === planD.id)).toBe(true);
      } finally {
        await app.close();
      }
    }, 360_000);

    it('rejects selecting a candidate with unplaced units without mutating orders, plan versions, occupancy or outbound logs (R4-P0-4)', async () => {
      await resetState();
      const runner = createWorkerPackingRunner();
      const app = await buildApp({ env, pool: appPool, logger: false, packingRunner: runner });

      try {
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [order1Id, order2Id], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const plans = solveRes.json().plans as LoadingPlanCandidate[];
        const partialCandidate = plans.find(
          (p) =>
            p.unplacedCount === 0 &&
            p.containers.length >= 2 &&
            p.containers.every((c) => c.status !== 'VOIDED' && c.placements.length > 0),
        );
        expect(partialCandidate).toBeDefined();
        const fullCandidate = plans.find(
          (p) => p.id !== partialCandidate!.id && p.unplacedCount === 0,
        );
        expect(fullCandidate).toBeDefined();

        // Turn the stored candidate into one whose last container has been voided:
        // its pallets are no longer loaded into any effective container, so the plan
        // carries unplaced units and must not be selectable.
        type StoredContainer = {
          status?: string;
          placements: Array<{ unitId: string; [key: string]: unknown }>;
          [key: string]: unknown;
        };
        const stored = await withTenantTx(adminPool, orgId, async (client) => {
          const r = await client.query<{ containers_json: StoredContainer[] }>(
            'SELECT containers_json FROM loading_plans WHERE organization_id = $1 AND id = $2',
            [orgId, partialCandidate!.id],
          );
          return r.rows[0];
        });
        const containers = structuredClone(stored.containers_json);
        const voidedContainer = containers[containers.length - 1];
        voidedContainer.status = 'VOIDED';
        const removedUnitIds = voidedContainer.placements.map((p) => p.unitId);
        expect(removedUnitIds.length).toBeGreaterThan(0);
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query(
            `UPDATE loading_plans
             SET containers_json = $1::jsonb,
                 unplaced_count = $2,
                 unplaced_unit_ids = $3::text[]
             WHERE organization_id = $4 AND id = $5`,
            [JSON.stringify(containers), removedUnitIds.length, removedUnitIds, orgId, partialCandidate!.id],
          );
        });

        const snapshot = () =>
          withTenantTx(adminPool, orgId, async (client) => {
            const orders = await client.query(
              'SELECT id, plan_status, version FROM kd_orders WHERE organization_id = $1 ORDER BY id',
              [orgId],
            );
            const plan = await client.query(
              `SELECT plan_status, version, current_version_no, unplaced_count,
                      unplaced_unit_ids, containers_json
               FROM loading_plans WHERE organization_id = $1 AND id = $2`,
              [orgId, partialCandidate!.id],
            );
            const versions = await client.query(
              `SELECT version_no, change_type, metrics_json, containers_json, unplaced_unit_ids
               FROM loading_plan_versions
               WHERE organization_id = $1 AND plan_id = $2 ORDER BY version_no`,
              [orgId, partialCandidate!.id],
            );
            const units = await client.query(
              `SELECT id, plan_status, current_plan_id, current_container_id, version
               FROM loading_units WHERE organization_id = $1 ORDER BY id`,
              [orgId],
            );
            const outbound = await client.query(
              `SELECT id, biz_type, biz_ref_no, send_status
               FROM esb_outbound_logs WHERE organization_id = $1 ORDER BY id`,
              [orgId],
            );
            const audits = await client.query(
              `SELECT id, action, resource_type, resource_id
               FROM audit_logs WHERE organization_id = $1 ORDER BY id`,
              [orgId],
            );
            return {
              orders: orders.rows,
              plan: plan.rows[0],
              versions: versions.rows,
              units: units.rows,
              outbound: outbound.rows,
              audits: audits.rows,
            };
          });

        const before = await snapshot();
        const rejectRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${partialCandidate!.id}/select`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { expectedVersion: partialCandidate!.version },
        });
        expect(rejectRes.statusCode).toBe(422);
        expect(rejectRes.json().error.code).toBe('UNPLACED_UNITS_REMAIN');
        expect(rejectRes.json().error.details).toEqual({
          unplacedCount: removedUnitIds.length,
          unplacedUnitIds: removedUnitIds,
        });
        const after = await snapshot();
        expect(after).toEqual(before);

        // A fully placed candidate can still be selected normally.
        const okRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${fullCandidate!.id}/select`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { expectedVersion: fullCandidate!.version },
        });
        expect(okRes.statusCode).toBe(200);
        const selected = okRes.json().plan as LoadingPlanCandidate;
        expect(selected.planStatus).toBe('SELECTED');
        expect(selected.unplacedCount).toBe(0);

        const states = await fetchOrderStates();
        expect(states.orders.every((o) => o.plan_status === 'SELECTED')).toBe(true);
        const placedUnitIds = new Set(
          selected.containers.flatMap((c) => c.placements.map((p) => p.unitId)),
        );
        expect(placedUnitIds.size).toBe(order1Units.length + order2Units.length);
        expect(
          states.units.every(
            (u) =>
              placedUnitIds.has(u.id) &&
              u.plan_status === 'PLANNED' &&
              u.current_plan_id === selected.id,
          ),
        ).toBe(true);
      } finally {
        await app.close();
      }
    }, 360_000);

    it('rolls back and retries void-plans with the full ordered order lock set when concurrent solve/select expands the affected order set (R10-P1-3)', async () => {
      const sortedOrderKeys = [
        `${orgId}:order:${order1Id}`,
        `${orgId}:order:${order2Id}`,
      ].sort();

      const runScenario = async (interleave: 'solve' | 'solve-select') => {
        await resetState();
        let pausePreLockRead = false;
        let recordEvents = false;
        const events: string[] = [];
        const preLockReadDone = createDeferred();
        const allowVoidContinue = createDeferred();

        const basePool = appPool as unknown as DbPool;
        const instrumentedPool: DbPool = {
          query: <T = Record<string, unknown>>(text: string, values?: unknown[]) =>
            basePool.query<T>(text, values),
          async connect(): Promise<DbClient> {
            const client = await basePool.connect();
            return {
              async query<T = Record<string, unknown>>(text: string, values?: unknown[]) {
                const normalized = text.replace(/\s+/g, ' ').trim();
                if (recordEvents) {
                  if (normalized.startsWith('SELECT pg_advisory_xact_lock')) {
                    events.push(`lock:${String(values?.[0])}`);
                  } else if (normalized === 'ROLLBACK') {
                    events.push('rollback');
                  }
                }
                const res = await client.query<T>(text, values);
                if (
                  pausePreLockRead &&
                  normalized.startsWith('SELECT id, order_ids FROM loading_plans')
                ) {
                  pausePreLockRead = false;
                  preLockReadDone.resolve();
                  await allowVoidContinue.promise;
                }
                return res;
              },
              release() {
                client.release();
              },
            };
          },
          end: () => basePool.end?.() ?? Promise.resolve(),
        };

        const app = await buildApp({
          env,
          pool: instrumentedPool,
          logger: false,
          packingRunner: createWorkerPackingRunner(),
        });
        const headers = { authorization: `Bearer ${plannerToken}` };
        const countOutbound = async (bizType: string) =>
          withTenantTx(adminPool, orgId, async (client) => {
            const res = await client.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM esb_outbound_logs
               WHERE organization_id = $1 AND biz_type = $2`,
              [orgId, bizType],
            );
            return Number(res.rows[0]?.cnt ?? 0);
          });
        try {
          pausePreLockRead = true;
          const voidPromise = app.inject({
            method: 'POST',
            url: `/api/v1/orders/${encodeURIComponent(order1Id)}/void-plans`,
            headers,
          });
          await preLockReadDone.promise;

          // While void-plans is paused after its pre-lock snapshot (which saw only
          // order1), a concurrent solve — optionally followed by select — commits
          // a plan spanning order1 and order2, expanding the affected order set.
          const solveRes = await app.inject({
            method: 'POST',
            url: '/api/v1/plans/solve',
            headers,
            payload: { orderIds: [order1Id, order2Id], strategy: DEFAULT_STRATEGY },
          });
          expect(solveRes.statusCode).toBe(201);
          const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
          expect(solvedPlans.length).toBeGreaterThan(0);

          if (interleave === 'solve-select') {
            const selectable =
              solvedPlans.find((p) => p.containers.length === 2 && p.unplacedCount === 0) ??
              solvedPlans.find((p) => p.containers.length >= 2) ??
              solvedPlans[0];
            const selectRes = await app.inject({
              method: 'POST',
              url: `/api/v1/plans/${encodeURIComponent(selectable.id)}/select`,
              headers,
              payload: { expectedVersion: selectable.version },
            });
            expect(selectRes.statusCode).toBe(200);
            const selectedStates = await fetchOrderStates();
            expect(selectedStates.orders.every((o) => o.plan_status === 'SELECTED')).toBe(true);
          }

          const outboundBeforeVoid = await countOutbound('PLAN_VOIDED');
          events.length = 0;
          recordEvents = true;
          allowVoidContinue.resolve();
          const voidRes = await voidPromise;
          expect(voidRes.statusCode).toBe(200);

          // First attempt locked only order1 from the pre-lock snapshot; after seeing
          // the expanded plan it must roll back and re-acquire both orders in order.
          expect(events).toEqual([
            `lock:${sortedOrderKeys[0]}`,
            'rollback',
            `lock:${sortedOrderKeys[0]}`,
            `lock:${sortedOrderKeys[1]}`,
          ]);

          const states = await fetchOrderStates();
          expect(states.orders.every((o) => o.plan_status === 'VOIDED')).toBe(true);
          expect(
            states.units.every(
              (u) =>
                u.plan_status === 'UNPLANNED' &&
                u.current_plan_id === null &&
                u.current_container_id === null,
            ),
          ).toBe(true);

          const db = await withTenantTx(adminPool, orgId, async (client) => {
            const planRows = await client.query<{ id: string; plan_status: string }>(
              'SELECT id, plan_status FROM loading_plans WHERE organization_id = $1 ORDER BY id',
              [orgId],
            );
            return planRows.rows;
          });
          expect(db.map((p) => p.id).sort()).toEqual(solvedPlans.map((p) => p.id).sort());
          expect(db.every((p) => p.plan_status === 'VOIDED')).toBe(true);
          expect(await countOutbound('PLAN_VOIDED')).toBe(outboundBeforeVoid + 1);
        } finally {
          allowVoidContinue.resolve();
          await app.close();
        }
      };

      await runScenario('solve');
      await runScenario('solve-select');
    }, 360_000);

    it('persists no-op semantics for repeated/mixed container void and keeps SELECT snapshots under max_plan_versions=1 trimming (P1-2, live PostgreSQL)', async () => {
      await resetState();
      await setMaxPlanVersions(20);
      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
      const headers = { authorization: `Bearer ${plannerToken}` };

      try {
        const solvePlanWithTwoContainers = async () => {
          const solveRes = await app.inject({
            method: 'POST',
            url: '/api/v1/plans/solve',
            headers,
            payload: { orderIds: [order1Id, order2Id], strategy: DEFAULT_STRATEGY },
          });
          expect(solveRes.statusCode).toBe(201);
          const candidates = solveRes.json().plans as LoadingPlanCandidate[];
          const candidate =
            candidates.find((p) => p.unplacedCount === 0 && p.containers.length === 2) ??
            candidates.find((p) => p.unplacedCount === 0 && p.containers.length >= 2);
          expect(candidate).toBeDefined();
          const selectRes = await app.inject({
            method: 'POST',
            url: `/api/v1/plans/${candidate!.id}/select`,
            headers,
            payload: { expectedVersion: candidate!.version },
          });
          expect(selectRes.statusCode).toBe(200);
          const selected = selectRes.json().plan as LoadingPlanCandidate;
          expect(selected.planStatus).toBe('SELECTED');
          return selected;
        };

        // 1) Repeated and mixed voids of already-VOIDED containers must not write
        //    a VOID snapshot, audit log, ESB outbound log or bump the persisted version.
        const selected1 = await solvePlanWithTwoContainers();
        expect(
          (await fetchPlanVersionRows(selected1.id)).map((v) => `${v.version_no}:${v.change_type}`),
        ).toEqual(['1:INITIAL_SOLVE', '2:SELECT']);

        const [firstCtn, secondCtn] = selected1.containers;
        expect(secondCtn).toBeDefined();
        const logsBeforeFirstVoid = await countVoidLogs();

        const voidFirstRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${selected1.id}/void-containers`,
          headers,
          payload: { containerIds: [firstCtn.id], expectedVersion: selected1.version! },
        });
        expect(voidFirstRes.statusCode).toBe(200);
        const afterFirstVoid = voidFirstRes.json().plan as LoadingPlanCandidate;
        expect(afterFirstVoid.planStatus).toBe('PARTIAL_VOID');
        expect(afterFirstVoid.version).toBe(selected1.version! + 1);

        const rowsAfterFirstVoid = await fetchPlanVersionRows(selected1.id);
        expect(rowsAfterFirstVoid.map((v) => `${v.version_no}:${v.change_type}`)).toEqual([
          '1:INITIAL_SOLVE',
          '2:SELECT',
          '3:VOID',
        ]);
        expect(rowsAfterFirstVoid[2].change_summary).toContain('作废 1 个集装箱');
        expect(rowsAfterFirstVoid[2].change_summary).toContain(
          `释放 ${firstCtn.placements.length} 托`,
        );
        expect(
          rowsAfterFirstVoid[2].containers_json.find((c) => c.id === firstCtn.id)?.status,
        ).toBe('VOIDED');
        expect(
          rowsAfterFirstVoid[2].containers_json.find((c) => c.id === secondCtn.id)?.status,
        ).not.toBe('VOIDED');
        expect(await countVoidLogs()).toEqual({
          audit: logsBeforeFirstVoid.audit + 1,
          esb: logsBeforeFirstVoid.esb + 1,
        });

        // Repeating the same container void is a persistent no-op.
        const repeatFirstRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${selected1.id}/void-containers`,
          headers,
          payload: { containerIds: [firstCtn.id], expectedVersion: afterFirstVoid.version },
        });
        expect(repeatFirstRes.statusCode).toBe(200);
        const repeatFirstPlan = repeatFirstRes.json().plan as LoadingPlanCandidate;
        expect(repeatFirstPlan.version).toBe(afterFirstVoid.version);
        expect(repeatFirstPlan.currentVersionNo).toBe(afterFirstVoid.currentVersionNo);
        expect(repeatFirstPlan.planStatus).toBe('PARTIAL_VOID');
        expect(
          (await fetchPlanVersionRows(selected1.id)).map((v) => `${v.version_no}:${v.change_type}`),
        ).toEqual(['1:INITIAL_SOLVE', '2:SELECT', '3:VOID']);
        expect(await countVoidLogs()).toEqual({
          audit: logsBeforeFirstVoid.audit + 1,
          esb: logsBeforeFirstVoid.esb + 1,
        });
        const persistedAfterRepeat = await fetchPlanPersistedState(selected1.id);
        expect(persistedAfterRepeat.version).toBe(afterFirstVoid.version);
        expect(persistedAfterRepeat.current_version_no).toBe(afterFirstVoid.currentVersionNo);

        // Mixing an already-VOIDED container with a new one writes exactly one VOID
        // snapshot that counts only the newly voided container and its released pallets.
        const voidMixedRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${selected1.id}/void-containers`,
          headers,
          payload: {
            containerIds: [firstCtn.id, secondCtn.id],
            expectedVersion: repeatFirstPlan.version,
          },
        });
        expect(voidMixedRes.statusCode).toBe(200);
        const afterMixedVoid = voidMixedRes.json().plan as LoadingPlanCandidate;
        expect(afterMixedVoid.version).toBe(repeatFirstPlan.version! + 1);

        const rowsAfterMixedVoid = await fetchPlanVersionRows(selected1.id);
        expect(rowsAfterMixedVoid.map((v) => `${v.version_no}:${v.change_type}`)).toEqual([
          '1:INITIAL_SOLVE',
          '2:SELECT',
          '3:VOID',
          '4:VOID',
        ]);
        expect(rowsAfterMixedVoid[3].change_summary).toContain('作废 1 个集装箱');
        expect(rowsAfterMixedVoid[3].change_summary).toContain(
          `释放 ${secondCtn.placements.length} 托`,
        );
        expect(rowsAfterMixedVoid[3].containers_json.filter((c) => c.status === 'VOIDED')).toHaveLength(
          2,
        );
        expect(await countVoidLogs()).toEqual({
          audit: logsBeforeFirstVoid.audit + 2,
          esb: logsBeforeFirstVoid.esb + 2,
        });

        const repeatMixedRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${selected1.id}/void-containers`,
          headers,
          payload: {
            containerIds: [firstCtn.id, secondCtn.id],
            expectedVersion: afterMixedVoid.version,
          },
        });
        expect(repeatMixedRes.statusCode).toBe(200);
        expect((repeatMixedRes.json().plan as LoadingPlanCandidate).version).toBe(
          afterMixedVoid.version,
        );
        expect(
          (await fetchPlanVersionRows(selected1.id)).map((v) => `${v.version_no}:${v.change_type}`),
        ).toEqual(['1:INITIAL_SOLVE', '2:SELECT', '3:VOID', '4:VOID']);
        expect(await countVoidLogs()).toEqual({
          audit: logsBeforeFirstVoid.audit + 2,
          esb: logsBeforeFirstVoid.esb + 2,
        });

        // 2) Low retention (max_plan_versions = 1) exercises real SQL trimming:
        //    the INITIAL_SOLVE row is dropped, the SELECT snapshot survives, and the
        //    latest VOID row is retained across repeated trims.
        await resetState();
        await setMaxPlanVersions(20);
        const selected2 = await solvePlanWithTwoContainers();
        expect(
          (await fetchPlanVersionRows(selected2.id)).map((v) => `${v.version_no}:${v.change_type}`),
        ).toEqual(['1:INITIAL_SOLVE', '2:SELECT']);

        await setMaxPlanVersions(1);
        const activeContainers = selected2.containers.filter((c) => c.status !== 'VOIDED');
        expect(activeContainers.length).toBeGreaterThanOrEqual(2);
        const lastCtn = activeContainers[activeContainers.length - 1];
        const earlierCtns = activeContainers.slice(0, -1);
        const logsBeforePrefix = await countVoidLogs();

        const voidPrefixRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${selected2.id}/void-containers`,
          headers,
          payload: {
            containerIds: earlierCtns.map((c) => c.id),
            expectedVersion: selected2.version!,
          },
        });
        expect(voidPrefixRes.statusCode).toBe(200);
        const prefixPlan = voidPrefixRes.json().plan as LoadingPlanCandidate;
        expect(prefixPlan.planStatus).toBe('PARTIAL_VOID');
        expect(prefixPlan.version).toBe(selected2.version! + 1);

        const rowsAfterPrefix = await fetchPlanVersionRows(selected2.id);
        expect(rowsAfterPrefix.map((v) => `${v.version_no}:${v.change_type}`)).toEqual([
          '2:SELECT',
          '3:VOID',
        ]);
        // The SELECT snapshot row still carries its full layout payload.
        expect(rowsAfterPrefix[0].containers_json).toHaveLength(selected2.containers.length);
        expect(
          rowsAfterPrefix[0].containers_json.flatMap((c) => c.placements).length,
        ).toBe(selected2.containers.flatMap((c) => c.placements).length);
        expect(await countVoidLogs()).toEqual({
          audit: logsBeforePrefix.audit + 1,
          esb: logsBeforePrefix.esb + 1,
        });

        const voidLastRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${selected2.id}/void-containers`,
          headers,
          payload: { containerIds: [lastCtn.id], expectedVersion: prefixPlan.version! },
        });
        expect(voidLastRes.statusCode).toBe(200);
        const voidedPlan = voidLastRes.json().plan as LoadingPlanCandidate;
        expect(voidedPlan.planStatus).toBe('VOIDED');
        expect(voidedPlan.version).toBe(prefixPlan.version! + 1);

        // Second trim drops the older VOID row (v3) while keeping SELECT (v2) and the
        // latest VOID (v4).
        const rowsAfterLast = await fetchPlanVersionRows(selected2.id);
        expect(rowsAfterLast.map((v) => `${v.version_no}:${v.change_type}`)).toEqual([
          '2:SELECT',
          '4:VOID',
        ]);
        expect(rowsAfterLast[0].containers_json).toHaveLength(selected2.containers.length);
        expect(await countVoidLogs()).toEqual({
          audit: logsBeforePrefix.audit + 2,
          esb: logsBeforePrefix.esb + 2,
        });

        const repeatLastRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${selected2.id}/void-containers`,
          headers,
          payload: { containerIds: [lastCtn.id], expectedVersion: voidedPlan.version! },
        });
        expect(repeatLastRes.statusCode).toBe(200);
        expect((repeatLastRes.json().plan as LoadingPlanCandidate).version).toBe(voidedPlan.version);
        expect(
          (await fetchPlanVersionRows(selected2.id)).map(
            (v) => `${v.version_no}:${v.change_type}`,
          ),
        ).toEqual(['2:SELECT', '4:VOID']);
        expect(await countVoidLogs()).toEqual({
          audit: logsBeforePrefix.audit + 2,
          esb: logsBeforePrefix.esb + 2,
        });

        const persistedVoided = await fetchPlanPersistedState(selected2.id);
        expect(persistedVoided.plan_status).toBe('VOIDED');
        expect(persistedVoided.version).toBe(voidedPlan.version);
        expect(persistedVoided.current_version_no).toBe(voidedPlan.currentVersionNo);

        const releasedStates = await fetchOrderStates();
        expect(releasedStates.orders.every((o) => o.plan_status === 'VOIDED')).toBe(true);
        expect(
          releasedStates.units.every(
            (u) =>
              u.plan_status === 'UNPLANNED' &&
              u.current_plan_id === null &&
              u.current_container_id === null,
          ),
        ).toBe(true);
      } finally {
        await setMaxPlanVersions(20);
        await app.close();
      }
    }, 360_000);

    it('omits layout columns from the version summary endpoint while rollback restores the full snapshot (P1-3, live PostgreSQL)', async () => {
      await resetState();
      await setMaxPlanVersions(20);
      const capturedQueries: string[] = [];
      const basePool = appPool as unknown as DbPool;
      const instrumentedPool: DbPool = {
        query: <T = Record<string, unknown>>(text: string, values?: unknown[]) => {
          capturedQueries.push(text.replace(/\s+/g, ' ').trim());
          return basePool.query<T>(text, values);
        },
        async connect(): Promise<DbClient> {
          const client = await basePool.connect();
          return {
            async query<T = Record<string, unknown>>(text: string, values?: unknown[]) {
              capturedQueries.push(text.replace(/\s+/g, ' ').trim());
              return client.query<T>(text, values);
            },
            release() {
              client.release();
            },
          };
        },
        end: () => basePool.end?.() ?? Promise.resolve(),
      };
      const app = await buildApp({
        env,
        pool: instrumentedPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
      const headers = { authorization: `Bearer ${plannerToken}` };

      try {
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [order1Id, order2Id], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const candidates = solveRes.json().plans as LoadingPlanCandidate[];
        const candidate =
          candidates.find((p) => p.containers.length > 0 && p.unplacedCount === 0) ?? candidates[0];
        expect(candidate).toBeDefined();
        expect(candidate.containers.length).toBeGreaterThan(0);
        const candidatePlacements = candidate.containers.flatMap((c) => c.placements);
        expect(candidatePlacements.length).toBeGreaterThan(0);

        // Create v2 (EDIT_3D) so the version list contains multiple metadata rows.
        const saveDraftRes = await app.inject({
          method: 'PUT',
          url: `/api/v1/plans/${candidate.id}/draft`,
          headers,
          payload: {
            containers: JSON.parse(JSON.stringify(candidate.containers)),
            changeSummary: 'P1-3 实库摘要查询回归',
            expectedVersion: candidate.version,
          },
        });
        expect(saveDraftRes.statusCode).toBe(200);
        const savedPlan = saveDraftRes.json().plan as LoadingPlanCandidate;
        expect(savedPlan.currentVersionNo).toBe(candidate.version! + 1);

        const dbRowsBefore = await fetchPlanVersionRows(candidate.id);
        expect(dbRowsBefore.length).toBe(2);
        expect(
          dbRowsBefore.map((v) => `${v.version_no}:${v.change_type}`),
        ).toEqual(['1:INITIAL_SOLVE', '2:EDIT_3D']);
        expect(dbRowsBefore.every((v) => v.containers_json.length > 0)).toBe(true);

        // Summary list: metadata only in both the SQL projection and the API response.
        capturedQueries.length = 0;
        const versionsRes = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${candidate.id}/versions`,
          headers,
        });
        expect(versionsRes.statusCode).toBe(200);
        const versions = versionsRes.json().versions as Array<Record<string, unknown>>;
        expect(versions).toHaveLength(2);

        const summaryQuery = capturedQueries.find(
          (q) => q.includes('FROM loading_plan_versions') && q.includes('ORDER BY version_no DESC'),
        );
        expect(summaryQuery).toBeDefined();
        expect(summaryQuery).not.toContain('containers_json');
        expect(summaryQuery).not.toContain('unplaced_unit_ids');
        for (const column of [
          'id',
          'plan_id',
          'version_no',
          'change_type',
          'change_summary',
          'metrics_json',
          'created_by_name',
          'created_at',
        ]) {
          expect(summaryQuery).toContain(column);
        }
        for (const v of versions) {
          expect(Object.keys(v).sort()).toEqual(
            [
              'changeSummary',
              'changeType',
              'createdAt',
              'createdByName',
              'id',
              'metrics',
              'planId',
              'versionNo',
            ].sort(),
          );
          expect(v).not.toHaveProperty('containers');
          expect(v).not.toHaveProperty('containersJson');
          expect(v).not.toHaveProperty('containers_json');
          expect(v).not.toHaveProperty('unplacedUnitIds');
          expect(v).not.toHaveProperty('unplaced_unit_ids');
        }

        // Rollback must read the full snapshot columns and restore the v1 layout.
        capturedQueries.length = 0;
        const rollbackRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${candidate.id}/versions/1/rollback`,
          headers,
          payload: { expectedVersion: savedPlan.version },
        });
        expect(rollbackRes.statusCode).toBe(200);

        const rollbackSnapshotQuery = capturedQueries.find(
          (q) => q.includes('FROM loading_plan_versions') && q.includes('version_no = $3'),
        );
        expect(rollbackSnapshotQuery).toBeDefined();
        expect(rollbackSnapshotQuery).toContain('containers_json');
        expect(rollbackSnapshotQuery).toContain('unplaced_unit_ids');

        const restoredPlan = rollbackRes.json().plan as LoadingPlanCandidate;
        expect(restoredPlan.currentVersionNo).toBe(savedPlan.currentVersionNo! + 1);
        expect(restoredPlan.containers.map((c) => c.id)).toEqual(
          candidate.containers.map((c) => c.id),
        );
        expect(restoredPlan.containers.map((c) => c.placements.length)).toEqual(
          candidate.containers.map((c) => c.placements.length),
        );
        const placementShape = (containers: LoadingPlanCandidate['containers']) =>
          containers
            .flatMap((c) => c.placements)
            .map((p) => ({
              unitId: p.unitId,
              posXMm: p.posXMm,
              posYMm: p.posYMm,
              posZMm: p.posZMm,
              rotated90: p.rotated90,
            }));
        expect(placementShape(restoredPlan.containers)).toEqual(
          placementShape(candidate.containers),
        );
        expect(restoredPlan.unplacedUnitIds).toEqual(candidate.unplacedUnitIds);

        // Persisted in PostgreSQL: new ROLLBACK snapshot and the plan row carry full layout.
        const dbRowsAfter = await fetchPlanVersionRows(candidate.id);
        expect(dbRowsAfter.map((v) => `${v.version_no}:${v.change_type}`)).toEqual([
          '1:INITIAL_SOLVE',
          '2:EDIT_3D',
          '3:ROLLBACK',
        ]);
        const rollbackRow = dbRowsAfter[2];
        expect(rollbackRow.containers_json.map((c) => c.id)).toEqual(
          candidate.containers.map((c) => c.id),
        );
        expect(
          new Set(
            rollbackRow.containers_json.flatMap((c) => c.placements.map((p) => p.unitId)),
          ),
        ).toEqual(new Set(candidatePlacements.map((p) => p.unitId)));
        expect(rollbackRow.unplaced_unit_ids).toEqual(candidate.unplacedUnitIds);

        const persistedPlan = await fetchPlanPersistedState(candidate.id);
        expect(persistedPlan.current_version_no).toBe(restoredPlan.currentVersionNo);
        expect(persistedPlan.containers_json.map((c) => c.id)).toEqual(
          candidate.containers.map((c) => c.id),
        );
        expect(persistedPlan.unplaced_unit_ids).toEqual(candidate.unplacedUnitIds);
      } finally {
        await app.close();
      }
    }, 360_000);
  },
);
