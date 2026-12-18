import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { signAccessToken } from '../auth/jwt';
import { loadEnv } from '../config/env';
import { runMigrations } from '../db/migrate';
import { createPool, withTenantTx, withTx, type DbClient, type DbPool, type QueryResultLike } from '../db/pool';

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

function buildMultipartCsv(filename: string, csvText: string) {
  const boundary = `----SmartPackPgBoundary${crypto.randomBytes(6).toString('hex')}`;
  const payload =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
    `Content-Type: text/csv\r\n\r\n` +
    `${csvText}\r\n` +
    `--${boundary}--\r\n`;
  return {
    payload,
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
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

describe.skipIf(!hasLivePg)(
  'Live PostgreSQL two-connection concurrency: order brand change vs child writes (P0 #3)',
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
    let adminUserId = '';
    let aionPlannerId = '';
    let adminToken = '';
    let aionToken = '';
    let app: Awaited<ReturnType<typeof buildApp>>;

    beforeAll(async () => {
      await runMigrations(adminPool);
      const suffix = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      orgId = await withTx(adminPool, async (client) => {
        const res = await client.query<{ id: string }>(
          'INSERT INTO organizations (code, name) VALUES ($1, $2) RETURNING id',
          [`CONC_ORG_${suffix}`, 'Concurrency Test Org'],
        );
        return res.rows[0].id;
      });

      await withTenantTx(adminPool, orgId, async (client) => {
        await client.query(
          'INSERT INTO system_thresholds (organization_id) VALUES ($1) ON CONFLICT (organization_id) DO NOTHING',
          [orgId],
        );
        const adminRes = await client.query<{ id: string }>(
          `INSERT INTO users (
             organization_id, username, display_name, password_hash,
             role_code, allowed_brands, status, must_change_password
           ) VALUES ($1, $2, $3, $4, 'BIZ_ADMIN', ARRAY['GAC_AION','GAC_TRUMPCHI']::TEXT[], 'ACTIVE', FALSE)
           RETURNING id`,
          [orgId, `admin_${suffix}`, '测试管理员', 'scrypt$test$00'],
        );
        adminUserId = adminRes.rows[0].id;

        const plannerRes = await client.query<{ id: string }>(
          `INSERT INTO users (
             organization_id, username, display_name, password_hash,
             role_code, allowed_brands, status, must_change_password
           ) VALUES ($1, $2, $3, $4, 'LOAD_PLANNER', ARRAY['GAC_AION']::TEXT[], 'ACTIVE', FALSE)
           RETURNING id`,
          [orgId, `planner_aion_${suffix}`, '埃安测试计划员', 'scrypt$test$00'],
        );
        aionPlannerId = plannerRes.rows[0].id;
      });

      adminToken = await signAccessToken(
        { sub: adminUserId, orgId, role: 'BIZ_ADMIN', username: `admin_${suffix}` },
        env.JWT_SECRET,
      );
      aionToken = await signAccessToken(
        { sub: aionPlannerId, orgId, role: 'LOAD_PLANNER', username: `planner_aion_${suffix}` },
        env.JWT_SECRET,
      );
      app = await buildApp({ env, pool: instrumentedPool, logger: false });
    });

    afterAll(async () => {
      hooks.beforeQuery = undefined;
      hooks.afterQuery = undefined;
      if (app) {
        await app.close();
      }
      if (orgId) {
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query('DELETE FROM kd_orders WHERE organization_id = $1', [orgId]);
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

    async function createEmptyOrder(orderNo: string): Promise<string> {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          orderNo,
          brandCode: 'GAC_AION',
          kdMode: 'SKD',
          destCountry: 'TH',
          vehicleModel: 'AION Y',
          setQty: 20,
          etdDate: '2026-12-30',
        },
      });
      expect(res.statusCode).toBe(201);
      return res.json().order.id as string;
    }

    async function inspectOrderDb(orderId: string) {
      return withTenantTx(appPool, orgId, async (client) => {
        const orderRes = await client.query<{ brand_code: string; version: number }>(
          'SELECT brand_code, version FROM kd_orders WHERE id = $1',
          [orderId],
        );
        const unitRes = await client.query<{ id: string; brand_code: string }>(
          'SELECT id, brand_code FROM loading_units WHERE order_id = $1',
          [orderId],
        );
        const itemRes = await client.query<{ id: string; brand_code: string }>(
          'SELECT id, brand_code FROM kd_order_items WHERE order_id = $1',
          [orderId],
        );
        return {
          order: orderRes.rows[0],
          units: unitRes.rows,
          items: itemRes.rows,
        };
      });
    }

    it('rejects brand change when concurrent manual unit append commits first', async () => {
      const orderId = await createEmptyOrder(`PG-UNIT-FIRST-${Date.now()}`);
      const appendReadDone = createDeferred();
      const allowAppendContinue = createDeferred();
      const brandBeforeUpdate = createDeferred();
      const allowBrandUpdate = createDeferred();

      let appendPid: number | null = null;
      let brandPid: number | null = null;

      hooks.afterQuery = async ({ pid, sql }) => {
        if (appendPid === null && sql.startsWith('SELECT id, order_no, brand_code FROM kd_orders WHERE id = $1 AND organization_id = $2')) {
          appendPid = pid;
          appendReadDone.resolve();
          await allowAppendContinue.promise;
        }
      };
      hooks.beforeQuery = async ({ pid, sql }) => {
        if (
          appendPid !== null &&
          pid !== appendPid &&
          (sql.startsWith('SELECT pg_advisory_xact_lock') ||
            (sql.includes('order_batch_no') &&
              sql.includes('FROM kd_orders WHERE id = $1 AND organization_id = $2')))
        ) {
          brandPid = pid;
        }
        if (appendPid !== null && pid !== appendPid && sql.startsWith('UPDATE kd_orders SET')) {
          brandBeforeUpdate.resolve();
          await allowBrandUpdate.promise;
        }
      };

      try {
        const appendPromise = app.inject({
          method: 'POST',
          url: `/api/v1/orders/${encodeURIComponent(orderId)}/units`,
          headers: { authorization: `Bearer ${aionToken}` },
          payload: {
            unitCode: 'PLT-PG-1',
            unitName: '实库并发托盘1',
            lengthMm: 1200,
            widthMm: 1000,
            heightMm: 900,
            grossWeightKg: 700,
            bearingLevel: 'A',
          },
        });

        await appendReadDone.promise;

        const brandPromise = app.inject({
          method: 'PUT',
          url: `/api/v1/orders/${encodeURIComponent(orderId)}`,
          headers: { authorization: `Bearer ${adminToken}` },
          payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
        });

        await waitForPgLockOrGate(adminPool, () => brandPid, brandBeforeUpdate.promise);
        expect(appendPid).not.toBeNull();
        expect(brandPid).not.toBeNull();
        expect(brandPid).not.toBe(appendPid);

        allowAppendContinue.resolve();
        const appendRes = await appendPromise;
        allowBrandUpdate.resolve();
        const brandRes = await brandPromise;

        expect(appendRes.statusCode).toBe(201);
        expect(brandRes.statusCode).toBe(409);
        expect(brandRes.json().error.code).toBe('ORDER_BRAND_CHANGE_FORBIDDEN');

        const db = await inspectOrderDb(orderId);
        expect(db.order).toEqual({ brand_code: 'GAC_AION', version: 1 });
        expect(db.units).toHaveLength(1);
        expect(db.units[0].brand_code).toBe('GAC_AION');
        expect(db.items).toHaveLength(1);
        expect(db.items[0].brand_code).toBe('GAC_AION');
      } finally {
        hooks.beforeQuery = undefined;
        hooks.afterQuery = undefined;
        allowAppendContinue.resolve();
        allowBrandUpdate.resolve();
      }
    }, 180_000);

    it('rejects old-brand manual unit append when concurrent brand change commits first', async () => {
      const orderId = await createEmptyOrder(`PG-BRAND-FIRST-U-${Date.now()}`);
      const brandReadDone = createDeferred();
      const allowBrandContinue = createDeferred();
      const appendBeforeInsert = createDeferred();
      const allowAppendInsert = createDeferred();

      let brandPid: number | null = null;
      let appendPid: number | null = null;

      hooks.afterQuery = async ({ pid, sql }) => {
        if (brandPid === null && sql.includes('order_batch_no') && sql.includes('FROM kd_orders WHERE id = $1 AND organization_id = $2')) {
          brandPid = pid;
          brandReadDone.resolve();
          await allowBrandContinue.promise;
        }
      };
      hooks.beforeQuery = async ({ pid, sql }) => {
        if (
          brandPid !== null &&
          pid !== brandPid &&
          (sql.startsWith('SELECT pg_advisory_xact_lock') ||
            sql.startsWith('SELECT id, order_no, brand_code FROM kd_orders WHERE id = $1 AND organization_id = $2'))
        ) {
          appendPid = pid;
        }
        if (brandPid !== null && pid !== brandPid && sql.startsWith('INSERT INTO loading_units')) {
          appendBeforeInsert.resolve();
          await allowAppendInsert.promise;
        }
      };

      try {
        const brandPromise = app.inject({
          method: 'PUT',
          url: `/api/v1/orders/${encodeURIComponent(orderId)}`,
          headers: { authorization: `Bearer ${adminToken}` },
          payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
        });

        await brandReadDone.promise;

        const appendPromise = app.inject({
          method: 'POST',
          url: `/api/v1/orders/${encodeURIComponent(orderId)}/units`,
          headers: { authorization: `Bearer ${aionToken}` },
          payload: {
            unitCode: 'PLT-PG-2',
            unitName: '实库越权托盘2',
            lengthMm: 1200,
            widthMm: 1000,
            heightMm: 900,
            grossWeightKg: 700,
            bearingLevel: 'A',
          },
        });

        await waitForPgLockOrGate(adminPool, () => appendPid, appendBeforeInsert.promise);
        expect(brandPid).not.toBeNull();
        expect(appendPid).not.toBeNull();
        expect(appendPid).not.toBe(brandPid);

        allowBrandContinue.resolve();
        const brandRes = await brandPromise;
        allowAppendInsert.resolve();
        const appendRes = await appendPromise;

        expect(brandRes.statusCode).toBe(200);
        expect(brandRes.json().order.brandCode).toBe('GAC_TRUMPCHI');
        expect(appendRes.statusCode).toBe(403);
        expect(appendRes.json().error.code).toBe('FORBIDDEN_BRAND');

        const db = await inspectOrderDb(orderId);
        expect(db.order).toEqual({ brand_code: 'GAC_TRUMPCHI', version: 2 });
        expect(db.units).toHaveLength(0);
        expect(db.items).toHaveLength(0);
      } finally {
        hooks.beforeQuery = undefined;
        hooks.afterQuery = undefined;
        allowBrandContinue.resolve();
        allowAppendInsert.resolve();
      }
    }, 180_000);

    it('rejects brand change when concurrent CSV append commits first', async () => {
      const orderNo = `PG-CSV-FIRST-${Date.now()}`;
      const orderId = await createEmptyOrder(orderNo);
      const csvReadDone = createDeferred();
      const allowCsvContinue = createDeferred();
      const brandBeforeUpdate = createDeferred();
      const allowBrandUpdate = createDeferred();

      let csvPid: number | null = null;
      let brandPid: number | null = null;

      hooks.afterQuery = async ({ pid, sql }) => {
        if (csvPid === null && sql.startsWith('SELECT id, brand_code FROM kd_orders WHERE organization_id = $1 AND order_no = $2')) {
          csvPid = pid;
          csvReadDone.resolve();
          await allowCsvContinue.promise;
        }
      };
      hooks.beforeQuery = async ({ pid, sql }) => {
        if (csvPid !== null && pid !== csvPid && sql.includes('order_batch_no') && sql.includes('FROM kd_orders WHERE id = $1 AND organization_id = $2')) {
          brandPid = pid;
        }
        if (csvPid !== null && pid !== csvPid && sql.startsWith('UPDATE kd_orders SET')) {
          brandBeforeUpdate.resolve();
          await allowBrandUpdate.promise;
        }
      };

      try {
        const csvText = [
          'order_no,brand_code,kd_mode,dest_country,dest_country_name,shipping_line,vehicle_model,set_qty,etd_date,unit_code,unit_name,part_summary,length_mm,width_mm,height_mm,gross_weight_kg,bearing_level',
          `${orderNo},GAC_AION,SKD,TH,泰国,东南亚线,AION Y,20,2026-12-30,PLT-PG-C1,CSV托盘1,CSV×20,1200,1000,900,700,A`,
          `${orderNo},GAC_AION,SKD,TH,泰国,东南亚线,AION Y,20,2026-12-30,PLT-PG-C2,CSV托盘2,CSV×20,1100,900,800,550,B`,
        ].join('\n');
        const mp = buildMultipartCsv('append-pg.csv', csvText);

        const csvPromise = app.inject({
          method: 'POST',
          url: '/api/v1/orders/import-csv',
          headers: { authorization: `Bearer ${aionToken}`, ...mp.headers },
          payload: mp.payload,
        });

        await csvReadDone.promise;

        const brandPromise = app.inject({
          method: 'PUT',
          url: `/api/v1/orders/${encodeURIComponent(orderId)}`,
          headers: { authorization: `Bearer ${adminToken}` },
          payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
        });

        await waitForPgLockOrGate(adminPool, () => brandPid, brandBeforeUpdate.promise);
        expect(csvPid).not.toBeNull();
        expect(brandPid).not.toBeNull();
        expect(brandPid).not.toBe(csvPid);

        allowCsvContinue.resolve();
        const csvRes = await csvPromise;
        allowBrandUpdate.resolve();
        const brandRes = await brandPromise;

        expect(csvRes.statusCode).toBe(201);
        expect(csvRes.json()).toMatchObject({ importedOrders: 0, importedUnits: 2 });
        expect(brandRes.statusCode).toBe(409);
        expect(brandRes.json().error.code).toBe('ORDER_BRAND_CHANGE_FORBIDDEN');

        const db = await inspectOrderDb(orderId);
        expect(db.order).toEqual({ brand_code: 'GAC_AION', version: 1 });
        expect(db.units).toHaveLength(2);
        expect(db.units.every((u) => u.brand_code === 'GAC_AION')).toBe(true);
        expect(db.items).toHaveLength(2);
        expect(db.items.every((i) => i.brand_code === 'GAC_AION')).toBe(true);
      } finally {
        hooks.beforeQuery = undefined;
        hooks.afterQuery = undefined;
        allowCsvContinue.resolve();
        allowBrandUpdate.resolve();
      }
    }, 180_000);

    it('rejects old-brand CSV append and rolls back multi-order batch when brand change commits first', async () => {
      const suffix = Date.now().toString();
      const newOrderNo = `PG-CSV-A-NEW-${suffix}`;
      const targetOrderNo = `PG-CSV-B-TARGET-${suffix}`;
      const targetOrderId = await createEmptyOrder(targetOrderNo);

      const brandReadDone = createDeferred();
      const allowBrandContinue = createDeferred();
      const csvBeforeTargetInsert = createDeferred();
      const allowCsvTargetInsert = createDeferred();

      let brandPid: number | null = null;
      let csvPid: number | null = null;

      hooks.afterQuery = async ({ pid, sql }) => {
        if (brandPid === null && sql.includes('order_batch_no') && sql.includes('FROM kd_orders WHERE id = $1 AND organization_id = $2')) {
          brandPid = pid;
          brandReadDone.resolve();
          await allowBrandContinue.promise;
        }
      };
      hooks.beforeQuery = async ({ pid, sql, values }) => {
        if (
          brandPid !== null &&
          pid !== brandPid &&
          sql.startsWith('SELECT id, brand_code FROM kd_orders WHERE organization_id = $1 AND order_no = $2') &&
          values[1] === targetOrderNo
        ) {
          csvPid = pid;
        }
        if (
          brandPid !== null &&
          pid !== brandPid &&
          sql.startsWith('INSERT INTO loading_units') &&
          values[3] === targetOrderNo
        ) {
          csvBeforeTargetInsert.resolve();
          await allowCsvTargetInsert.promise;
        }
      };

      try {
        const brandPromise = app.inject({
          method: 'PUT',
          url: `/api/v1/orders/${encodeURIComponent(targetOrderId)}`,
          headers: { authorization: `Bearer ${adminToken}` },
          payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
        });

        await brandReadDone.promise;

        const csvText = [
          'order_no,brand_code,kd_mode,dest_country,dest_country_name,shipping_line,vehicle_model,set_qty,etd_date,unit_code,unit_name,part_summary,length_mm,width_mm,height_mm,gross_weight_kg,bearing_level',
          `${newOrderNo},GAC_AION,SKD,TH,泰国,东南亚线,AION Y,10,2026-12-30,PLT-NEW-PG,新订单托盘,新×10,1200,1000,900,600,A`,
          `${targetOrderNo},GAC_AION,SKD,TH,泰国,东南亚线,AION Y,20,2026-12-30,PLT-TGT-PG,目标托盘,目标×20,1200,1000,900,700,A`,
        ].join('\n');
        const mp = buildMultipartCsv('multi-pg.csv', csvText);

        const csvPromise = app.inject({
          method: 'POST',
          url: '/api/v1/orders/import-csv',
          headers: { authorization: `Bearer ${aionToken}`, ...mp.headers },
          payload: mp.payload,
        });

        await waitForPgLockOrGate(adminPool, () => csvPid, csvBeforeTargetInsert.promise);
        expect(brandPid).not.toBeNull();
        expect(csvPid).not.toBeNull();
        expect(csvPid).not.toBe(brandPid);

        allowBrandContinue.resolve();
        const brandRes = await brandPromise;
        allowCsvTargetInsert.resolve();
        const csvRes = await csvPromise;

        expect(brandRes.statusCode).toBe(200);
        expect(brandRes.json().order.brandCode).toBe('GAC_TRUMPCHI');
        expect(csvRes.statusCode).toBe(403);
        expect(csvRes.json().error.code).toBe('FORBIDDEN_BRAND');

        const db = await inspectOrderDb(targetOrderId);
        expect(db.order).toEqual({ brand_code: 'GAC_TRUMPCHI', version: 2 });
        expect(db.units).toHaveLength(0);
        expect(db.items).toHaveLength(0);

        const rolledBackNewOrder = await withTenantTx(appPool, orgId, async (client) => {
          const oRes = await client.query('SELECT id FROM kd_orders WHERE order_no = $1', [newOrderNo]);
          const uRes = await client.query('SELECT id FROM loading_units WHERE order_no = $1', [newOrderNo]);
          return { ordersCount: oRes.rows.length, unitsCount: uRes.rows.length };
        });
        expect(rolledBackNewOrder).toEqual({ ordersCount: 0, unitsCount: 0 });
      } finally {
        hooks.beforeQuery = undefined;
        hooks.afterQuery = undefined;
        allowBrandContinue.resolve();
        allowCsvTargetInsert.resolve();
      }
    }, 180_000);
  },
);
