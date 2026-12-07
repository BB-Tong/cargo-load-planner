import { describe, expect, it } from 'vitest';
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

function createIntegrationPool(users: MockUser[]) {
  const inbound: Array<Record<string, unknown>> = [];
  const outbound: Array<Record<string, unknown>> = [];
  const actuals: Array<Record<string, unknown>> = [];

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
      q.startsWith('INSERT INTO kd_orders') ||
      q.startsWith('INSERT INTO loading_units') ||
      q.startsWith('INSERT INTO kd_order_items') ||
      q.startsWith('INSERT INTO audit_logs')
    ) {
      return { rows: [], rowCount: 0 };
    }
    if (q.includes('FROM users WHERE id = $1 AND organization_id = $2')) {
      const found = users.filter((u) => u.id === values[0] && u.organization_id === values[1]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.includes('FROM inbound_logs')) {
      const brands = values[1] as string[];
      const rows = inbound.filter((r) => brands.includes(String(r.brand_code)));
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM esb_outbound_logs')) {
      const brands = values[1] as string[];
      const rows = outbound.filter((r) => brands.includes(String(r.brand_code)));
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM actual_loading_records')) {
      const brands = values[1] as string[];
      const rows = actuals.filter((r) => brands.includes(String(r.brand_code)));
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.startsWith('INSERT INTO inbound_logs')) {
      inbound.push({
        id: values[0],
        brand_code: values[2],
        trace_id: values[3],
        source_sys: 'MOCK',
        biz_type: 'KD_ORDER',
        order_no: values[4],
        process_status: 'PARSED',
        summary: values[5],
        received_time: new Date().toISOString(),
      });
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO esb_outbound_logs')) {
      outbound.push({
        id: values[0],
        brand_code: values[2],
        trace_id: values[3],
        biz_type: 'ACTUAL_RECALC',
        biz_ref_no: values[4],
        send_status: 'SUCCESS',
        summary: values[5],
        create_time: new Date().toISOString(),
      });
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO actual_loading_records')) {
      const row = {
        id: values[0],
        brand_code: values[2],
        virtual_ctn_no: values[3],
        real_ctn_no: values[4],
        container_code: values[5],
        planned_load_pct: values[6],
        actual_load_pct: values[7],
        diff_reason_code: values[8],
        diff_note: values[9],
        recalc_time: new Date().toISOString(),
      };
      actuals.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    throw new Error(`Unhandled query in integration test mock: ${q}`);
  };

  const pool: DbPool = {
    query: runQuery,
    async connect(): Promise<DbClient> {
      return { query: runQuery, release() {} };
    },
  };

  return { pool };
}

describe('integration & actual loading review routes', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const plannerId = '33333333-3333-4333-8333-333333333333';
  const operatorId = '55555555-5555-4555-8555-555555555555';

  const users: MockUser[] = [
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

  it('persists mock orders and actual loading records with brand & role enforcement', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool } = createIntegrationPool(users);
    const app = await buildApp({ env, pool, logger: false });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const opToken = await signAccessToken(
        { sub: operatorId, orgId, role: 'OPERATOR', username: 'operator_aion' },
        env.JWT_SECRET,
      );

      // Cross-brand mock injection blocked
      const badMock = await app.inject({
        method: 'POST',
        url: '/api/v1/integration/mock-order',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { brandCode: 'GAC_TRUMPCHI' },
      });
      expect(badMock.statusCode).toBe(403);

      // Valid mock order injection
      const okMock = await app.inject({
        method: 'POST',
        url: '/api/v1/integration/mock-order',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { brandCode: 'GAC_AION' },
      });
      expect(okMock.statusCode).toBe(201);
      expect(okMock.json().unitCount).toBe(10);

      // Manual actual record & mock recalc
      const manualAct = await app.inject({
        method: 'POST',
        url: '/api/v1/integration/actual-records',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          brandCode: 'GAC_AION',
          virtualCtnNo: 'VCTN-001',
          realCtnNo: 'CSLU1234567',
          containerCode: '40HQ',
          plannedLoadPct: 87.5,
          actualLoadPct: 86.2,
          diffReasonCode: 'SWAP',
          diffNote: '现场换位',
        },
      });
      expect(manualAct.statusCode).toBe(201);

      const mockAct = await app.inject({
        method: 'POST',
        url: '/api/v1/integration/actual-records',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { mode: 'mock_recalc', brandCode: 'GAC_AION' },
      });
      expect(mockAct.statusCode).toBe(201);

      // OPERATOR can read overview, blocked from writes
      const overviewRes = await app.inject({
        method: 'GET',
        url: '/api/v1/integration/overview',
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(overviewRes.statusCode).toBe(200);
      expect(overviewRes.json().inboundLogs).toHaveLength(1);
      expect(overviewRes.json().actualRecords).toHaveLength(2);
      expect(overviewRes.json().outboundLogs).toHaveLength(2);

      const opWrite = await app.inject({
        method: 'POST',
        url: '/api/v1/integration/mock-order',
        headers: { authorization: `Bearer ${opToken}` },
        payload: { brandCode: 'GAC_AION' },
      });
      expect(opWrite.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });
});
