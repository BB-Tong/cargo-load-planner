import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_PARTS,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import { buildApp } from '../app';
import { signAccessToken, type AppRoleCode } from '../auth/jwt';
import { loadEnv } from '../config/env';
import type { DbClient, DbPool, QueryResultLike } from '../db/pool';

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

function createOrderMasterPool(orgId: string, users: MockUser[]) {
  const containers = SEED_CONTAINERS.map((c) => ({ code: c.code, spec_json: c, version: 1 }));
  const parts = SEED_PARTS.map((p) => ({
    part_no: p.partNo,
    brand_code: p.brandCode,
    attr_json: p,
    version: 1,
  }));
  const oceanRules = SEED_OCEAN_RULES.map((r) => ({ id: r.id, rule_json: r, version: 1 }));
  const ruleConfig = {
    organization_id: orgId,
    loading_rule_json: SEED_LOADING_RULE,
    repack_config_json: SEED_REPACK_CONFIG,
    version: 1,
  };
  const thresholds = {
    max_pallets_per_solve: 300,
    solve_timeout_sec: 30,
    max_csv_file_mb: 5,
    max_csv_rows: 1000,
    max_plan_versions: 20,
    version: 1,
    updated_at: new Date().toISOString(),
  };

  const orders: Array<Record<string, unknown>> = [];
  const items: Array<Record<string, unknown>> = [];
  const units: Array<Record<string, unknown>> = [];
  const plans: Array<{
    id: string;
    organization_id: string;
    order_ids: string[];
    plan_no?: string;
    plan_status?: string;
    containers_json?: unknown[];
  }> = [];

  const runningOrders = new Set<string>();
  const orderLocks: string[] = [];
  const runQuery = async <T = Record<string, unknown>>(
    sql: string,
    values: unknown[] = [],
  ): Promise<QueryResultLike<T>> => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT pg_advisory_xact_lock')) {
      orderLocks.push(String(values[0]));
      return { rows: [], rowCount: 1 };
    }
    if (q.includes('FROM solve_tasks') && q.includes("status = 'RUNNING'")) {
      return { rows: [{ exists: runningOrders.has(String(values[1])) }] as unknown as T[], rowCount: 1 };
    }
    if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK' || q.startsWith("SELECT set_config('app.current_org_id'")) {
      return { rows: [], rowCount: 0 };
    }
    if (q.includes('FROM users WHERE id = $1 AND organization_id = $2')) {
      const found = users.filter((u) => u.id === values[0] && u.organization_id === values[1]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.startsWith('SELECT code, spec_json, version FROM container_type_specs')) {
      return { rows: containers as unknown as T[], rowCount: containers.length };
    }
    if (q.startsWith('SELECT spec_json, version FROM container_type_specs WHERE organization_id = $1 AND code = $2')) {
      const found = containers.filter((c) => c.code === values[1]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.startsWith('UPDATE container_type_specs')) {
      const c = containers.find((x) => x.code === values[3] && x.version === values[4]);
      if (!c) return { rows: [], rowCount: 0 };
      c.spec_json = JSON.parse(String(values[0]));
      c.version += 1;
      return { rows: [{ spec_json: c.spec_json, version: c.version }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('SELECT attr_json, version FROM part_loading_attrs WHERE organization_id = $1 ORDER BY')) {
      return { rows: parts as unknown as T[], rowCount: parts.length };
    }
    if (q.startsWith('SELECT rule_json, version FROM ocean_dest_rules')) {
      return { rows: oceanRules as unknown as T[], rowCount: oceanRules.length };
    }
    if (q.startsWith('SELECT loading_rule_json, repack_config_json, version FROM org_rule_configs')) {
      return { rows: [ruleConfig] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE org_rule_configs')) {
      if (ruleConfig.version !== values[4]) return { rows: [], rowCount: 0 };
      ruleConfig.loading_rule_json = JSON.parse(String(values[0]));
      ruleConfig.repack_config_json = JSON.parse(String(values[1]));
      ruleConfig.version += 1;
      return { rows: [ruleConfig] as unknown as T[], rowCount: 1 };
    }
    if (q.includes('FROM system_thresholds WHERE organization_id = $1')) {
      return { rows: [thresholds] as unknown as T[], rowCount: 1 };
    }
    if (q.includes('FROM kd_orders WHERE organization_id = $1 AND brand_code = ANY($2::text[])')) {
      const brands = values[1] as string[];
      const rows = orders.filter((o) => brands.includes(String(o.brand_code)));
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM kd_order_items i INNER JOIN kd_orders o')) {
      const brands = values[1] as string[];
      const rows = items.filter((i) => {
        const parent = orders.find((o) => o.id === i.order_id);
        return parent && brands.includes(String(parent.brand_code));
      });
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM kd_order_items WHERE organization_id = $1 AND brand_code = ANY($2::text[])')) {
      const brands = values[1] as string[];
      const rows = items.filter((i) => brands.includes(String(i.brand_code)));
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM loading_units u INNER JOIN kd_orders o ON o.id = u.order_id') && q.includes('o.brand_code = ANY($2::text[])')) {
      const brands = values[1] as string[];
      const rows = units
        .map((u) => {
          const parent = orders.find((o) => o.id === u.order_id);
          return parent && brands.includes(String(parent.brand_code))
            ? { ...u, brand_code: parent.brand_code }
            : null;
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM loading_units WHERE organization_id = $1 AND brand_code = ANY($2::text[])')) {
      const brands = values[1] as string[];
      const rows = units.filter((u) => brands.includes(String(u.brand_code)));
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('SELECT EXISTS (SELECT 1 FROM kd_order_items WHERE organization_id = $1 AND order_id = $2)')) {
      const exists = items.some((i) => i.order_id === values[1]);
      return { rows: [{ exists }] as unknown as T[], rowCount: 1 };
    }
    if (q.includes('SELECT EXISTS (SELECT 1 FROM loading_units WHERE organization_id = $1 AND order_id = $2)')) {
      const exists = units.some((u) => u.order_id === values[1]);
      return { rows: [{ exists }] as unknown as T[], rowCount: 1 };
    }
    if (q.includes('SELECT EXISTS (SELECT 1 FROM loading_plans WHERE organization_id = $1 AND $2 = ANY(order_ids))')) {
      const exists = plans.some((p) => p.order_ids.includes(String(values[1])));
      return { rows: [{ exists }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('SELECT id, plan_no, plan_status, containers_json FROM loading_plans WHERE id = $1 AND organization_id = $2')) {
      const found = plans.filter((p) => p.id === values[0] && p.organization_id === values[1]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.startsWith('SELECT id, brand_code FROM kd_orders WHERE organization_id = $1 AND order_no = $2')) {
      const found = orders.filter((o) => o.order_no === values[1]);
      return { rows: found as T[], rowCount: found.length };
    }
    if (q.includes('FROM kd_orders WHERE id = $1 AND organization_id = $2')) {
      const found = orders.filter((o) => o.id === values[0]);
      return { rows: found as T[], rowCount: found.length };
    }
    if (q.startsWith('INSERT INTO kd_orders')) {
      const orderNo = String(values[2]);
      if (orders.some((o) => o.order_no === orderNo)) {
        throw Object.assign(new Error('dup order'), { code: '23505' });
      }
      const row: Record<string, unknown> = {
        id: values[0],
        organization_id: values[1],
        order_no: orderNo,
        order_batch_no: values[3],
        prod_batch_no: values[4],
        ship_batch_no: values[5],
        brand_code: values[6],
        kd_mode: values[7],
        dest_country: values[8],
        dest_country_name: values[9],
        shipping_line: values[10],
        vehicle_model: values[11],
        set_qty: values[12],
        etd_date: values[13],
        plan_status: 'UNPLANNED',
        version: 1,
      };
      orders.push(row);
      return { rows: [row] as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE kd_orders SET order_batch_no = $1')) {
      const o = orders.find((x) => x.id === values[12] && x.version === values[14]);
      if (!o) return { rows: [], rowCount: 0 };
      o.order_batch_no = values[0];
      o.prod_batch_no = values[1];
      o.ship_batch_no = values[2];
      o.brand_code = values[3];
      o.kd_mode = values[4];
      o.dest_country = values[5];
      o.dest_country_name = values[6];
      o.shipping_line = values[7];
      o.vehicle_model = values[8];
      o.set_qty = values[9];
      o.etd_date = values[10];
      o.version = Number(o.version) + 1;
      return { rows: [o] as T[], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO loading_units')) {
      const row: Record<string, unknown> = {
        id: values[0],
        organization_id: values[1],
        order_id: values[2],
        order_no: values[3],
        brand_code: values[4],
        unit_code: values[5],
        unit_name: values[6],
        part_summary: values[7],
        length_mm: values[8],
        width_mm: values[9],
        height_mm: values[10],
        gross_weight_kg: values[11],
        bearing_level: values[12],
        bearing_source: values[13],
        max_load_on_top_kg: values.length > 20 ? values[14] : null,
        allow_yaw_90: values.length > 20 ? values[15] : values[13],
        allow_side_lying: values.length > 20 ? values[16] : values[14],
        load_priority: 1,
        is_hazmat: values.length > 20 ? values[18] : values[15],
        hazmat_class: values.length > 20 ? values[19] : values[16],
        un_number: null,
        is_irregular: false,
        plan_status: 'UNPLANNED',
        current_plan_id: null,
        current_container_id: null,
        version: 1,
      };
      units.push(row);
      return { rows: [row] as T[], rowCount: 1 };
    }
    if (q.includes('FROM loading_units u INNER JOIN kd_orders o ON o.id = u.order_id') && q.includes('WHERE u.id = $1 AND u.organization_id = $2')) {
      const rows = units
        .filter((u) => u.id === values[0])
        .map((u) => {
          const parent = orders.find((o) => o.id === u.order_id);
          return parent ? { ...u, order_brand_code: parent.brand_code } : null;
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM loading_units WHERE id = $1 AND organization_id = $2')) {
      const found = units.filter((u) => u.id === values[0]);
      return { rows: found as T[], rowCount: found.length };
    }
    if (q.startsWith('UPDATE loading_units SET unit_code = $1')) {
      const u = units.find((x) => x.id === values[18] && x.version === values[20]);
      if (!u) return { rows: [], rowCount: 0 };
      u.unit_code = values[0];
      u.unit_name = values[1];
      u.part_summary = values[2];
      u.length_mm = values[3];
      u.width_mm = values[4];
      u.height_mm = values[5];
      u.gross_weight_kg = values[6];
      u.bearing_level = values[7];
      u.bearing_source = values[8];
      u.max_load_on_top_kg = values[9];
      u.allow_yaw_90 = values[10];
      u.allow_side_lying = values[11];
      u.load_priority = values[12];
      u.is_hazmat = values[13];
      u.hazmat_class = values[14];
      u.un_number = values[15];
      u.is_irregular = values[16];
      u.version = Number(u.version) + 1;
      return { rows: [u] as T[], rowCount: 1 };
    }
    if (q.startsWith('SELECT COUNT(*) AS cnt FROM kd_order_items')) {
      const cnt = items.filter((i) => i.order_id === values[0]).length;
      return { rows: [{ cnt }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO kd_order_items')) {
      const row: Record<string, unknown> = {
        id: values[0],
        organization_id: values[1],
        order_id: values[2],
        brand_code: values[3],
        line_no: values[4],
        part_no: values[5],
        part_name: values[6],
        req_qty: 1,
        packed_qty: 1,
        pallet_no: values[7],
        loading_unit_id: values[8],
        with_rack_flag: false,
        bearing_level: values[9],
        is_hazmat: values[10],
        hazmat_class: values[11],
        plan_status: 'UNPLANNED',
      };
      items.push(row);
      return { rows: [row] as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE kd_order_items SET bearing_level = $1')) {
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO audit_logs')) {
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`Unhandled query in orders test mock: ${q}`);
  };

  const pool: DbPool = {
    query: runQuery,
    async connect(): Promise<DbClient> {
      return { query: runQuery, release() {} };
    },
  };

  return { pool, thresholds, orders, items, units, plans, runningOrders, orderLocks };
}

function buildMultipartCsv(filename: string, csvText: string) {
  const boundary = `----SmartPackBoundary${crypto.randomBytes(6).toString('hex')}`;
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

describe('masterData & orders routes (RBAC, brand isolation, optimistic lock, CSV upload)', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const adminId = '22222222-2222-4222-8222-222222222222';
  const aionPlannerId = '33333333-3333-4333-8333-333333333333';
  const packEngId = '44444444-4444-4444-8444-444444444444';
  const operatorId = '55555555-5555-4555-8555-555555555555';

  const users: MockUser[] = [
    {
      id: adminId,
      organization_id: orgId,
      username: 'admin',
      display_name: '管理员',
      role_code: 'BIZ_ADMIN',
      allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
      status: 'ACTIVE',
      must_change_password: false,
    },
    {
      id: aionPlannerId,
      organization_id: orgId,
      username: 'planner_aion',
      display_name: '埃安计划员',
      role_code: 'LOAD_PLANNER',
      allowed_brands: ['GAC_AION'],
      status: 'ACTIVE',
      must_change_password: false,
    },
    {
      id: packEngId,
      organization_id: orgId,
      username: 'pack_eng',
      display_name: '包装工程师',
      role_code: 'PACK_ENG',
      allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
      status: 'ACTIVE',
      must_change_password: false,
    },
    {
      id: operatorId,
      organization_id: orgId,
      username: 'operator',
      display_name: '现场作业',
      role_code: 'OPERATOR',
      allowed_brands: ['GAC_AION'],
      status: 'ACTIVE',
      must_change_password: false,
    },
  ];

  it('enforces role & brand isolation across orders, units, and master data', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool } = createOrderMasterPool(orgId, users);
    const app = await buildApp({ env, pool, logger: false });

    try {
      const adminToken = await signAccessToken({ sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'admin' }, env.JWT_SECRET);
      const aionToken = await signAccessToken({ sub: aionPlannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' }, env.JWT_SECRET);
      const packToken = await signAccessToken({ sub: packEngId, orgId, role: 'PACK_ENG', username: 'pack_eng' }, env.JWT_SECRET);
      const opToken = await signAccessToken({ sub: operatorId, orgId, role: 'OPERATOR', username: 'operator' }, env.JWT_SECRET);

      // Admin creates a Trumpchi order
      const createTrumpchi = await app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          orderNo: 'KD-TRUMPCHI-01',
          brandCode: 'GAC_TRUMPCHI',
          kdMode: 'CKD',
          destCountry: 'SA',
          vehicleModel: 'GS3',
          setQty: 30,
          etdDate: '2026-12-30',
        },
      });
      expect(createTrumpchi.statusCode).toBe(201);
      const trumpchiOrderId = createTrumpchi.json().order.id;

      // Aion-only planner cannot query, create, or edit Trumpchi orders
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/orders?brandCode=GAC_TRUMPCHI',
            headers: { authorization: `Bearer ${aionToken}` },
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/orders',
            headers: { authorization: `Bearer ${aionToken}` },
            payload: {
              orderNo: 'KD-TRUMPCHI-02',
              brandCode: 'GAC_TRUMPCHI',
              kdMode: 'SKD',
              destCountry: 'TH',
              vehicleModel: 'GS8',
              setQty: 30,
              etdDate: '2026-12-30',
            },
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `/api/v1/orders/${trumpchiOrderId}`,
            headers: { authorization: `Bearer ${aionToken}` },
            payload: { setQty: 60, expectedVersion: 1 },
          })
        ).statusCode,
      ).toBe(403);

      // Aion planner creates Aion order + unit, then tests optimistic lock 409
      const createAion = await app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${aionToken}` },
        payload: {
          orderNo: 'KD-AION-01',
          brandCode: 'GAC_AION',
          kdMode: 'SKD',
          destCountry: 'TH',
          vehicleModel: 'AION Y Plus',
          setQty: 60,
          etdDate: '2026-12-28',
          units: [
            {
              unitCode: 'PLT-A1',
              unitName: '电驱托盘',
              lengthMm: 1200,
              widthMm: 1000,
              heightMm: 900,
              grossWeightKg: 750,
              bearingLevel: 'A',
            },
          ],
        },
      });
      expect(createAion.statusCode).toBe(201);
      const aionOrderId = createAion.json().order.id;
      const aionUnitId = createAion.json().units[0].id;

      const updOrder = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${aionOrderId}`,
        headers: { authorization: `Bearer ${aionToken}` },
        payload: { setQty: 30, expectedVersion: 1 },
      });
      expect(updOrder.statusCode).toBe(200);
      expect(updOrder.json().order.version).toBe(2);

      const staleOrder = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${aionOrderId}`,
        headers: { authorization: `Bearer ${aionToken}` },
        payload: { setQty: 45, expectedVersion: 1 },
      });
      expect(staleOrder.statusCode).toBe(409);

      const updUnit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${aionUnitId}`,
        headers: { authorization: `Bearer ${aionToken}` },
        payload: { bearingLevel: 'B', bearingSource: 'MANUAL', isHazmat: true, expectedVersion: 1 },
      });
      expect(updUnit.statusCode).toBe(200);
      expect(updUnit.json().unit.version).toBe(2);

      // PACK_ENG can edit master data & rules, cannot create orders
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: '/api/v1/master-data/rules',
            headers: { authorization: `Bearer ${packToken}` },
            payload: { loadingRule: { defaultGapMm: 25 }, expectedVersion: 1 },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/orders',
            headers: { authorization: `Bearer ${packToken}` },
            payload: {
              orderNo: 'KD-PACK-FORBID',
              brandCode: 'GAC_AION',
              kdMode: 'SKD',
              destCountry: 'TH',
              vehicleModel: 'AION Y',
              setQty: 30,
              etdDate: '2026-12-30',
            },
          })
        ).statusCode,
      ).toBe(403);

      // OPERATOR can read authorized orders & master data, blocked from all writes
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/orders',
            headers: { authorization: `Bearer ${opToken}` },
          })
        ).json().orders.every((o: { brandCode: string }) => o.brandCode === 'GAC_AION'),
      ).toBe(true);
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: '/api/v1/master-data/rules',
            headers: { authorization: `Bearer ${opToken}` },
            payload: { loadingRule: { defaultGapMm: 30 }, expectedVersion: 2 },
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('imports CSV via multipart and enforces dynamic maxCsvRows and maxCsvFileMb thresholds', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, thresholds } = createOrderMasterPool(orgId, users);
    const app = await buildApp({ env, pool, logger: false });

    try {
      const aionToken = await signAccessToken(
        { sub: aionPlannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      const tplRes = await app.inject({
        method: 'GET',
        url: '/api/v1/orders/import-template',
        headers: { authorization: `Bearer ${aionToken}` },
      });
      expect(tplRes.statusCode).toBe(200);
      expect(tplRes.headers['content-type']).toContain('text/csv');

      const validCsv = [
        'order_no,brand_code,kd_mode,dest_country,dest_country_name,shipping_line,vehicle_model,set_qty,etd_date,unit_code,unit_name,part_summary,length_mm,width_mm,height_mm,gross_weight_kg,bearing_level',
        'KD-IMP-01,GAC_AION,SKD,TH,泰国,东南亚线,AION Y,30,2026-12-29,PLT-01,电驱托盘,电驱×30,1200,1000,900,800,A',
        'KD-IMP-01,GAC_AION,SKD,TH,泰国,东南亚线,AION Y,30,2026-12-29,PLT-02,电池箱,电池×30,1100,900,800,600,B',
      ].join('\n');

      const okMultipart = buildMultipartCsv('orders.csv', validCsv);
      const okRes = await app.inject({
        method: 'POST',
        url: '/api/v1/orders/import-csv',
        headers: { authorization: `Bearer ${aionToken}`, ...okMultipart.headers },
        payload: okMultipart.payload,
      });
      expect(okRes.statusCode).toBe(201);
      expect(okRes.json()).toMatchObject({ importedOrders: 1, importedUnits: 2 });

      // Lower maxCsvRows dynamically -> blocked with 400
      thresholds.max_csv_rows = 1;
      const rowsErrMultipart = buildMultipartCsv('orders.csv', validCsv);
      const rowsErrRes = await app.inject({
        method: 'POST',
        url: '/api/v1/orders/import-csv',
        headers: { authorization: `Bearer ${aionToken}`, ...rowsErrMultipart.headers },
        payload: rowsErrMultipart.payload,
      });
      expect(rowsErrRes.statusCode).toBe(400);
      expect(rowsErrRes.json().error.code).toBe('CSV_ROWS_EXCEEDED');

      // Lower maxCsvFileMb & upload >1MB -> blocked with 413
      thresholds.max_csv_rows = 1000;
      thresholds.max_csv_file_mb = 1;
      const bigCsv = validCsv + '\n' + 'KD-IMP-01,GAC_AION,SKD,TH,泰国,东南亚线,AION Y,30,2026-12-29,PLT-03,大托盘,' + 'X'.repeat(1_100_000) + ',1200,1000,900,800,A';
      const bigMultipart = buildMultipartCsv('big.csv', bigCsv);
      const bigRes = await app.inject({
        method: 'POST',
        url: '/api/v1/orders/import-csv',
        headers: { authorization: `Bearer ${aionToken}`, ...bigMultipart.headers },
        payload: bigMultipart.payload,
      });
      expect(bigRes.statusCode).toBe(413);
      expect(bigRes.json().error.code).toBe('CSV_FILE_TOO_LARGE');
    } finally {
      await app.close();
    }
  });

  it('forbids order brand change with child records/plans and enforces parent-order brand isolation on units/items (P0 #3)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, items, units, plans, runningOrders, orderLocks } = createOrderMasterPool(orgId, users);
    const app = await buildApp({ env, pool, logger: false });

    try {
      const adminToken = await signAccessToken(
        { sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'admin' },
        env.JWT_SECRET,
      );
      const aionToken = await signAccessToken(
        { sub: aionPlannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      // 1. Order with units/items cannot change brandCode
      const withUnitRes = await app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          orderNo: 'KD-LOCK-BRAND-01',
          brandCode: 'GAC_AION',
          kdMode: 'SKD',
          destCountry: 'TH',
          vehicleModel: 'AION Y',
          setQty: 20,
          etdDate: '2026-12-30',
          units: [
            {
              unitCode: 'PLT-LOCK-1',
              unitName: '电驱托盘',
              lengthMm: 1200,
              widthMm: 1000,
              heightMm: 900,
              grossWeightKg: 600,
              bearingLevel: 'A',
            },
          ],
        },
      });
      expect(withUnitRes.statusCode).toBe(201);
      const orderWithUnitId = withUnitRes.json().order.id as string;

      const blockedBrandChange1 = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(orderWithUnitId)}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
      });
      expect(blockedBrandChange1.statusCode).toBe(409);
      expect(blockedBrandChange1.json().error.code).toBe('ORDER_BRAND_CHANGE_FORBIDDEN');

      // 2. Empty order referenced by a loading plan cannot change brandCode
      const emptyWithPlanRes = await app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          orderNo: 'KD-LOCK-BRAND-02',
          brandCode: 'GAC_AION',
          kdMode: 'SKD',
          destCountry: 'TH',
          vehicleModel: 'AION V',
          setQty: 15,
          etdDate: '2026-12-30',
        },
      });
      expect(emptyWithPlanRes.statusCode).toBe(201);
      const orderWithPlanId = emptyWithPlanRes.json().order.id as string;
      plans.push({
        id: 'plan-ref-1',
        organization_id: orgId,
        order_ids: [orderWithPlanId],
      });

      const blockedBrandChange2 = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(orderWithPlanId)}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
      });
      expect(blockedBrandChange2.statusCode).toBe(409);
      expect(blockedBrandChange2.json().error.code).toBe('ORDER_BRAND_CHANGE_FORBIDDEN');

      // 3. Truly empty order with no items, units, or plans CAN change brandCode
      const trulyEmptyRes = await app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          orderNo: 'KD-EMPTY-BRAND-03',
          brandCode: 'GAC_AION',
          kdMode: 'SKD',
          destCountry: 'TH',
          vehicleModel: 'AION S',
          setQty: 10,
          etdDate: '2026-12-30',
        },
      });
      expect(trulyEmptyRes.statusCode).toBe(201);
      const trulyEmptyId = trulyEmptyRes.json().order.id as string;

      runningOrders.add(trulyEmptyId);
      const runningChange = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(trulyEmptyId)}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
      });
      expect(runningChange.statusCode).toBe(409);
      expect(runningChange.json().error.code).toBe('ORDER_BRAND_CHANGE_FORBIDDEN');
      expect(orderLocks.at(-1)).toBe(`${orgId}:order:${trulyEmptyId}`);
      runningOrders.delete(trulyEmptyId);
      const allowedBrandChange = await app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(trulyEmptyId)}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
      });
      expect(allowedBrandChange.statusCode).toBe(200);
      expect(allowedBrandChange.json().order.brandCode).toBe('GAC_TRUMPCHI');

      // 4. Parent-order brand isolation overrides stale child brand_code on read and unit write
      const trumpchiParentRes = await app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          orderNo: 'KD-TRUMPCHI-PARENT',
          brandCode: 'GAC_TRUMPCHI',
          kdMode: 'DKD',
          destCountry: 'SA',
          vehicleModel: 'GS8',
          setQty: 12,
          etdDate: '2026-12-31',
          units: [
            {
              unitCode: 'PLT-TC-DRIFT',
              unitName: '传祺漂移测试托盘',
              lengthMm: 1200,
              widthMm: 1000,
              heightMm: 900,
              grossWeightKg: 700,
              bearingLevel: 'A',
            },
            {
              unitCode: 'PLT-TC-NORM',
              unitName: '传祺正常托盘',
              lengthMm: 1200,
              widthMm: 1000,
              heightMm: 900,
              grossWeightKg: 700,
              bearingLevel: 'A',
            },
          ],
        },
      });
      expect(trumpchiParentRes.statusCode).toBe(201);
      const driftedUnitId = trumpchiParentRes.json().units[0].id as string;
      const normalUnitId = trumpchiParentRes.json().units[1].id as string;

      // Simulate stale child brand_code left as GAC_AION while parent order is GAC_TRUMPCHI
      const driftedUnitRow = units.find((u) => u.id === driftedUnitId)!;
      driftedUnitRow.brand_code = 'GAC_AION';
      const driftedItemRow = items.find((i) => i.loading_unit_id === driftedUnitId)!;
      driftedItemRow.brand_code = 'GAC_AION';

      const aionListRes = await app.inject({
        method: 'GET',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${aionToken}` },
      });
      expect(aionListRes.statusCode).toBe(200);
      const listedUnitIds = (aionListRes.json().units as Array<{ id: string }>).map((u) => u.id);
      const listedItemIds = (aionListRes.json().items as Array<{ id: string }>).map((i) => i.id);
      expect(listedUnitIds).not.toContain(driftedUnitId);
      expect(listedItemIds).not.toContain(driftedItemRow.id);

      const editDriftedUnit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(driftedUnitId)}`,
        headers: { authorization: `Bearer ${aionToken}` },
        payload: { bearingLevel: 'B', expectedVersion: 1 },
      });
      expect(editDriftedUnit.statusCode).toBe(403);
      expect(editDriftedUnit.json().error.code).toBe('FORBIDDEN_BRAND');

      const editNormalUnit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(normalUnitId)}`,
        headers: { authorization: `Bearer ${aionToken}` },
        payload: { bearingLevel: 'B', expectedVersion: 1 },
      });
      expect(editNormalUnit.statusCode).toBe(403);
      expect(editNormalUnit.json().error.code).toBe('FORBIDDEN_BRAND');
    } finally {
      await app.close();
    }
  });

  it('locks unit safety attributes while occupied by an active selected/partially voided plan and allows edits after release (R3-P0-6)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, orders, units, plans, orderLocks } = createOrderMasterPool(orgId, users);
    const app = await buildApp({ env, pool, logger: false });

    try {
      const aionToken = await signAccessToken(
        { sub: aionPlannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      const createdRes = await app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { authorization: `Bearer ${aionToken}` },
        payload: {
          orderNo: 'KD-UNIT-SAFETY-01',
          brandCode: 'GAC_AION',
          kdMode: 'SKD',
          destCountry: 'TH',
          vehicleModel: 'AION Y',
          setQty: 20,
          etdDate: '2026-12-30',
          units: [
            {
              unitCode: 'PLT-SAFETY-1',
              unitName: '安全属性托盘',
              lengthMm: 1200,
              widthMm: 1000,
              heightMm: 900,
              grossWeightKg: 750,
              bearingLevel: 'A',
            },
          ],
        },
      });
      expect(createdRes.statusCode).toBe(201);
      const orderId = createdRes.json().order.id as string;
      const unitId = createdRes.json().units[0].id as string;

      // Normal edit works while the unit is unoccupied.
      const normalEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitId)}`,
        headers: { authorization: `Bearer ${aionToken}` },
        payload: { grossWeightKg: 800, expectedVersion: 1 },
      });
      expect(normalEdit.statusCode).toBe(200);
      expect(normalEdit.json().unit.version).toBe(2);
      expect(units.find((u) => u.id === unitId)?.gross_weight_kg).toBe(800);

      // Occupy the unit with a SELECTED plan.
      const activePlanId = `${orgId}:plan-active`;
      const activePlan = {
        id: activePlanId,
        organization_id: orgId,
        order_ids: [orderId],
        plan_no: 'PLAN-ACTIVE-1',
        plan_status: 'SELECTED',
        containers_json: [
          { id: 'ctn-active-1', status: 'WAIT_OP', placements: [{ unitId }] },
        ],
      };
      plans.push(activePlan);
      const unitRow = units.find((u) => u.id === unitId)!;
      unitRow.plan_status = 'PLANNED';
      unitRow.current_plan_id = activePlanId;
      unitRow.current_container_id = 'ctn-active-1';

      const blockedPayloads = [
        { lengthMm: 1300 },
        { grossWeightKg: 900 },
        { bearingLevel: 'B' },
        { maxLoadOnTopKg: 0 },
        { isHazmat: true, hazmatClass: '3' },
      ];
      for (const blockedPatch of blockedPayloads) {
        const blocked = await app.inject({
          method: 'PUT',
          url: `/api/v1/units/${encodeURIComponent(unitId)}`,
          headers: { authorization: `Bearer ${aionToken}` },
          payload: { ...blockedPatch, expectedVersion: 2 },
        });
        expect(blocked.statusCode).toBe(409);
        expect(blocked.json().error.code).toBe('UNIT_SAFETY_LOCKED');
      }
      expect(units.find((u) => u.id === unitId)).toMatchObject({
        length_mm: 1200,
        gross_weight_kg: 800,
        bearing_level: 'A',
        is_hazmat: false,
        version: 2,
      });

      // PARTIAL_VOID with the unit still in an active container remains locked.
      activePlan.plan_status = 'PARTIAL_VOID';
      activePlan.containers_json.push({
        id: 'ctn-voided-1',
        status: 'VOIDED',
        placements: [],
      });
      const stillBlocked = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitId)}`,
        headers: { authorization: `Bearer ${aionToken}` },
        payload: { grossWeightKg: 850, expectedVersion: 2 },
      });
      expect(stillBlocked.statusCode).toBe(409);
      expect(stillBlocked.json().error.code).toBe('UNIT_SAFETY_LOCKED');

      // Non-safety identity metadata may still be edited on an occupied unit.
      const renameRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitId)}`,
        headers: { authorization: `Bearer ${aionToken}` },
        payload: { unitName: '更名托盘', expectedVersion: 2 },
      });
      expect(renameRes.statusCode).toBe(200);
      expect(renameRes.json().unit.version).toBe(3);

      // Releasing the container/plan unlocks safety attribute edits.
      activePlan.plan_status = 'VOIDED';
      unitRow.plan_status = 'UNPLANNED';
      unitRow.current_plan_id = null;
      unitRow.current_container_id = null;
      const releasedEdit = await app.inject({
        method: 'PUT',
        url: `/api/v1/units/${encodeURIComponent(unitId)}`,
        headers: { authorization: `Bearer ${aionToken}` },
        payload: { grossWeightKg: 900, isHazmat: true, hazmatClass: '3', expectedVersion: 3 },
      });
      expect(releasedEdit.statusCode).toBe(200);
      expect(releasedEdit.json().unit.version).toBe(4);
      expect(units.find((u) => u.id === unitId)).toMatchObject({
        gross_weight_kg: 900,
        is_hazmat: true,
        hazmat_class: '3',
      });

      // Unit edits follow the same ordered order-lock protocol as select/void.
      expect(orderLocks).toContain(`${orgId}:order:${orderId}`);
      expect(orders).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});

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

interface QueryHookContext {
  connId: number;
  sql: string;
  values: unknown[];
}

interface TransactionalPoolHooks {
  beforeQuery?: (ctx: QueryHookContext) => Promise<void> | void;
  afterQuery?: (ctx: QueryHookContext) => Promise<void> | void;
  onLockWait?: (connId: number, orderId: string) => void;
}

function createTransactionalOrdersPool(orgId: string, users: MockUser[]) {
  const thresholds = {
    max_pallets_per_solve: 300,
    solve_timeout_sec: 30,
    max_csv_file_mb: 5,
    max_csv_rows: 1000,
    max_plan_versions: 20,
    version: 1,
  };

  const orders: Array<Record<string, unknown>> = [];
  const items: Array<Record<string, unknown>> = [];
  const units: Array<Record<string, unknown>> = [];
  const plans: Array<{ id: string; organization_id: string; order_ids: string[] }> = [];

  const hooks: TransactionalPoolHooks = {};
  let nextConnId = 0;

  interface LockEntry {
    owner: number;
    waiters: Array<() => void>;
  }
  const orderLocks = new Map<string, LockEntry>();

  const acquireOrderLock = async (connId: number, orderId: string): Promise<void> => {
    while (true) {
      const entry = orderLocks.get(orderId);
      if (!entry) {
        orderLocks.set(orderId, { owner: connId, waiters: [] });
        return;
      }
      if (entry.owner === connId) {
        return;
      }
      hooks.onLockWait?.(connId, orderId);
      await new Promise<void>((resolve) => {
        entry.waiters.push(resolve);
      });
    }
  };

  const releaseAllLocks = (connId: number) => {
    for (const [orderId, entry] of orderLocks.entries()) {
      if (entry.owner === connId) {
        const nextWaiter = entry.waiters.shift();
        if (nextWaiter) {
          // Clear current owner temporarily; woken waiter re-checks loop and acquires.
          orderLocks.delete(orderId);
          nextWaiter();
          for (const w of entry.waiters) w();
        } else {
          orderLocks.delete(orderId);
        }
      }
    }
  };

  const readOnlyQuery = async <T = Record<string, unknown>>(
    sql: string,
    values: unknown[] = [],
  ): Promise<QueryResultLike<T>> => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.includes('FROM users WHERE id = $1 AND organization_id = $2')) {
      const found = users.filter((u) => u.id === values[0] && u.organization_id === values[1]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.includes('FROM system_thresholds WHERE organization_id = $1')) {
      return { rows: [thresholds] as unknown as T[], rowCount: 1 };
    }
    throw new Error(`Unhandled pool.query in transactional mock: ${q}`);
  };

  const pool: DbPool = {
    query: readOnlyQuery,
    async connect(): Promise<DbClient> {
      const connId = ++nextConnId;
      let stagedOrders: Array<Record<string, unknown>> = [];
      let stagedItems: Array<Record<string, unknown>> = [];
      let stagedUnits: Array<Record<string, unknown>> = [];
      const stagedOrderUpdates = new Map<string, Record<string, unknown>>();

      const resetTx = () => {
        stagedOrders = [];
        stagedItems = [];
        stagedUnits = [];
        stagedOrderUpdates.clear();
        releaseAllLocks(connId);
      };

      const visibleOrders = () =>
        orders
          .map((o) => stagedOrderUpdates.get(String(o.id)) ?? o)
          .concat(stagedOrders);

      return {
        async query<T = Record<string, unknown>>(
          sql: string,
          values: unknown[] = [],
        ): Promise<QueryResultLike<T>> {
          const q = sql.replace(/\s+/g, ' ').trim();
          await hooks.beforeQuery?.({ connId, sql: q, values });

          let result: QueryResultLike<T>;

          if (q.startsWith('SELECT pg_advisory_xact_lock')) {
            result = { rows: [], rowCount: 1 };
          } else if (q.includes('FROM solve_tasks')) {
            result = { rows: [{ exists: false }] as unknown as T[], rowCount: 1 };
          } else if (q === 'BEGIN' || q.startsWith("SELECT set_config('app.current_org_id'")) {
            result = { rows: [], rowCount: 0 };
          } else if (q === 'COMMIT') {
            for (const [id, updatedRow] of stagedOrderUpdates.entries()) {
              const idx = orders.findIndex((o) => o.id === id);
              if (idx !== -1) orders[idx] = updatedRow;
            }
            orders.push(...stagedOrders);
            units.push(...stagedUnits);
            items.push(...stagedItems);
            resetTx();
            result = { rows: [], rowCount: 0 };
          } else if (q === 'ROLLBACK') {
            resetTx();
            result = { rows: [], rowCount: 0 };
          } else if (q.includes('FROM users WHERE id = $1 AND organization_id = $2')) {
            const found = users.filter((u) => u.id === values[0] && u.organization_id === values[1]);
            result = { rows: found as unknown as T[], rowCount: found.length };
          } else if (q.includes('FROM system_thresholds WHERE organization_id = $1')) {
            result = { rows: [thresholds] as unknown as T[], rowCount: 1 };
          } else if (q.includes('FROM kd_orders WHERE id = $1 AND organization_id = $2')) {
            const targetId = String(values[0]);
            if (/\bFOR UPDATE\b/i.test(q)) {
              if (orders.some((o) => o.id === targetId)) {
                await acquireOrderLock(connId, targetId);
              }
            }
            const found = visibleOrders()
              .filter((o) => o.id === targetId && o.organization_id === orgId)
              .map((o) => ({ ...o }));
            result = { rows: found as T[], rowCount: found.length };
          } else if (q.startsWith('SELECT id, brand_code FROM kd_orders WHERE organization_id = $1 AND order_no = $2')) {
            const targetOrderNo = String(values[1]);
            if (/\bFOR UPDATE\b/i.test(q)) {
              const committed = orders.find((o) => o.order_no === targetOrderNo);
              if (committed) {
                await acquireOrderLock(connId, String(committed.id));
              }
            }
            const found = visibleOrders()
              .filter((o) => o.order_no === targetOrderNo)
              .map((o) => ({ ...o }));
            result = { rows: found as T[], rowCount: found.length };
          } else if (q.includes('SELECT EXISTS (SELECT 1 FROM kd_order_items WHERE organization_id = $1 AND order_id = $2)')) {
            const exists = items.concat(stagedItems).some((i) => i.order_id === values[1]);
            result = { rows: [{ exists }] as unknown as T[], rowCount: 1 };
          } else if (q.includes('SELECT EXISTS (SELECT 1 FROM loading_units WHERE organization_id = $1 AND order_id = $2)')) {
            const exists = units.concat(stagedUnits).some((u) => u.order_id === values[1]);
            result = { rows: [{ exists }] as unknown as T[], rowCount: 1 };
          } else if (q.includes('SELECT EXISTS (SELECT 1 FROM loading_plans WHERE organization_id = $1 AND $2 = ANY(order_ids))')) {
            const exists = plans.some((p) => p.order_ids.includes(String(values[1])));
            result = { rows: [{ exists }] as unknown as T[], rowCount: 1 };
          } else if (q.startsWith('INSERT INTO kd_orders')) {
            const orderNo = String(values[2]);
            if (visibleOrders().some((o) => o.order_no === orderNo)) {
              throw Object.assign(new Error('dup order'), { code: '23505' });
            }
            const row: Record<string, unknown> = {
              id: values[0],
              organization_id: values[1],
              order_no: orderNo,
              order_batch_no: values[3],
              prod_batch_no: values[4],
              ship_batch_no: values[5],
              brand_code: values[6],
              kd_mode: values[7],
              dest_country: values[8],
              dest_country_name: values[9],
              shipping_line: values[10],
              vehicle_model: values[11],
              set_qty: values[12],
              etd_date: values[13],
              plan_status: 'UNPLANNED',
              version: 1,
            };
            stagedOrders.push(row);
            result = { rows: [{ ...row }] as T[], rowCount: 1 };
          } else if (q.startsWith('UPDATE kd_orders SET order_batch_no = $1')) {
            const targetId = String(values[12]);
            const expectedVer = values[14];
            await acquireOrderLock(connId, targetId);
            const cur = visibleOrders().find((x) => x.id === targetId && x.version === expectedVer);
            if (!cur) {
              result = { rows: [], rowCount: 0 };
            } else {
              const updatedRow: Record<string, unknown> = {
                ...cur,
                order_batch_no: values[0],
                prod_batch_no: values[1],
                ship_batch_no: values[2],
                brand_code: values[3],
                kd_mode: values[4],
                dest_country: values[5],
                dest_country_name: values[6],
                shipping_line: values[7],
                vehicle_model: values[8],
                set_qty: values[9],
                etd_date: values[10],
                version: Number(cur.version) + 1,
              };
              stagedOrderUpdates.set(targetId, updatedRow);
              result = { rows: [{ ...updatedRow }] as T[], rowCount: 1 };
            }
          } else if (q.startsWith('INSERT INTO loading_units')) {
            const row: Record<string, unknown> = {
              id: values[0],
              organization_id: values[1],
              order_id: values[2],
              order_no: values[3],
              brand_code: values[4],
              unit_code: values[5],
              unit_name: values[6],
              part_summary: values[7],
              length_mm: values[8],
              width_mm: values[9],
              height_mm: values[10],
              gross_weight_kg: values[11],
              bearing_level: values[12],
              bearing_source: values[13],
              max_load_on_top_kg: values.length > 20 ? values[14] : null,
              allow_yaw_90: values.length > 20 ? values[15] : values[13],
              allow_side_lying: values.length > 20 ? values[16] : values[14],
              load_priority: 1,
              is_hazmat: values.length > 20 ? values[18] : values[15],
              hazmat_class: values.length > 20 ? values[19] : values[16],
              un_number: null,
              is_irregular: false,
              plan_status: 'UNPLANNED',
              current_plan_id: null,
              current_container_id: null,
              version: 1,
            };
            stagedUnits.push(row);
            result = { rows: [{ ...row }] as T[], rowCount: 1 };
          } else if (q.startsWith('SELECT COUNT(*) AS cnt FROM kd_order_items')) {
            const cnt = items.concat(stagedItems).filter((i) => i.order_id === values[0]).length;
            result = { rows: [{ cnt }] as unknown as T[], rowCount: 1 };
          } else if (q.startsWith('INSERT INTO kd_order_items')) {
            const row: Record<string, unknown> = {
              id: values[0],
              organization_id: values[1],
              order_id: values[2],
              brand_code: values[3],
              line_no: values[4],
              part_no: values[5],
              part_name: values[6],
              req_qty: 1,
              packed_qty: 1,
              pallet_no: values[7],
              loading_unit_id: values[8],
              with_rack_flag: false,
              bearing_level: values[9],
              is_hazmat: values[10],
              hazmat_class: values[11],
              plan_status: 'UNPLANNED',
            };
            stagedItems.push(row);
            result = { rows: [{ ...row }] as T[], rowCount: 1 };
          } else if (q.startsWith('INSERT INTO audit_logs')) {
            result = { rows: [], rowCount: 1 };
          } else {
            throw new Error(`Unhandled query in transactional orders test mock: ${q}`);
          }

          await hooks.afterQuery?.({ connId, sql: q, values });
          return result;
        },
        release() {
          resetTx();
        },
      };
    },
  };

  return { pool, orders, items, units, hooks };
}

describe('concurrent order brand change vs child writes (P0 #3)', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const adminId = '22222222-2222-4222-8222-222222222222';
  const aionPlannerId = '33333333-3333-4333-8333-333333333333';

  const users: MockUser[] = [
    {
      id: adminId,
      organization_id: orgId,
      username: 'admin',
      display_name: '管理员',
      role_code: 'BIZ_ADMIN',
      allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
      status: 'ACTIVE',
      must_change_password: false,
    },
    {
      id: aionPlannerId,
      organization_id: orgId,
      username: 'planner_aion',
      display_name: '埃安计划员',
      role_code: 'LOAD_PLANNER',
      allowed_brands: ['GAC_AION'],
      status: 'ACTIVE',
      must_change_password: false,
    },
  ];

  async function seedEmptyAionOrder(
    app: Awaited<ReturnType<typeof buildApp>>,
    adminToken: string,
    orderNo: string,
  ): Promise<string> {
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

  it('rejects brand change with 409 when manual unit append commits first', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, orders, units, items, hooks } = createTransactionalOrdersPool(orgId, users);
    const app = await buildApp({ env, pool, logger: false });

    const appendReadDone = createDeferred();
    const allowAppendContinue = createDeferred();
    const brandBlockedOnLock = createDeferred();
    const brandBeforeUpdate = createDeferred();
    const allowBrandUpdate = createDeferred();

    try {
      const adminToken = await signAccessToken({ sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'admin' }, env.JWT_SECRET);
      const aionToken = await signAccessToken({ sub: aionPlannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' }, env.JWT_SECRET);
      const orderId = await seedEmptyAionOrder(app, adminToken, 'KD-CONC-UNIT-01');

      let appendConnId: number | null = null;
      hooks.afterQuery = async ({ connId, sql }) => {
        if (appendConnId === null && sql.startsWith('SELECT id, order_no, brand_code FROM kd_orders WHERE id = $1 AND organization_id = $2')) {
          appendConnId = connId;
          appendReadDone.resolve();
          await allowAppendContinue.promise;
        }
      };
      hooks.beforeQuery = async ({ connId, sql }) => {
        if (appendConnId !== null && connId !== appendConnId && sql.startsWith('UPDATE kd_orders SET')) {
          brandBeforeUpdate.resolve();
          await allowBrandUpdate.promise;
        }
      };
      hooks.onLockWait = (connId, lockedOrderId) => {
        if (appendConnId !== null && connId !== appendConnId && lockedOrderId === orderId) {
          brandBlockedOnLock.resolve();
        }
      };

      const appendPromise = app.inject({
        method: 'POST',
        url: `/api/v1/orders/${encodeURIComponent(orderId)}/units`,
        headers: { authorization: `Bearer ${aionToken}` },
        payload: {
          unitCode: 'PLT-CONC-1',
          unitName: '并发新增托盘',
          lengthMm: 1200,
          widthMm: 1000,
          heightMm: 900,
          grossWeightKg: 650,
          bearingLevel: 'A',
        },
      });

      await appendReadDone.promise;

      const brandChangePromise = app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(orderId)}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
      });

      await Promise.race([brandBlockedOnLock.promise, brandBeforeUpdate.promise]);
      allowAppendContinue.resolve();
      const appendRes = await appendPromise;
      allowBrandUpdate.resolve();
      const brandRes = await brandChangePromise;

      expect(appendRes.statusCode).toBe(201);
      expect(brandRes.statusCode).toBe(409);
      expect(brandRes.json().error.code).toBe('ORDER_BRAND_CHANGE_FORBIDDEN');

      expect(orders).toHaveLength(1);
      expect(orders[0].brand_code).toBe('GAC_AION');
      expect(orders[0].version).toBe(1);
      expect(units).toHaveLength(1);
      expect(units[0].brand_code).toBe('GAC_AION');
      expect(items).toHaveLength(1);
      expect(items[0].brand_code).toBe('GAC_AION');
    } finally {
      allowAppendContinue.resolve();
      allowBrandUpdate.resolve();
      await app.close();
    }
  });

  it('rejects manual unit append from old-brand planner with 403 when brand change commits first', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, orders, units, items, hooks } = createTransactionalOrdersPool(orgId, users);
    const app = await buildApp({ env, pool, logger: false });

    const brandReadDone = createDeferred();
    const allowBrandContinue = createDeferred();
    const appendBlockedOnLock = createDeferred();
    const appendBeforeInsert = createDeferred();
    const allowAppendInsert = createDeferred();

    try {
      const adminToken = await signAccessToken({ sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'admin' }, env.JWT_SECRET);
      const aionToken = await signAccessToken({ sub: aionPlannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' }, env.JWT_SECRET);
      const orderId = await seedEmptyAionOrder(app, adminToken, 'KD-CONC-UNIT-02');

      let brandConnId: number | null = null;
      hooks.afterQuery = async ({ connId, sql }) => {
        if (brandConnId === null && sql.includes('order_batch_no') && sql.includes('FROM kd_orders WHERE id = $1 AND organization_id = $2')) {
          brandConnId = connId;
          brandReadDone.resolve();
          await allowBrandContinue.promise;
        }
      };
      hooks.beforeQuery = async ({ connId, sql }) => {
        if (brandConnId !== null && connId !== brandConnId && sql.startsWith('INSERT INTO loading_units')) {
          appendBeforeInsert.resolve();
          await allowAppendInsert.promise;
        }
      };
      hooks.onLockWait = (connId, lockedOrderId) => {
        if (brandConnId !== null && connId !== brandConnId && lockedOrderId === orderId) {
          appendBlockedOnLock.resolve();
        }
      };

      const brandChangePromise = app.inject({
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
          unitCode: 'PLT-CONC-2',
          unitName: '旧品牌越权托盘',
          lengthMm: 1200,
          widthMm: 1000,
          heightMm: 900,
          grossWeightKg: 650,
          bearingLevel: 'A',
        },
      });

      await Promise.race([appendBlockedOnLock.promise, appendBeforeInsert.promise]);
      allowBrandContinue.resolve();
      const brandRes = await brandChangePromise;
      allowAppendInsert.resolve();
      const appendRes = await appendPromise;

      expect(brandRes.statusCode).toBe(200);
      expect(brandRes.json().order.brandCode).toBe('GAC_TRUMPCHI');
      expect(appendRes.statusCode).toBe(403);
      expect(appendRes.json().error.code).toBe('FORBIDDEN_BRAND');

      expect(orders).toHaveLength(1);
      expect(orders[0].brand_code).toBe('GAC_TRUMPCHI');
      expect(orders[0].version).toBe(2);
      expect(units).toHaveLength(0);
      expect(items).toHaveLength(0);
    } finally {
      allowBrandContinue.resolve();
      allowAppendInsert.resolve();
      await app.close();
    }
  });

  it('rejects brand change with 409 when CSV append to existing order commits first', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, orders, units, items, hooks } = createTransactionalOrdersPool(orgId, users);
    const app = await buildApp({ env, pool, logger: false });

    const csvReadDone = createDeferred();
    const allowCsvContinue = createDeferred();
    const brandBlockedOnLock = createDeferred();
    const brandBeforeUpdate = createDeferred();
    const allowBrandUpdate = createDeferred();

    try {
      const adminToken = await signAccessToken({ sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'admin' }, env.JWT_SECRET);
      const aionToken = await signAccessToken({ sub: aionPlannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' }, env.JWT_SECRET);
      const orderId = await seedEmptyAionOrder(app, adminToken, 'KD-CONC-CSV-01');

      let csvConnId: number | null = null;
      hooks.afterQuery = async ({ connId, sql }) => {
        if (csvConnId === null && sql.startsWith('SELECT id, brand_code FROM kd_orders WHERE organization_id = $1 AND order_no = $2')) {
          csvConnId = connId;
          csvReadDone.resolve();
          await allowCsvContinue.promise;
        }
      };
      hooks.beforeQuery = async ({ connId, sql }) => {
        if (csvConnId !== null && connId !== csvConnId && sql.startsWith('UPDATE kd_orders SET')) {
          brandBeforeUpdate.resolve();
          await allowBrandUpdate.promise;
        }
      };
      hooks.onLockWait = (connId, lockedOrderId) => {
        if (csvConnId !== null && connId !== csvConnId && lockedOrderId === orderId) {
          brandBlockedOnLock.resolve();
        }
      };

      const csvText = [
        'order_no,brand_code,kd_mode,dest_country,dest_country_name,shipping_line,vehicle_model,set_qty,etd_date,unit_code,unit_name,part_summary,length_mm,width_mm,height_mm,gross_weight_kg,bearing_level',
        'KD-CONC-CSV-01,GAC_AION,SKD,TH,泰国,东南亚线,AION Y,20,2026-12-30,PLT-CSV-1,电驱托盘,电驱×20,1200,1000,900,700,A',
        'KD-CONC-CSV-01,GAC_AION,SKD,TH,泰国,东南亚线,AION Y,20,2026-12-30,PLT-CSV-2,电池托盘,电池×20,1100,900,800,550,B',
      ].join('\n');
      const mp = buildMultipartCsv('append.csv', csvText);

      const csvPromise = app.inject({
        method: 'POST',
        url: '/api/v1/orders/import-csv',
        headers: { authorization: `Bearer ${aionToken}`, ...mp.headers },
        payload: mp.payload,
      });

      await csvReadDone.promise;

      const brandChangePromise = app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(orderId)}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
      });

      await Promise.race([brandBlockedOnLock.promise, brandBeforeUpdate.promise]);
      allowCsvContinue.resolve();
      const csvRes = await csvPromise;
      allowBrandUpdate.resolve();
      const brandRes = await brandChangePromise;

      expect(csvRes.statusCode).toBe(201);
      expect(csvRes.json()).toMatchObject({ importedOrders: 0, importedUnits: 2 });
      expect(brandRes.statusCode).toBe(409);
      expect(brandRes.json().error.code).toBe('ORDER_BRAND_CHANGE_FORBIDDEN');

      expect(orders).toHaveLength(1);
      expect(orders[0].brand_code).toBe('GAC_AION');
      expect(orders[0].version).toBe(1);
      expect(units).toHaveLength(2);
      expect(units.every((u) => u.brand_code === 'GAC_AION')).toBe(true);
      expect(items).toHaveLength(2);
      expect(items.every((i) => i.brand_code === 'GAC_AION')).toBe(true);
    } finally {
      allowCsvContinue.resolve();
      allowBrandUpdate.resolve();
      await app.close();
    }
  });

  it('rejects CSV append from old-brand planner with 403 and rolls back entire batch when brand change commits first', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, orders, units, items, hooks } = createTransactionalOrdersPool(orgId, users);
    const app = await buildApp({ env, pool, logger: false });

    const brandReadDone = createDeferred();
    const allowBrandContinue = createDeferred();
    const csvBlockedOnLock = createDeferred();
    const csvBeforeTargetInsert = createDeferred();
    const allowCsvTargetInsert = createDeferred();

    try {
      const adminToken = await signAccessToken({ sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'admin' }, env.JWT_SECRET);
      const aionToken = await signAccessToken({ sub: aionPlannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' }, env.JWT_SECRET);
      const targetOrderId = await seedEmptyAionOrder(app, adminToken, 'KD-CSV-B-TARGET');

      let brandConnId: number | null = null;
      hooks.afterQuery = async ({ connId, sql }) => {
        if (brandConnId === null && sql.includes('order_batch_no') && sql.includes('FROM kd_orders WHERE id = $1 AND organization_id = $2')) {
          brandConnId = connId;
          brandReadDone.resolve();
          await allowBrandContinue.promise;
        }
      };
      hooks.beforeQuery = async ({ connId, sql, values }) => {
        if (
          brandConnId !== null &&
          connId !== brandConnId &&
          sql.startsWith('INSERT INTO loading_units') &&
          values[3] === 'KD-CSV-B-TARGET'
        ) {
          csvBeforeTargetInsert.resolve();
          await allowCsvTargetInsert.promise;
        }
      };
      hooks.onLockWait = (connId, lockedOrderId) => {
        if (brandConnId !== null && connId !== brandConnId && lockedOrderId === targetOrderId) {
          csvBlockedOnLock.resolve();
        }
      };

      const brandChangePromise = app.inject({
        method: 'PUT',
        url: `/api/v1/orders/${encodeURIComponent(targetOrderId)}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { brandCode: 'GAC_TRUMPCHI', expectedVersion: 1 },
      });

      await brandReadDone.promise;

      const csvText = [
        'order_no,brand_code,kd_mode,dest_country,dest_country_name,shipping_line,vehicle_model,set_qty,etd_date,unit_code,unit_name,part_summary,length_mm,width_mm,height_mm,gross_weight_kg,bearing_level',
        'KD-CSV-A-NEW,GAC_AION,SKD,TH,泰国,东南亚线,AION Y,10,2026-12-30,PLT-NEW-1,新订单托盘,新订单×10,1200,1000,900,600,A',
        'KD-CSV-B-TARGET,GAC_AION,SKD,TH,泰国,东南亚线,AION Y,20,2026-12-30,PLT-TGT-1,目标订单托盘,目标×20,1200,1000,900,700,A',
      ].join('\n');
      const mp = buildMultipartCsv('multi.csv', csvText);

      const csvPromise = app.inject({
        method: 'POST',
        url: '/api/v1/orders/import-csv',
        headers: { authorization: `Bearer ${aionToken}`, ...mp.headers },
        payload: mp.payload,
      });

      await Promise.race([csvBlockedOnLock.promise, csvBeforeTargetInsert.promise]);
      allowBrandContinue.resolve();
      const brandRes = await brandChangePromise;
      allowCsvTargetInsert.resolve();
      const csvRes = await csvPromise;

      expect(brandRes.statusCode).toBe(200);
      expect(brandRes.json().order.brandCode).toBe('GAC_TRUMPCHI');
      expect(csvRes.statusCode).toBe(403);
      expect(csvRes.json().error.code).toBe('FORBIDDEN_BRAND');

      // Target order keeps GAC_TRUMPCHI & version 2; full CSV batch rolled back (no KD-CSV-A-NEW or units/items)
      expect(orders).toHaveLength(1);
      expect(orders[0].order_no).toBe('KD-CSV-B-TARGET');
      expect(orders[0].brand_code).toBe('GAC_TRUMPCHI');
      expect(orders[0].version).toBe(2);
      expect(units).toHaveLength(0);
      expect(items).toHaveLength(0);
    } finally {
      allowBrandContinue.resolve();
      allowCsvTargetInsert.resolve();
      await app.close();
    }
  });
});
