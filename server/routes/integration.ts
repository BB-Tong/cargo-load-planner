import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ActualLoadingRecord, EsbOutboundLog, InboundLog } from '../../src/smartpack/types';
import type { ConcreteBrandCode } from '../auth/jwt';
import type { AppEnv } from '../config/env';
import { withTenantTx, type DbPool } from '../db/pool';
import {
  assertBrandAllowed,
  effectiveAllowedBrands,
  type AuthGuards,
} from '../middleware/auth';
import { recordAuditLog } from '../services/audit';

const mockOrderSchema = z
  .object({
    brandCode: z.enum(['GAC_AION', 'GAC_TRUMPCHI']).optional(),
  })
  .optional();

const actualRecordSchema = z.union([
  z.object({
    mode: z.literal('mock_recalc'),
    brandCode: z.enum(['GAC_AION', 'GAC_TRUMPCHI']).optional(),
  }),
  z.object({
    mode: z.literal('manual').optional(),
    brandCode: z.enum(['GAC_AION', 'GAC_TRUMPCHI']),
    virtualCtnNo: z.string().trim().min(1).max(64),
    realCtnNo: z.string().trim().min(1).max(64),
    containerCode: z.string().trim().min(1).max(32),
    plannedLoadPct: z.number().min(0).max(100),
    actualLoadPct: z.number().min(0).max(100),
    diffReasonCode: z.enum(['MATCH', 'SHORT_LOAD', 'WRONG_LOAD', 'SWAP']),
    diffNote: z.string().trim().max(300).default(''),
  }),
]);

export function registerIntegrationRoutes(
  app: FastifyInstance,
  deps: { env: AppEnv; pool: DbPool; guards: AuthGuards },
): void {
  const { pool, guards } = deps;
  const writeGuard = [guards.requireAuth, guards.requireRoles('BIZ_ADMIN', 'LOAD_PLANNER')];

  app.get<{ Querystring: { brandCode?: string } }>(
    '/api/v1/integration/overview',
    { preHandler: [guards.requireAuth] },
    async (req, reply) => {
      const auth = req.auth!;
      const qBrand = req.query?.brandCode;
      let brands: ConcreteBrandCode[];
      if (qBrand && qBrand !== 'ALL') {
        assertBrandAllowed(auth, qBrand);
        brands = [qBrand as ConcreteBrandCode];
      } else {
        brands = effectiveAllowedBrands(auth);
      }

      const result = await withTenantTx(pool, auth.organizationId, async (client) => {
        const [inRes, outRes, actRes] = await Promise.all([
          client.query<{
            id: string;
            trace_id: string;
            source_sys: InboundLog['sourceSys'];
            biz_type: InboundLog['bizType'];
            order_no: string;
            process_status: InboundLog['processStatus'];
            summary: string;
            received_time: string;
          }>(
            `SELECT id, trace_id, source_sys, biz_type, order_no, process_status, summary, received_time
             FROM inbound_logs
             WHERE organization_id = $1 AND brand_code = ANY($2::text[])
             ORDER BY received_time DESC LIMIT 100`,
            [auth.organizationId, brands],
          ),
          client.query<{
            id: string;
            trace_id: string;
            biz_type: EsbOutboundLog['bizType'];
            biz_ref_no: string;
            send_status: EsbOutboundLog['sendStatus'];
            summary: string;
            create_time: string;
          }>(
            `SELECT id, trace_id, biz_type, biz_ref_no, send_status, summary, create_time
             FROM esb_outbound_logs
             WHERE organization_id = $1 AND brand_code = ANY($2::text[])
             ORDER BY create_time DESC LIMIT 100`,
            [auth.organizationId, brands],
          ),
          client.query<{
            id: string;
            virtual_ctn_no: string;
            real_ctn_no: string;
            container_code: string;
            planned_load_pct: number;
            actual_load_pct: number;
            diff_reason_code: ActualLoadingRecord['diffReasonCode'];
            diff_note: string;
            recalc_time: string;
          }>(
            `SELECT id, virtual_ctn_no, real_ctn_no, container_code, planned_load_pct,
                    actual_load_pct, diff_reason_code, diff_note, recalc_time
             FROM actual_loading_records
             WHERE organization_id = $1 AND brand_code = ANY($2::text[])
             ORDER BY recalc_time DESC LIMIT 100`,
            [auth.organizationId, brands],
          ),
        ]);

        return {
          inboundLogs: inRes.rows.map<InboundLog>((r) => ({
            id: r.id,
            traceId: r.trace_id,
            sourceSys: r.source_sys,
            bizType: r.biz_type,
            orderNo: r.order_no,
            processStatus: r.process_status,
            summary: r.summary,
            receivedTime: r.received_time,
          })),
          outboundLogs: outRes.rows.map<EsbOutboundLog>((r) => ({
            id: r.id,
            traceId: r.trace_id,
            bizType: r.biz_type,
            bizRefNo: r.biz_ref_no,
            sendStatus: r.send_status,
            summary: r.summary,
            createTime: r.create_time,
          })),
          actualRecords: actRes.rows.map<ActualLoadingRecord>((r) => ({
            id: r.id,
            virtualCtnNo: r.virtual_ctn_no,
            realCtnNo: r.real_ctn_no,
            containerCode: r.container_code,
            plannedLoadPct: r.planned_load_pct,
            actualLoadPct: r.actual_load_pct,
            diffReasonCode: r.diff_reason_code,
            diffNote: r.diff_note,
            recalcTime: r.recalc_time,
          })),
        };
      });

      return reply.status(200).send(result);
    },
  );

  app.post('/api/v1/integration/mock-order', { preHandler: writeGuard }, async (req, reply) => {
    const auth = req.auth!;
    const body = mockOrderSchema.parse(req.body ?? {});
    const allowed = effectiveAllowedBrands(auth);
    const targetBrand: ConcreteBrandCode = body?.brandCode ?? allowed[0] ?? 'GAC_AION';
    assertBrandAllowed(auth, targetBrand);

    const suffix = Date.now().toString().slice(-5);
    const orderId = `${auth.organizationId}:ord-mock-${suffix}`;
    const orderNo = `KD-MOCK-${targetBrand === 'GAC_AION' ? 'AION' : 'GA'}-${suffix}`;

    const created = await withTenantTx(pool, auth.organizationId, async (client) => {
      await client.query(
        `INSERT INTO kd_orders (
           id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
           brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
           vehicle_model, set_qty, etd_date, plan_status, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'SKD','TH','泰国','东南亚线',$8,30,'2026-12-31','UNPLANNED',$9,$9)`,
        [
          orderId,
          auth.organizationId,
          orderNo,
          `OB-${suffix}`,
          `PB-${suffix}`,
          `SB-${suffix}`,
          targetBrand,
          targetBrand === 'GAC_AION' ? 'AION Y Plus' : 'GS3 影速',
          auth.userId,
        ],
      );

      const unitIds: string[] = [];
      for (let i = 1; i <= 10; i++) {
        const unitId = `${auth.organizationId}:unit-mock-${suffix}-${i}`;
        const itemId = `${auth.organizationId}:item-mock-${suffix}-${i}`;
        const unitCode = `PLT-M${suffix}-${String(i).padStart(2, '0')}`;
        const bearing = i <= 4 ? 'A' : i <= 7 ? 'B' : 'C';

        await client.query(
          `INSERT INTO loading_units (
             id, organization_id, order_id, order_no, brand_code, unit_code, unit_name,
             part_summary, length_mm, width_mm, height_mm, gross_weight_kg,
             bearing_level, bearing_source, allow_yaw_90, allow_side_lying,
             load_priority, is_hazmat, is_irregular, plan_status, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1200,1000,900,620,$9,'DERIVED',TRUE,FALSE,1,FALSE,FALSE,'UNPLANNED',$10)`,
          [
            unitId,
            auth.organizationId,
            orderId,
            orderNo,
            targetBrand,
            unitCode,
            `Mock KD 托盘 #${i}`,
            `标准总成件 × ${i}`,
            bearing,
            auth.userId,
          ],
        );
        await client.query(
          `INSERT INTO kd_order_items (
             id, organization_id, order_id, brand_code, line_no, part_no, part_name,
             req_qty, packed_qty, pallet_no, loading_unit_id, with_rack_flag,
             bearing_level, is_hazmat, plan_status
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,1,1,$8,$9,FALSE,$10,FALSE,'UNPLANNED')`,
          [
            itemId,
            auth.organizationId,
            orderId,
            targetBrand,
            String(i * 10),
            unitCode,
            `Mock KD 托盘 #${i}`,
            unitCode,
            unitId,
            bearing,
          ],
        );
        unitIds.push(unitId);
      }

      const logId = `${auth.organizationId}:in-${crypto.randomUUID().slice(0, 8)}`;
      const traceId = `ESB-MOCK-${suffix}`;
      await client.query(
        `INSERT INTO inbound_logs (
           id, organization_id, brand_code, trace_id, source_sys, biz_type,
           order_no, process_status, summary
         ) VALUES ($1,$2,$3,$4,'MOCK','KD_ORDER',$5,'PARSED',$6)`,
        [
          logId,
          auth.organizationId,
          targetBrand,
          traceId,
          orderNo,
          `Mock 注入新 KD 订单 ${orderNo}（10 托齐套入库成功）`,
        ],
      );

      await recordAuditLog(client, {
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'MOCK_INBOUND_ORDER',
        resourceType: 'KD_ORDER',
        resourceId: orderId,
        summary: `Mock 注入 KD 订单 ${orderNo}（10 托）`,
      });

      return { orderId, orderNo, unitCount: unitIds.length, traceId };
    });

    return reply.status(201).send(created);
  });

  app.post('/api/v1/integration/actual-records', { preHandler: writeGuard }, async (req, reply) => {
    const auth = req.auth!;
    const body = actualRecordSchema.parse(req.body);
    const allowed = effectiveAllowedBrands(auth);
    const brandCode: ConcreteBrandCode =
      'brandCode' in body && body.brandCode ? body.brandCode : allowed[0] ?? 'GAC_AION';
    assertBrandAllowed(auth, brandCode);

    const record = await withTenantTx(pool, auth.organizationId, async (client) => {
      const id = `${auth.organizationId}:act-${crypto.randomUUID().slice(0, 8)}`;
      const isMock = body.mode === 'mock_recalc';
      const suffix = Date.now().toString().slice(-4);
      const virtualCtnNo = isMock ? `VCTN-MOCK-${suffix}` : body.virtualCtnNo;
      const realCtnNo = isMock ? `CSLU780${suffix}` : body.realCtnNo;
      const containerCode = isMock ? '40HQ' : body.containerCode;
      const plannedLoadPct = isMock ? 88.2 : body.plannedLoadPct;
      const actualLoadPct = isMock ? 86.7 : body.actualLoadPct;
      const diffReasonCode = isMock ? 'SHORT_LOAD' : body.diffReasonCode;
      const diffNote = isMock
        ? '模拟现场扫码重算：末排少装 1 托，同口径满载率偏差 -1.5pp'
        : body.diffNote;

      const res = await client.query<{
        id: string;
        virtual_ctn_no: string;
        real_ctn_no: string;
        container_code: string;
        planned_load_pct: number;
        actual_load_pct: number;
        diff_reason_code: ActualLoadingRecord['diffReasonCode'];
        diff_note: string;
        recalc_time: string;
      }>(
        `INSERT INTO actual_loading_records (
           id, organization_id, brand_code, virtual_ctn_no, real_ctn_no, container_code,
           planned_load_pct, actual_load_pct, diff_reason_code, diff_note, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING id, virtual_ctn_no, real_ctn_no, container_code, planned_load_pct,
                   actual_load_pct, diff_reason_code, diff_note, recalc_time`,
        [
          id,
          auth.organizationId,
          brandCode,
          virtualCtnNo,
          realCtnNo,
          containerCode,
          plannedLoadPct,
          actualLoadPct,
          diffReasonCode,
          diffNote,
          auth.userId,
        ],
      );

      await client.query(
        `INSERT INTO esb_outbound_logs (
           id, organization_id, brand_code, trace_id, biz_type, biz_ref_no, send_status, summary
         ) VALUES ($1,$2,$3,$4,'ACTUAL_RECALC',$5,'SUCCESS',$6)`,
        [
          `${auth.organizationId}:out-${crypto.randomUUID().slice(0, 8)}`,
          auth.organizationId,
          brandCode,
          `ESB-ACT-${suffix}`,
          realCtnNo,
          `实绩箱 ${realCtnNo} 满载率重算完成（${actualLoadPct}%）`,
        ],
      );

      await recordAuditLog(client, {
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'CREATE_ACTUAL_RECORD',
        resourceType: 'ACTUAL_RECORD',
        resourceId: id,
        summary: `录入实绩重算记录 ${realCtnNo}（实绩 ${actualLoadPct}%）`,
      });

      const r = res.rows[0];
      return {
        id: r.id,
        virtualCtnNo: r.virtual_ctn_no,
        realCtnNo: r.real_ctn_no,
        containerCode: r.container_code,
        plannedLoadPct: r.planned_load_pct,
        actualLoadPct: r.actual_load_pct,
        diffReasonCode: r.diff_reason_code,
        diffNote: r.diff_note,
        recalcTime: r.recalc_time,
      } satisfies ActualLoadingRecord;
    });

    return reply.status(201).send({ record });
  });
}
