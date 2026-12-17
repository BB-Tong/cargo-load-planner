import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  BearingLevel,
  KdMode,
  KdOrder,
  KdOrderItem,
  LoadingUnit,
  OrderPlanStatus,
} from '../../src/smartpack/types';
import type { ConcreteBrandCode } from '../auth/jwt';
import type { AppEnv } from '../config/env';
import { withTenantTx, type DbClient, type DbPool } from '../db/pool';
import {
  AppHttpError,
  assertBrandAllowed,
  effectiveAllowedBrands,
  type AuthGuards,
} from '../middleware/auth';
import { recordAuditLog } from '../services/audit';
import { buildOrdersCsvTemplate, parseOrdersCsv } from '../services/csvImport';

// 改品牌、初算与选定均先按同一顺序拿事务锁，再锁父订单行。
export async function acquireOrderedOrderLocks(
  client: DbClient,
  organizationId: string,
  orderIds: string[],
): Promise<void> {
  const uniqueSorted = Array.from(new Set(orderIds)).sort();
  for (const orderId of uniqueSorted) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `${organizationId}:order:${orderId}`,
    ]);
  }
}

const brandSchema = z.enum(['GAC_AION', 'GAC_TRUMPCHI']);
const kdModeSchema = z.enum(['DKD', 'SKD', 'CKD']);
const bearingSchema = z.enum(['A', 'B', 'C', 'D']);

const unitInputSchema = z.object({
  unitCode: z.string().trim().min(1, '托盘号不能为空').max(64),
  unitName: z.string().trim().min(1, '货物名称不能为空').max(128),
  partSummary: z.string().trim().min(1).max(256).optional(),
  lengthMm: z.number().int().min(100).max(15000),
  widthMm: z.number().int().min(100).max(15000),
  heightMm: z.number().int().min(100).max(15000),
  grossWeightKg: z.number().min(0.1).max(30000),
  bearingLevel: bearingSchema,
  bearingSource: z.enum(['DERIVED', 'MANUAL']).default('MANUAL'),
  maxLoadOnTopKg: z.number().min(0).max(30000).optional(),
  allowYaw90: z.boolean().default(true),
  allowSideLying: z.boolean().default(false),
  loadPriority: z.number().int().min(1).max(99).default(1),
  isHazmat: z.boolean().default(false),
  hazmatClass: z.string().trim().max(16).optional(),
  unNumber: z.string().trim().max(16).optional(),
  isIrregular: z.boolean().default(false),
});

const createOrderSchema = z.object({
  orderNo: z.string().trim().min(1, '订单号不能为空').max(64),
  orderBatchNo: z.string().trim().min(1).max(64).optional(),
  prodBatchNo: z.string().trim().min(1).max(64).optional(),
  shipBatchNo: z.string().trim().min(1).max(64).optional(),
  brandCode: brandSchema,
  kdMode: kdModeSchema,
  destCountry: z.string().trim().min(1, '目的国代码不能为空').max(16),
  destCountryName: z.string().trim().min(1).max(64).optional(),
  shippingLine: z.string().trim().min(1).max(64).default('海运干线'),
  vehicleModel: z.string().trim().min(1, '车型不能为空').max(64),
  setQty: z.number().int().min(1).max(10000),
  etdDate: z.string().trim().min(1).max(32),
  units: z.array(unitInputSchema).max(300).optional(),
});

const updateOrderSchema = z.object({
  orderBatchNo: z.string().trim().min(1).max(64).optional(),
  prodBatchNo: z.string().trim().min(1).max(64).optional(),
  shipBatchNo: z.string().trim().min(1).max(64).optional(),
  brandCode: brandSchema.optional(),
  kdMode: kdModeSchema.optional(),
  destCountry: z.string().trim().min(1).max(16).optional(),
  destCountryName: z.string().trim().min(1).max(64).optional(),
  shippingLine: z.string().trim().min(1).max(64).optional(),
  vehicleModel: z.string().trim().min(1).max(64).optional(),
  setQty: z.number().int().min(1).max(10000).optional(),
  etdDate: z.string().trim().min(1).max(32).optional(),
  expectedVersion: z.number().int().min(1),
});

const updateUnitSchema = unitInputSchema.partial().extend({
  expectedVersion: z.number().int().min(1),
});

interface OrderRow {
  id: string;
  order_no: string;
  order_batch_no: string;
  prod_batch_no: string;
  ship_batch_no: string;
  brand_code: ConcreteBrandCode;
  kd_mode: KdMode;
  dest_country: string;
  dest_country_name: string;
  shipping_line: string;
  vehicle_model: string;
  set_qty: number;
  etd_date: string;
  plan_status: OrderPlanStatus;
  version: number;
}

interface OrderItemRow {
  id: string;
  order_id: string;
  line_no: string;
  part_no: string;
  part_name: string;
  req_qty: number;
  packed_qty: number;
  pallet_no: string | null;
  loading_unit_id: string | null;
  with_rack_flag: boolean;
  bearing_level: BearingLevel;
  is_hazmat: boolean;
  hazmat_class: string | null;
  plan_status: 'UNPLANNED' | 'PLANNED';
}

interface UnitRow {
  id: string;
  order_id: string;
  order_no: string;
  brand_code: ConcreteBrandCode;
  unit_code: string;
  unit_name: string;
  part_summary: string;
  length_mm: number;
  width_mm: number;
  height_mm: number;
  gross_weight_kg: number;
  bearing_level: BearingLevel;
  bearing_source: 'DERIVED' | 'MANUAL';
  max_load_on_top_kg: number | null;
  allow_yaw_90: boolean;
  allow_side_lying: boolean;
  load_priority: number;
  is_hazmat: boolean;
  hazmat_class: string | null;
  un_number: string | null;
  is_irregular: boolean;
  plan_status: 'UNPLANNED' | 'PLANNED';
  current_plan_id: string | null;
  current_container_id: string | null;
  version: number;
}

function mapOrder(r: OrderRow): KdOrder {
  return {
    id: r.id,
    orderNo: r.order_no,
    orderBatchNo: r.order_batch_no,
    prodBatchNo: r.prod_batch_no,
    shipBatchNo: r.ship_batch_no,
    brandCode: r.brand_code,
    kdMode: r.kd_mode,
    destCountry: r.dest_country,
    destCountryName: r.dest_country_name,
    shippingLine: r.shipping_line,
    vehicleModel: r.vehicle_model,
    setQty: r.set_qty,
    etdDate: r.etd_date,
    planStatus: r.plan_status,
    version: r.version,
  };
}

function mapItem(r: OrderItemRow): KdOrderItem {
  return {
    id: r.id,
    orderId: r.order_id,
    lineNo: r.line_no,
    partNo: r.part_no,
    partName: r.part_name,
    reqQty: r.req_qty,
    packedQty: r.packed_qty,
    palletNo: r.pallet_no,
    loadingUnitId: r.loading_unit_id,
    withRackFlag: r.with_rack_flag,
    bearingLevel: r.bearing_level,
    isHazmat: r.is_hazmat,
    ...(r.hazmat_class ? { hazmatClass: r.hazmat_class } : {}),
    planStatus: r.plan_status,
  };
}

function mapUnit(r: UnitRow): LoadingUnit {
  return {
    id: r.id,
    orderId: r.order_id,
    orderNo: r.order_no,
    unitCode: r.unit_code,
    unitName: r.unit_name,
    partSummary: r.part_summary,
    lengthMm: r.length_mm,
    widthMm: r.width_mm,
    heightMm: r.height_mm,
    grossWeightKg: r.gross_weight_kg,
    bearingLevel: r.bearing_level,
    bearingSource: r.bearing_source,
    ...(r.max_load_on_top_kg !== null ? { maxLoadOnTopKg: r.max_load_on_top_kg } : {}),
    allowYaw90: r.allow_yaw_90,
    allowSideLying: r.allow_side_lying,
    loadPriority: r.load_priority,
    isHazmat: r.is_hazmat,
    ...(r.hazmat_class ? { hazmatClass: r.hazmat_class } : {}),
    ...(r.un_number ? { unNumber: r.un_number } : {}),
    isIrregular: r.is_irregular,
    planStatus: r.plan_status,
    ...(r.current_plan_id ? { currentPlanId: r.current_plan_id } : {}),
    ...(r.current_container_id ? { currentContainerId: r.current_container_id } : {}),
    version: r.version,
  };
}

interface UnitOccupancyContainer {
  id?: string;
  status?: string;
  placements?: Array<{ unitId?: string }>;
}

interface ActivePlanOccupancy {
  planId: string;
  planNo: string;
  containerId: string;
}

interface UnitSafetyAttributes {
  length_mm: number;
  width_mm: number;
  height_mm: number;
  gross_weight_kg: number;
  bearing_level: BearingLevel;
  max_load_on_top_kg: number | null;
  allow_yaw_90: boolean;
  allow_side_lying: boolean;
  is_hazmat: boolean;
  hazmat_class: string | null;
  un_number: string | null;
  is_irregular: boolean;
}

/**
 * A unit is actively occupied only while it sits in a non-voided container of
 * a selected (or partially voided) plan. Released units from voided containers
 * or voided plans have no active occupancy and may be edited again.
 */
async function findActivePlanOccupancy(
  client: DbClient,
  organizationId: string,
  unit: Pick<UnitRow, 'id' | 'current_plan_id'>,
): Promise<ActivePlanOccupancy | null> {
  if (!unit.current_plan_id) return null;
  const planRes = await client.query<{
    id: string;
    plan_no: string;
    plan_status: string;
    containers_json: UnitOccupancyContainer[];
  }>(
    `SELECT id, plan_no, plan_status, containers_json
     FROM loading_plans
     WHERE id = $1 AND organization_id = $2`,
    [unit.current_plan_id, organizationId],
  );
  const plan = planRes.rows[0];
  if (!plan) return null;
  if (plan.plan_status !== 'SELECTED' && plan.plan_status !== 'PARTIAL_VOID') {
    return null;
  }
  const containers = Array.isArray(plan.containers_json) ? plan.containers_json : [];
  const activeContainer = containers.find(
    (container) =>
      container &&
      container.status !== 'VOIDED' &&
      Array.isArray(container.placements) &&
      container.placements.some((placement) => placement?.unitId === unit.id),
  );
  if (!activeContainer?.id) return null;
  return {
    planId: plan.id,
    planNo: plan.plan_no,
    containerId: activeContainer.id,
  };
}

interface ActiveOrderOccupancy {
  planId: string;
  planNo: string;
  containerId: string;
}

/**
 * An order is actively occupied while it belongs to a SELECTED plan or still
 * has a unit sitting in a non-voided container of a PARTIAL_VOID plan. Once the
 * affected container is voided, the order is released and its route inputs may
 * be edited again and revalidated.
 */
async function findActiveOrderOccupancy(
  client: DbClient,
  organizationId: string,
  orderId: string,
): Promise<ActiveOrderOccupancy | null> {
  const planRes = await client.query<{
    id: string;
    plan_no: string;
    plan_status: string;
    containers_json: UnitOccupancyContainer[];
  }>(
    `SELECT id, plan_no, plan_status, containers_json
     FROM loading_plans
     WHERE organization_id = $1
       AND $2 = ANY(order_ids)
       AND plan_status IN ('SELECTED', 'PARTIAL_VOID')
     ORDER BY id`,
    [organizationId, orderId],
  );
  if (planRes.rows.length === 0) return null;

  for (const plan of planRes.rows) {
    const containers = Array.isArray(plan.containers_json) ? plan.containers_json : [];
    if (plan.plan_status === 'SELECTED') {
      const activeContainer = containers.find(
        (container) =>
          container &&
          container.status !== 'VOIDED' &&
          Array.isArray(container.placements) &&
          container.placements.length > 0,
      );
      if (activeContainer?.id) {
        return {
          planId: plan.id,
          planNo: plan.plan_no,
          containerId: activeContainer.id,
        };
      }
      continue;
    }

    const unitRes = await client.query<{ id: string; current_plan_id: string | null }>(
      `SELECT id, current_plan_id FROM loading_units
       WHERE organization_id = $1 AND order_id = $2`,
      [organizationId, orderId],
    );
    const activeUnitIds = new Set(
      unitRes.rows
        .filter((unit) => unit.current_plan_id === plan.id)
        .map((unit) => unit.id),
    );
    for (const container of containers) {
      if (!container || container.status === 'VOIDED' || !Array.isArray(container.placements)) {
        continue;
      }
      if (
        container.placements.some(
          (placement) => placement?.unitId !== undefined && activeUnitIds.has(placement.unitId),
        )
      ) {
        if (container.id) {
          return {
            planId: plan.id,
            planNo: plan.plan_no,
            containerId: container.id,
          };
        }
      }
    }
  }
  return null;
}

function unitSafetyAttributesChanged(cur: UnitRow, next: UnitSafetyAttributes): boolean {
  const curHazmatClass = cur.is_hazmat ? (cur.hazmat_class ?? '9') : null;
  const nextHazmatClass = next.is_hazmat ? (next.hazmat_class ?? '9') : null;
  return (
    next.length_mm !== cur.length_mm ||
    next.width_mm !== cur.width_mm ||
    next.height_mm !== cur.height_mm ||
    next.gross_weight_kg !== cur.gross_weight_kg ||
    next.bearing_level !== cur.bearing_level ||
    next.max_load_on_top_kg !== cur.max_load_on_top_kg ||
    next.allow_yaw_90 !== cur.allow_yaw_90 ||
    next.allow_side_lying !== cur.allow_side_lying ||
    next.is_hazmat !== cur.is_hazmat ||
    nextHazmatClass !== curHazmatClass ||
    next.un_number !== cur.un_number ||
    next.is_irregular !== cur.is_irregular
  );
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

export function registerOrderRoutes(
  app: FastifyInstance,
  deps: { env: AppEnv; pool: DbPool; guards: AuthGuards },
): void {
  const { pool, guards } = deps;
  const orderWriteGuard = [guards.requireAuth, guards.requireRoles('BIZ_ADMIN', 'LOAD_PLANNER')];

  app.get<{ Querystring: { brandCode?: string } }>(
    '/api/v1/orders',
    { preHandler: [guards.requireAuth] },
    async (req, reply) => {
      const auth = req.auth!;
      const qBrand = req.query?.brandCode;
      let targetBrands: ConcreteBrandCode[];
      if (qBrand && qBrand !== 'ALL') {
        assertBrandAllowed(auth, qBrand);
        targetBrands = [qBrand as ConcreteBrandCode];
      } else {
        targetBrands = effectiveAllowedBrands(auth);
      }

      const result = await withTenantTx(pool, auth.organizationId, async (client) => {
        const [oRes, iRes, uRes] = await Promise.all([
          client.query<OrderRow>(
            `SELECT id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
                    brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
                    vehicle_model, set_qty, etd_date, plan_status, version
             FROM kd_orders
             WHERE organization_id = $1 AND brand_code = ANY($2::text[])
             ORDER BY created_at DESC`,
            [auth.organizationId, targetBrands],
          ),
          client.query<OrderItemRow>(
            `SELECT i.id, i.order_id, i.line_no, i.part_no, i.part_name, i.req_qty, i.packed_qty,
                    i.pallet_no, i.loading_unit_id, i.with_rack_flag, i.bearing_level,
                    i.is_hazmat, i.hazmat_class, i.plan_status
             FROM kd_order_items i
             INNER JOIN kd_orders o
               ON o.id = i.order_id AND o.organization_id = i.organization_id
             WHERE i.organization_id = $1 AND o.brand_code = ANY($2::text[])
             ORDER BY i.created_at ASC`,
            [auth.organizationId, targetBrands],
          ),
          client.query<UnitRow>(
            `SELECT u.id, u.order_id, u.order_no, o.brand_code, u.unit_code, u.unit_name, u.part_summary,
                    u.length_mm, u.width_mm, u.height_mm, u.gross_weight_kg, u.bearing_level, u.bearing_source,
                    u.max_load_on_top_kg, u.allow_yaw_90, u.allow_side_lying, u.load_priority,
                    u.is_hazmat, u.hazmat_class, u.un_number, u.is_irregular, u.plan_status,
                    u.current_plan_id, u.current_container_id, u.version
             FROM loading_units u
             INNER JOIN kd_orders o
               ON o.id = u.order_id AND o.organization_id = u.organization_id
             WHERE u.organization_id = $1 AND o.brand_code = ANY($2::text[])
             ORDER BY u.created_at ASC`,
            [auth.organizationId, targetBrands],
          ),
        ]);

        return {
          orders: oRes.rows.map(mapOrder),
          items: iRes.rows.map(mapItem),
          units: uRes.rows.map(mapUnit),
        };
      });

      return reply.status(200).send(result);
    },
  );

  app.get('/api/v1/orders/import-template', { preHandler: [guards.requireAuth] }, async (_req, reply) => {
    const tpl = buildOrdersCsvTemplate();
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${tpl.filename}"`)
      .status(200)
      .send(tpl.content);
  });

  app.post('/api/v1/orders', { preHandler: orderWriteGuard }, async (req, reply) => {
    const auth = req.auth!;
    const body = createOrderSchema.parse(req.body);
    assertBrandAllowed(auth, body.brandCode);

    const orderId = `${auth.organizationId}:ord-${crypto.randomUUID().slice(0, 8)}`;
    const orderBatchNo = body.orderBatchNo ?? `OB-${body.orderNo}`;
    const prodBatchNo = body.prodBatchNo ?? `PB-${body.orderNo}`;
    const shipBatchNo = body.shipBatchNo ?? `SB-${body.orderNo}`;
    const destCountryName = body.destCountryName ?? body.destCountry;

    try {
      const created = await withTenantTx(pool, auth.organizationId, async (client) => {
        const oRes = await client.query<OrderRow>(
          `INSERT INTO kd_orders (
             id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
             brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
             vehicle_model, set_qty, etd_date, plan_status, created_by, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'UNPLANNED',$15,$15)
           RETURNING id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
                     brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
                     vehicle_model, set_qty, etd_date, plan_status, version`,
          [
            orderId,
            auth.organizationId,
            body.orderNo,
            orderBatchNo,
            prodBatchNo,
            shipBatchNo,
            body.brandCode,
            body.kdMode,
            body.destCountry,
            destCountryName,
            body.shippingLine,
            body.vehicleModel,
            body.setQty,
            body.etdDate,
            auth.userId,
          ],
        );

        const createdUnits: LoadingUnit[] = [];
        const createdItems: KdOrderItem[] = [];
        const unitsInput = body.units ?? [];

        for (let idx = 0; idx < unitsInput.length; idx++) {
          const u = unitsInput[idx];
          const unitId = `${auth.organizationId}:unit-${crypto.randomUUID().slice(0, 8)}`;
          const itemId = `${auth.organizationId}:item-${crypto.randomUUID().slice(0, 8)}`;
          const partSummary = u.partSummary ?? u.unitName;

          const uRes = await client.query<UnitRow>(
            `INSERT INTO loading_units (
               id, organization_id, order_id, order_no, brand_code, unit_code, unit_name,
               part_summary, length_mm, width_mm, height_mm, gross_weight_kg,
               bearing_level, bearing_source, max_load_on_top_kg, allow_yaw_90, allow_side_lying,
               load_priority, is_hazmat, hazmat_class, un_number, is_irregular,
               plan_status, updated_by
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,'UNPLANNED',$23)
             RETURNING id, order_id, order_no, brand_code, unit_code, unit_name, part_summary,
                       length_mm, width_mm, height_mm, gross_weight_kg, bearing_level, bearing_source,
                       max_load_on_top_kg, allow_yaw_90, allow_side_lying, load_priority,
                       is_hazmat, hazmat_class, un_number, is_irregular, plan_status,
                       current_plan_id, current_container_id, version`,
            [
              unitId,
              auth.organizationId,
              orderId,
              body.orderNo,
              body.brandCode,
              u.unitCode,
              u.unitName,
              partSummary,
              u.lengthMm,
              u.widthMm,
              u.heightMm,
              u.grossWeightKg,
              u.bearingLevel,
              u.bearingSource,
              u.maxLoadOnTopKg ?? null,
              u.allowYaw90,
              u.allowSideLying,
              u.loadPriority,
              u.isHazmat,
              u.isHazmat ? u.hazmatClass ?? '9' : null,
              u.unNumber ?? null,
              u.isIrregular,
              auth.userId,
            ],
          );
          createdUnits.push(mapUnit(uRes.rows[0]));

          const iRes = await client.query<OrderItemRow>(
            `INSERT INTO kd_order_items (
               id, organization_id, order_id, brand_code, line_no, part_no, part_name,
               req_qty, packed_qty, pallet_no, loading_unit_id, with_rack_flag,
               bearing_level, is_hazmat, hazmat_class, plan_status
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,1,1,$8,$9,FALSE,$10,$11,$12,'UNPLANNED')
             RETURNING id, order_id, line_no, part_no, part_name, req_qty, packed_qty,
                       pallet_no, loading_unit_id, with_rack_flag, bearing_level,
                       is_hazmat, hazmat_class, plan_status`,
            [
              itemId,
              auth.organizationId,
              orderId,
              body.brandCode,
              String((idx + 1) * 10),
              u.unitCode,
              u.unitName,
              u.unitCode,
              unitId,
              u.bearingLevel,
              u.isHazmat,
              u.isHazmat ? u.hazmatClass ?? '9' : null,
            ],
          );
          createdItems.push(mapItem(iRes.rows[0]));
        }

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'CREATE_ORDER',
          resourceType: 'KD_ORDER',
          resourceId: orderId,
          summary: `手工新建订单 ${body.orderNo}（${body.brandCode}，初始托盘 ${createdUnits.length}）`,
        });

        return {
          order: mapOrder(oRes.rows[0]),
          units: createdUnits,
          items: createdItems,
        };
      });

      return reply.status(201).send(created);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppHttpError(409, 'ORDER_NO_EXISTS', `订单号 ${body.orderNo} 已存在`);
      }
      throw err;
    }
  });

  app.put<{ Params: { id: string } }>(
    '/api/v1/orders/:id',
    { preHandler: orderWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = updateOrderSchema.parse(req.body);
      const { expectedVersion, ...patch } = body;

      const updated = await withTenantTx(pool, auth.organizationId, async (client) => {
        // Order edits (including route inputs used by plan revalidation) follow
        // the same ordered order-lock protocol as brand change, solve, select
        // and void.
        await acquireOrderedOrderLocks(client, auth.organizationId, [req.params.id]);
        const curRes = await client.query<OrderRow>(
          `SELECT id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
                  brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
                  vehicle_model, set_qty, etd_date, plan_status, version
           FROM kd_orders WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
          [req.params.id, auth.organizationId],
        );
        const cur = curRes.rows[0];
        if (!cur) {
          throw new AppHttpError(404, 'ORDER_NOT_FOUND', '未找到对应 KD 订单');
        }
        assertBrandAllowed(auth, cur.brand_code);
        if (patch.brandCode) {
          assertBrandAllowed(auth, patch.brandCode);
        }
        if (cur.version !== expectedVersion) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '订单信息已被他人更新，请刷新后重试');
        }

        if (patch.brandCode && patch.brandCode !== cur.brand_code) {
          const hasItems = await client.query<{ exists: boolean }>(
            'SELECT EXISTS (SELECT 1 FROM kd_order_items WHERE organization_id = $1 AND order_id = $2) AS exists',
            [auth.organizationId, req.params.id],
          );
          const hasUnits = await client.query<{ exists: boolean }>(
            'SELECT EXISTS (SELECT 1 FROM loading_units WHERE organization_id = $1 AND order_id = $2) AS exists',
            [auth.organizationId, req.params.id],
          );
          const hasPlans = await client.query<{ exists: boolean }>(
            'SELECT EXISTS (SELECT 1 FROM loading_plans WHERE organization_id = $1 AND $2 = ANY(order_ids)) AS exists',
            [auth.organizationId, req.params.id],
          );
          const runningTask = await client.query<{ exists: boolean }>(
            `SELECT EXISTS (SELECT 1 FROM solve_tasks
             WHERE organization_id = $1 AND $2 = ANY(order_ids) AND status = 'RUNNING') AS exists`,
            [auth.organizationId, req.params.id],
          );
          if (hasItems.rows[0]?.exists || hasUnits.rows[0]?.exists || hasPlans.rows[0]?.exists || runningTask.rows[0]?.exists) {
            throw new AppHttpError(
              409,
              'ORDER_BRAND_CHANGE_FORBIDDEN',
              '该订单已关联明细、托盘、装柜方案或运行中的算柜任务，禁止修改归属品牌',
            );
          }
        }

        const nextBrand = patch.brandCode ?? cur.brand_code;
        const nextDestCountry = patch.destCountry ?? cur.dest_country;
        const nextShippingLine = patch.shippingLine ?? cur.shipping_line;
        if (
          nextDestCountry !== cur.dest_country ||
          nextShippingLine !== cur.shipping_line
        ) {
          const occupancy = await findActiveOrderOccupancy(client, auth.organizationId, cur.id);
          if (occupancy) {
            throw new AppHttpError(
              409,
              'ORDER_ROUTE_LOCKED',
              `订单 ${cur.order_no} 已被有效作业方案 ${occupancy.planNo} 的集装箱占用，禁止修改目的国或船司；请先作废受影响集装箱并重新核验后再修改`,
            );
          }
        }

        const updRes = await client.query<OrderRow>(
          `UPDATE kd_orders
           SET order_batch_no = $1, prod_batch_no = $2, ship_batch_no = $3,
               brand_code = $4, kd_mode = $5, dest_country = $6, dest_country_name = $7,
               shipping_line = $8, vehicle_model = $9, set_qty = $10, etd_date = $11,
               version = version + 1, updated_by = $12, updated_at = NOW()
           WHERE id = $13 AND organization_id = $14 AND version = $15
           RETURNING id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
                     brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
                     vehicle_model, set_qty, etd_date, plan_status, version`,
          [
            patch.orderBatchNo ?? cur.order_batch_no,
            patch.prodBatchNo ?? cur.prod_batch_no,
            patch.shipBatchNo ?? cur.ship_batch_no,
            nextBrand,
            patch.kdMode ?? cur.kd_mode,
            nextDestCountry,
            patch.destCountryName ?? cur.dest_country_name,
            nextShippingLine,
            patch.vehicleModel ?? cur.vehicle_model,
            patch.setQty ?? cur.set_qty,
            patch.etdDate ?? cur.etd_date,
            auth.userId,
            req.params.id,
            auth.organizationId,
            expectedVersion,
          ],
        );
        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '订单信息已被他人更新，请刷新后重试');
        }

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'UPDATE_ORDER',
          resourceType: 'KD_ORDER',
          resourceId: req.params.id,
          summary: `更新订单 ${cur.order_no}`,
        });

        return mapOrder(updRes.rows[0]);
      });

      return reply.status(200).send({ order: updated });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/orders/:id/units',
    { preHandler: orderWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = unitInputSchema.parse(req.body);

      const created = await withTenantTx(pool, auth.organizationId, async (client) => {
        // Same ordered order-lock protocol as brand change, solve, select and void so a
        // pallet added after a candidate generation is serialized with selection/output
        // scope checks that re-read the current pallet set under the same lock.
        await acquireOrderedOrderLocks(client, auth.organizationId, [req.params.id]);
        const orderRes = await client.query<OrderRow>(
          `SELECT id, order_no, brand_code FROM kd_orders WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
          [req.params.id, auth.organizationId],
        );
        const order = orderRes.rows[0];
        if (!order) {
          throw new AppHttpError(404, 'ORDER_NOT_FOUND', '未找到目标 KD 订单');
        }
        assertBrandAllowed(auth, order.brand_code);

        const unitId = `${auth.organizationId}:unit-${crypto.randomUUID().slice(0, 8)}`;
        const itemId = `${auth.organizationId}:item-${crypto.randomUUID().slice(0, 8)}`;
        const partSummary = body.partSummary ?? body.unitName;

        const uRes = await client.query<UnitRow>(
          `INSERT INTO loading_units (
             id, organization_id, order_id, order_no, brand_code, unit_code, unit_name,
             part_summary, length_mm, width_mm, height_mm, gross_weight_kg,
             bearing_level, bearing_source, max_load_on_top_kg, allow_yaw_90, allow_side_lying,
             load_priority, is_hazmat, hazmat_class, un_number, is_irregular,
             plan_status, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,'UNPLANNED',$23)
           RETURNING id, order_id, order_no, brand_code, unit_code, unit_name, part_summary,
                     length_mm, width_mm, height_mm, gross_weight_kg, bearing_level, bearing_source,
                     max_load_on_top_kg, allow_yaw_90, allow_side_lying, load_priority,
                     is_hazmat, hazmat_class, un_number, is_irregular, plan_status,
                     current_plan_id, current_container_id, version`,
          [
            unitId,
            auth.organizationId,
            order.id,
            order.order_no,
            order.brand_code,
            body.unitCode,
            body.unitName,
            partSummary,
            body.lengthMm,
            body.widthMm,
            body.heightMm,
            body.grossWeightKg,
            body.bearingLevel,
            body.bearingSource,
            body.maxLoadOnTopKg ?? null,
            body.allowYaw90,
            body.allowSideLying,
            body.loadPriority,
            body.isHazmat,
            body.isHazmat ? body.hazmatClass ?? '9' : null,
            body.unNumber ?? null,
            body.isIrregular,
            auth.userId,
          ],
        );

        const countRes = await client.query<{ cnt: string | number }>(
          'SELECT COUNT(*) AS cnt FROM kd_order_items WHERE order_id = $1',
          [order.id],
        );
        const lineNo = String((Number(countRes.rows[0]?.cnt ?? 0) + 1) * 10);

        const iRes = await client.query<OrderItemRow>(
          `INSERT INTO kd_order_items (
             id, organization_id, order_id, brand_code, line_no, part_no, part_name,
             req_qty, packed_qty, pallet_no, loading_unit_id, with_rack_flag,
             bearing_level, is_hazmat, hazmat_class, plan_status
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,1,1,$8,$9,FALSE,$10,$11,$12,'UNPLANNED')
           RETURNING id, order_id, line_no, part_no, part_name, req_qty, packed_qty,
                     pallet_no, loading_unit_id, with_rack_flag, bearing_level,
                     is_hazmat, hazmat_class, plan_status`,
          [
            itemId,
            auth.organizationId,
            order.id,
            order.brand_code,
            lineNo,
            body.unitCode,
            body.unitName,
            body.unitCode,
            unitId,
            body.bearingLevel,
            body.isHazmat,
            body.isHazmat ? body.hazmatClass ?? '9' : null,
          ],
        );

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'CREATE_UNIT',
          resourceType: 'LOADING_UNIT',
          resourceId: unitId,
          summary: `为订单 ${order.order_no} 新增托盘 ${body.unitCode}`,
        });

        return { unit: mapUnit(uRes.rows[0]), item: mapItem(iRes.rows[0]) };
      });

      return reply.status(201).send(created);
    },
  );

  app.put<{ Params: { id: string } }>(
    '/api/v1/units/:id',
    { preHandler: orderWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = updateUnitSchema.parse(req.body);
      const { expectedVersion, ...patch } = body;

      const updated = await withTenantTx(pool, auth.organizationId, async (client) => {
        // Same ordered order-lock protocol as brand change, solve, select and
        // void: read the owning order first, take the advisory lock, then the
        // row locks. This closes the write boundary between unit edits and
        // selection/voiding of any plan that contains this unit.
        const ownerRes = await client.query<{ id: string; order_id: string }>(
          'SELECT id, order_id FROM loading_units WHERE id = $1 AND organization_id = $2',
          [req.params.id, auth.organizationId],
        );
        const owner = ownerRes.rows[0];
        if (!owner) {
          throw new AppHttpError(404, 'UNIT_NOT_FOUND', '未找到目标托盘/装柜单元');
        }
        await acquireOrderedOrderLocks(client, auth.organizationId, [owner.order_id]);

        const curRes = await client.query<UnitRow & { order_brand_code: ConcreteBrandCode }>(
          `SELECT u.id, u.order_id, u.order_no, o.brand_code AS order_brand_code, u.brand_code,
                  u.unit_code, u.unit_name, u.part_summary,
                  u.length_mm, u.width_mm, u.height_mm, u.gross_weight_kg, u.bearing_level, u.bearing_source,
                  u.max_load_on_top_kg, u.allow_yaw_90, u.allow_side_lying, u.load_priority,
                  u.is_hazmat, u.hazmat_class, u.un_number, u.is_irregular, u.plan_status,
                  u.current_plan_id, u.current_container_id, u.version
           FROM loading_units u
           INNER JOIN kd_orders o
             ON o.id = u.order_id AND o.organization_id = u.organization_id
           WHERE u.id = $1 AND u.organization_id = $2
           FOR UPDATE OF u, o`,
          [req.params.id, auth.organizationId],
        );
        const cur = curRes.rows[0];
        if (!cur) {
          throw new AppHttpError(404, 'UNIT_NOT_FOUND', '未找到目标托盘/装柜单元');
        }
        assertBrandAllowed(auth, cur.order_brand_code);

        const nextIsHazmat = patch.isHazmat ?? cur.is_hazmat;
        const nextHazmatClass = nextIsHazmat ? (patch.hazmatClass ?? cur.hazmat_class ?? '9') : null;
        const nextBearing = patch.bearingLevel ?? cur.bearing_level;
        const nextSafety: UnitSafetyAttributes = {
          length_mm: patch.lengthMm ?? cur.length_mm,
          width_mm: patch.widthMm ?? cur.width_mm,
          height_mm: patch.heightMm ?? cur.height_mm,
          gross_weight_kg: patch.grossWeightKg ?? cur.gross_weight_kg,
          bearing_level: nextBearing,
          max_load_on_top_kg:
            patch.maxLoadOnTopKg !== undefined ? patch.maxLoadOnTopKg : cur.max_load_on_top_kg,
          allow_yaw_90: patch.allowYaw90 ?? cur.allow_yaw_90,
          allow_side_lying: patch.allowSideLying ?? cur.allow_side_lying,
          is_hazmat: nextIsHazmat,
          hazmat_class: nextHazmatClass,
          un_number: patch.unNumber !== undefined ? patch.unNumber : cur.un_number,
          is_irregular: patch.isIrregular ?? cur.is_irregular,
        };

        const nextUnitCode = patch.unitCode ?? cur.unit_code;
        const unitCodeChanged = nextUnitCode !== cur.unit_code;
        const safetyChanged = unitSafetyAttributesChanged(cur, nextSafety);
        if (safetyChanged || unitCodeChanged) {
          const occupancy = await findActivePlanOccupancy(client, auth.organizationId, cur);
          if (occupancy) {
            if (safetyChanged) {
              throw new AppHttpError(
                409,
                'UNIT_SAFETY_LOCKED',
                `托盘 ${cur.unit_code} 已被有效作业方案 ${occupancy.planNo} 的集装箱占用，禁止修改尺寸、重量、承重或危品等安全属性；请先作废受影响集装箱并重新核验后再修改`,
              );
            }
            throw new AppHttpError(
              409,
              'UNIT_CODE_LOCKED',
              `托盘 ${cur.unit_code} 已被有效作业方案 ${occupancy.planNo} 的集装箱占用，禁止修改托盘编号；请先作废受影响集装箱并重新核验后再修改`,
            );
          }
        }

        if (cur.version !== expectedVersion) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '托盘属性已被他人更新，请刷新后重试');
        }

        const updRes = await client.query<UnitRow>(
          `UPDATE loading_units
           SET unit_code = $1, unit_name = $2, part_summary = $3,
               length_mm = $4, width_mm = $5, height_mm = $6, gross_weight_kg = $7,
               bearing_level = $8, bearing_source = $9, max_load_on_top_kg = $10,
               allow_yaw_90 = $11, allow_side_lying = $12, load_priority = $13,
               is_hazmat = $14, hazmat_class = $15, un_number = $16, is_irregular = $17,
               version = version + 1, updated_by = $18, updated_at = NOW()
           WHERE id = $19 AND organization_id = $20 AND version = $21
           RETURNING id, order_id, order_no, brand_code, unit_code, unit_name, part_summary,
                     length_mm, width_mm, height_mm, gross_weight_kg, bearing_level, bearing_source,
                     max_load_on_top_kg, allow_yaw_90, allow_side_lying, load_priority,
                     is_hazmat, hazmat_class, un_number, is_irregular, plan_status,
                     current_plan_id, current_container_id, version`,
          [
            nextUnitCode,
            patch.unitName ?? cur.unit_name,
            patch.partSummary ?? cur.part_summary,
            nextSafety.length_mm,
            nextSafety.width_mm,
            nextSafety.height_mm,
            nextSafety.gross_weight_kg,
            nextSafety.bearing_level,
            patch.bearingSource ?? cur.bearing_source,
            nextSafety.max_load_on_top_kg,
            nextSafety.allow_yaw_90,
            nextSafety.allow_side_lying,
            patch.loadPriority ?? cur.load_priority,
            nextSafety.is_hazmat,
            nextSafety.hazmat_class,
            nextSafety.un_number,
            nextSafety.is_irregular,
            auth.userId,
            req.params.id,
            auth.organizationId,
            expectedVersion,
          ],
        );

        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '托盘属性已被他人更新，请刷新后重试');
        }

        await client.query(
          `UPDATE kd_order_items
           SET bearing_level = $1, is_hazmat = $2, hazmat_class = $3, updated_at = NOW()
           WHERE loading_unit_id = $4 AND organization_id = $5`,
          [nextBearing, nextIsHazmat, nextHazmatClass, req.params.id, auth.organizationId],
        );

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'UPDATE_UNIT',
          resourceType: 'LOADING_UNIT',
          resourceId: req.params.id,
          summary: `更新托盘 ${cur.unit_code} 装载属性（承重 ${nextBearing}，危规=${String(nextIsHazmat)}）`,
        });

        return mapUnit(updRes.rows[0]);
      });

      return reply.status(200).send({ unit: updated });
    },
  );

  app.post('/api/v1/orders/import-csv', { preHandler: orderWriteGuard }, async (req, reply) => {
    const auth = req.auth!;
    const file = await req.file();
    if (!file) {
      throw new AppHttpError(400, 'CSV_FILE_REQUIRED', '请上传 CSV 文件');
    }

    const buffer = await file.toBuffer();

    const thresholds = await withTenantTx(pool, auth.organizationId, async (client) => {
      const res = await client.query<{ max_csv_file_mb: number; max_csv_rows: number }>(
        'SELECT max_csv_file_mb, max_csv_rows FROM system_thresholds WHERE organization_id = $1',
        [auth.organizationId],
      );
      return res.rows[0] ?? { max_csv_file_mb: 5, max_csv_rows: 1000 };
    });

    const maxBytes = thresholds.max_csv_file_mb * 1024 * 1024;
    if (buffer.byteLength > maxBytes) {
      throw new AppHttpError(
        413,
        'CSV_FILE_TOO_LARGE',
        `CSV 文件体积超过系统上限（${thresholds.max_csv_file_mb} MB）`,
      );
    }

    const parsedOrders = parseOrdersCsv(buffer.toString('utf8'), {
      maxRows: thresholds.max_csv_rows,
      allowedBrands: effectiveAllowedBrands(auth),
      isAdmin: auth.role === 'BIZ_ADMIN',
    });

    const summary = await withTenantTx(pool, auth.organizationId, async (client) => {
      let importedOrders = 0;
      let importedUnits = 0;
      const orderNos: string[] = [];

      const orderedParsedOrders = [...parsedOrders].sort((a, b) =>
        a.orderNo < b.orderNo ? -1 : a.orderNo > b.orderNo ? 1 : 0,
      );

      for (const ord of orderedParsedOrders) {
        assertBrandAllowed(auth, ord.brandCode);

        const existingRes = await client.query<{ id: string; brand_code: ConcreteBrandCode }>(
          'SELECT id, brand_code FROM kd_orders WHERE organization_id = $1 AND order_no = $2 FOR UPDATE',
          [auth.organizationId, ord.orderNo],
        );

        let orderId: string;
        let effectiveBrandCode: ConcreteBrandCode;
        if (existingRes.rows[0]) {
          effectiveBrandCode = existingRes.rows[0].brand_code;
          assertBrandAllowed(auth, effectiveBrandCode);
          if (effectiveBrandCode !== ord.brandCode) {
            throw new AppHttpError(
              400,
              'ORDER_BRAND_MISMATCH',
              `订单 ${ord.orderNo} 已存在且品牌为 ${effectiveBrandCode}，不能导入为 ${ord.brandCode}`,
            );
          }
          orderId = existingRes.rows[0].id;
        } else {
          effectiveBrandCode = ord.brandCode;
          orderId = `${auth.organizationId}:ord-${crypto.randomUUID().slice(0, 8)}`;
          await client.query(
            `INSERT INTO kd_orders (
               id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
               brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
               vehicle_model, set_qty, etd_date, plan_status, created_by, updated_by
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'UNPLANNED',$15,$15)`,
            [
              orderId,
              auth.organizationId,
              ord.orderNo,
              `OB-${ord.orderNo}`,
              `PB-${ord.orderNo}`,
              `SB-${ord.orderNo}`,
              effectiveBrandCode,
              ord.kdMode,
              ord.destCountry,
              ord.destCountryName,
              ord.shippingLine,
              ord.vehicleModel,
              ord.setQty,
              ord.etdDate,
              auth.userId,
            ],
          );
          importedOrders++;
        }

        orderNos.push(ord.orderNo);

        for (let idx = 0; idx < ord.units.length; idx++) {
          const u = ord.units[idx];
          const unitId = `${auth.organizationId}:unit-${crypto.randomUUID().slice(0, 8)}`;
          const itemId = `${auth.organizationId}:item-${crypto.randomUUID().slice(0, 8)}`;

          await client.query(
            `INSERT INTO loading_units (
               id, organization_id, order_id, order_no, brand_code, unit_code, unit_name,
               part_summary, length_mm, width_mm, height_mm, gross_weight_kg,
               bearing_level, bearing_source, allow_yaw_90, allow_side_lying,
               load_priority, is_hazmat, hazmat_class, is_irregular, plan_status, updated_by
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'MANUAL',$14,$15,1,$16,$17,FALSE,'UNPLANNED',$18)`,
            [
              unitId,
              auth.organizationId,
              orderId,
              ord.orderNo,
              effectiveBrandCode,
              u.unitCode,
              u.unitName,
              u.partSummary,
              u.lengthMm,
              u.widthMm,
              u.heightMm,
              u.grossWeightKg,
              u.bearingLevel,
              u.allowYaw90,
              u.allowSideLying,
              u.isHazmat,
              u.hazmatClass ?? null,
              auth.userId,
            ],
          );

          await client.query(
            `INSERT INTO kd_order_items (
               id, organization_id, order_id, brand_code, line_no, part_no, part_name,
               req_qty, packed_qty, pallet_no, loading_unit_id, with_rack_flag,
               bearing_level, is_hazmat, hazmat_class, plan_status
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,1,1,$8,$9,FALSE,$10,$11,$12,'UNPLANNED')`,
            [
              itemId,
              auth.organizationId,
              orderId,
              effectiveBrandCode,
              String((idx + 1) * 10),
              u.unitCode,
              u.unitName,
              u.unitCode,
              unitId,
              u.bearingLevel,
              u.isHazmat,
              u.hazmatClass ?? null,
            ],
          );
          importedUnits++;
        }
      }

      await recordAuditLog(client, {
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'IMPORT_ORDERS_CSV',
        resourceType: 'KD_ORDER',
        resourceId: orderNos.join(','),
        summary: `CSV 批量导入 ${importedOrders} 笔新订单，共 ${importedUnits} 个托盘`,
      });

      return { importedOrders, importedUnits, orderNos };
    });

    return reply.status(201).send(summary);
  });
}
