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
    }, 180_000);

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
    }, 180_000);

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
    }, 120_000);
  },
);
