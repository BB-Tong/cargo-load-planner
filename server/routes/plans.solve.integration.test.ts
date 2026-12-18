import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_STRATEGY, SEED_CONTAINERS, SEED_LOADING_RULE, SEED_OCEAN_RULES, SEED_REPACK_CONFIG } from '../../src/smartpack/seedData';
import type { LoadingPlanCandidate } from '../../src/smartpack/types';
import { buildApp } from '../app';
import { signAccessToken } from '../auth/jwt';
import { loadEnv } from '../config/env';
import { runMigrations } from '../db/migrate';
import { createPool, withTenantTx, withTx, type DbClient, type DbPool } from '../db/pool';
import { createWorkerPackingRunner, type PackingRunner } from '../services/packingWorker';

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
  'Live PostgreSQL solve_tasks write authority & mutual exclusion (R2-P0-6)',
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
    const orderIds: string[] = [];

    beforeAll(async () => {
      await runMigrations(adminPool);
      const suffix = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      orgId = await withTx(adminPool, async (client) => {
        const res = await client.query<{ id: string }>(
          'INSERT INTO organizations (code, name) VALUES ($1, $2) RETURNING id',
          [`SOLVE_ORG_${suffix}`, 'Solve Concurrency Org'],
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
          [orgId, `planner_solve_${suffix}`, '算柜测试计划员', 'scrypt$test$00'],
        );
        plannerId = uRes.rows[0].id;

        for (const idx of [1, 2, 3]) {
          const oid = `${orgId}:ord-${idx}`;
          const oNo = `PG-SOLVE-${suffix}-${idx}`;
          orderIds.push(oid);
          await client.query(
            `INSERT INTO kd_orders (
               id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
               brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
               vehicle_model, set_qty, etd_date, plan_status
             ) VALUES ($1,$2,$3,$4,$5,$6,'GAC_AION','SKD','KH','柬埔寨','*','AION Y',20,'2026-12-30','UNPLANNED')`,
            [oid, orgId, oNo, `OB-${idx}`, `PB-${idx}`, `SB-${idx}`],
          );
          const uid = `${orgId}:unit-${idx}`;
          await client.query(
            `INSERT INTO loading_units (
               id, organization_id, order_id, order_no, brand_code, unit_code, unit_name,
               part_summary, length_mm, width_mm, height_mm, gross_weight_kg,
               bearing_level, bearing_source, allow_yaw_90, allow_side_lying, load_priority, is_hazmat
             ) VALUES ($1,$2,$3,$4,'GAC_AION',$5,'测试托盘','部件',1200,1000,900,600,'A','MANUAL',TRUE,FALSE,1,FALSE)`,
            [uid, orgId, oid, oNo, `PLT-PG-${idx}`],
          );
          await client.query(
            `INSERT INTO kd_order_items (
               id, organization_id, order_id, brand_code, line_no, part_no, part_name,
               req_qty, packed_qty, pallet_no, loading_unit_id, with_rack_flag, bearing_level, is_hazmat
             ) VALUES ($1,$2,$3,'GAC_AION','10',$4,'测试托盘',1,1,$4,$5,FALSE,'A',FALSE)`,
            [`${orgId}:item-${idx}`, orgId, oid, `PLT-PG-${idx}`, uid],
          );
        }
      });

      plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: `planner_solve_${suffix}` },
        env.JWT_SECRET,
      );
    });

    afterAll(async () => {
      if (orgId) {
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query('DELETE FROM loading_plans WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM solve_tasks WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM kd_orders WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM ocean_dest_rules WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM container_type_specs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM org_rule_configs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM audit_logs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM esb_outbound_logs WHERE organization_id = $1', [orgId]);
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

    async function resetOrderState(targetOrderIds: string[]) {
      await withTenantTx(adminPool, orgId, async (client) => {
        await client.query('DELETE FROM loading_plans WHERE organization_id = $1', [orgId]);
        await client.query('DELETE FROM solve_tasks WHERE organization_id = $1', [orgId]);
        await client.query(
          `UPDATE kd_orders SET plan_status = 'UNPLANNED', version = 1 WHERE organization_id = $1 AND id = ANY($2::text[])`,
          [orgId, targetOrderIds],
        );
        await client.query(
          `UPDATE loading_units SET plan_status = 'UNPLANNED', current_plan_id = NULL, current_container_id = NULL WHERE organization_id = $1 AND order_id = ANY($2::text[])`,
          [orgId, targetOrderIds],
        );
      });
    }

    async function deleteAddedUnits(unitIds: string[]) {
      if (unitIds.length === 0) return;
      await withTenantTx(adminPool, orgId, async (client) => {
        await client.query('DELETE FROM kd_order_items WHERE loading_unit_id = ANY($1::text[])', [
          unitIds,
        ]);
        await client.query('DELETE FROM loading_units WHERE id = ANY($1::text[])', [unitIds]);
      });
    }

    async function addPalletViaApi(
      app: Awaited<ReturnType<typeof buildApp>>,
      headers: { authorization: string },
      orderId: string,
      unitCode: string,
    ): Promise<string> {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/orders/${encodeURIComponent(orderId)}/units`,
        headers,
        payload: {
          unitCode,
          unitName: '运行期新增托盘',
          lengthMm: 1200,
          widthMm: 1000,
          heightMm: 900,
          grossWeightKg: 500,
          bearingLevel: 'A',
        },
      });
      expect(res.statusCode).toBe(201);
      return res.json().unit.id as string;
    }

    async function createPackEngToken(tag: string): Promise<{ token: string; userId: string }> {
      const suffix = `${tag}_${crypto.randomBytes(3).toString('hex')}`;
      const userId = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{ id: string }>(
          `INSERT INTO users (
             organization_id, username, display_name, password_hash,
             role_code, allowed_brands, status, must_change_password
           ) VALUES ($1, $2, '规则联调工程师', 'scrypt$test$00', 'PACK_ENG', ARRAY['GAC_AION']::TEXT[], 'ACTIVE', FALSE)
           RETURNING id`,
          [orgId, `pack_eng_${suffix}`],
        );
        return res.rows[0].id;
      });
      const token = await signAccessToken(
        { sub: userId, orgId, role: 'PACK_ENG', username: `pack_eng_${suffix}` },
        env.JWT_SECRET,
      );
      return { token, userId };
    }

    async function loadRepackSnapshot(planId: string, planNo?: string) {
      return withTenantTx(appPool, orgId, async (client) => {
        const planRow = (
          await client.query<{ plan_status: string; version: number; current_version_no: number }>(
            'SELECT plan_status, version, current_version_no FROM loading_plans WHERE id = $1 AND organization_id = $2',
            [planId, orgId],
          )
        ).rows[0];
        const versions = (
          await client.query<{ cnt: string }>(
            'SELECT COUNT(*)::text AS cnt FROM loading_plan_versions WHERE organization_id = $1 AND plan_id = $2',
            [orgId, planId],
          )
        ).rows[0];
        const orderRow = (
          await client.query<{ plan_status: string }>(
            'SELECT plan_status FROM kd_orders WHERE id = $1 AND organization_id = $2',
            [orderIds[0], orgId],
          )
        ).rows[0];
        const unitRow = (
          await client.query<{ plan_status: string; current_plan_id: string | null }>(
            `SELECT plan_status, current_plan_id FROM loading_units
             WHERE organization_id = $1 AND order_id = $2 ORDER BY id ASC LIMIT 1`,
            [orgId, orderIds[0]],
          )
        ).rows[0];
        const outbound = (
          await client.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM esb_outbound_logs
             WHERE organization_id = $1 AND biz_type = 'PLAN_SELECTED'
               AND ($2::text IS NULL OR biz_ref_no = $2)`,
            [orgId, planNo ?? null],
          )
        ).rows[0];
        return {
          planStatus: planRow?.plan_status,
          version: planRow?.version,
          currentVersionNo: planRow?.current_version_no,
          versions: Number(versions?.cnt ?? 0),
          orderStatus: orderRow?.plan_status,
          unitStatus: unitRow?.plan_status,
          unitCurrentPlanId: unitRow?.current_plan_id ?? null,
          outboundCount: Number(outbound?.cnt ?? 0),
        };
      });
    }

    it('enforces overlapping-batch lock, stale task superseding, and solve vs repack-order mutual exclusion in PostgreSQL', async () => {
      await resetOrderState(orderIds);
      const realRunner = createWorkerPackingRunner();

      let mode: 'passthrough' | 'gate-next' = 'passthrough';
      let paused = createDeferred();
      let gate = createDeferred();

      const runner: PackingRunner = {
        async solveBatch3(params, timeoutMs) {
          if (mode === 'gate-next') {
            mode = 'passthrough';
            paused.resolve();
            await gate.promise;
          }
          return realRunner.solveBatch3(params, timeoutMs);
        },
        repackSingle: realRunner.repackSingle,
      };

      const app = await buildApp({ env, pool: appPool, logger: false, packingRunner: runner });
      try {
        // 1. Overlapping batch [ord1, ord2] vs [ord2, ord3] -> second rejected with 409 SOLVE_ALREADY_RUNNING
        mode = 'gate-next';
        paused = createDeferred();
        gate = createDeferred();
        const batch1Promise = app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [orderIds[0], orderIds[1]], strategy: DEFAULT_STRATEGY },
        });
        await paused.promise;

        const batch2Overlap = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [orderIds[1], orderIds[2]], strategy: DEFAULT_STRATEGY },
        });
        expect(batch2Overlap.statusCode).toBe(409);
        expect(batch2Overlap.json().error.code).toBe('SOLVE_ALREADY_RUNNING');

        gate.resolve();
        const batch1Res = await batch1Promise;
        expect(batch1Res.statusCode).toBe(201);

        // 2. Stale late solve task superseded by newer task -> FAILED task never flips to COMPLETED or writes plans
        await resetOrderState(orderIds);
        mode = 'gate-next';
        paused = createDeferred();
        gate = createDeferred();
        const stalePromise = app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        await paused.promise;

        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query(
            `UPDATE solve_tasks SET started_at = NOW() - INTERVAL '120 seconds' WHERE organization_id = $1 AND status = 'RUNNING'`,
            [orgId],
          );
        });

        const freshRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(freshRes.statusCode).toBe(201);
        const freshTaskNo = freshRes.json().taskNo as string;
        const freshPlans = freshRes.json().plans as LoadingPlanCandidate[];

        gate.resolve();
        const lateRes = await stalePromise;
        expect(lateRes.statusCode).toBe(409);
        expect(lateRes.json().error.code).toBe('SOLVE_TASK_SUPERSEDED');

        const pgCheck1 = await withTenantTx(appPool, orgId, async (client) => {
          const tRes = await client.query<{ task_no: string; status: string }>(
            'SELECT task_no, status FROM solve_tasks ORDER BY started_at ASC',
          );
          const pRes = await client.query<{ id: string; task_no: string }>(
            'SELECT id, task_no FROM loading_plans',
          );
          const vRes = await client.query<{ plan_id: string; version_no: number }>(
            'SELECT plan_id, version_no FROM loading_plan_versions',
          );
          return { tasks: tRes.rows, plans: pRes.rows, versions: vRes.rows };
        });
        expect(pgCheck1.tasks).toHaveLength(2);
        expect(pgCheck1.tasks[0].status).toBe('FAILED');
        expect(pgCheck1.tasks[1]).toEqual({ task_no: freshTaskNo, status: 'COMPLETED' });
        expect(pgCheck1.plans).toHaveLength(3);
        expect(pgCheck1.plans.every((p) => p.task_no === freshTaskNo)).toBe(true);
        expect(pgCheck1.versions).toHaveLength(3);

        // 3. Concurrent repack-order vs solve on same order -> mutual exclusion (409 SOLVE_ALREADY_RUNNING)
        mode = 'gate-next';
        paused = createDeferred();
        gate = createDeferred();
        const repackPromise = app.inject({
          method: 'POST',
          url: `/api/v1/plans/${freshPlans[0].id}/repack-order`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { expectedVersion: freshPlans[0].version },
        });
        await paused.promise;

        const concurrentSolve = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(concurrentSolve.statusCode).toBe(409);
        expect(concurrentSolve.json().error.code).toBe('SOLVE_ALREADY_RUNNING');

        gate.resolve();
        const repackRes = await repackPromise;
        expect(repackRes.statusCode).toBe(200);
        expect(repackRes.json().plan.version).toBe(2);

        const pgCheck2 = await withTenantTx(appPool, orgId, async (client) => {
          const tRes = await client.query<{ status: string }>(
            'SELECT status FROM solve_tasks ORDER BY started_at ASC',
          );
          const vRes = await client.query<{ version_no: number }>(
            'SELECT version_no FROM loading_plan_versions WHERE plan_id = $1 ORDER BY version_no ASC',
            [freshPlans[0].id],
          );
          return { statuses: tRes.rows.map((r) => r.status), versions: vRes.rows.map((r) => r.version_no) };
        });
        expect(pgCheck2.statuses).toEqual(['FAILED', 'COMPLETED', 'COMPLETED']);
        expect(pgCheck2.versions).toEqual([1, 2]);
      } finally {
        gate.resolve();
        await app.close();
      }
    }, 240_000);

    it('marks solve_tasks FAILED on post-worker DB failure and succeeds on retry in PostgreSQL', async () => {
      await resetOrderState(orderIds);
      const realRunner = createWorkerPackingRunner();

      let failOnce = true;
      const basePool: DbPool = appPool;
      const proxyPool: DbPool = {
        query: <T = Record<string, unknown>>(text: string, values?: unknown[]) =>
          basePool.query<T>(text, values),
        async connect() {
          const client = await basePool.connect();
          return {
            async query<T = Record<string, unknown>>(text: string, values?: unknown[]) {
              if (failOnce && text.includes('INSERT INTO loading_plans')) {
                failOnce = false;
                throw new Error('Injected PG persistence failure after worker');
              }
              return client.query<T>(text, values);
            },
            release() {
              client.release();
            },
          };
        },
        end: () => appPool.end(),
      };

      const app = await buildApp({ env, pool: proxyPool, logger: false, packingRunner: realRunner });
      try {
        const failRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(failRes.statusCode).toBe(500);

        const afterFail = await withTenantTx(appPool, orgId, async (client) => {
          const tRes = await client.query<{ status: string }>('SELECT status FROM solve_tasks');
          const pRes = await client.query('SELECT id FROM loading_plans');
          return { taskStatuses: tRes.rows.map((r) => r.status), planCount: pRes.rows.length };
        });
        expect(afterFail).toEqual({ taskStatuses: ['FAILED'], planCount: 0 });

        const retryRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(retryRes.statusCode).toBe(201);
        expect(retryRes.json().plans).toHaveLength(3);

        const afterRetry = await withTenantTx(appPool, orgId, async (client) => {
          const tRes = await client.query<{ status: string }>(
            'SELECT status FROM solve_tasks ORDER BY started_at ASC',
          );
          const pRes = await client.query('SELECT id FROM loading_plans');
          return { taskStatuses: tRes.rows.map((r) => r.status), planCount: pRes.rows.length };
        });
        expect(afterRetry).toEqual({ taskStatuses: ['FAILED', 'COMPLETED'], planCount: 3 });
      } finally {
        await app.close();
      }
    }, 240_000);

    it('rechecks order ownership after the worker and before selection (R3-P0-3)', async () => {
      await resetOrderState(orderIds);
      const batch = [orderIds[1], orderIds[0]];
      const headers = { authorization: `Bearer ${plannerToken}` };
      const realRunner = createWorkerPackingRunner();
      const paused = createDeferred();
      const resume = createDeferred();
      const app = await buildApp({
        env, pool: appPool, logger: false,
        packingRunner: {
          repackSingle: realRunner.repackSingle,
          async solveBatch3(params, timeoutMs) {
            const result = await realRunner.solveBatch3(params, timeoutMs);
            if (params.orders.length === batch.length && params.orders.every((o) => batch.includes(o.id))) {
              paused.resolve();
              await resume.promise;
            }
            return result;
          },
        },
      });
      const solve = (ids: string[]) => app.inject({
        method: 'POST', url: '/api/v1/plans/solve', headers,
        payload: { orderIds: ids, strategy: DEFAULT_STRATEGY },
      });
      const changeBrand = (id: string) => app.inject({
        method: 'PUT', url: `/api/v1/orders/${encodeURIComponent(id)}`, headers,
        payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
      });
      const snapshot = () => withTenantTx(appPool, orgId, async (client) => ({
        tasks: (await client.query('SELECT status, brand_code, order_ids FROM solve_tasks ORDER BY started_at')).rows,
        plans: (await client.query('SELECT brand_code, order_ids, plan_status, version FROM loading_plans')).rows,
        versions: (await client.query('SELECT brand_code, version_no FROM loading_plan_versions')).rows,
        orders: (await client.query(
          'SELECT brand_code, plan_status, version FROM kd_orders WHERE id = ANY($1::text[]) ORDER BY id', [batch],
        )).rows,
      }));
      try {
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query("UPDATE users SET allowed_brands = ARRAY['GAC_AION','GAC_TRUMPCHI'] WHERE id = $1", [plannerId]);
        });
        const empty = await app.inject({
          method: 'POST', url: '/api/v1/orders', headers,
          payload: {
            orderNo: 'PG-EMPTY', brandCode: 'GAC_AION', kdMode: 'SKD', destCountry: 'KH',
            vehicleModel: 'AION Y', setQty: 1, etdDate: '2026-12-30',
          },
        });
        expect(empty.statusCode).toBe(201);
        const emptyId = empty.json().order.id as string;
        const emptyBatch = await solve([orderIds[0], emptyId]);
        expect(emptyBatch.statusCode).toBe(400);
        expect(emptyBatch.json().error.code).toBe('NO_UNITS_TO_SOLVE');
        expect((await snapshot()).tasks).toHaveLength(0);
        expect((await changeBrand(emptyId)).statusCode).toBe(200);

        const pending = solve(batch);
        await Promise.race([
          paused.promise,
          pending.then((res) => { throw new Error(`Solve ended before worker gate: ${res.statusCode}`); }),
        ]);
        const blocked = await changeBrand(batch[0]);
        expect(blocked.statusCode).toBe(409);
        expect(blocked.json().error.code).toBe('ORDER_BRAND_CHANGE_FORBIDDEN');
        expect((await snapshot()).tasks).toEqual([{ status: 'RUNNING', brand_code: 'GAC_AION', order_ids: batch }]);

        // Simulate a competing legacy writer which did not take the application lock.
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query("UPDATE kd_orders SET brand_code = 'GAC_TRUMPCHI', version = version + 1 WHERE id = $1", [batch[0]]);
        });
        resume.resolve();
        const conflict = await pending;
        expect(conflict.statusCode).toBe(409);
        expect(conflict.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');
        expect(await snapshot()).toEqual({
          tasks: [{ status: 'FAILED', brand_code: 'GAC_AION', order_ids: batch }],
          plans: [], versions: [],
          orders: [
            { brand_code: 'GAC_AION', plan_status: 'UNPLANNED', version: 1 },
            { brand_code: 'GAC_TRUMPCHI', plan_status: 'UNPLANNED', version: 2 },
          ],
        });

        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query("UPDATE kd_orders SET brand_code = 'GAC_AION', version = version + 1 WHERE id = $1", [batch[0]]);
        });
        const retry = await solve(batch);
        expect(retry.statusCode).toBe(201);
        const saved = await snapshot();
        expect(saved.tasks.map((t) => t.status)).toEqual(['FAILED', 'COMPLETED']);
        expect(saved.plans).toEqual(Array(3).fill({
          brand_code: 'GAC_AION', order_ids: [...batch].sort(), plan_status: 'CANDIDATE', version: 1,
        }));
        expect(saved.versions).toEqual(Array(3).fill({ brand_code: 'GAC_AION', version_no: 1 }));

        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query("UPDATE kd_orders SET brand_code = 'GAC_TRUMPCHI', version = version + 1 WHERE id = $1", [batch[0]]);
        });
        const beforeSelect = await snapshot();
        const select = await app.inject({
          method: 'POST', url: `/api/v1/plans/${retry.json().plans[0].id}/select`, headers,
          payload: { expectedVersion: 1 },
        });
        expect(select.statusCode).toBe(422);
        expect(select.json().error.code).toBe('MIXED_BRAND_BATCH_FORBIDDEN');
        expect(await snapshot()).toEqual(beforeSelect);
      } finally {
        resume.resolve();
        await app.close();
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query("UPDATE users SET allowed_brands = ARRAY['GAC_AION'] WHERE id = $1", [plannerId]);
          await client.query("UPDATE kd_orders SET brand_code = 'GAC_AION' WHERE id = $1", [batch[0]]);
        });
      }
    }, 240_000);

    it('discards solve results when a participating pallet row changes during solve (R5-P0-4)', async () => {
      for (const change of ['weight', 'dimensions', 'unitCode'] as const) {
        await resetOrderState(orderIds);
        const realRunner = createWorkerPackingRunner();
        let paused = createDeferred();
        let resume = createDeferred();
        let gate = false;
        const app = await buildApp({
          env,
          pool: appPool,
          logger: false,
          packingRunner: {
            repackSingle: realRunner.repackSingle,
            async solveBatch3(params, timeoutMs) {
              const result = await realRunner.solveBatch3(params, timeoutMs);
              if (gate) {
                gate = false;
                paused.resolve();
                await resume.promise;
              }
              return result;
            },
          },
        });
        try {
          const headers = { authorization: `Bearer ${plannerToken}` };
          gate = true;
          paused = createDeferred();
          resume = createDeferred();
          const pending = app.inject({
            method: 'POST',
            url: '/api/v1/plans/solve',
            headers,
            payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
          });
          await paused.promise;

          const unit = await withTenantTx(appPool, orgId, async (client) => {
            const res = await client.query<{
              id: string;
              version: number;
              gross_weight_kg: number;
              length_mm: number;
              unit_code: string;
            }>(
              `SELECT id, version, gross_weight_kg, length_mm, unit_code
               FROM loading_units WHERE organization_id = $1 AND order_id = $2
               ORDER BY id ASC LIMIT 1`,
              [orgId, orderIds[0]],
            );
            return res.rows[0];
          });
          const patch =
            change === 'weight'
              ? { grossWeightKg: Number(unit.gross_weight_kg) + 100 }
              : change === 'dimensions'
                ? { lengthMm: Number(unit.length_mm) + 30 }
                : { unitCode: `${unit.unit_code}-X` };
          const updateRes = await app.inject({
            method: 'PUT',
            url: `/api/v1/units/${encodeURIComponent(unit.id)}`,
            headers,
            payload: { expectedVersion: unit.version, ...patch },
          });
          expect(updateRes.statusCode, change).toBe(200);
          expect(updateRes.json().unit.version, change).toBe(unit.version + 1);

          resume.resolve();
          const staleRes = await pending;
          expect(staleRes.statusCode, change).toBe(409);
          expect(staleRes.json().error.code, change).toBe('OPTIMISTIC_LOCK_CONFLICT');

          const pgState = await withTenantTx(appPool, orgId, async (client) => ({
            tasks: (await client.query<{ status: string }>(
              'SELECT status FROM solve_tasks WHERE organization_id = $1 ORDER BY started_at ASC',
              [orgId],
            )).rows.map((r) => r.status),
            plans: (await client.query('SELECT id FROM loading_plans WHERE organization_id = $1', [orgId])).rows.length,
            versions: (await client.query('SELECT id FROM loading_plan_versions WHERE organization_id = $1', [orgId])).rows.length,
          }));
          expect(pgState.tasks.at(-1), change).toBe('FAILED');
          expect(pgState.plans, change).toBe(0);
          expect(pgState.versions, change).toBe(0);
        } finally {
          resume.resolve();
          await app.close();
        }
      }
    }, 240_000);

    it('discards repack-order results when a participating pallet row changes during repack (R5-P0-4)', async () => {
      await resetOrderState(orderIds);
      const realRunner = createWorkerPackingRunner();
      let gate = false;
      let paused = createDeferred();
      let resume = createDeferred();
      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: {
          repackSingle: realRunner.repackSingle,
          async solveBatch3(params, timeoutMs) {
            const result = await realRunner.solveBatch3(params, timeoutMs);
            if (gate) {
              gate = false;
              paused.resolve();
              await resume.promise;
            }
            return result;
          },
        },
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
        expect(plan.version).toBe(1);
        const versionsBefore = await withTenantTx(appPool, orgId, async (client) =>
          (await client.query('SELECT id FROM loading_plan_versions WHERE organization_id = $1', [orgId])).rows.length,
        );

        gate = true;
        paused = createDeferred();
        resume = createDeferred();
        const pendingRepack = app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(plan.id)}/repack-order`,
          headers,
          payload: { expectedVersion: plan.version },
        });
        await paused.promise;

        const unit = await withTenantTx(appPool, orgId, async (client) => {
          const res = await client.query<{ id: string; version: number; gross_weight_kg: number }>(
            `SELECT id, version, gross_weight_kg FROM loading_units
             WHERE organization_id = $1 AND order_id = $2 ORDER BY id ASC LIMIT 1`,
            [orgId, orderIds[0]],
          );
          return res.rows[0];
        });
        const updateRes = await app.inject({
          method: 'PUT',
          url: `/api/v1/units/${encodeURIComponent(unit.id)}`,
          headers,
          payload: { expectedVersion: unit.version, grossWeightKg: Number(unit.gross_weight_kg) + 80 },
        });
        expect(updateRes.statusCode).toBe(200);

        resume.resolve();
        const staleRepack = await pendingRepack;
        expect(staleRepack.statusCode).toBe(409);
        expect(staleRepack.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');

        const pgState = await withTenantTx(appPool, orgId, async (client) => ({
          plan: (await client.query<{ version: number; current_version_no: number }>(
            'SELECT version, current_version_no FROM loading_plans WHERE id = $1 AND organization_id = $2',
            [plan.id, orgId],
          )).rows[0],
          versions: (await client.query('SELECT id FROM loading_plan_versions WHERE organization_id = $1', [orgId])).rows.length,
          lastTask: (await client.query<{ status: string }>(
            'SELECT status FROM solve_tasks WHERE organization_id = $1 ORDER BY started_at DESC LIMIT 1',
            [orgId],
          )).rows[0]?.status,
        }));
        expect(pgState.plan).toEqual({ version: 1, current_version_no: 1 });
        expect(pgState.versions).toBe(versionsBefore);
        expect(pgState.lastTask).toBe('FAILED');
      } finally {
        resume.resolve();
        await app.close();
      }
    }, 240_000);

    it('blocks stale unselected candidate steps.csv export and keeps selected snapshot export available (R5-P0-4)', async () => {
      await resetOrderState(orderIds);
      const realRunner = createWorkerPackingRunner();
      const app = await buildApp({ env, pool: appPool, logger: false, packingRunner: realRunner });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
        const candidate = solvedPlans.find((p) => p.containers[0]?.placements.length)!;
        const candidateCtn = candidate.containers[0];
        const candidateUnitId = candidateCtn.placements[0].unitId;

        const unit = await withTenantTx(appPool, orgId, async (client) => {
          const res = await client.query<{
            id: string;
            version: number;
            gross_weight_kg: number;
            plan_status: string;
          }>(
            'SELECT id, version, gross_weight_kg, plan_status FROM loading_units WHERE id = $1 AND organization_id = $2',
            [candidateUnitId, orgId],
          );
          return res.rows[0];
        });
        expect(unit.plan_status).toBe('UNPLANNED');
        const updateRes = await app.inject({
          method: 'PUT',
          url: `/api/v1/units/${encodeURIComponent(unit.id)}`,
          headers,
          payload: { expectedVersion: unit.version, grossWeightKg: Number(unit.gross_weight_kg) + 90 },
        });
        expect(updateRes.statusCode).toBe(200);
        const staleRes = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(candidate.id)}/containers/${encodeURIComponent(candidateCtn.id)}/steps.csv`,
          headers,
        });
        expect(staleRes.statusCode).toBe(409);
        expect(staleRes.json().error.code).toBe('STALE_PLAN_INPUTS');

        // Selected plan keeps exporting from its selected snapshot even if a pallet row
        // is modified behind the lock by a competing writer.
        await resetOrderState(orderIds);
        const solveRes2 = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes2.statusCode).toBe(201);
        const plans2 = solveRes2.json().plans as LoadingPlanCandidate[];
        const selectedCandidate =
          plans2.find((p) => p.isRecommended && p.unplacedCount === 0) ??
          plans2.find((p) => p.unplacedCount === 0 && p.containers.length > 0)!;
        const selectRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(selectedCandidate.id)}/select`,
          headers,
          payload: { expectedVersion: selectedCandidate.version },
        });
        expect(selectRes.statusCode).toBe(200);
        const selectedPlan = selectRes.json().plan as LoadingPlanCandidate;
        const selectedCtn = selectedPlan.containers.find((c) => c.status !== 'VOIDED')!;
        const selectedUnitId = selectedCtn.placements[0].unitId;
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query(
            `UPDATE loading_units SET unit_code = unit_code || '-SEL', version = version + 1
             WHERE id = $1 AND organization_id = $2`,
            [selectedUnitId, orgId],
          );
        });
        const selectedExport = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(selectedPlan.id)}/containers/${encodeURIComponent(selectedCtn.id)}/steps.csv`,
          headers,
        });
        expect(selectedExport.statusCode).toBe(200);
        expect(selectedExport.payload).toContain('SmartPack 装柜作业指导书');
      } finally {
        await app.close();
      }
    }, 240_000);

    it('keeps selected and partially-voided operational plans exportable after lowering the same-code door height (R6-P0-3)', async () => {
      const suffix = crypto.randomBytes(4).toString('hex');
      const orderId = `${orgId}:ord-snap-${suffix}`;
      const orderNo = `PG-SNAP-${suffix}`;
      const tallUnitIds = [`${orgId}:snap-u1-${suffix}`, `${orgId}:snap-u2-${suffix}`];
      const tallUnitCodes = [`PLT-SNAP-1-${suffix}`, `PLT-SNAP-2-${suffix}`];
      await withTenantTx(adminPool, orgId, async (client) => {
        await client.query(
          `INSERT INTO kd_orders (
             id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
             brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
             vehicle_model, set_qty, etd_date, plan_status
           ) VALUES ($1,$2,$3,$4,$5,$6,'GAC_AION','SKD','KH','柬埔寨','*','AION Y',20,'2026-12-30','UNPLANNED')`,
          [orderId, orgId, orderNo, `OB-SNAP-1-${suffix}`, `PB-SNAP-1-${suffix}`, `SB-SNAP-1-${suffix}`],
        );
        for (let i = 0; i < 2; i++) {
          await client.query(
            `INSERT INTO loading_units (
               id, organization_id, order_id, order_no, brand_code, unit_code, unit_name,
               part_summary, length_mm, width_mm, height_mm, gross_weight_kg,
               bearing_level, bearing_source, allow_yaw_90, allow_side_lying, load_priority, is_hazmat
             ) VALUES ($1,$2,$3,$4,'GAC_AION',$5,'门高快照测试托盘','部件',3000,2300,1300,3000,'A','MANUAL',TRUE,FALSE,1,FALSE)`,
            [tallUnitIds[i], orgId, orderId, orderNo, tallUnitCodes[i]],
          );
          await client.query(
            `INSERT INTO kd_order_items (
               id, organization_id, order_id, brand_code, line_no, part_no, part_name,
               req_qty, packed_qty, pallet_no, loading_unit_id, with_rack_flag, bearing_level, is_hazmat
             ) VALUES ($1,$2,$3,'GAC_AION','10',$4,'门高快照测试托盘',1,1,$4,$5,FALSE,'A',FALSE)`,
            [`${orgId}:snap-item-${i}-${suffix}`, orgId, orderId, tallUnitCodes[i], tallUnitIds[i]],
          );
        }
      });

      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: {
            orderIds: [orderId],
            strategy: { ...DEFAULT_STRATEGY, allowedContainerCodes: ['20GP'] },
          },
        });
        expect(solveRes.statusCode).toBe(201);
        const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
        const selectable =
          solvedPlans.find(
            (p) => p.unplacedCount === 0 && p.containers.length >= 2,
          ) ??
          solvedPlans.find((p) => p.unplacedCount === 0 && p.containers.length > 0)!;
        expect(selectable).toBeDefined();
        expect(selectable.containers.length).toBeGreaterThanOrEqual(2);

        const selectRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(selectable.id)}/select`,
          headers,
          payload: { expectedVersion: selectable.version },
        });
        expect(selectRes.statusCode).toBe(200);
        const selectedPlan = selectRes.json().plan as LoadingPlanCandidate;
        expect(selectedPlan.planStatus).toBe('SELECTED');
        expect(selectedPlan.containers).toHaveLength(selectable.containers.length);
        for (const container of selectedPlan.containers) {
          expect(container.placements.some((p) => p.sizeZMm === 1300)).toBe(true);
        }
        const activeContainer = selectedPlan.containers[0];
        const tallPlacement = activeContainer.placements.find((p) => p.sizeZMm === 1300)!;
        expect(tallPlacement).toBeDefined();

        // Lower the same-code container door height below the frozen pallet height.
        await withTenantTx(adminPool, orgId, async (client) => {
          const specRes = await client.query<{ spec_json: Record<string, unknown> }>(
            'SELECT spec_json FROM container_type_specs WHERE organization_id = $1 AND code = $2',
            [orgId, '20GP'],
          );
          const nextSpec = { ...specRes.rows[0].spec_json, doorHeightMm: 1200 };
          await client.query(
            `UPDATE container_type_specs
             SET spec_json = $1::jsonb, version = version + 1
             WHERE organization_id = $2 AND code = $3`,
            [JSON.stringify(nextSpec), orgId, '20GP'],
          );
        });

        // Selected operational plan still exports its 1,300 mm pallet from the frozen snapshot.
        const selectedExport = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(selectedPlan.id)}/containers/${encodeURIComponent(activeContainer.id)}/steps.csv`,
          headers,
        });
        expect(selectedExport.statusCode).toBe(200);
        expect(selectedExport.payload).toContain('SmartPack 装柜作业指导书');
        expect(selectedExport.payload).toContain(tallPlacement.unitCode);

        // An unselected sibling candidate is re-evaluated against the lowered current spec and blocked.
        const siblingCandidate = solvedPlans.find((p) => p.id !== selectable.id);
        if (siblingCandidate) {
          const siblingContainer = siblingCandidate.containers.find(
            (c) => c.status !== 'VOIDED' && c.placements.some((p) => p.sizeZMm === 1300),
          );
          if (siblingContainer) {
            const siblingExport = await app.inject({
              method: 'GET',
              url: `/api/v1/plans/${encodeURIComponent(siblingCandidate.id)}/containers/${encodeURIComponent(siblingContainer.id)}/steps.csv`,
              headers,
            });
            expect(siblingExport.statusCode).toBe(422);
            expect(['PHYSICAL_VALIDATION_FAILED', 'HARD_CONSTRAINT_FAILED']).toContain(
              siblingExport.json().error.code,
            );
          }
        }

        // Partial void keeps the remaining effective container operational from the frozen snapshot.
        const otherContainer = selectedPlan.containers[1];
        const voidRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(selectedPlan.id)}/void-containers`,
          headers,
          payload: { containerIds: [otherContainer.id], expectedVersion: selectedPlan.version },
        });
        expect(voidRes.statusCode).toBe(200);
        const partial = voidRes.json().plan as LoadingPlanCandidate;
        expect(partial.planStatus).toBe('PARTIAL_VOID');
        const remaining = partial.containers.find((c) => c.status !== 'VOIDED')!;
        expect(remaining.id).toBe(activeContainer.id);
        const partialExport = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(selectedPlan.id)}/containers/${encodeURIComponent(remaining.id)}/steps.csv`,
          headers,
        });
        expect(partialExport.statusCode).toBe(200);
        expect(partialExport.payload).toContain('SmartPack 装柜作业指导书');

        // R7-P0-3: a legacy PARTIAL_VOID record without operationalSnapshot must not fall
        // back to current master data; CSV blocks explicitly until selection revalidation.
        await withTenantTx(adminPool, orgId, async (client) => {
          const res = await client.query<{ strategy_snapshot_json: Record<string, unknown> }>(
            'SELECT strategy_snapshot_json FROM loading_plans WHERE id = $1 AND organization_id = $2',
            [partial.id, orgId],
          );
          const snapshot = { ...res.rows[0].strategy_snapshot_json };
          delete snapshot.operationalSnapshot;
          await client.query(
            'UPDATE loading_plans SET strategy_snapshot_json = $1::jsonb WHERE id = $2 AND organization_id = $3',
            [JSON.stringify(snapshot), partial.id, orgId],
          );
        });
        const legacyPartialExport = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(partial.id)}/containers/${encodeURIComponent(remaining.id)}/steps.csv`,
          headers,
        });
        expect(legacyPartialExport.statusCode).toBe(409);
        expect(legacyPartialExport.json().error.code).toBe('SELECTION_SNAPSHOT_MISSING');

        // Door height is still lowered to 1,200 mm: explicit revalidation must reject and
        // leave the stored plan version and snapshot unchanged.
        const rejectedRevalidate = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(partial.id)}/revalidate-selection`,
          headers,
          payload: { expectedVersion: partial.version },
        });
        expect(rejectedRevalidate.statusCode).toBe(422);
        expect(['PHYSICAL_VALIDATION_FAILED', 'HARD_CONSTRAINT_FAILED']).toContain(
          rejectedRevalidate.json().error.code,
        );

        // Restore the master door height and explicitly revalidate to freeze a snapshot.
        await withTenantTx(adminPool, orgId, async (client) => {
          const specRes = await client.query<{ spec_json: Record<string, unknown> }>(
            'SELECT spec_json FROM container_type_specs WHERE organization_id = $1 AND code = $2',
            [orgId, '20GP'],
          );
          const restored = { ...specRes.rows[0].spec_json, doorHeightMm: 2280 };
          await client.query(
            `UPDATE container_type_specs
             SET spec_json = $1::jsonb, version = version + 1
             WHERE organization_id = $2 AND code = $3`,
            [JSON.stringify(restored), orgId, '20GP'],
          );
        });
        const revalidateRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(partial.id)}/revalidate-selection`,
          headers,
          payload: { expectedVersion: partial.version },
        });
        expect(revalidateRes.statusCode).toBe(200);
        const revalidatedPartial = revalidateRes.json().plan as LoadingPlanCandidate;
        expect(revalidatedPartial.planStatus).toBe('PARTIAL_VOID');
        expect(revalidatedPartial.version).toBe((partial.version ?? 0) + 1);
        const revalidatedFrozen = (
          revalidatedPartial.strategySnapshot as unknown as Record<string, unknown>
        ).operationalSnapshot as { containerSpecs?: unknown[]; units?: unknown[] } | undefined;
        expect(Array.isArray(revalidatedFrozen?.containerSpecs)).toBe(true);
        expect(Array.isArray(revalidatedFrozen?.units)).toBe(true);
        const frozenPartialExport = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(partial.id)}/containers/${encodeURIComponent(remaining.id)}/steps.csv`,
          headers,
        });
        expect(frozenPartialExport.statusCode).toBe(200);
        expect(frozenPartialExport.payload).toContain('SmartPack 装柜作业指导书');
      } finally {
        await app.close();
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query('DELETE FROM loading_plans WHERE organization_id = $1 AND $2 = ANY(order_ids)', [
            orgId,
            orderId,
          ]);
          await client.query('DELETE FROM solve_tasks WHERE organization_id = $1 AND $2 = ANY(order_ids)', [
            orgId,
            orderId,
          ]);
          await client.query('DELETE FROM kd_orders WHERE organization_id = $1 AND id = $2', [orgId, orderId]);
          const specRes = await client.query<{ spec_json: Record<string, unknown> }>(
            'SELECT spec_json FROM container_type_specs WHERE organization_id = $1 AND code = $2',
            [orgId, '20GP'],
          );
          if (specRes.rows[0]) {
            const restored = { ...specRes.rows[0].spec_json, doorHeightMm: 2280 };
            await client.query(
              `UPDATE container_type_specs
               SET spec_json = $1::jsonb, version = version + 1
               WHERE organization_id = $2 AND code = $3`,
              [JSON.stringify(restored), orgId, '20GP'],
            );
          }
        });
      }
    }, 240_000);

    it('rejects a full-batch solve commit when a pallet is added during worker execution (R6-P0-5)', async () => {
      await resetOrderState(orderIds);
      const realRunner = createWorkerPackingRunner();
      const addedUnitIds: string[] = [];
      let gate = false;
      const paused = createDeferred();
      const resume = createDeferred();
      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: {
          repackSingle: realRunner.repackSingle,
          async solveBatch3(params, timeoutMs) {
            const result = await realRunner.solveBatch3(params, timeoutMs);
            if (gate) {
              gate = false;
              paused.resolve();
              await resume.promise;
            }
            return result;
          },
        },
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        gate = true;
        const pendingSolve = app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        await paused.promise;

        // Full-batch solve omits unitIds, so a new pallet inserted while the worker is
        // running must invalidate the worker result at commit time.
        addedUnitIds.push(
          await addPalletViaApi(
            app,
            headers,
            orderIds[0],
            `PLT-ADD-FULL-${crypto.randomBytes(3).toString('hex')}`,
          ),
        );

        resume.resolve();
        const staleRes = await pendingSolve;
        expect(staleRes.statusCode).toBe(409);
        expect(staleRes.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');

        const pgState = await withTenantTx(appPool, orgId, async (client) => ({
          tasks: (
            await client.query<{ status: string }>(
              'SELECT status FROM solve_tasks WHERE organization_id = $1 ORDER BY started_at ASC',
              [orgId],
            )
          ).rows.map((r) => r.status),
          plans: (
            await client.query('SELECT id FROM loading_plans WHERE organization_id = $1', [orgId])
          ).rows.length,
          versions: (
            await client.query('SELECT id FROM loading_plan_versions WHERE organization_id = $1', [orgId])
          ).rows.length,
        }));
        expect(pgState.tasks.at(-1)).toBe('FAILED');
        expect(pgState.plans).toBe(0);
        expect(pgState.versions).toBe(0);
      } finally {
        resume.resolve();
        await app.close();
        await deleteAddedUnits(addedUnitIds);
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('keeps explicit unitIds selection scope valid when an unselected pallet is added during the worker run (R6-P0-5)', async () => {
      await resetOrderState(orderIds);
      const realRunner = createWorkerPackingRunner();
      const addedUnitIds: string[] = [];
      const parsedSelection = await withTenantTx(appPool, orgId, async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT id FROM loading_units
           WHERE organization_id = $1 AND order_id = $2
           ORDER BY id ASC LIMIT 1`,
          [orgId, orderIds[0]],
        );
        return res.rows[0];
      });
      let gate = false;
      const paused = createDeferred();
      const resume = createDeferred();
      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: {
          repackSingle: realRunner.repackSingle,
          async solveBatch3(params, timeoutMs) {
            const result = await realRunner.solveBatch3(params, timeoutMs);
            if (gate) {
              gate = false;
              paused.resolve();
              await resume.promise;
            }
            return result;
          },
        },
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        gate = true;
        const pendingSolve = app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: {
            orderIds: [orderIds[0]],
            unitIds: [parsedSelection.id],
            strategy: DEFAULT_STRATEGY,
          },
        });
        await paused.promise;

        addedUnitIds.push(
          await addPalletViaApi(
            app,
            headers,
            orderIds[0],
            `PLT-ADD-EXPLICIT-${crypto.randomBytes(3).toString('hex')}`,
          ),
        );

        resume.resolve();
        const solveRes = await pendingSolve;
        expect(solveRes.statusCode).toBe(201);
        const plans = solveRes.json().plans as LoadingPlanCandidate[];
        expect(plans.length).toBeGreaterThan(0);
        for (const plan of plans) {
          const resultIds = new Set([
            ...plan.containers.flatMap((c) => c.placements.map((p) => p.unitId)),
            ...plan.unplacedUnitIds,
          ]);
          expect([...resultIds]).toEqual([parsedSelection.id]);
        }
      } finally {
        resume.resolve();
        await app.close();
        await deleteAddedUnits(addedUnitIds);
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('rejects a repack-order commit when a pallet is added during worker execution (R6-P0-5)', async () => {
      await resetOrderState(orderIds);
      const realRunner = createWorkerPackingRunner();
      const addedUnitIds: string[] = [];
      let gate = false;
      const paused = createDeferred();
      const resume = createDeferred();
      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: {
          repackSingle: realRunner.repackSingle,
          async solveBatch3(params, timeoutMs) {
            const result = await realRunner.solveBatch3(params, timeoutMs);
            if (gate) {
              gate = false;
              paused.resolve();
              await resume.promise;
            }
            return result;
          },
        },
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
        expect(plan.version).toBe(1);
        const versionsBefore = await withTenantTx(appPool, orgId, async (client) =>
          (
            await client.query('SELECT id FROM loading_plan_versions WHERE organization_id = $1', [orgId])
          ).rows.length,
        );

        gate = true;
        const pendingRepack = app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(plan.id)}/repack-order`,
          headers,
          payload: { expectedVersion: plan.version },
        });
        await paused.promise;

        addedUnitIds.push(
          await addPalletViaApi(
            app,
            headers,
            orderIds[0],
            `PLT-ADD-REPACK-${crypto.randomBytes(3).toString('hex')}`,
          ),
        );

        resume.resolve();
        const staleRepack = await pendingRepack;
        expect(staleRepack.statusCode).toBe(409);
        expect(staleRepack.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');

        const pgState = await withTenantTx(appPool, orgId, async (client) => ({
          plan: (
            await client.query<{ version: number; current_version_no: number }>(
              'SELECT version, current_version_no FROM loading_plans WHERE id = $1 AND organization_id = $2',
              [plan.id, orgId],
            )
          ).rows[0],
          versions: (
            await client.query('SELECT id FROM loading_plan_versions WHERE organization_id = $1', [orgId])
          ).rows.length,
          lastTask: (
            await client.query<{ status: string }>(
              'SELECT status FROM solve_tasks WHERE organization_id = $1 ORDER BY started_at DESC LIMIT 1',
              [orgId],
            )
          ).rows[0]?.status,
        }));
        expect(pgState.plan).toEqual({ version: 1, current_version_no: 1 });
        expect(pgState.versions).toBe(versionsBefore);
        expect(pgState.lastTask).toBe('FAILED');
      } finally {
        resume.resolve();
        await app.close();
        await deleteAddedUnits(addedUnitIds);
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('serializes rule updates with plan commits via the shared master-data commit lock (R6-P0-5)', async () => {
      await resetOrderState(orderIds);
      const suffix = crypto.randomBytes(3).toString('hex');
      const masterUsername = `pack_eng_r6_${suffix}`;
      let masterUserId = '';
      const ruleBefore = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          loading_rule_json: Record<string, unknown>;
          repack_config_json: Record<string, unknown>;
          version: number;
        }>(
          'SELECT loading_rule_json, repack_config_json, version FROM org_rule_configs WHERE organization_id = $1',
          [orgId],
        );
        return res.rows[0];
      });

      let pauseInsertArmed = false;
      let probeRuleLockArmed = false;
      const insertPaused = createDeferred();
      const insertRelease = createDeferred();
      const ruleLockAttempted = createDeferred();
      const guardedPool: DbPool = {
        query: async <T = Record<string, unknown>>(text: string, values?: unknown[]) =>
          (await appPool.query(text, values)) as unknown as Promise<{
            rows: T[];
            rowCount: number | null;
          }>,
        connect: async () => {
          const client = (await appPool.connect()) as unknown as DbClient;
          return {
            query: async <T = Record<string, unknown>>(text: string, values?: unknown[]) => {
              if (pauseInsertArmed && text.includes('INSERT INTO loading_plans')) {
                pauseInsertArmed = false;
                insertPaused.resolve();
                await insertRelease.promise;
              }
              if (probeRuleLockArmed && text.includes('pg_advisory_xact_lock')) {
                probeRuleLockArmed = false;
                ruleLockAttempted.resolve();
              }
              return client.query<T>(text, values);
            },
            release: () => client.release(),
          };
        },
      };
      const app = await buildApp({
        env,
        pool: guardedPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
      try {
        masterUserId = await withTenantTx(adminPool, orgId, async (client) => {
          const res = await client.query<{ id: string }>(
            `INSERT INTO users (
               organization_id, username, display_name, password_hash,
               role_code, allowed_brands, status, must_change_password
             ) VALUES ($1, $2, '规则联调工程师', 'scrypt$test$00', 'PACK_ENG', ARRAY['GAC_AION']::TEXT[], 'ACTIVE', FALSE)
             RETURNING id`,
            [orgId, masterUsername],
          );
          return res.rows[0].id;
        });
        const masterToken = await signAccessToken(
          { sub: masterUserId, orgId, role: 'PACK_ENG', username: masterUsername },
          env.JWT_SECRET,
        );
        const headers = { authorization: `Bearer ${plannerToken}` };

        pauseInsertArmed = true;
        const solvePromise = app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        await insertPaused.promise;

        // The solve commit transaction is paused after its final master-data recheck
        // and before the plan write, while holding the shared master-data commit lock.
        const nextVoidBrace =
          (ruleBefore.loading_rule_json.voidBraceWarnMm as number | undefined) === 777 ? 778 : 777;
        probeRuleLockArmed = true;
        const rulesPromise = app.inject({
          method: 'PUT',
          url: '/api/v1/master-data/rules',
          headers: { authorization: `Bearer ${masterToken}` },
          payload: {
            expectedVersion: ruleBefore.version,
            loadingRule: { voidBraceWarnMm: nextVoidBrace },
          },
        });
        await ruleLockAttempted.promise;
        const beforeRelease = await Promise.race([
          rulesPromise.then(() => 'settled' as const),
          new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 300)),
        ]);
        expect(beforeRelease).toBe('blocked');

        insertRelease.resolve();
        const [solveRes, rulesRes] = await Promise.all([solvePromise, rulesPromise]);
        expect(solveRes.statusCode).toBe(201);
        expect(rulesRes.statusCode).toBe(200);
        expect(rulesRes.json().ruleConfigVersion).toBe(ruleBefore.version + 1);

        const pgState = await withTenantTx(appPool, orgId, async (client) => ({
          plans: (
            await client.query('SELECT id FROM loading_plans WHERE organization_id = $1', [orgId])
          ).rows.length,
          ruleVersion: (
            await client.query<{ version: number }>(
              'SELECT version FROM org_rule_configs WHERE organization_id = $1',
              [orgId],
            )
          ).rows[0]?.version,
        }));
        expect(pgState.plans).toBeGreaterThan(0);
        expect(pgState.ruleVersion).toBe(ruleBefore.version + 1);
      } finally {
        insertRelease.resolve();
        await app.close();
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query(
            `UPDATE org_rule_configs
             SET loading_rule_json = $1::jsonb, repack_config_json = $2::jsonb, version = version + 1
             WHERE organization_id = $3`,
            [
              JSON.stringify(ruleBefore.loading_rule_json),
              JSON.stringify(ruleBefore.repack_config_json),
              orgId,
            ],
          );
          if (masterUserId) {
            await client.query('DELETE FROM users WHERE organization_id = $1 AND id = $2', [
              orgId,
              masterUserId,
            ]);
          }
        });
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('rejects selecting or exporting a full-batch candidate after a pallet is added post-solve, while explicit unitIds scope keeps its original set (R7-P0-2)', async () => {
      await resetOrderState(orderIds);
      const suffix = crypto.randomBytes(3).toString('hex');
      const addedUnitIds: string[] = [];
      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };

        // Full-batch solve persists the participating scope with each candidate.
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const fullPlans = solveRes.json().plans as LoadingPlanCandidate[];
        const fullCandidate =
          fullPlans.find((p) => p.unplacedCount === 0 && p.containers[0]?.placements.length) ??
          fullPlans.find((p) => p.containers[0]?.placements.length)!;
        expect(fullCandidate).toBeDefined();
        const fullCtn = fullCandidate.containers[0];
        const persistedScope = await withTenantTx(appPool, orgId, async (client) => {
          const res = await client.query<{ strategy_snapshot_json: Record<string, unknown> }>(
            'SELECT strategy_snapshot_json FROM loading_plans WHERE id = $1 AND organization_id = $2',
            [fullCandidate.id, orgId],
          );
          return res.rows[0]?.strategy_snapshot_json.participationScope as
            | { mode?: string; unitIds?: string[] }
            | undefined;
        });
        expect(persistedScope?.mode).toBe('FULL_ORDER');
        expect(persistedScope?.unitIds).toHaveLength(1);

        // Control: unchanged inputs export normally.
        const okCsv = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(fullCandidate.id)}/containers/${encodeURIComponent(fullCtn.id)}/steps.csv`,
          headers,
        });
        expect(okCsv.statusCode).toBe(200);

        addedUnitIds.push(
          await addPalletViaApi(app, headers, orderIds[0], `PLT-ADD-FULL-POST-${suffix}`),
        );

        const fullSelect = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(fullCandidate.id)}/select`,
          headers,
          payload: { expectedVersion: fullCandidate.version },
        });
        expect(fullSelect.statusCode).toBe(409);
        expect(fullSelect.json().error.code).toBe('STALE_PLAN_INPUTS');

        const fullCsv = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(fullCandidate.id)}/containers/${encodeURIComponent(fullCtn.id)}/steps.csv`,
          headers,
        });
        expect(fullCsv.statusCode).toBe(409);
        expect(fullCsv.json().error.code).toBe('STALE_PLAN_INPUTS');

        const qualRes = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(fullCandidate.id)}/containers/${encodeURIComponent(
            fullCtn.id,
          )}/job-output-qualification?version=${fullCandidate.version ?? 1}`,
          headers,
        });
        expect(qualRes.statusCode).toBe(200);
        expect(qualRes.json().eligibility.eligible).toBe(false);
        expect(qualRes.json().eligibility.blockers[0].code).toBe('STALE_PLAN_INPUTS');

        const pgState = await withTenantTx(appPool, orgId, async (client) => {
          const planRow = (
            await client.query<{ plan_status: string; version: number; current_version_no: number }>(
              'SELECT plan_status, version, current_version_no FROM loading_plans WHERE id = $1 AND organization_id = $2',
              [fullCandidate.id, orgId],
            )
          ).rows[0];
          const orderRow = (
            await client.query<{ plan_status: string }>(
              'SELECT plan_status FROM kd_orders WHERE id = $1 AND organization_id = $2',
              [orderIds[0], orgId],
            )
          ).rows[0];
          const selectedLogs = (
            await client.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM esb_outbound_logs
               WHERE organization_id = $1 AND biz_type = 'PLAN_SELECTED' AND biz_ref_no = $2`,
              [orgId, fullCandidate.planNo],
            )
          ).rows[0];
          return {
            planRow,
            orderStatus: orderRow?.plan_status,
            selectedLogs: Number(selectedLogs?.cnt ?? 0),
          };
        });
        expect(pgState.planRow).toEqual({
          plan_status: 'CANDIDATE',
          version: 1,
          current_version_no: 1,
        });
        expect(pgState.orderStatus).not.toBe('SELECTED');
        expect(pgState.selectedLogs).toBe(0);

        // Explicit unitIds scope: solve one original pallet, then add an unselected pallet.
        await deleteAddedUnits(addedUnitIds);
        addedUnitIds.length = 0;
        await resetOrderState(orderIds);
        const originalUnitId = await withTenantTx(appPool, orgId, async (client) => {
          const res = await client.query<{ id: string }>(
            `SELECT id FROM loading_units
             WHERE organization_id = $1 AND order_id = $2
             ORDER BY id ASC LIMIT 1`,
            [orgId, orderIds[0]],
          );
          return res.rows[0].id;
        });
        const explicitSolve = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: {
            orderIds: [orderIds[0]],
            unitIds: [originalUnitId],
            strategy: DEFAULT_STRATEGY,
          },
        });
        expect(explicitSolve.statusCode).toBe(201);
        const explicitPlans = explicitSolve.json().plans as LoadingPlanCandidate[];
        const explicitCandidate =
          explicitPlans.find((p) => p.unplacedCount === 0 && p.containers[0]?.placements.length) ??
          explicitPlans.find((p) => p.containers[0]?.placements.length)!;
        expect(explicitCandidate).toBeDefined();
        const explicitCtn = explicitCandidate.containers[0];

        addedUnitIds.push(
          await addPalletViaApi(app, headers, orderIds[0], `PLT-ADD-EXPL-POST-${suffix}`),
        );

        const explicitCsv = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(explicitCandidate.id)}/containers/${encodeURIComponent(explicitCtn.id)}/steps.csv`,
          headers,
        });
        expect(explicitCsv.statusCode).toBe(200);

        const explicitSelect = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(explicitCandidate.id)}/select`,
          headers,
          payload: { expectedVersion: explicitCandidate.version },
        });
        expect(explicitSelect.statusCode).toBe(200);
        expect(explicitSelect.json().plan.planStatus).toBe('SELECTED');
      } finally {
        await app.close();
        await deleteAddedUnits(addedUnitIds);
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('keeps order-level repack within original participation scope and applies live pallet limit (R10-P1-1)', async () => {
      await resetOrderState(orderIds);
      const suffix = crypto.randomBytes(3).toString('hex');
      const addedUnitIds: string[] = [];
      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        const readPlanScope = async (planId: string) =>
          withTenantTx(appPool, orgId, async (client) => {
            const res = await client.query<{ strategy_snapshot_json: Record<string, unknown> }>(
              'SELECT strategy_snapshot_json FROM loading_plans WHERE id = $1 AND organization_id = $2',
              [planId, orgId],
            );
            return res.rows[0]?.strategy_snapshot_json.participationScope as
              | { mode?: string; unitIds?: string[] }
              | undefined;
          });
        const readLimits = async (planId: string) =>
          withTenantTx(appPool, orgId, async (client) => {
            const planRow = (
              await client.query<{ plan_status: string; version: number }>(
                'SELECT plan_status, version FROM loading_plans WHERE id = $1 AND organization_id = $2',
                [planId, orgId],
              )
            ).rows[0];
            const versions = (
              await client.query<{ cnt: string }>(
                'SELECT COUNT(*)::text AS cnt FROM loading_plan_versions WHERE organization_id = $1 AND plan_id = $2',
                [orgId, planId],
              )
            ).rows[0];
            const tasks = (
              await client.query<{ cnt: string }>(
                'SELECT COUNT(*)::text AS cnt FROM solve_tasks WHERE organization_id = $1',
                [orgId],
              )
            ).rows[0];
            return {
              planStatus: planRow?.plan_status,
              version: planRow?.version,
              versions: Number(versions?.cnt ?? 0),
              tasks: Number(tasks?.cnt ?? 0),
            };
          });

        // Part A: full-order repack takes the current order pallet set and writes the new
        // scope back, but rejects once the live threshold is lowered below the pallet count.
        const fullSolve = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(fullSolve.statusCode).toBe(201);
        const fullPlans = fullSolve.json().plans as LoadingPlanCandidate[];
        const fullCandidate =
          fullPlans.find((p) => p.unplacedCount === 0 && p.containers[0]?.placements.length) ??
          fullPlans.find((p) => p.containers[0]?.placements.length)!;
        expect(fullCandidate).toBeDefined();
        const fullInitialVersion = fullCandidate.version!;
        const addedUnitId = await addPalletViaApi(
          app,
          headers,
          orderIds[0],
          `PLT-R10P11-FULL-${suffix}`,
        );
        addedUnitIds.push(addedUnitId);

        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query(
            'UPDATE system_thresholds SET max_pallets_per_solve = 1 WHERE organization_id = $1',
            [orgId],
          );
        });
        const beforeReject = await readLimits(fullCandidate.id);
        const limitedRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(fullCandidate.id)}/repack-order`,
          headers,
          payload: { expectedVersion: fullInitialVersion },
        });
        expect(limitedRes.statusCode).toBe(400);
        expect(limitedRes.json().error.code).toBe('PALLET_LIMIT_EXCEEDED');
        expect(await readLimits(fullCandidate.id)).toEqual(beforeReject);

        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query(
            'UPDATE system_thresholds SET max_pallets_per_solve = 300 WHERE organization_id = $1',
            [orgId],
          );
        });
        const fullRepack = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(fullCandidate.id)}/repack-order`,
          headers,
          payload: { expectedVersion: fullInitialVersion },
        });
        expect(fullRepack.statusCode).toBe(200);
        const fullRepacked = fullRepack.json().plan as LoadingPlanCandidate;
        expect(fullRepacked.version).toBe(fullInitialVersion + 1);
        const fullResultIds = new Set([
          ...fullRepacked.containers.flatMap((c) => c.placements.map((p) => p.unitId)),
          ...fullRepacked.unplacedUnitIds,
        ]);
        expect(fullResultIds.has(addedUnitId)).toBe(true);
        const fullScope = await readPlanScope(fullCandidate.id);
        expect(fullScope?.mode).toBe('FULL_ORDER');
        expect(fullScope?.unitIds).toContain(addedUnitId);

        // Part B: explicit selection keeps only its original pallet set after a new pallet
        // is added, so repack neither expands the scope nor drops the original pallet.
        await deleteAddedUnits(addedUnitIds);
        addedUnitIds.length = 0;
        await resetOrderState(orderIds);
        const originalUnitId = await withTenantTx(appPool, orgId, async (client) => {
          const res = await client.query<{ id: string }>(
            `SELECT id FROM loading_units
             WHERE organization_id = $1 AND order_id = $2
             ORDER BY id ASC LIMIT 1`,
            [orgId, orderIds[0]],
          );
          return res.rows[0].id;
        });
        const explicitSolve = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: {
            orderIds: [orderIds[0]],
            unitIds: [originalUnitId],
            strategy: DEFAULT_STRATEGY,
          },
        });
        expect(explicitSolve.statusCode).toBe(201);
        const explicitPlans = explicitSolve.json().plans as LoadingPlanCandidate[];
        const explicitCandidate =
          explicitPlans.find((p) => p.unplacedCount === 0 && p.containers[0]?.placements.length) ??
          explicitPlans.find((p) => p.containers[0]?.placements.length)!;
        expect(explicitCandidate).toBeDefined();
        const explicitInitialVersion = explicitCandidate.version!;
        const explicitAddedUnitId = await addPalletViaApi(
          app,
          headers,
          orderIds[0],
          `PLT-R10P11-EXPL-${suffix}`,
        );
        addedUnitIds.push(explicitAddedUnitId);

        const explicitRepack = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(explicitCandidate.id)}/repack-order`,
          headers,
          payload: { expectedVersion: explicitInitialVersion },
        });
        expect(explicitRepack.statusCode).toBe(200);
        const explicitRepacked = explicitRepack.json().plan as LoadingPlanCandidate;
        expect(explicitRepacked.version).toBe(explicitInitialVersion + 1);
        const explicitResultIds = [
          ...new Set([
            ...explicitRepacked.containers.flatMap((c) => c.placements.map((p) => p.unitId)),
            ...explicitRepacked.unplacedUnitIds,
          ]),
        ];
        expect(explicitResultIds).toEqual([originalUnitId]);
        expect(await readPlanScope(explicitCandidate.id)).toEqual({
          mode: 'EXPLICIT',
          unitIds: [originalUnitId],
        });
      } finally {
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query(
            'UPDATE system_thresholds SET max_pallets_per_solve = 300 WHERE organization_id = $1',
            [orgId],
          );
        });
        await app.close();
        await deleteAddedUnits(addedUnitIds);
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('recovers legacy candidates from historical solve records and blocks unrecoverable scope until re-solve (R8-P0-3)', async () => {
      await resetOrderState(orderIds);
      const suffix = crypto.randomBytes(3).toString('hex');
      const addedUnitIds: string[] = [];
      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
      const headers = { authorization: `Bearer ${plannerToken}` };
      const stripPlanParticipationScope = async (planId: string) => {
        await withTenantTx(appPool, orgId, async (client) => {
          await client.query(
            `UPDATE loading_plans
             SET strategy_snapshot_json = strategy_snapshot_json - 'participationScope'
             WHERE id = $1 AND organization_id = $2`,
            [planId, orgId],
          );
        });
      };
      const stripTaskParticipationScope = async (planId: string) => {
        await withTenantTx(appPool, orgId, async (client) => {
          await client.query(
            `UPDATE solve_tasks
             SET strategy_json = strategy_json - 'participationScope'
             WHERE organization_id = $1
               AND task_no = (
                 SELECT task_no FROM loading_plans WHERE id = $2 AND organization_id = $1
               )`,
            [orgId, planId],
          );
        });
      };
      try {
        // Legacy full-batch candidate: scope missing from both the plan snapshot and the
        // historical solve task. A pallet added after the solve must make selection and
        // formal export stale instead of being silently ignored.
        const fullSolve = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(fullSolve.statusCode).toBe(201);
        const fullPlans = fullSolve.json().plans as LoadingPlanCandidate[];
        const fullCandidate =
          fullPlans.find((p) => p.unplacedCount === 0 && p.containers[0]?.placements.length) ??
          fullPlans.find((p) => p.containers[0]?.placements.length)!;
        expect(fullCandidate).toBeDefined();
        const fullCtn = fullCandidate.containers[0];
        await stripPlanParticipationScope(fullCandidate.id);
        await stripTaskParticipationScope(fullCandidate.id);
        addedUnitIds.push(
          await addPalletViaApi(app, headers, orderIds[0], `PLT-LEGACY-FULL-${suffix}`),
        );

        const fullSelect = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(fullCandidate.id)}/select`,
          headers,
          payload: { expectedVersion: fullCandidate.version },
        });
        expect(fullSelect.statusCode).toBe(409);
        expect(fullSelect.json().error.code).toBe('STALE_PLAN_INPUTS');

        const fullCsv = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(fullCandidate.id)}/containers/${encodeURIComponent(fullCtn.id)}/steps.csv`,
          headers,
        });
        expect(fullCsv.statusCode).toBe(409);
        expect(fullCsv.json().error.code).toBe('STALE_PLAN_INPUTS');

        const fullQual = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(fullCandidate.id)}/containers/${encodeURIComponent(
            fullCtn.id,
          )}/job-output-qualification?version=${fullCandidate.version ?? 1}`,
          headers,
        });
        expect(fullQual.statusCode).toBe(200);
        expect(fullQual.json().eligibility.eligible).toBe(false);
        expect(fullQual.json().eligibility.blockers[0].code).toBe('STALE_PLAN_INPUTS');

        await deleteAddedUnits(addedUnitIds);
        addedUnitIds.length = 0;
        await resetOrderState(orderIds);

        // Legacy explicit scope: a pallet that already existed before the solve and was
        // intentionally omitted proves the explicit selection. A pallet added later outside
        // that scope must not invalidate selection or export.
        addedUnitIds.push(
          await addPalletViaApi(app, headers, orderIds[0], `PLT-LEGACY-PRE-${suffix}`),
        );
        const selectedUnitId = await withTenantTx(appPool, orgId, async (client) => {
          const res = await client.query<{ id: string }>(
            `SELECT id FROM loading_units
             WHERE organization_id = $1 AND order_id = $2
             ORDER BY created_at ASC, id ASC LIMIT 1`,
            [orgId, orderIds[0]],
          );
          return res.rows[0].id;
        });
        const explicitSolve = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: {
            orderIds: [orderIds[0]],
            unitIds: [selectedUnitId],
            strategy: DEFAULT_STRATEGY,
          },
        });
        expect(explicitSolve.statusCode).toBe(201);
        const explicitPlans = explicitSolve.json().plans as LoadingPlanCandidate[];
        const explicitCandidate =
          explicitPlans.find((p) => p.unplacedCount === 0 && p.containers[0]?.placements.length) ??
          explicitPlans.find((p) => p.containers[0]?.placements.length)!;
        expect(explicitCandidate).toBeDefined();
        const explicitCtn = explicitCandidate.containers[0];
        await stripPlanParticipationScope(explicitCandidate.id);
        await stripTaskParticipationScope(explicitCandidate.id);
        addedUnitIds.push(
          await addPalletViaApi(app, headers, orderIds[0], `PLT-LEGACY-EXPL-${suffix}`),
        );

        const explicitCsv = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(explicitCandidate.id)}/containers/${encodeURIComponent(explicitCtn.id)}/steps.csv`,
          headers,
        });
        expect(explicitCsv.statusCode).toBe(200);

        const explicitSelect = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(explicitCandidate.id)}/select`,
          headers,
          payload: { expectedVersion: explicitCandidate.version },
        });
        expect(explicitSelect.statusCode).toBe(200);
        expect(explicitSelect.json().plan.planStatus).toBe('SELECTED');

        await deleteAddedUnits(addedUnitIds);
        addedUnitIds.length = 0;
        await resetOrderState(orderIds);

        // A scope-less candidate with no verifiable historical solve record must be
        // blocked from both selection and formal export until it is re-solved.
        const unrSolve = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(unrSolve.statusCode).toBe(201);
        const unrPlans = unrSolve.json().plans as LoadingPlanCandidate[];
        const unrCandidate =
          unrPlans.find((p) => p.unplacedCount === 0 && p.containers[0]?.placements.length) ??
          unrPlans.find((p) => p.containers[0]?.placements.length)!;
        expect(unrCandidate).toBeDefined();
        const unrCtn = unrCandidate.containers[0];
        await stripPlanParticipationScope(unrCandidate.id);
        await withTenantTx(appPool, orgId, async (client) => {
          await client.query(
            `DELETE FROM solve_tasks
             WHERE organization_id = $1
               AND task_no = (
                 SELECT task_no FROM loading_plans WHERE id = $2 AND organization_id = $1
               )`,
            [orgId, unrCandidate.id],
          );
        });

        const unrSelect = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(unrCandidate.id)}/select`,
          headers,
          payload: { expectedVersion: unrCandidate.version },
        });
        expect(unrSelect.statusCode).toBe(409);
        expect(unrSelect.json().error.code).toBe('STALE_PLAN_INPUTS');
        expect(unrSelect.json().error.details?.reason).toBe('PARTICIPATION_SCOPE_UNRECOVERABLE');

        const unrCsv = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(unrCandidate.id)}/containers/${encodeURIComponent(unrCtn.id)}/steps.csv`,
          headers,
        });
        expect(unrCsv.statusCode).toBe(409);
        expect(unrCsv.json().error.code).toBe('STALE_PLAN_INPUTS');

        const unrQual = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${encodeURIComponent(unrCandidate.id)}/containers/${encodeURIComponent(
            unrCtn.id,
          )}/job-output-qualification?version=${unrCandidate.version ?? 1}`,
          headers,
        });
        expect(unrQual.statusCode).toBe(200);
        expect(unrQual.json().eligibility.eligible).toBe(false);
        expect(unrQual.json().eligibility.blockers[0].code).toBe('STALE_PLAN_INPUTS');
      } finally {
        await app.close();
        await deleteAddedUnits(addedUnitIds);
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('rejects repack-container commit when a pallet weight changes during worker execution (R7-P0-5)', async () => {
      await resetOrderState(orderIds);
      const realRunner = createWorkerPackingRunner();
      let gate = false;
      const paused = createDeferred();
      const resume = createDeferred();
      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: {
          solveBatch3: realRunner.solveBatch3,
          async repackSingle(params, timeoutMs) {
            const result = await realRunner.repackSingle(params, timeoutMs);
            if (gate) {
              gate = false;
              paused.resolve();
              await resume.promise;
            }
            return result;
          },
        },
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const plan = (solveRes.json().plans as LoadingPlanCandidate[]).find((p) =>
          p.containers.some((c) => c.status !== 'VOIDED' && c.placements.length > 0),
        );
        expect(plan).toBeDefined();
        const candidate = plan!;
        const ctn = candidate.containers.find(
          (c) => c.status !== 'VOIDED' && c.placements.length > 0,
        )!;
        const unitIds = Array.from(new Set(ctn.placements.map((p) => p.unitId)));
        const unitRow = await withTenantTx(appPool, orgId, async (client) => {
          const res = await client.query<{ id: string; version: number; gross_weight_kg: number }>(
            'SELECT id, version, gross_weight_kg FROM loading_units WHERE organization_id = $1 AND id = $2',
            [orgId, unitIds[0]],
          );
          return res.rows[0];
        });
        const before = await loadRepackSnapshot(candidate.id, candidate.planNo);

        gate = true;
        const pendingRepack = app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(candidate.id)}/repack-container`,
          headers,
          payload: {
            containerId: ctn.id,
            unitIds,
            expectedVersion: candidate.version,
          },
        });
        await paused.promise;

        // Same organization, separate pooled connection: update pallet weight while the
        // repack worker runs on stale inputs.
        const weightRes = await app.inject({
          method: 'PUT',
          url: `/api/v1/units/${encodeURIComponent(unitRow.id)}`,
          headers,
          payload: {
            grossWeightKg: unitRow.gross_weight_kg + 100,
            expectedVersion: unitRow.version,
          },
        });
        expect(weightRes.statusCode).toBe(200);

        resume.resolve();
        const repackRes = await pendingRepack;
        expect(repackRes.statusCode).toBe(409);
        expect(repackRes.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');

        const after = await loadRepackSnapshot(candidate.id, candidate.planNo);
        expect(after).toEqual(before);
        expect(after.planStatus).toBe('CANDIDATE');
        expect(after.version).toBe(candidate.version);
        expect(after.currentVersionNo).toBe(candidate.currentVersionNo);
        expect(after.orderStatus).toBe('CANDIDATE');
        expect(after.unitStatus).toBe('UNPLANNED');
        expect(after.unitCurrentPlanId).toBeNull();
        expect(after.outboundCount).toBe(0);
      } finally {
        resume.resolve();
        await app.close();
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('rejects repack-container commit when container spec or rules change during worker execution (R7-P0-5)', async () => {
      await resetOrderState(orderIds);
      const { token: masterToken, userId: masterUserId } = await createPackEngToken('repack_master');
      const realRunner = createWorkerPackingRunner();
      let gate = false;
      let paused = createDeferred();
      let resume = createDeferred();
      const app = await buildApp({
        env,
        pool: appPool,
        logger: false,
        packingRunner: {
          solveBatch3: realRunner.solveBatch3,
          async repackSingle(params, timeoutMs) {
            const result = await realRunner.repackSingle(params, timeoutMs);
            if (gate) {
              gate = false;
              paused.resolve();
              await resume.promise;
            }
            return result;
          },
        },
      });
      const headers = { authorization: `Bearer ${plannerToken}` };
      const masterHeaders = { authorization: `Bearer ${masterToken}` };
      const specBefore = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          code: string;
          spec_json: Record<string, unknown>;
          version: number;
        }>(
          'SELECT code, spec_json, version FROM container_type_specs WHERE organization_id = $1 ORDER BY code ASC',
          [orgId],
        );
        return res.rows;
      });
      const ruleBefore = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          loading_rule_json: Record<string, unknown>;
          repack_config_json: Record<string, unknown>;
          version: number;
        }>(
          'SELECT loading_rule_json, repack_config_json, version FROM org_rule_configs WHERE organization_id = $1',
          [orgId],
        );
        return res.rows[0];
      });
      try {
        const solveCandidate = async () => {
          const solveRes = await app.inject({
            method: 'POST',
            url: '/api/v1/plans/solve',
            headers,
            payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
          });
          expect(solveRes.statusCode).toBe(201);
          const candidate = (solveRes.json().plans as LoadingPlanCandidate[]).find((p) =>
            p.containers.some((c) => c.status !== 'VOIDED' && c.placements.length > 0),
          );
          expect(candidate).toBeDefined();
          const plan = candidate!;
          const ctn = plan.containers.find(
            (c) => c.status !== 'VOIDED' && c.placements.length > 0,
          )!;
          return { plan, ctn, unitIds: Array.from(new Set(ctn.placements.map((p) => p.unitId))) };
        };

        // Case A: container spec updated while the single-container repack worker runs.
        {
          const { plan, ctn, unitIds } = await solveCandidate();
          const spec = specBefore.find((s) => s.code === ctn.containerCode)!;
          expect(spec).toBeDefined();
          const before = await loadRepackSnapshot(plan.id, plan.planNo);
          paused = createDeferred();
          resume = createDeferred();
          gate = true;
          const pendingRepack = app.inject({
            method: 'POST',
            url: `/api/v1/plans/${encodeURIComponent(plan.id)}/repack-container`,
            headers,
            payload: { containerId: ctn.id, unitIds, expectedVersion: plan.version },
          });
          await paused.promise;

          const specRes = await app.inject({
            method: 'PUT',
            url: `/api/v1/master-data/containers/${encodeURIComponent(spec.code)}`,
            headers: masterHeaders,
            payload: { expectedVersion: spec.version, name: 'CONCURRENT-SPEC' },
          });
          expect(specRes.statusCode).toBe(200);

          resume.resolve();
          const repackRes = await pendingRepack;
          expect(repackRes.statusCode).toBe(409);
          expect(repackRes.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');
          const after = await loadRepackSnapshot(plan.id, plan.planNo);
          expect(after).toEqual(before);

          await withTenantTx(adminPool, orgId, async (client) => {
            await client.query(
              `UPDATE container_type_specs
               SET spec_json = $1::jsonb, version = version + 1
               WHERE organization_id = $2 AND code = $3`,
              [JSON.stringify(spec.spec_json), orgId, spec.code],
            );
          });
          await resetOrderState(orderIds);
        }

        // Case B: rules updated while the single-container repack worker runs.
        {
          const { plan, ctn, unitIds } = await solveCandidate();
          const before = await loadRepackSnapshot(plan.id, plan.planNo);
          paused = createDeferred();
          resume = createDeferred();
          gate = true;
          const pendingRepack = app.inject({
            method: 'POST',
            url: `/api/v1/plans/${encodeURIComponent(plan.id)}/repack-container`,
            headers,
            payload: { containerId: ctn.id, unitIds, expectedVersion: plan.version },
          });
          await paused.promise;

          const nextVoidBrace =
            (ruleBefore.loading_rule_json.voidBraceWarnMm as number | undefined) === 777
              ? 778
              : 777;
          const ruleRes = await app.inject({
            method: 'PUT',
            url: '/api/v1/master-data/rules',
            headers: masterHeaders,
            payload: {
              expectedVersion: ruleBefore.version,
              loadingRule: { voidBraceWarnMm: nextVoidBrace },
            },
          });
          expect(ruleRes.statusCode).toBe(200);

          resume.resolve();
          const repackRes = await pendingRepack;
          expect(repackRes.statusCode).toBe(409);
          expect(repackRes.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');
          const after = await loadRepackSnapshot(plan.id, plan.planNo);
          expect(after).toEqual(before);
        }
      } finally {
        resume.resolve();
        await app.close();
        await withTenantTx(adminPool, orgId, async (client) => {
          for (const spec of specBefore) {
            await client.query(
              `UPDATE container_type_specs
               SET spec_json = $1::jsonb, version = version + 1
               WHERE organization_id = $2 AND code = $3`,
              [JSON.stringify(spec.spec_json), orgId, spec.code],
            );
          }
          await client.query(
            `UPDATE org_rule_configs
             SET loading_rule_json = $1::jsonb, repack_config_json = $2::jsonb, version = version + 1
             WHERE organization_id = $3`,
            [
              JSON.stringify(ruleBefore.loading_rule_json),
              JSON.stringify(ruleBefore.repack_config_json),
              orgId,
            ],
          );
          await client.query('DELETE FROM users WHERE organization_id = $1 AND id = $2', [
            orgId,
            masterUserId,
          ]);
        });
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('serializes final selection with concurrent master-data and pallet updates via shared commit locks (R7-P0-5)', async () => {
      await resetOrderState(orderIds);
      const { token: masterToken, userId: masterUserId } = await createPackEngToken('select_master');
      const ruleBefore = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          loading_rule_json: Record<string, unknown>;
          repack_config_json: Record<string, unknown>;
          version: number;
        }>(
          'SELECT loading_rule_json, repack_config_json, version FROM org_rule_configs WHERE organization_id = $1',
          [orgId],
        );
        return res.rows[0];
      });
      let pauseSelectUpdate = false;
      const selectPaused = createDeferred();
      const selectRelease = createDeferred();
      const guardedPool: DbPool = {
        query: async <T = Record<string, unknown>>(text: string, values?: unknown[]) =>
          (await appPool.query(text, values)) as unknown as Promise<{
            rows: T[];
            rowCount: number | null;
          }>,
        connect: async () => {
          const client = (await appPool.connect()) as unknown as DbClient;
          return {
            query: async <T = Record<string, unknown>>(text: string, values?: unknown[]) => {
              if (
                pauseSelectUpdate &&
                text.includes('UPDATE loading_plans') &&
                text.includes("plan_status = 'SELECTED'")
              ) {
                pauseSelectUpdate = false;
                selectPaused.resolve();
                await selectRelease.promise;
              }
              return client.query<T>(text, values);
            },
            release: () => client.release(),
          };
        },
      };
      const app = await buildApp({
        env,
        pool: guardedPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        const masterHeaders = { authorization: `Bearer ${masterToken}` };
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const candidate = (solveRes.json().plans as LoadingPlanCandidate[]).find(
          (p) =>
            p.unplacedCount === 0 &&
            p.containers.some((c) => c.status !== 'VOIDED' && c.placements.length > 0),
        );
        expect(candidate).toBeDefined();
        const plan = candidate!;
        const ctn = plan.containers.find(
          (c) => c.status !== 'VOIDED' && c.placements.length > 0,
        )!;
        const unitIds = Array.from(new Set(ctn.placements.map((p) => p.unitId)));
        const unitRow = await withTenantTx(appPool, orgId, async (client) => {
          const res = await client.query<{
            id: string;
            version: number;
            gross_weight_kg: number;
          }>(
            'SELECT id, version, gross_weight_kg FROM loading_units WHERE organization_id = $1 AND id = $2',
            [orgId, unitIds[0]],
          );
          return res.rows[0];
        });
        const versionsBefore = (await loadRepackSnapshot(plan.id, plan.planNo)).versions;

        pauseSelectUpdate = true;
        const selectPromise = app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(plan.id)}/select`,
          headers,
          payload: { expectedVersion: plan.version },
        });
        await selectPaused.promise;

        // The selection transaction is paused after freezing its snapshot but before
        // committing while holding the order + master-data locks. A concurrent rule update
        // and pallet weight edit must block until selection finishes.
        const nextVoidBrace =
          (ruleBefore.loading_rule_json.voidBraceWarnMm as number | undefined) === 777 ? 778 : 777;
        const rulePromise = app.inject({
          method: 'PUT',
          url: '/api/v1/master-data/rules',
          headers: masterHeaders,
          payload: {
            expectedVersion: ruleBefore.version,
            loadingRule: { voidBraceWarnMm: nextVoidBrace },
          },
        });
        const weightPromise = app.inject({
          method: 'PUT',
          url: `/api/v1/units/${encodeURIComponent(unitRow.id)}`,
          headers,
          payload: {
            grossWeightKg: unitRow.gross_weight_kg + 50,
            expectedVersion: unitRow.version,
          },
        });
        const blocked = await Promise.all([
          Promise.race([
            rulePromise.then(() => 'settled' as const),
            new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 300)),
          ]),
          Promise.race([
            weightPromise.then(() => 'settled' as const),
            new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 300)),
          ]),
        ]);
        expect(blocked).toEqual(['blocked', 'blocked']);

        selectRelease.resolve();
        const [selectRes, ruleRes, weightRes] = await Promise.all([
          selectPromise,
          rulePromise,
          weightPromise,
        ]);
        expect(selectRes.statusCode).toBe(200);
        expect(ruleRes.statusCode).toBe(200);
        expect(weightRes.statusCode).toBe(409);
        expect(weightRes.json().error.code).toBe('UNIT_SAFETY_LOCKED');

        // The frozen operational snapshot keeps the inputs that were valid at selection
        // time (before the concurrent rule update and weight edit committed).
        const selected = selectRes.json().plan as LoadingPlanCandidate;
        const frozen = (selected.strategySnapshot as unknown as Record<string, unknown>)
          .operationalSnapshot as
          | {
              loadingRule?: { voidBraceWarnMm?: number };
              units?: Array<{ id: string; grossWeightKg?: number }>;
            }
          | undefined;
        expect(frozen?.loadingRule?.voidBraceWarnMm).toBe(
          ruleBefore.loading_rule_json.voidBraceWarnMm,
        );
        expect(frozen?.loadingRule?.voidBraceWarnMm).not.toBe(nextVoidBrace);
        expect(frozen?.units?.find((u) => u.id === unitRow.id)?.grossWeightKg).toBe(
          unitRow.gross_weight_kg,
        );

        const state = await loadRepackSnapshot(plan.id, plan.planNo);
        expect(state.planStatus).toBe('SELECTED');
        expect(state.version).toBe((plan.version ?? 1) + 1);
        expect(state.currentVersionNo).toBe((plan.currentVersionNo ?? 1) + 1);
        expect(state.versions).toBe(versionsBefore + 1);
        expect(state.orderStatus).toBe('SELECTED');
        expect(state.unitStatus).toBe('PLANNED');
        expect(state.unitCurrentPlanId).toBe(plan.id);
        expect(state.outboundCount).toBe(1);

        const afterDb = await withTenantTx(appPool, orgId, async (client) => {
          const unitRes = await client.query<{ gross_weight_kg: number }>(
            'SELECT gross_weight_kg FROM loading_units WHERE id = $1 AND organization_id = $2',
            [unitRow.id, orgId],
          );
          const ruleResDb = await client.query<{ version: number }>(
            'SELECT version FROM org_rule_configs WHERE organization_id = $1',
            [orgId],
          );
          return {
            weight: unitRes.rows[0].gross_weight_kg,
            ruleVersion: ruleResDb.rows[0].version,
          };
        });
        expect(afterDb.weight).toBe(unitRow.gross_weight_kg);
        expect(afterDb.ruleVersion).toBe(ruleBefore.version + 1);
      } finally {
        selectRelease.resolve();
        await app.close();
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query(
            `UPDATE org_rule_configs
             SET loading_rule_json = $1::jsonb, repack_config_json = repack_config_json, version = version + 1
             WHERE organization_id = $2`,
            [JSON.stringify(ruleBefore.loading_rule_json), orgId],
          );
          await client.query('DELETE FROM users WHERE organization_id = $1 AND id = $2', [
            orgId,
            masterUserId,
          ]);
        });
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('serializes draft saves with concurrent master-data updates via shared commit locks (R10-P1-2)', async () => {
      await resetOrderState(orderIds);
      const { token: masterToken, userId: masterUserId } = await createPackEngToken('draft_master');
      const ruleBefore = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          loading_rule_json: Record<string, unknown>;
          repack_config_json: Record<string, unknown>;
          version: number;
        }>(
          'SELECT loading_rule_json, repack_config_json, version FROM org_rule_configs WHERE organization_id = $1',
          [orgId],
        );
        return res.rows[0];
      });
      const specsBefore = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          code: string;
          spec_json: Record<string, unknown>;
          version: number;
        }>(
          'SELECT code, spec_json, version FROM container_type_specs WHERE organization_id = $1 ORDER BY code ASC',
          [orgId],
        );
        return res.rows;
      });
      let pauseDraftUpdate = false;
      const draftPaused = createDeferred();
      const draftRelease = createDeferred();
      const guardedPool: DbPool = {
        query: async <T = Record<string, unknown>>(text: string, values?: unknown[]) =>
          (await appPool.query(text, values)) as unknown as Promise<{
            rows: T[];
            rowCount: number | null;
          }>,
        connect: async () => {
          const client = (await appPool.connect()) as unknown as DbClient;
          return {
            query: async <T = Record<string, unknown>>(text: string, values?: unknown[]) => {
              if (
                pauseDraftUpdate &&
                text.includes('UPDATE loading_plans') &&
                text.includes('SET containers_json = $1::jsonb') &&
                !text.includes("plan_status = 'SELECTED'")
              ) {
                pauseDraftUpdate = false;
                draftPaused.resolve();
                await draftRelease.promise;
              }
              return client.query<T>(text, values);
            },
            release: () => client.release(),
          };
        },
      };
      const app = await buildApp({
        env,
        pool: guardedPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        const masterHeaders = { authorization: `Bearer ${masterToken}` };
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const candidate = (solveRes.json().plans as LoadingPlanCandidate[]).find(
          (p) =>
            p.unplacedCount === 0 &&
            p.containers.some((c) => c.status !== 'VOIDED' && c.placements.length > 0),
        );
        expect(candidate).toBeDefined();
        const plan = candidate!;
        const ctn = plan.containers.find(
          (c) => c.status !== 'VOIDED' && c.placements.length > 0,
        )!;
        const spec = specsBefore.find((s) => s.code === ctn.containerCode)!;
        expect(spec).toBeDefined();
        const expectedVersion = plan.version ?? 1;
        const draftContainers = plan.containers.map((c) => ({
          id: c.id,
          containerCode: c.containerCode,
          status: c.status,
          placements: c.placements.map((p) => ({
            unitId: p.unitId,
            posXMm: p.posXMm,
            posYMm: p.posYMm,
            posZMm: p.posZMm,
            rotated90: p.rotated90,
            pinned: p.pinned,
            braceNote: p.braceNote,
          })),
        }));

        pauseDraftUpdate = true;
        const draftPromise = app.inject({
          method: 'PUT',
          url: `/api/v1/plans/${encodeURIComponent(plan.id)}/draft`,
          headers,
          payload: {
            containers: draftContainers,
            changeSummary: '并发主数据回归',
            expectedVersion,
          },
        });
        await draftPaused.promise;

        // The draft save transaction is paused after revalidation and before its layout
        // write while holding the order + master-data commit locks. Concurrent rule and
        // container-spec updates must block until the draft commits instead of landing
        // between draft revalidation and the version write.
        const nextVoidBrace =
          (ruleBefore.loading_rule_json.voidBraceWarnMm as number | undefined) === 777 ? 778 : 777;
        const rulePromise = app.inject({
          method: 'PUT',
          url: '/api/v1/master-data/rules',
          headers: masterHeaders,
          payload: {
            expectedVersion: ruleBefore.version,
            loadingRule: { voidBraceWarnMm: nextVoidBrace },
          },
        });
        const specPromise = app.inject({
          method: 'PUT',
          url: `/api/v1/master-data/containers/${encodeURIComponent(spec.code)}`,
          headers: masterHeaders,
          payload: { expectedVersion: spec.version, name: 'CONCURRENT-DRAFT-SPEC' },
        });
        const blocked = await Promise.all([
          Promise.race([
            rulePromise.then(() => 'settled' as const),
            new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 300)),
          ]),
          Promise.race([
            specPromise.then(() => 'settled' as const),
            new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 300)),
          ]),
        ]);
        expect(blocked).toEqual(['blocked', 'blocked']);

        draftRelease.resolve();
        const [draftRes, ruleRes, specRes] = await Promise.all([
          draftPromise,
          rulePromise,
          specPromise,
        ]);
        expect(draftRes.statusCode).toBe(200);
        expect(ruleRes.statusCode).toBe(200);
        expect(specRes.statusCode).toBe(200);
        expect(draftRes.json().plan.version).toBe(expectedVersion + 1);
        expect(draftRes.json().plan.currentVersionNo).toBe((plan.currentVersionNo ?? 1) + 1);

        const afterDb = await withTenantTx(appPool, orgId, async (client) => {
          const ruleRow = await client.query<{ version: number }>(
            'SELECT version FROM org_rule_configs WHERE organization_id = $1',
            [orgId],
          );
          const specRow = await client.query<{ version: number }>(
            'SELECT version FROM container_type_specs WHERE organization_id = $1 AND code = $2',
            [orgId, spec.code],
          );
          return { ruleVersion: ruleRow.rows[0].version, specVersion: specRow.rows[0].version };
        });
        expect(afterDb.ruleVersion).toBe(ruleBefore.version + 1);
        expect(afterDb.specVersion).toBe(spec.version + 1);
      } finally {
        draftRelease.resolve();
        await app.close();
        await withTenantTx(adminPool, orgId, async (client) => {
          for (const specRow of specsBefore) {
            await client.query(
              `UPDATE container_type_specs
               SET spec_json = $1::jsonb, version = version + 1
               WHERE organization_id = $2 AND code = $3`,
              [JSON.stringify(specRow.spec_json), orgId, specRow.code],
            );
          }
          await client.query(
            `UPDATE org_rule_configs
             SET loading_rule_json = $1::jsonb, repack_config_json = repack_config_json, version = version + 1
             WHERE organization_id = $2`,
            [JSON.stringify(ruleBefore.loading_rule_json), orgId],
          );
          await client.query('DELETE FROM users WHERE organization_id = $1 AND id = $2', [
            orgId,
            masterUserId,
          ]);
        });
        await resetOrderState(orderIds);
      }
    }, 240_000);

    it('serializes version rollback with concurrent master-data updates via shared commit locks (R10-P1-2)', async () => {
      await resetOrderState(orderIds);
      const { token: masterToken, userId: masterUserId } = await createPackEngToken('rollback_master');
      const ruleBefore = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          loading_rule_json: Record<string, unknown>;
          repack_config_json: Record<string, unknown>;
          version: number;
        }>(
          'SELECT loading_rule_json, repack_config_json, version FROM org_rule_configs WHERE organization_id = $1',
          [orgId],
        );
        return res.rows[0];
      });
      const specsBefore = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          code: string;
          spec_json: Record<string, unknown>;
          version: number;
        }>(
          'SELECT code, spec_json, version FROM container_type_specs WHERE organization_id = $1 ORDER BY code ASC',
          [orgId],
        );
        return res.rows;
      });
      let pauseRollbackUpdate = false;
      const rollbackPaused = createDeferred();
      const rollbackRelease = createDeferred();
      const guardedPool: DbPool = {
        query: async <T = Record<string, unknown>>(text: string, values?: unknown[]) =>
          (await appPool.query(text, values)) as unknown as Promise<{
            rows: T[];
            rowCount: number | null;
          }>,
        connect: async () => {
          const client = (await appPool.connect()) as unknown as DbClient;
          return {
            query: async <T = Record<string, unknown>>(text: string, values?: unknown[]) => {
              if (
                pauseRollbackUpdate &&
                text.includes('UPDATE loading_plans') &&
                text.includes('SET containers_json = $1::jsonb') &&
                !text.includes("plan_status = 'SELECTED'")
              ) {
                pauseRollbackUpdate = false;
                rollbackPaused.resolve();
                await rollbackRelease.promise;
              }
              return client.query<T>(text, values);
            },
            release: () => client.release(),
          };
        },
      };
      const app = await buildApp({
        env,
        pool: guardedPool,
        logger: false,
        packingRunner: createWorkerPackingRunner(),
      });
      try {
        const headers = { authorization: `Bearer ${plannerToken}` };
        const masterHeaders = { authorization: `Bearer ${masterToken}` };
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [orderIds[0]], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const candidate = (solveRes.json().plans as LoadingPlanCandidate[]).find(
          (p) =>
            p.unplacedCount === 0 &&
            p.containers.some((c) => c.status !== 'VOIDED' && c.placements.length > 0),
        );
        expect(candidate).toBeDefined();
        const plan = candidate!;
        const ctn = plan.containers.find(
          (c) => c.status !== 'VOIDED' && c.placements.length > 0,
        )!;
        const spec = specsBefore.find((s) => s.code === ctn.containerCode)!;
        expect(spec).toBeDefined();
        const expectedVersion = plan.version ?? 1;

        pauseRollbackUpdate = true;
        const rollbackPromise = app.inject({
          method: 'POST',
          url: `/api/v1/plans/${encodeURIComponent(plan.id)}/versions/1/rollback`,
          headers,
          payload: { expectedVersion },
        });
        await rollbackPaused.promise;

        // The rollback transaction is paused after revalidating the snapshot and before
        // writing the restored layout while holding the order + master-data commit locks.
        // Concurrent rule and container-spec updates must block until rollback commits.
        const nextVoidBrace =
          (ruleBefore.loading_rule_json.voidBraceWarnMm as number | undefined) === 777 ? 778 : 777;
        const rulePromise = app.inject({
          method: 'PUT',
          url: '/api/v1/master-data/rules',
          headers: masterHeaders,
          payload: {
            expectedVersion: ruleBefore.version,
            loadingRule: { voidBraceWarnMm: nextVoidBrace },
          },
        });
        const specPromise = app.inject({
          method: 'PUT',
          url: `/api/v1/master-data/containers/${encodeURIComponent(spec.code)}`,
          headers: masterHeaders,
          payload: { expectedVersion: spec.version, name: 'CONCURRENT-ROLLBACK-SPEC' },
        });
        const blocked = await Promise.all([
          Promise.race([
            rulePromise.then(() => 'settled' as const),
            new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 300)),
          ]),
          Promise.race([
            specPromise.then(() => 'settled' as const),
            new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 300)),
          ]),
        ]);
        expect(blocked).toEqual(['blocked', 'blocked']);

        rollbackRelease.resolve();
        const [rollbackRes, ruleRes, specRes] = await Promise.all([
          rollbackPromise,
          rulePromise,
          specPromise,
        ]);
        expect(rollbackRes.statusCode).toBe(200);
        expect(ruleRes.statusCode).toBe(200);
        expect(specRes.statusCode).toBe(200);
        expect(rollbackRes.json().plan.version).toBe(expectedVersion + 1);
        expect(rollbackRes.json().plan.currentVersionNo).toBe((plan.currentVersionNo ?? 1) + 1);

        const afterDb = await withTenantTx(appPool, orgId, async (client) => {
          const ruleRow = await client.query<{ version: number }>(
            'SELECT version FROM org_rule_configs WHERE organization_id = $1',
            [orgId],
          );
          const specRow = await client.query<{ version: number }>(
            'SELECT version FROM container_type_specs WHERE organization_id = $1 AND code = $2',
            [orgId, spec.code],
          );
          return { ruleVersion: ruleRow.rows[0].version, specVersion: specRow.rows[0].version };
        });
        expect(afterDb.ruleVersion).toBe(ruleBefore.version + 1);
        expect(afterDb.specVersion).toBe(spec.version + 1);
      } finally {
        rollbackRelease.resolve();
        await app.close();
        await withTenantTx(adminPool, orgId, async (client) => {
          for (const specRow of specsBefore) {
            await client.query(
              `UPDATE container_type_specs
               SET spec_json = $1::jsonb, version = version + 1
               WHERE organization_id = $2 AND code = $3`,
              [JSON.stringify(specRow.spec_json), orgId, specRow.code],
            );
          }
          await client.query(
            `UPDATE org_rule_configs
             SET loading_rule_json = $1::jsonb, repack_config_json = repack_config_json, version = version + 1
             WHERE organization_id = $2`,
            [JSON.stringify(ruleBefore.loading_rule_json), orgId],
          );
          await client.query('DELETE FROM users WHERE organization_id = $1 AND id = $2', [
            orgId,
            masterUserId,
          ]);
        });
        await resetOrderState(orderIds);
      }
    }, 240_000);
  },
);
