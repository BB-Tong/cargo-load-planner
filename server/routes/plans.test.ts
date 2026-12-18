import crypto from 'node:crypto';
import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import {
  createInitialSeedState,
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import type {
  ContainerTypeSpec,
  LoadingPlanCandidate,
  LoadingRuleConfig,
  LoadingUnit,
  OceanDestRule,
  SolvedContainer,
} from '../../src/smartpack/types';
import { evaluateContainer, getHardConstraintFailures, resolveOceanDestRuleForContainer } from '../../src/smartpack/engine';
import { buildApp } from '../app';
import { canonicalJson, compareCodeUnits, masterInputsFingerprint } from './plans';
import { signAccessToken, type AppRoleCode } from '../auth/jwt';
import { loadEnv } from '../config/env';
import type { DbClient, DbPool, QueryResultLike } from '../db/pool';
import { AppHttpError } from '../middleware/auth';
import { computePlanMetrics, createWorkerPackingRunner, type PackingRunner } from '../services/packingWorker';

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

function createPlansTestPool(users: MockUser[]) {
  const seed = createInitialSeedState();
  const readyOrder = seed.orders.find((o) => o.id === 'ord-aion-001')!;
  const aionItOrder = seed.orders.find((o) => o.id === 'ord-aion-002')!;
  const aionOrder3 = {
    ...aionItOrder,
    id: 'ord-aion-003',
    orderNo: 'KD-202611-AION-003',
    orderBatchNo: 'OB-202611-IT31',
    prodBatchNo: 'PB-AION-1103',
    shipBatchNo: 'SB-IT-202612C',
  };
  const trumpchiOrder = seed.orders.find((o) => o.id === 'ord-gs8-003')!;
  const seedOrders = [readyOrder, aionItOrder, aionOrder3, trumpchiOrder];
  const baseOrderIds = new Set([readyOrder.id, aionItOrder.id, trumpchiOrder.id]);
  const readyItems = [
    ...seed.items.filter((i) => baseOrderIds.has(i.orderId)),
    ...seed.items
      .filter((i) => i.orderId === aionItOrder.id)
      .map((i, idx) => ({
        ...i,
        id: `it-ord-aion-003-${idx + 1}`,
        orderId: aionOrder3.id,
        loadingUnitId: i.loadingUnitId ? `${i.loadingUnitId}-3` : null,
      })),
  ];
  const readyUnits = [
    ...seed.units.filter((u) => baseOrderIds.has(u.orderId)),
    ...seed.units
      .filter((u) => u.orderId === aionItOrder.id)
      .map((u, idx) => ({
        ...u,
        id: `${u.id}-3`,
        orderId: aionOrder3.id,
        orderNo: aionOrder3.orderNo,
        unitCode: `PLT-003-${String(idx + 1).padStart(3, '0')}`,
      })),
  ];
  const oceanRules: OceanDestRule[] = SEED_OCEAN_RULES.map((r) => structuredClone(r));
  const loadingRule: LoadingRuleConfig = structuredClone(SEED_LOADING_RULE);
  const containerSpecs = SEED_CONTAINERS.map((s) => ({ ...s }));

  const thresholds = {
    max_pallets_per_solve: 300,
    solve_timeout_sec: 30,
    max_csv_file_mb: 5,
    max_csv_rows: 1000,
    max_plan_versions: 20,
    version: 1,
  };

  const orders = seedOrders.map((ord) => ({
    id: ord.id,
    order_no: ord.orderNo,
    order_batch_no: ord.orderBatchNo,
    prod_batch_no: ord.prodBatchNo,
    ship_batch_no: ord.shipBatchNo,
    brand_code: ord.brandCode,
    kd_mode: ord.kdMode,
    dest_country: ord.destCountry,
    dest_country_name: ord.destCountryName,
    shipping_line: ord.shippingLine,
    vehicle_model: ord.vehicleModel,
    set_qty: ord.setQty,
    etd_date: ord.etdDate,
    plan_status: 'UNPLANNED',
    version: 1,
  }));
  const items = readyItems.map((it) => ({
    id: it.id,
    order_id: it.orderId,
    line_no: it.lineNo,
    part_no: it.partNo,
    part_name: it.partName,
    req_qty: it.reqQty,
    packed_qty: it.packedQty,
    pallet_no: it.palletNo,
    loading_unit_id: it.loadingUnitId,
    with_rack_flag: it.withRackFlag,
    bearing_level: it.bearingLevel,
    is_hazmat: it.isHazmat,
    hazmat_class: it.hazmatClass ?? null,
    plan_status: it.planStatus,
  }));
  const units = readyUnits.map((u) => ({
    id: u.id,
    order_id: u.orderId,
    order_no: u.orderNo,
    unit_code: u.unitCode,
    unit_name: u.unitName,
    part_summary: u.partSummary,
    length_mm: u.lengthMm,
    width_mm: u.widthMm,
    height_mm: u.heightMm,
    // Conservative floor-load sliding-window bounds (R10-P0-1) treat dense 1.4–1.6 m
    // seed pallets at their original weights as uncertifiable. Scale test-pool weights so
    // route-behaviour scenarios have a clean recommended baseline; floor-limit tests
    // override specific unit weights and container limits explicitly.
    gross_weight_kg: Math.round(u.grossWeightKg * 0.5),
    bearing_level: u.bearingLevel,
    bearing_source: u.bearingSource,
    max_load_on_top_kg: u.maxLoadOnTopKg ?? null,
    allow_yaw_90: u.allowYaw90,
    allow_side_lying: u.allowSideLying,
    load_priority: u.loadPriority,
    is_hazmat: u.isHazmat,
    hazmat_class: u.hazmatClass ?? null,
    un_number: u.unNumber ?? null,
    is_irregular: u.isIrregular,
    plan_status: 'UNPLANNED',
    current_plan_id: null as string | null,
    current_container_id: null as string | null,
    version: 1,
  }));

  const solveTasks: Array<{
    id: string;
    task_no: string;
    brand_code?: string;
    order_ids: string[];
    status: string;
    strategy_json?: unknown;
    started_at: Date;
    finished_at?: Date;
    error_message?: string;
  }> = [];
  const plans: Array<Record<string, unknown>> = [];
  const versions: Array<Record<string, unknown>> = [];
  const auditLogs: Array<{
    organizationId: unknown;
    actorUserId: unknown;
    actorUsername: unknown;
    action: unknown;
    resourceType: unknown;
    resourceId: unknown;
    summary: unknown;
    payload: unknown;
  }> = [];
  const esbOutboundLogs: Array<{
    id: unknown;
    organizationId: unknown;
    brandCode: unknown;
    traceId: unknown;
    bizType: unknown;
    bizRefNo: unknown;
    sendStatus: unknown;
    summary: unknown;
  }> = [];
  const acquiredLocks: string[] = [];
  const executedQueries: string[] = [];
  const activeLocks = new Map<string, { holder: symbol; waiters: Array<() => void> }>();
  let failNextPlanInsert = false;

  const acquireAdvisoryLock = async (key: string, holder: symbol, held: Set<string>) => {
    acquiredLocks.push(key);
    while (true) {
      const existing = activeLocks.get(key);
      if (!existing || existing.holder === holder) {
        if (!existing) {
          activeLocks.set(key, { holder, waiters: [] });
        }
        held.add(key);
        return;
      }
      await new Promise<void>((resolve) => {
        existing.waiters.push(resolve);
      });
    }
  };

  const releaseHeldLocks = (holder: symbol, held: Set<string>) => {
    for (const key of held) {
      const existing = activeLocks.get(key);
      if (existing && existing.holder === holder) {
        activeLocks.delete(key);
        for (const wake of existing.waiters) wake();
      }
    }
    held.clear();
  };

  const runQueryWithClient = async <T = Record<string, unknown>>(
    sql: string,
    values: unknown[] = [],
    holder: symbol = Symbol('pool'),
    held: Set<string> = new Set(),
    rollbackStack: Array<() => void> = [],
  ): Promise<QueryResultLike<T>> => {
    const q = sql.replace(/\s+/g, ' ').trim();
    executedQueries.push(q);
    if (q === 'COMMIT') {
      rollbackStack.length = 0;
      releaseHeldLocks(holder, held);
      return { rows: [], rowCount: 0 };
    }
    if (q === 'ROLLBACK') {
      while (rollbackStack.length > 0) {
        const undo = rollbackStack.pop();
        undo?.();
      }
      releaseHeldLocks(holder, held);
      return { rows: [], rowCount: 0 };
    }
    if (q.startsWith('SELECT pg_advisory_xact_lock')) {
      await acquireAdvisoryLock(String(values[0]), holder, held);
      return { rows: [], rowCount: 0 };
    }
    if (q === 'BEGIN' || q.startsWith("SELECT set_config('app.current_org_id'")) {
      return { rows: [], rowCount: 0 };
    }
    // P3-1: record audit_logs / esb_outbound_logs INSERTs so tests can assert
    // both that no-op void requests write nothing and that real voids do write.
    if (q.startsWith('INSERT INTO audit_logs')) {
      auditLogs.push({
        organizationId: values[0],
        actorUserId: values[1],
        actorUsername: values[2],
        action: values[3],
        resourceType: values[4],
        resourceId: values[5],
        summary: values[6],
        payload: values[7],
      });
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO esb_outbound_logs')) {
      const bizTypeMatch = /'([A-Z][A-Z_]+)'/.exec(q);
      esbOutboundLogs.push({
        id: values[0],
        organizationId: values[1],
        brandCode: values[2],
        traceId: values[3],
        bizType: bizTypeMatch?.[1] ?? null,
        bizRefNo: values[4],
        sendStatus: q.includes("'SUCCESS'") ? 'SUCCESS' : null,
        summary: values[5],
      });
      return { rows: [], rowCount: 1 };
    }
    if (q.includes('FROM users WHERE id = $1 AND organization_id = $2')) {
      const found = users.filter((u) => u.id === values[0] && u.organization_id === values[1]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.startsWith('SELECT spec_json FROM container_type_specs')) {
      return {
        rows: containerSpecs.map((s) => ({ spec_json: structuredClone(s) })) as unknown as T[],
        rowCount: containerSpecs.length,
      };
    }
    if (q.startsWith('SELECT rule_json FROM ocean_dest_rules')) {
      return {
        rows: oceanRules.map((r) => ({ rule_json: structuredClone(r) })) as unknown as T[],
        rowCount: oceanRules.length,
      };
    }
    if (q.startsWith('SELECT loading_rule_json, repack_config_json FROM org_rule_configs')) {
      return {
        rows: [{
          loading_rule_json: structuredClone(loadingRule),
          repack_config_json: structuredClone(SEED_REPACK_CONFIG),
        }] as unknown as T[],
        rowCount: 1,
      };
    }
    if (q.startsWith('SELECT max_pallets_per_solve, solve_timeout_sec, max_plan_versions FROM system_thresholds')) {
      return { rows: [thresholds] as unknown as T[], rowCount: 1 };
    }
    if (q.includes('FROM kd_orders WHERE organization_id = $1 AND id = ANY($2::text[])')) {
      const ids = values[1] as string[];
      const rows = orders.filter((o) => ids.includes(o.id));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (q.startsWith('SELECT EXISTS ( SELECT 1 FROM loading_units')) {
      const planId = String(values[1]);
      const has = units.some((u) => u.current_plan_id === planId);
      return { rows: [{ has_operational_occupancy: has }] as unknown as T[], rowCount: 1 };
    }
    if (q.includes('FROM loading_units WHERE organization_id = $1 AND order_id = ANY($2::text[])')) {
      const ids = values[1] as string[];
      const rows = units.filter((u) => ids.includes(u.order_id));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (q.startsWith('SELECT id, created_at FROM loading_units WHERE organization_id = $1 AND id = ANY($2::text[])')) {
      const ids = values[1] as string[];
      const rows = units
        .filter((u) => ids.includes(u.id))
        .map((u) => ({
          id: u.id,
          created_at: (u as { created_at?: string }).created_at ?? new Date(0).toISOString(),
        }));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (q.includes('FROM kd_order_items WHERE organization_id = $1 AND order_id = ANY($2::text[])')) {
      const ids = values[1] as string[];
      const rows = items.filter((i) => ids.includes(i.order_id));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (q.startsWith('SELECT id, task_no FROM solve_tasks')) {
      const targetOrderIds = values[1] as string[];
      const running = solveTasks.filter(
        (t) => t.status === 'RUNNING' && t.order_ids.some((id) => targetOrderIds.includes(id)),
      );
      return { rows: running as unknown as T[], rowCount: running.length };
    }
    if (q.startsWith('SELECT strategy_json, order_ids, brand_code, status, started_at, finished_at FROM solve_tasks')) {
      const task = solveTasks
        .filter((t) => t.task_no === String(values[1]))
        .sort((a, b) => b.started_at.getTime() - a.started_at.getTime())[0];
      const rows = task
        ? [
            {
              strategy_json: task.strategy_json ?? {},
              order_ids: task.order_ids,
              brand_code: task.brand_code ?? '',
              status: task.status,
              started_at: task.started_at,
              finished_at: task.finished_at ?? null,
            },
          ]
        : [];
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (q.startsWith("UPDATE solve_tasks SET status = 'FAILED'")) {
      const targetOrderIds = values[1] as string[];
      const staleSec = Number(values[2]);
      const cutoff = Date.now() - staleSec * 1000;
      let count = 0;
      for (const t of solveTasks) {
        if (
          t.status === 'RUNNING' &&
          t.order_ids.some((id) => targetOrderIds.includes(id)) &&
          t.started_at.getTime() < cutoff
        ) {
          t.status = 'FAILED';
          t.error_message = '算柜任务超时或进程异常中断，已自动清理释放';
          count++;
        }
      }
      return { rows: [], rowCount: count };
    }
    if (q.startsWith('INSERT INTO solve_tasks')) {
      const id = crypto.randomUUID();
      solveTasks.push({
        id,
        task_no: String(values[1]),
        brand_code: String(values[2]),
        order_ids: values[3] as string[],
        status: 'RUNNING',
        strategy_json: JSON.parse(String(values[4])),
        started_at: new Date(),
      });
      return { rows: [{ id }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE solve_tasks SET status =')) {
      const taskId = q.includes('WHERE id = $1') ? values[0] : values[2];
      const t = solveTasks.find(
        (x) => x.id === taskId && (!q.includes("status = 'RUNNING'") || x.status === 'RUNNING'),
      );
      if (!t) {
        return { rows: [], rowCount: 0 };
      }
      const prevStatus = t.status;
      const prevErr = t.error_message;
      const prevFinishedAt = t.finished_at;
      rollbackStack.push(() => {
        t.status = prevStatus;
        t.error_message = prevErr;
        t.finished_at = prevFinishedAt;
      });
      t.status = q.includes("status = 'COMPLETED'") ? 'COMPLETED' : String(values[0]);
      if (q.includes("status = 'COMPLETED'")) {
        t.finished_at = new Date();
      }
      if (!q.includes("status = 'COMPLETED'") && typeof values[1] === 'string') {
        t.error_message = values[1];
      }
      return { rows: [{ id: t.id }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO loading_plans')) {
      if (failNextPlanInsert) {
        failNextPlanInsert = false;
        throw new Error('Simulated DB error while persisting loading_plans');
      }
      const row: Record<string, unknown> = {
        id: values[0],
        plan_no: values[2],
        task_no: values[3],
        brand_code: values[4],
        kd_mode: values[5],
        dest_country: values[6],
        order_ids: values[7],
        order_nos: values[8],
        candidate_idx: values[9],
        strategy_code: values[10],
        strategy_label: values[11],
        is_recommended: values[12],
        veto_flag: values[13],
        veto_reason: values[14],
        plan_status: 'CANDIDATE',
        total_containers: values[15],
        total_teu: values[16],
        weighted_load_pct: values[17],
        min_ctn_load_pct: values[18],
        total_cargo_kg: values[19],
        unplaced_count: values[20],
        unplaced_unit_ids: values[21],
        containers_json: JSON.parse(String(values[22])),
        rule_hits_json: JSON.parse(String(values[23])),
        strategy_snapshot_json: JSON.parse(String(values[24])),
        current_version_no: 1,
        version: 1,
        created_at: new Date().toISOString(),
      };
      plans.push(row);
      return { rows: [row] as T[], rowCount: 1 };
    }
    if (
      q.includes("FROM loading_plans WHERE organization_id = $1 AND plan_status = 'SELECTED'") ||
      q.includes("FROM loading_plans WHERE organization_id = $1 AND plan_status IN ('SELECTED', 'PARTIAL_VOID')")
    ) {
      const targetOrderIds = values[1] as string[];
      const excludePlanId = values.length >= 3 ? String(values[2]) : null;
      const rows = plans.filter(
        (p) =>
          (p.plan_status === 'SELECTED' || p.plan_status === 'PARTIAL_VOID') &&
          (!excludePlanId || p.id !== excludePlanId) &&
          (p.order_ids as string[]).some((id) => targetOrderIds.includes(id)),
      );
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('SELECT id, plan_status, order_ids, containers_json FROM loading_plans')) {
      const targetOrderIds = values[1] as string[];
      const rows = plans.filter((p) => (p.order_ids as string[]).some((id) => targetOrderIds.includes(id)));
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('SELECT id, order_no, brand_code FROM kd_orders WHERE id = $1 AND organization_id = $2')) {
      const rows = orders.filter((o) => o.id === values[0]);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (q.includes('FROM loading_plans WHERE organization_id = $1 AND $2 = ANY(order_ids) AND plan_status <> \'VOIDED\'')) {
      const targetOrderId = String(values[1]);
      const rows = plans
        .filter((p) => (p.order_ids as string[]).includes(targetOrderId) && p.plan_status !== 'VOIDED')
        .sort((a, b) => compareCodeUnits(String(a.id), String(b.id)));
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM loading_plans WHERE organization_id = $1 AND brand_code = ANY($2::text[])')) {
      const brands = values[1] as string[];
      const onlySelected = q.includes("plan_status = 'SELECTED'");
      const rows = plans.filter(
        (p) => brands.includes(String(p.brand_code)) && (!onlySelected || p.plan_status === 'SELECTED'),
      );
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM loading_plans WHERE id = $1 AND organization_id = $2')) {
      const rows = plans.filter((p) => p.id === values[0]);
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.startsWith('UPDATE loading_plans SET strategy_snapshot_json = $1::jsonb, containers_json = $2::jsonb')) {
      const p = plans.find((x) => x.id === values[11] && x.version === values[13]);
      if (!p) return { rows: [], rowCount: 0 };
      p.strategy_snapshot_json = JSON.parse(String(values[0]));
      p.containers_json = JSON.parse(String(values[1]));
      p.total_containers = values[2];
      p.total_teu = values[3];
      p.weighted_load_pct = values[4];
      p.min_ctn_load_pct = values[5];
      p.total_cargo_kg = values[6];
      p.unplaced_count = values[7];
      p.unplaced_unit_ids = values[8];
      p.current_version_no = values[9];
      p.version = Number(p.version) + 1;
      return { rows: [p] as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE loading_plans SET containers_json = $1::jsonb, total_containers = $2')) {
      const p = plans.find((x) => x.id === values[10] && x.version === values[12]);
      if (!p) return { rows: [], rowCount: 0 };
      p.containers_json = JSON.parse(String(values[0]));
      p.total_containers = values[1];
      p.total_teu = values[2];
      p.weighted_load_pct = values[3];
      p.min_ctn_load_pct = values[4];
      p.total_cargo_kg = values[5];
      p.unplaced_count = values[6];
      p.unplaced_unit_ids = values[7];
      p.current_version_no = values[8];
      if (values[13] !== undefined) {
        p.strategy_snapshot_json = JSON.parse(String(values[13]));
      }
      p.version = Number(p.version) + 1;
      return { rows: [p] as T[], rowCount: 1 };
    }
    if (q.startsWith("UPDATE loading_plans SET plan_status = 'SELECTED'")) {
      const p = plans.find((x) => x.id === values[10] && x.version === values[12]);
      if (!p) return { rows: [], rowCount: 0 };
      p.plan_status = 'SELECTED';
      p.containers_json = JSON.parse(String(values[0]));
      p.total_containers = values[1];
      p.total_teu = values[2];
      p.weighted_load_pct = values[3];
      p.min_ctn_load_pct = values[4];
      p.total_cargo_kg = values[5];
      p.unplaced_count = values[6];
      p.unplaced_unit_ids = values[7];
      p.current_version_no = values[8];
      p.version = Number(p.version) + 1;
      if (values[13] !== undefined) {
        p.strategy_snapshot_json = JSON.parse(String(values[13]));
      }
      return { rows: [p] as T[], rowCount: 1 };
    }
    if (q.startsWith('UPDATE loading_plans SET plan_status = $1, containers_json = $2::jsonb')) {
      const p = plans.find((x) => x.id === values[11] && x.version === values[13]);
      if (!p) return { rows: [], rowCount: 0 };
      p.plan_status = values[0];
      p.containers_json = JSON.parse(String(values[1]));
      p.total_containers = values[2];
      p.total_teu = values[3];
      p.weighted_load_pct = values[4];
      p.min_ctn_load_pct = values[5];
      p.total_cargo_kg = values[6];
      p.unplaced_count = values[7];
      p.unplaced_unit_ids = values[8];
      p.current_version_no = values[9];
      p.version = Number(p.version) + 1;
      return { rows: [p] as T[], rowCount: 1 };
    }
    if (q.startsWith("UPDATE loading_plans SET plan_status = 'UNSELECTED'")) {
      if (q.includes('order_ids && $5::text[]')) {
        const excludeId = String(values[2]);
        const taskNo = String(values[3]);
        const targetOrderIds = values[4] as string[];
        for (const p of plans) {
          if (
            p.id !== excludeId &&
            p.brand_code === values[5] &&
            p.plan_status === 'CANDIDATE' &&
            (p.task_no === taskNo || (p.order_ids as string[]).some((id) => targetOrderIds.includes(id)))
          ) {
            p.plan_status = 'UNSELECTED';
          }
        }
      } else {
        for (const p of plans) {
          if (p.task_no === values[2] && p.id !== values[3] && p.plan_status === 'CANDIDATE') {
            p.plan_status = 'UNSELECTED';
          }
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith("UPDATE kd_orders SET plan_status = 'CANDIDATE'")) {
      const targetOrderIds = values[2] as string[];
      for (const o of orders) {
        if (targetOrderIds.includes(o.id) && (o.plan_status === 'UNPLANNED' || o.plan_status === 'VOIDED')) {
          o.plan_status = 'CANDIDATE';
          o.version += 1;
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith("UPDATE kd_orders SET plan_status = 'SELECTED'")) {
      const targetOrderIds = values[2] as string[];
      for (const o of orders) {
        if (targetOrderIds.includes(o.id)) {
          o.plan_status = 'SELECTED';
          o.version += 1;
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('UPDATE kd_orders SET plan_status = $1')) {
      const targetStatus = String(values[0]);
      const targetOrderId = String(values[3]);
      for (const o of orders) {
        if (o.id === targetOrderId && o.plan_status !== targetStatus) {
          o.plan_status = targetStatus;
          o.version += 1;
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('UPDATE kd_orders SET plan_status =')) {
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith("UPDATE loading_units SET plan_status = 'PLANNED'")) {
      const planId = String(values[0]);
      const containerId = String(values[1]);
      const unitIds = values[4] as string[];
      for (const u of units) {
        if (unitIds.includes(u.id)) {
          u.plan_status = 'PLANNED';
          u.current_plan_id = planId;
          u.current_container_id = containerId;
          u.version += 1;
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith("UPDATE loading_units SET plan_status = 'UNPLANNED'")) {
      if (q.includes('current_plan_id = ANY($3::text[])')) {
        const voidedPlanIds = values[2] as string[];
        const targetOrderId = String(values[3]);
        for (const u of units) {
          if (
            (u.current_plan_id && voidedPlanIds.includes(u.current_plan_id)) ||
            (u.order_id === targetOrderId && u.current_plan_id == null && u.plan_status === 'PLANNED')
          ) {
            u.plan_status = 'UNPLANNED';
            u.current_plan_id = null;
            u.current_container_id = null;
            u.version += 1;
          }
        }
      } else if (q.includes('current_plan_id = $3 AND id = ANY($4::text[])')) {
        const planId = String(values[2]);
        const unitIds = values[3] as string[];
        for (const u of units) {
          if (u.current_plan_id === planId && unitIds.includes(u.id)) {
            u.plan_status = 'UNPLANNED';
            u.current_plan_id = null;
            u.current_container_id = null;
            u.version += 1;
          }
        }
      } else {
        const unitIds = values[2] as string[];
        for (const u of units) {
          if (unitIds.includes(u.id)) {
            u.plan_status = 'UNPLANNED';
            u.current_plan_id = null;
            u.current_container_id = null;
            u.version += 1;
          }
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO loading_plan_versions')) {
      const isInitial = values.length === 9;
      const row: Record<string, unknown> = isInitial
        ? {
            id: crypto.randomUUID(),
            plan_id: values[1],
            version_no: 1,
            change_type: 'INITIAL_SOLVE',
            change_summary: values[3],
            metrics_json: JSON.parse(String(values[4])),
            containers_json: JSON.parse(String(values[5])),
            unplaced_unit_ids: values[6],
            created_by_name: values[8],
            created_at: new Date().toISOString(),
          }
        : {
            id: crypto.randomUUID(),
            plan_id: values[1],
            version_no: values[3],
            change_type: values[4],
            change_summary: values[5],
            metrics_json: JSON.parse(String(values[6])),
            containers_json: JSON.parse(String(values[7])),
            unplaced_unit_ids: values[8],
            created_by_name: values[10],
            created_at: new Date().toISOString(),
          };
      versions.push(row);
      return { rows: [row] as T[], rowCount: 1 };
    }
    if (q.startsWith('DELETE FROM loading_plan_versions')) {
      const planId = String(values[0]);
      const maxVersions = Math.max(0, Number(values[2]));
      const protectsSelect = q.includes("change_type <> 'SELECT'");
      const newestVersionNos = new Set(
        versions
          .filter((v) => v.plan_id === planId)
          .sort((a, b) => Number(b.version_no) - Number(a.version_no))
          .slice(0, maxVersions)
          .map((v) => v.version_no),
      );
      let removed = 0;
      for (let i = versions.length - 1; i >= 0; i -= 1) {
        const v = versions[i];
        if (v.plan_id !== planId) continue;
        if (newestVersionNos.has(v.version_no)) continue;
        if (protectsSelect && v.change_type === 'SELECT') continue;
        versions.splice(i, 1);
        removed += 1;
      }
      return { rows: [], rowCount: removed };
    }
    // P3-2: mirror PostgreSQL column projection for loading_plan_versions SELECTs.
    // The summary list selects metadata columns only; the rollback snapshot
    // selects containers_json / unplaced_unit_ids. Returning only the selected
    // columns makes the mock distinguish the two shapes instead of always
    // handing back the whole in-memory row.
    const projectVersionRow = (sql: string, row: Record<string, unknown>): Record<string, unknown> => {
      const selectMatch = /^SELECT\s+([\s\S]+?)\s+FROM\s+loading_plan_versions\b/i.exec(sql);
      if (!selectMatch) return row;
      const columns = selectMatch[1]
        .split(',')
        .map((col) => col.trim().replace(/\s+AS\s+\w+$/i, '').trim())
        .filter(Boolean);
      if (columns.includes('*')) return row;
      return Object.fromEntries(columns.map((column) => [column, column in row ? row[column] : null]));
    };
    if (q.includes('FROM loading_plan_versions WHERE plan_id = $1 AND organization_id = $2 AND version_no = $3')) {
      const rows = versions
        .filter((v) => v.plan_id === values[0] && v.version_no === values[2])
        .map((v) => projectVersionRow(q, v));
      return { rows: rows as T[], rowCount: rows.length };
    }
    if (q.includes('FROM loading_plan_versions WHERE plan_id = $1 AND organization_id = $2 ORDER BY version_no DESC')) {
      const rows = versions
        .filter((v) => v.plan_id === values[0])
        .sort((a, b) => Number(b.version_no) - Number(a.version_no))
        .map((v) => projectVersionRow(q, v));
      return { rows: rows as T[], rowCount: rows.length };
    }
    throw new Error(`Unhandled query in plans test mock: ${q}`);
  };

  const pool: DbPool = {
    query: (sql, values) => runQueryWithClient(sql, values),
    async connect(): Promise<DbClient> {
      const holder = Symbol('client');
      const held = new Set<string>();
      const rollbackStack: Array<() => void> = [];
      return {
        query: (sql, values) => runQueryWithClient(sql, values, holder, held, rollbackStack),
        release() {
          releaseHeldLocks(holder, held);
        },
      };
    },
  };

  return {
    pool,
    thresholds,
    solveTasks,
    plans,
    versions,
    auditLogs,
    esbOutboundLogs,
    orders,
    units,
    oceanRules,
    loadingRule,
    containerSpecs,
    acquiredLocks,
    executedQueries,
    setFailNextPlanInsert: (v: boolean) => {
      failNextPlanInsert = v;
    },
    readyOrder,
    aionItOrder,
    aionOrder3,
    trumpchiOrder,
  };
}

describe('plans solver worker, 3D revalidation, versioning, rollback & RBAC', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const adminId = '22222222-2222-4222-8222-222222222222';
  const plannerId = '33333333-3333-4333-8333-333333333333';
  const operatorId = '55555555-5555-4555-8555-555555555555';

  const users: MockUser[] = [
    {
      id: adminId,
      organization_id: orgId,
      username: 'admin',
      display_name: '系统管理员',
      role_code: 'BIZ_ADMIN',
      allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
      status: 'ACTIVE',
      must_change_password: false,
    },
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

  it('executes real Node worker_threads packing runner cleanly', async () => {
    const seed = createInitialSeedState();
    const orderUnits = seed.units.filter((u) => u.orderId === 'ord-aion-001').slice(0, 4);
    const runner = createWorkerPackingRunner();
    const res = await runner.repackSingle(
      {
        units: orderUnits,
        containerSpec: SEED_CONTAINERS[0],
        rule: SEED_LOADING_RULE,
        repack: SEED_REPACK_CONFIG,
        crossPalletSupport: true,
      },
      15_000,
    );
    expect(res.placements.length).toBeGreaterThan(0);
    expect(res.evalResult.cargoWeightKg).toBeGreaterThan(0);
  }, 15_000);

  it('solves, validates 3D draft, manages versions/rollback, locks on select & enforces RBAC + thresholds', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, thresholds, solveTasks, plans, versions, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const opToken = await signAccessToken(
        { sub: operatorId, orgId, role: 'OPERATOR', username: 'operator_aion' },
        env.JWT_SECRET,
      );

      // 1. Dynamic pallet limit threshold
      thresholds.max_pallets_per_solve = 5;
      const limitRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(limitRes.statusCode).toBe(400);
      expect(limitRes.json().error.code).toBe('PALLET_LIMIT_EXCEEDED');

      // 2. Duplicate running solve guard
      thresholds.max_pallets_per_solve = 300;
      solveTasks.push({
        id: crypto.randomUUID(),
        task_no: 'TASK-BUSY',
        order_ids: [readyOrder.id],
        status: 'RUNNING',
        started_at: new Date(),
      });
      const dupRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(dupRes.statusCode).toBe(409);
      expect(dupRes.json().error.code).toBe('SOLVE_ALREADY_RUNNING');
      solveTasks.length = 0;

      // 3. Solve happy path -> 3 distinct candidate plans with v1
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      expect(solvedPlans).toHaveLength(3);
      expect(new Set(solvedPlans.map((p) => p.strategyCode))).toEqual(
        new Set(['MAX_UTIL', 'MIN_TEU', 'BALANCED']),
      );
      expect(new Set(solvedPlans.map((p) => p.candidateIdx))).toEqual(new Set([1, 2, 3]));
      expect(new Set(solvedPlans.map((p) => p.id)).size).toBe(3);
      expect(solvedPlans.filter((p) => p.isRecommended)).toHaveLength(1);
      const targetPlan = solvedPlans[0];
      expect(targetPlan.currentVersionNo).toBe(1);

      // OPERATOR cannot see CANDIDATE plans
      const opListBefore = await app.inject({
        method: 'GET',
        url: '/api/v1/plans',
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opListBefore.statusCode).toBe(200);
      expect(opListBefore.json().plans).toHaveLength(0);

      // 4. Server-side physical revalidation rejects out-of-bounds placement (422)
      const invalidContainers: SolvedContainer[] = JSON.parse(JSON.stringify(targetPlan.containers));
      invalidContainers[0].placements[0].posXMm = 99999;
      const badDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${targetPlan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: invalidContainers, expectedVersion: 1 },
      });
      expect(badDraftRes.statusCode).toBe(422);
      expect(badDraftRes.json().error.code).toBe('PHYSICAL_VALIDATION_FAILED');

      // 5. Valid draft save creates v2, bumps version to 2
      const validContainers: SolvedContainer[] = JSON.parse(JSON.stringify(targetPlan.containers));
      const saveDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${targetPlan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containers: validContainers,
          changeSummary: '手工微调第 1 柜托盘顺序',
          expectedVersion: 1,
        },
      });
      expect(saveDraftRes.statusCode).toBe(200);
      expect(saveDraftRes.json().plan.currentVersionNo).toBe(2);
      expect(saveDraftRes.json().plan.version).toBe(2);

      // Stale optimistic lock rejected (409)
      const staleSaveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${targetPlan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: validContainers, expectedVersion: 1 },
      });
      expect(staleSaveRes.statusCode).toBe(409);

      // 6. List versions & rollback to v1 -> creates v3
      const versRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${targetPlan.id}/versions`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(versRes.statusCode).toBe(200);
      expect(versRes.json().versions).toHaveLength(2);

      const rollbackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${targetPlan.id}/versions/1/rollback`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: 2 },
      });
      expect(rollbackRes.statusCode).toBe(200);
      expect(rollbackRes.json().plan.currentVersionNo).toBe(3);
      expect(rollbackRes.json().plan.version).toBe(3);

      // 7. Select plan -> locks plan & exposes to OPERATOR + CSV steps download
      // Stale select (R4-P0-5): a saved-version mismatch must be rejected with 409
      // without changing the plan, versions or order status.
      const versionsBeforeStaleSelect = versions.length;
      const staleSelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${targetPlan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: 2 },
      });
      expect(staleSelectRes.statusCode).toBe(409);
      expect(staleSelectRes.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');
      expect(versions).toHaveLength(versionsBeforeStaleSelect);
      expect(plans.find((p) => p.id === targetPlan.id)).toMatchObject({
        plan_status: 'CANDIDATE',
        version: 3,
        current_version_no: 3,
      });

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${targetPlan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: 3 },
      });
      expect(selectRes.statusCode).toBe(200);
      expect(selectRes.json().plan.planStatus).toBe('SELECTED');

      const lockedEditRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${targetPlan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: validContainers, expectedVersion: 4 },
      });
      expect(lockedEditRes.statusCode).toBe(409);
      expect(lockedEditRes.json().error.code).toBe('PLAN_LOCKED');

      const opListAfter = await app.inject({
        method: 'GET',
        url: '/api/v1/plans',
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opListAfter.json().plans).toHaveLength(1);

      const ctnId = selectRes.json().plan.containers[0].id;
      const csvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${targetPlan.id}/containers/${ctnId}/steps.csv`,
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.payload).toContain('SmartPack 装柜作业指导书');

      // OPERATOR cannot trigger solve or select
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/plans/solve',
            headers: { authorization: `Bearer ${opToken}` },
            payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('returns 504 SOLVE_TIMEOUT when packing worker exceeds timeout threshold', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, readyOrder } = createPlansTestPool(users);
    const timeoutRunner: PackingRunner = {
      async solveBatch3() {
        throw new AppHttpError(504, 'SOLVE_TIMEOUT', '算柜超时');
      },
      async repackSingle() {
        throw new AppHttpError(504, 'SOLVE_TIMEOUT', '重排超时');
      },
    };
    const app = await buildApp({ env, pool, logger: false, packingRunner: timeoutRunner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(res.statusCode).toBe(504);
      expect(res.json().error.code).toBe('SOLVE_TIMEOUT');
    } finally {
      await app.close();
    }
  });

  it('rejects mixed-brand batch solve and repack-order even for dual-brand users (P0 #2)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, solveTasks, plans, readyOrder, trumpchiOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const adminToken = await signAccessToken(
        { sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'admin' },
        env.JWT_SECRET,
      );

      const mixedSolveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          orderIds: [readyOrder.id, trumpchiOrder.id],
          strategy: DEFAULT_STRATEGY,
        },
      });
      expect(mixedSolveRes.statusCode).toBe(422);
      expect(mixedSolveRes.json().error.code).toBe('MIXED_BRAND_BATCH_FORBIDDEN');
      expect(solveTasks).toHaveLength(0);
      expect(plans).toHaveLength(0);

      // Even if a legacy mixed-brand plan exists, repack-order must reject it
      const legacyMixedPlanId = '11111111-1111-4111-8111-111111111111:plan-mixed-legacy';
      plans.push({
        id: legacyMixedPlanId,
        plan_no: 'PLAN-MIXED-LEGACY',
        task_no: 'TASK-MIXED',
        brand_code: 'GAC_AION',
        kd_mode: 'SKD',
        dest_country: 'TH',
        order_ids: [readyOrder.id, trumpchiOrder.id],
        order_nos: [readyOrder.orderNo, trumpchiOrder.orderNo],
        candidate_idx: 1,
        strategy_code: 'BALANCED',
        strategy_label: '均衡',
        is_recommended: true,
        veto_flag: false,
        veto_reason: null,
        plan_status: 'CANDIDATE',
        total_containers: 1,
        total_teu: 2,
        weighted_load_pct: 50,
        min_ctn_load_pct: 50,
        total_cargo_kg: 1000,
        unplaced_count: 0,
        unplaced_unit_ids: [],
        containers_json: [],
        rule_hits_json: [],
        strategy_snapshot_json: DEFAULT_STRATEGY,
        current_version_no: 1,
        version: 1,
        created_at: new Date().toISOString(),
      });

      const mixedRepackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(legacyMixedPlanId)}/repack-order`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { expectedVersion: 1 },
      });
      expect(mixedRepackRes.statusCode).toBe(422);
      expect(mixedRepackRes.json().error.code).toBe('MIXED_BRAND_BATCH_FORBIDDEN');

      const mixedSelect = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${encodeURIComponent(legacyMixedPlanId)}/select`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { expectedVersion: 1 },
      });
      expect(mixedSelect.statusCode).toBe(422);
      expect(mixedSelect.json().error.code).toBe('MIXED_BRAND_BATCH_FORBIDDEN');
      expect(plans[0]).toMatchObject({ plan_status: 'CANDIDATE', version: 1 });
    } finally {
      await app.close();
    }
  });

  it('requires a participating pallet per order and rejects stale or misattributed worker results (R3-P0-3)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, orders, units, plans, versions, solveTasks, readyOrder, aionItOrder } = createPlansTestPool(users);
    const runner = createWorkerPackingRunner();
    const order = orders.find((o) => o.id === readyOrder.id)!;
    let change: 'version' | 'brand' | 'scope' | 'pallet' = 'version';
    const app = await buildApp({
      env, pool, logger: false,
      packingRunner: {
        repackSingle: runner.repackSingle,
        async solveBatch3(params, timeoutMs) {
          const results = await runner.solveBatch3(params, timeoutMs);
          if (change === 'version') order.version++;
          if (change === 'brand') order.brand_code = 'GAC_TRUMPCHI';
          if (change === 'scope') results[0].orderIds = [aionItOrder.id];
          if (change === 'pallet') units.find((u) => u.id === params.units[0].id)!.order_id = aionItOrder.id;
          return results;
        },
      },
    });
    try {
      const token = await signAccessToken({ sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'admin' }, env.JWT_SECRET);
      const solve = (orderIds: string[], unitIds?: string[]) => app.inject({
        method: 'POST', url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${token}` },
        payload: { orderIds, unitIds, strategy: DEFAULT_STRATEGY },
      });
      const partial = await solve([readyOrder.id, aionItOrder.id], units.filter((u) => u.order_id === readyOrder.id).map((u) => u.id));
      expect(partial.statusCode).toBe(400);
      expect(partial.json().error.code).toBe('NO_UNITS_TO_SOLVE');
      expect(solveTasks).toHaveLength(0);

      for (change of ['version', 'brand', 'scope', 'pallet'] as const) {
        order.brand_code = 'GAC_AION';
        const response = await solve([readyOrder.id]);
        expect(response.statusCode, change).toBe(409);
        expect(solveTasks.at(-1)?.status).toBe('FAILED');
        expect(plans).toHaveLength(0);
        expect(versions).toHaveLength(0);
        expect(order.plan_status).toBe('UNPLANNED');
      }
      expect(solveTasks).toHaveLength(4);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('unifies volume-weighted utilization across solver, draft save, rollback and select (P0 #6)', async () => {
    const metrics = computePlanMetrics(
      [
        {
          id: 'c1',
          planId: 'p1',
          orderId: 'o1',
          orderNo: 'O1',
          virtualCtnNo: null,
          containerSeq: 1,
          containerCode: '40HQ',
          status: 'WAIT_OP',
          hasHazmat: false,
          unitCount: 1,
          cargoWeightKg: 5000,
          volumeLoadPct: 90,
          usedVolumeM3: 68.67,
          placements: [],
          checks: {} as SolvedContainer['checks'],
        },
        {
          id: 'c2',
          planId: 'p1',
          orderId: 'o1',
          orderNo: 'O1',
          virtualCtnNo: null,
          containerSeq: 2,
          containerCode: '20GP',
          status: 'WAIT_OP',
          hasHazmat: false,
          unitCount: 1,
          cargoWeightKg: 2000,
          volumeLoadPct: 30,
          usedVolumeM3: 9.96,
          placements: [],
          checks: {} as SolvedContainer['checks'],
        },
      ],
      SEED_CONTAINERS,
      [],
    );
    expect(metrics.weightedLoadPct).toBe(71.81);

    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const mixedPlan = solvedPlans.find((p) => p.containers.length >= 2) ?? solvedPlans[0];
      const expectedWeighted = mixedPlan.weightedLoadPct;

      const draftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${mixedPlan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: mixedPlan.containers, expectedVersion: mixedPlan.version },
      });
      expect(draftRes.statusCode).toBe(200);
      expect(draftRes.json().plan.weightedLoadPct).toBe(expectedWeighted);

      const rollbackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${mixedPlan.id}/versions/1/rollback`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: draftRes.json().plan.version },
      });
      expect(rollbackRes.statusCode).toBe(200);
      expect(rollbackRes.json().plan.weightedLoadPct).toBe(expectedWeighted);

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${mixedPlan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: rollbackRes.json().plan.version },
      });
      expect(selectRes.statusCode).toBe(200);
      expect(selectRes.json().plan.weightedLoadPct).toBe(expectedWeighted);

      const versRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${mixedPlan.id}/versions`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(versRes.statusCode).toBe(200);
      for (const v of versRes.json().versions as Array<{ metrics: { weightedLoadPct: number } }>) {
        expect(v.metrics.weightedLoadPct).toBe(expectedWeighted);
      }
    } finally {
      await app.close();
    }
  }, 20_000);

  it('resolves per-container ocean rules and blocks hard constraint failures on draft save and select (P0 #4)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, oceanRules, loadingRule, units, readyOrder, aionItOrder, containerSpecs } =
      createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const opToken = await signAccessToken(
        { sub: operatorId, orgId, role: 'OPERATOR', username: 'operator_aion' },
        env.JWT_SECRET,
      );

      // Solve combined same-brand multi-destination batch (ord-aion-001 TH/COSCO + ord-aion-002 IT/MSC)
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id, aionItOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const plan = solvedPlans[0];
      expect(plan.containers.length).toBeGreaterThanOrEqual(2);

      // Arrange container 1 (40HQ) with only TH unit, container 2 (20GP) with only IT unit
      const thPlacement = plan.containers.flatMap((c) => c.placements).find((p) => p.orderId === readyOrder.id)!;
      const itPlacement = plan.containers.flatMap((c) => c.placements).find((p) => p.orderId === aionItOrder.id)!;
      expect(thPlacement).toBeDefined();
      expect(itPlacement).toBeDefined();

      const customContainers: SolvedContainer[] = [
        {
          ...plan.containers[0],
          containerSeq: 1,
          containerCode: '40HQ',
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          placements: [{ ...thPlacement, posXMm: 5200, posYMm: 600, posZMm: 0, loadStepNo: 1 }],
        },
        {
          ...plan.containers[1],
          containerSeq: 2,
          containerCode: '20GP',
          orderId: aionItOrder.id,
          orderNo: aionItOrder.orderNo,
          placements: [{ ...itPlacement, posXMm: 2200, posYMm: 600, posZMm: 0, loadStepNo: 1 }],
        },
      ];

      // Add IT + MSC + 20GP strict VGM override that Container 2 violates while Container 1 (TH) passes
      const itUnitWeight = units.find((u) => u.id === itPlacement.unitId)!.gross_weight_kg;
      oceanRules.push({
        id: 'or-it-20gp-strict',
        destCountry: 'IT',
        destCountryName: '意大利',
        shippingLine: 'MSC',
        containerCode: '20GP',
        maxVgmOverrideKg: 2230 + itUnitWeight, // 2230 tare + 31 dunnage + cargo > 2230 + cargo
        maxCogEccentricMm: 500,
        allowCoLoad: false,
        allowAboveRack: true,
        ippcWoodNotice: '意大利20GP限重',
      });

      const badVgmDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: customContainers, expectedVersion: plan.version },
      });
      expect(badVgmDraftRes.statusCode).toBe(422);
      expect(badVgmDraftRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(badVgmDraftRes.json().error.message).toContain('第 2 柜');

      // Remove strict IT override, save valid draft, then re-add strict IT override before select -> select must block with 422
      oceanRules.pop();
      const saveValidRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: customContainers, expectedVersion: plan.version },
      });
      expect(saveValidRes.statusCode).toBe(200);
      const v2Plan = saveValidRes.json().plan as LoadingPlanCandidate;

      oceanRules.push({
        id: 'or-it-20gp-strict',
        destCountry: 'IT',
        destCountryName: '意大利',
        shippingLine: 'MSC',
        containerCode: '20GP',
        maxVgmOverrideKg: 2230 + itUnitWeight,
        maxCogEccentricMm: 500,
        allowCoLoad: false,
        allowAboveRack: true,
        ippcWoodNotice: '意大利20GP限重',
      });

      const badSelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: v2Plan.version },
      });
      expect(badSelectRes.statusCode).toBe(422);
      expect(badSelectRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');

      // Plan remains CANDIDATE and invisible to OPERATOR
      const opPlansRes = await app.inject({
        method: 'GET',
        url: '/api/v1/plans',
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opPlansRes.statusCode).toBe(200);
      expect(opPlansRes.json().plans).toHaveLength(0);

      // Restore oceanRules and verify FLOOR_LOAD and AXLE (HARD) interception on draft save
      oceanRules.pop();
      const thUnit = units.find((u) => u.id === thPlacement.unitId)!;
      const origThWeight = thUnit.gross_weight_kg;
      thUnit.gross_weight_kg = 8000; // 8000 / 1.6m = 5000 kg/m > 4500 kg/m on 40HQ floor

      const badFloorDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: customContainers, expectedVersion: v2Plan.version },
      });
      expect(badFloorDraftRes.statusCode).toBe(422);
      expect(badFloorDraftRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (badFloorDraftRes.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toContain('FLOOR_LOAD');

      thUnit.gross_weight_kg = origThWeight;
      // Trigger AXLE failure only when highwayAxleMode is HARD (keeping VGM <= 29500 and FLOOR_LOAD <= 4500).
      // The 2 m × 4,275 kg axle fixture is intentionally isolated from the conservative floor-load
      // bound (each pallet's full weight can be concentrated inside a 1 m window).
      const originalFloorLimits = containerSpecs.map((spec) => spec.unitLengthLoadKgPerM);
      for (const spec of containerSpecs) spec.unitLengthLoadKgPerM = 1_000_000;
      loadingRule.highwayAxleMode = 'HARD';
      const thUnitsForAxle = units.filter((u) => u.order_id === readyOrder.id).slice(0, 6);
      const savedOriginals = thUnitsForAxle.map((u) => ({
        u,
        length_mm: u.length_mm,
        width_mm: u.width_mm,
        gross_weight_kg: u.gross_weight_kg,
        allow_yaw_90: u.allow_yaw_90,
      }));
      const axlePlacements = thUnitsForAxle.map((u, idx) => {
        u.length_mm = 2000;
        u.width_mm = 1100;
        u.gross_weight_kg = 4275; // 2*4275/2m = 4275 kg/m <= 4500, total 25650kg <= 26730, VGM 29461 <= 29500
        u.allow_yaw_90 = false;
        const rowX = 3416 + Math.floor(idx / 2) * 2100; // centered around 6516 mm (eccentricity 500 mm <= 600 mm)
        const rowY = 66 + (idx % 2) * 1120;
        return {
          ...thPlacement,
          unitId: u.id,
          unitCode: u.unit_code,
          unitName: u.unit_name,
          partSummary: u.part_summary,
          orderId: u.order_id,
          orderNo: u.order_no,
          posXMm: rowX,
          posYMm: rowY,
          posZMm: 0,
          sizeXMm: 2000,
          sizeYMm: 1100,
          sizeZMm: u.height_mm,
          rotated90: false,
          grossWeightKg: 4275,
          bearingLevel: u.bearing_level,
          isHazmat: u.is_hazmat,
          loadStepNo: idx + 1,
        };
      });
      const thRearContainers: SolvedContainer[] = [
        {
          ...customContainers[0],
          containerCode: '40GP',
          placements: axlePlacements,
        },
      ];
      const badAxleDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: thRearContainers, expectedVersion: v2Plan.version },
      });
      expect(badAxleDraftRes.statusCode).toBe(422);
      expect(badAxleDraftRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (badAxleDraftRes.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toEqual(['AXLE']);
      for (const s of savedOriginals) {
        s.u.length_mm = s.length_mm;
        s.u.width_mm = s.width_mm;
        s.u.gross_weight_kg = s.gross_weight_kg;
        s.u.allow_yaw_90 = s.allow_yaw_90;
      }
      containerSpecs.forEach((spec, idx) => {
        spec.unitLengthLoadKgPerM = originalFloorLimits[idx];
      });
    } finally {
      await app.close();
    }
  }, 20_000);

  it('enforces raw highway axle threshold on draft save and select with HARD/WARN modes (R3-P0-4)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, loadingRule, units, plans, readyOrder, containerSpecs } = createPlansTestPool(users);
    // Isolate the 2 m × 4,266–4,267 kg axle fixture from the conservative floor-load bound.
    for (const spec of containerSpecs) spec.unitLengthLoadKgPerM = 1_000_000;
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      expect(plan).toBeDefined();
      const storedPlan = plans.find((p) => p.id === plan.id)!;

      const axleUnits = units.filter((u) => u.order_id === readyOrder.id).slice(0, 6);
      expect(axleUnits).toHaveLength(6);

      const buildAxleContainer = (weightKg: number): SolvedContainer => {
        for (const u of axleUnits) {
          u.length_mm = 2000;
          u.width_mm = 1100;
          u.gross_weight_kg = weightKg;
          u.allow_yaw_90 = false;
        }
        const placements = axleUnits.map((u, idx) => ({
          unitId: u.id,
          unitCode: u.unit_code,
          unitName: u.unit_name,
          partSummary: u.part_summary,
          orderId: u.order_id,
          orderNo: u.order_no,
          posXMm: 3416 + Math.floor(idx / 2) * 2100,
          posYMm: 66 + (idx % 2) * 1120,
          posZMm: 0,
          sizeXMm: 2000,
          sizeYMm: 1100,
          sizeZMm: u.height_mm,
          rotated90: false,
          grossWeightKg: weightKg,
          bearingLevel: u.bearing_level,
          isHazmat: u.is_hazmat,
          layerNo: 1,
          loadStepNo: idx + 1,
        }));
        return {
          ...plan.containers[0],
          containerSeq: 1,
          containerCode: '40GP',
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          status: 'WAIT_OP',
          placements,
        };
      };
      const getAxleItem = (p: LoadingPlanCandidate) =>
        p.containers[0].checks.items.find((i) => i.code === 'AXLE')!;

      // Raw 100% boundary under HARD succeeds and stays TOLERATE with display rounded to 100%
      loadingRule.highwayAxleMode = 'HARD';
      // Narrow the plan's participating pallet set to the six pallets under test so the
      // layout is fully placed (unplacedCount === 0) and selectable.
      storedPlan.containers_json = [buildAxleContainer(4266.035246093702)];
      storedPlan.unplaced_unit_ids = [];
      storedPlan.unplaced_count = 0;
      const saveBoundaryRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: [buildAxleContainer(4266.035246093702)], expectedVersion: plan.version! },
      });
      expect(saveBoundaryRes.statusCode).toBe(200);
      const boundaryPlan = saveBoundaryRes.json().plan as LoadingPlanCandidate;
      expect(boundaryPlan.version).toBe(plan.version! + 1);
      expect(getAxleItem(boundaryPlan).status).toBe('TOLERATE');
      expect(getAxleItem(boundaryPlan).actualText).toBe('100%');

      // Raw 100.02% under WARN saves successfully as TOLERATE (control)
      loadingRule.highwayAxleMode = 'WARN';
      const saveWarnRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: [buildAxleContainer(4267.148124853552)], expectedVersion: boundaryPlan.version! },
      });
      expect(saveWarnRes.statusCode).toBe(200);
      const warnPlan = saveWarnRes.json().plan as LoadingPlanCandidate;
      expect(warnPlan.version).toBe(boundaryPlan.version! + 1);
      expect(getAxleItem(warnPlan).status).toBe('TOLERATE');
      expect(getAxleItem(warnPlan).actualText).toBe('100%');

      const beforeReject = {
        version: storedPlan.version,
        currentVersionNo: storedPlan.current_version_no,
        containers: JSON.stringify(storedPlan.containers_json),
      };

      // Same raw 100.02% under HARD is rejected on draft save without changing plan or version
      loadingRule.highwayAxleMode = 'HARD';
      const rejectSaveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: [buildAxleContainer(4267.148124853552)], expectedVersion: warnPlan.version! },
      });
      expect(rejectSaveRes.statusCode).toBe(422);
      expect(rejectSaveRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (rejectSaveRes.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toEqual(['AXLE']);
      expect(storedPlan.version).toBe(beforeReject.version);
      expect(storedPlan.current_version_no).toBe(beforeReject.currentVersionNo);
      expect(JSON.stringify(storedPlan.containers_json)).toBe(beforeReject.containers);

      // Same raw 100.02% under HARD is rejected on select without changing status, plan or version
      const rejectSelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: warnPlan.version! },
      });
      expect(rejectSelectRes.statusCode).toBe(422);
      expect(rejectSelectRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (rejectSelectRes.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toEqual(['AXLE']);
      expect(storedPlan.plan_status).toBe('CANDIDATE');
      expect(storedPlan.version).toBe(beforeReject.version);
      expect(storedPlan.current_version_no).toBe(beforeReject.currentVersionNo);
      expect(JSON.stringify(storedPlan.containers_json)).toBe(beforeReject.containers);

      // WARN control: the same candidate selects successfully
      loadingRule.highwayAxleMode = 'WARN';
      const selectWarnRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: warnPlan.version! },
      });
      expect(selectWarnRes.statusCode).toBe(200);
      const selectedPlan = selectWarnRes.json().plan as LoadingPlanCandidate;
      expect(selectedPlan.version).toBe(warnPlan.version! + 1);
      expect(getAxleItem(selectedPlan).status).toBe('TOLERATE');
      expect(storedPlan.plan_status).toBe('SELECTED');
    } finally {
      await app.close();
    }
  }, 20_000);

  it('enforces pallet load-on-top support limits on draft save and select (R3-P0-5a)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, units, plans, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      const storedPlan = plans.find((p) => p.id === plan.id)!;

      const stackUnits = units.filter((u) => u.order_id === readyOrder.id).slice(0, 2);
      expect(stackUnits).toHaveLength(2);
      for (const u of stackUnits) {
        u.length_mm = 1000;
        u.width_mm = 1000;
        u.height_mm = 1000;
        u.allow_yaw_90 = false;
      }
      stackUnits[0].bearing_level = 'A';
      stackUnits[1].bearing_level = 'B';
      stackUnits[1].max_load_on_top_kg = 100;

      const buildStackContainer = (upperWeightKg: number, lowerLimitKg: number): SolvedContainer => {
        stackUnits[0].max_load_on_top_kg = lowerLimitKg;
        stackUnits[1].gross_weight_kg = upperWeightKg;
        const placements = stackUnits.map((u, idx) => ({
          unitId: u.id,
          unitCode: u.unit_code,
          unitName: u.unit_name,
          partSummary: u.part_summary,
          orderId: u.order_id,
          orderNo: u.order_no,
          posXMm: 2449,
          posYMm: 676,
          posZMm: idx * 1000,
          sizeXMm: 1000,
          sizeYMm: 1000,
          sizeZMm: 1000,
          rotated90: false,
          grossWeightKg: idx === 0 ? 300 : upperWeightKg,
          bearingLevel: u.bearing_level as 'A' | 'B',
          isHazmat: false,
          layerNo: idx + 1,
          loadStepNo: idx + 1,
        }));
        return {
          ...plan.containers[0],
          containerSeq: 1,
          containerCode: '20GP',
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          status: 'WAIT_OP',
          placements,
        };
      };

      // Narrow the plan's participating pallet set to the two stacked pallets under test.
      storedPlan.containers_json = [buildStackContainer(600, 0)];
      storedPlan.unplaced_unit_ids = [];
      storedPlan.unplaced_count = 0;

      const beforeReject = {
        version: storedPlan.version,
        currentVersionNo: storedPlan.current_version_no,
        containers: JSON.stringify(storedPlan.containers_json),
      };

      // Lower pallet rated 0 kg rejects any upper pallet on save with 422 and leaves plan/version intact
      const rejectSaveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: [buildStackContainer(600, 0)], expectedVersion: plan.version! },
      });
      expect(rejectSaveRes.statusCode).toBe(422);
      expect(rejectSaveRes.json().error.code).toBe('PHYSICAL_VALIDATION_FAILED');
      expect(JSON.stringify(rejectSaveRes.json().error.details.reasons)).toContain('上压载荷');
      expect(storedPlan.plan_status).toBe('CANDIDATE');
      expect(storedPlan.version).toBe(beforeReject.version);
      expect(storedPlan.current_version_no).toBe(beforeReject.currentVersionNo);
      expect(JSON.stringify(storedPlan.containers_json)).toBe(beforeReject.containers);

      // Exact critical limit (600 kg) is accepted on save and select
      const saveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: [buildStackContainer(600, 600)], expectedVersion: plan.version! },
      });
      expect(saveRes.statusCode).toBe(200);
      const savedPlan = saveRes.json().plan as LoadingPlanCandidate;
      expect(savedPlan.version).toBe(plan.version! + 1);

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: savedPlan.version! },
      });
      expect(selectRes.statusCode).toBe(200);
      expect((selectRes.json().plan as LoadingPlanCandidate).version).toBe(savedPlan.version! + 1);
      expect(storedPlan.plan_status).toBe('SELECTED');
    } finally {
      await app.close();
    }
  }, 20_000);

  it('enforces conservative force/moment cross-pallet support bounds on save, select and formal output (R9-P0-2)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, units, plans, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      const storedPlan = plans.find((p) => p.id === plan.id)!;

      const asymUnits = units.filter((u) => u.order_id === readyOrder.id).slice(0, 3);
      expect(asymUnits).toHaveLength(3);
      const dims: Array<[number, number, number]> = [
        [1400, 1000, 1000],
        [200, 1000, 1000],
        [2000, 1000, 1000],
      ];
      asymUnits.forEach((u, idx) => {
        u.length_mm = dims[idx][0];
        u.width_mm = dims[idx][1];
        u.height_mm = dims[idx][2];
        u.allow_yaw_90 = false;
        u.is_hazmat = false;
        u.hazmat_class = null;
        u.gross_weight_kg = idx === 2 ? 900 : 100;
      });
      asymUnits[0].bearing_level = 'A';
      asymUnits[1].bearing_level = 'A';
      asymUnits[2].bearing_level = 'B';
      asymUnits[2].max_load_on_top_kg = 1000;

      // Geometry: left [1500,2900], gap [2900,3300], right [3300,3500], upper [1500,3500].
      // Upper CoG x = 2500 → left worst feasible load = 900 kg, right = 900 × 1000/1800 = 500 kg.
      // Support coverage = (1400 + 200) / 2000 = 80% (passes the default 80% threshold minus 0.5pp).
      const buildContainer = (leftLimitKg: number, rightLimitKg: number): SolvedContainer => {
        asymUnits[0].max_load_on_top_kg = leftLimitKg;
        asymUnits[1].max_load_on_top_kg = rightLimitKg;
        const placements = asymUnits.map((u, idx) => ({
          unitId: u.id,
          unitCode: u.unit_code,
          unitName: u.unit_name,
          partSummary: u.part_summary,
          orderId: u.order_id,
          orderNo: u.order_no,
          loadStepNo: idx + 1,
          posXMm: idx === 1 ? 3300 : 1500,
          posYMm: 676,
          posZMm: idx === 2 ? 1000 : 0,
          sizeXMm: u.length_mm,
          sizeYMm: u.width_mm,
          sizeZMm: u.height_mm,
          rotated90: false,
          grossWeightKg: u.gross_weight_kg,
          bearingLevel: u.bearing_level as 'A' | 'B',
          ...(u.max_load_on_top_kg !== null ? { maxLoadOnTopKg: u.max_load_on_top_kg } : {}),
          isHazmat: false,
          layerNo: idx === 2 ? 2 : 1,
        }));
        return {
          ...plan.containers[0],
          containerSeq: 1,
          containerCode: '20GP',
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          status: 'WAIT_OP',
          placements,
          unitCount: placements.length,
        };
      };

      // 150 kg on the right support would have passed the old area-share model (1/6 of old
      // overlap allocation or 10% area share) but fails the 500 kg equilibrium upper bound.
      storedPlan.containers_json = [buildContainer(900, 150)];
      storedPlan.unplaced_unit_ids = [];
      storedPlan.unplaced_count = 0;
      const beforeReject = {
        version: storedPlan.version,
        currentVersionNo: storedPlan.current_version_no,
        containers: JSON.stringify(storedPlan.containers_json),
      };
      const stepsUrl = `/api/v1/plans/${plan.id}/containers/${encodeURIComponent(
        buildContainer(900, 150).id,
      )}/steps.csv`;

      const rejectSaveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers,
        payload: { containers: [buildContainer(900, 150)], expectedVersion: plan.version! },
      });
      expect(rejectSaveRes.statusCode).toBe(422);
      expect(rejectSaveRes.json().error.code).toBe('PHYSICAL_VALIDATION_FAILED');
      const saveReasons = JSON.stringify(rejectSaveRes.json().error.details.reasons);
      expect(saveReasons).toContain('500.0kg');
      expect(saveReasons).toContain('150kg');
      expect(storedPlan.plan_status).toBe('CANDIDATE');
      expect(storedPlan.version).toBe(beforeReject.version);
      expect(storedPlan.current_version_no).toBe(beforeReject.currentVersionNo);
      expect(JSON.stringify(storedPlan.containers_json)).toBe(beforeReject.containers);

      // Selecting the under-rated asymmetric layout is rejected with the same physical errors.
      const rejectSelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers,
        payload: { expectedVersion: plan.version! },
      });
      expect(rejectSelectRes.statusCode).toBe(422);
      expect(rejectSelectRes.json().error.code).toBe('PHYSICAL_VALIDATION_FAILED');
      expect(storedPlan.plan_status).toBe('CANDIDATE');
      expect(storedPlan.version).toBe(beforeReject.version);

      // Formal step output rejects the candidate through the same shared support model.
      const rejectCsvRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(rejectCsvRes.statusCode).toBe(422);
      expect(rejectCsvRes.json().error.code).toBe('PHYSICAL_VALIDATION_FAILED');
      expect(JSON.stringify(rejectCsvRes.json().error.details.reasons)).toContain('500.0kg');

      // Exact critical limits (900 kg left, 500 kg right) are accepted on save and select.
      storedPlan.containers_json = [buildContainer(900, 500)];
      const saveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers,
        payload: { containers: [buildContainer(900, 500)], expectedVersion: plan.version! },
      });
      expect(saveRes.statusCode).toBe(200);
      const savedPlan = saveRes.json().plan as LoadingPlanCandidate;

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers,
        payload: { expectedVersion: savedPlan.version! },
      });
      expect(selectRes.statusCode).toBe(200);

      // Selected formal output passes with the frozen conservative limits.
      const selectedCsvRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(selectedCsvRes.statusCode).toBe(200);

      // Tightening only the frozen support rating (150 kg) makes the selected formal output
      // re-check fail with the same equilibrium-bound message; restoring it succeeds again.
      const frozenSnapshot = (storedPlan.strategy_snapshot_json as Record<string, unknown>)
        .operationalSnapshot as { units: LoadingUnit[] } | undefined;
      expect(frozenSnapshot).toBeDefined();
      const frozenRight = frozenSnapshot!.units.find((u) => u.id === asymUnits[1].id)!;
      frozenRight.maxLoadOnTopKg = 150;
      const frozenRejectRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(frozenRejectRes.statusCode).toBe(422);
      expect(frozenRejectRes.json().error.code).toBe('PHYSICAL_VALIDATION_FAILED');
      expect(JSON.stringify(frozenRejectRes.json().error.details.reasons)).toContain('500.0kg');
      frozenRight.maxLoadOnTopKg = 500;
      const restoredCsvRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(restoredCsvRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('enforces the conservative sliding-window floor bound for long pallets with eccentric upper load across save, select and formal output (R10-P0-1)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, units, plans, readyOrder, containerSpecs } = createPlansTestPool(users);
    const runner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      const storedPlan = plans.find((p) => p.id === plan.id)!;

      const scenarioUnits = units.filter((u) => u.order_id === readyOrder.id).slice(0, 2);
      expect(scenarioUnits).toHaveLength(2);
      const [bottomUnit, topUnit] = scenarioUnits;
      Object.assign(bottomUnit, {
        length_mm: 4000,
        width_mm: 1000,
        height_mm: 900,
        gross_weight_kg: 4000,
        bearing_level: 'A',
        max_load_on_top_kg: 5000,
        allow_yaw_90: false,
        is_hazmat: false,
        hazmat_class: null,
      });
      Object.assign(topUnit, {
        length_mm: 1000,
        width_mm: 1000,
        height_mm: 900,
        gross_weight_kg: 1000,
        bearing_level: 'B',
        max_load_on_top_kg: 0,
        allow_yaw_90: false,
        is_hazmat: false,
        hazmat_class: null,
      });

      // Bottom 4,000 mm / 4,000 kg centred at x = 949 + 2,000 = 2,949 mm.
      // Upper 1,000 mm / 1,000 kg on the right end at [2,649, 3,649] (CoG 3,149; 200 mm
      // eccentricity = 20% of the bottom's 1,000 mm short side, passing the default 20% limit
      // with the +1 pp tolerance).
      // Combined load = 5,000 kg; conservative resultant bounds:
      //   min = (4,000 × 2,949 + 1,000 × 2,649) / 5,000 = 2,889 mm
      //   max = (4,000 × 2,949 + 1,000 × 3,649) / 5,000 = 3,089 mm
      // A 1 m window can cover [2,889, 3,089], so the conservative peak is the full
      // 5,000 kg/m (the old full-length uniform spread gave 5,000 / 4 m = 1,250 kg/m).
      const buildContainer = (): SolvedContainer => {
        const placements = [
          {
            unitId: bottomUnit.id,
            unitCode: bottomUnit.unit_code,
            unitName: bottomUnit.unit_name,
            partSummary: bottomUnit.part_summary,
            orderId: bottomUnit.order_id,
            orderNo: bottomUnit.order_no,
            loadStepNo: 1,
            posXMm: 949,
            posYMm: 676,
            posZMm: 0,
            sizeXMm: bottomUnit.length_mm,
            sizeYMm: bottomUnit.width_mm,
            sizeZMm: bottomUnit.height_mm,
            rotated90: false,
            layerNo: 1,
            grossWeightKg: bottomUnit.gross_weight_kg,
            bearingLevel: bottomUnit.bearing_level as 'A',
            maxLoadOnTopKg: bottomUnit.max_load_on_top_kg ?? 0,
            isHazmat: false,
          },
          {
            unitId: topUnit.id,
            unitCode: topUnit.unit_code,
            unitName: topUnit.unit_name,
            partSummary: topUnit.part_summary,
            orderId: topUnit.order_id,
            orderNo: topUnit.order_no,
            loadStepNo: 2,
            posXMm: 2649,
            posYMm: 676,
            posZMm: 900,
            sizeXMm: topUnit.length_mm,
            sizeYMm: topUnit.width_mm,
            sizeZMm: topUnit.height_mm,
            rotated90: false,
            layerNo: 2,
            grossWeightKg: topUnit.gross_weight_kg,
            bearingLevel: topUnit.bearing_level as 'B',
            maxLoadOnTopKg: topUnit.max_load_on_top_kg ?? 0,
            isHazmat: false,
          },
        ];
        return {
          ...plan.containers[0],
          containerSeq: 1,
          containerCode: '20GP',
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          status: 'WAIT_OP',
          placements,
          unitCount: placements.length,
        };
      };
      const stepsUrl = `/api/v1/plans/${plan.id}/containers/${encodeURIComponent(
        buildContainer().id,
      )}/steps.csv`;
      const spec20 = containerSpecs.find((s) => s.code === '20GP')!;
      const originalLimit = spec20.unitLengthLoadKgPerM;
      storedPlan.containers_json = [buildContainer()];
      storedPlan.unplaced_count = 0;
      storedPlan.unplaced_unit_ids = [];
      const beforeReject = {
        version: storedPlan.version,
        currentVersionNo: storedPlan.current_version_no,
        containers: JSON.stringify(storedPlan.containers_json),
      };

      // 1) One cent below the conservative 5,000 kg/m bound: draft save, select and formal
      // candidate CSV all reject the long-pallet eccentric layout.
      spec20.unitLengthLoadKgPerM = 4999.99;
      const rejectSaveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers,
        payload: { containers: [buildContainer()], expectedVersion: plan.version! },
      });
      expect(rejectSaveRes.statusCode).toBe(422);
      expect(rejectSaveRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (rejectSaveRes.json().error.details.failures as Array<{ code: string; actualText: string }>).some(
          (f) => f.code === 'FLOOR_LOAD' && f.actualText.includes('5,000 kg/m'),
        ),
      ).toBe(true);
      expect(storedPlan.version).toBe(beforeReject.version);
      expect(storedPlan.current_version_no).toBe(beforeReject.currentVersionNo);
      expect(JSON.stringify(storedPlan.containers_json)).toBe(beforeReject.containers);

      const rejectSelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers,
        payload: { expectedVersion: plan.version! },
      });
      expect(rejectSelectRes.statusCode).toBe(422);
      expect(rejectSelectRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(JSON.stringify(rejectSelectRes.json().error.details)).toContain('FLOOR_LOAD');
      expect(storedPlan.plan_status).toBe('CANDIDATE');
      expect(storedPlan.version).toBe(beforeReject.version);

      const rejectCsvRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(rejectCsvRes.statusCode).toBe(409);
      expect(rejectCsvRes.json().error.code).toBe('STALE_PLAN_INPUTS');
      expect(JSON.stringify(rejectCsvRes.json().error.details.currentHardFailures)).toContain(
        'FLOOR_LOAD',
      );
      expect(JSON.stringify(rejectCsvRes.json().error.details.currentHardFailures)).toContain(
        '5,000 kg/m',
      );

      // 2) Exact 5,000 kg/m critical bound passes draft save, candidate CSV and select.
      spec20.unitLengthLoadKgPerM = 5000;
      const saveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers,
        payload: { containers: [buildContainer()], expectedVersion: plan.version! },
      });
      expect(saveRes.statusCode).toBe(200);
      const savedPlan = saveRes.json().plan as LoadingPlanCandidate;
      expect(savedPlan.containers[0].checks.floorPeakKgPerM).toBe(5000);
      expect(
        savedPlan.containers[0].checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status,
      ).toBe('PASS');

      const candidateCsvRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(candidateCsvRes.statusCode).toBe(200);

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers,
        payload: { expectedVersion: savedPlan.version! },
      });
      expect(selectRes.statusCode).toBe(200);
      const selectedCsvRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(selectedCsvRes.statusCode).toBe(200);

      // 3) Selected formal output re-runs the current floor algorithm against the frozen
      // snapshot: lowering only its floor limit below 5,000 kg/m blocks export; restoring passes.
      const frozenSnapshot = (storedPlan.strategy_snapshot_json as Record<string, unknown>)
        .operationalSnapshot as { containerSpecs: ContainerTypeSpec[] } | undefined;
      expect(frozenSnapshot).toBeDefined();
      const frozen20 = frozenSnapshot!.containerSpecs.find((s) => s.code === '20GP')!;
      frozen20.unitLengthLoadKgPerM = 4999.99;
      const frozenRejectRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(frozenRejectRes.statusCode).toBe(422);
      expect(frozenRejectRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(frozenRejectRes.json().error.details.currentAlgorithmRecheck).toBe(true);
      expect(
        (frozenRejectRes.json().error.details.failures as Array<{ code: string }>).some(
          (f) => f.code === 'FLOOR_LOAD',
        ),
      ).toBe(true);
      frozen20.unitLengthLoadKgPerM = 5000;
      const restoredCsvRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(restoredCsvRes.statusCode).toBe(200);
      spec20.unitLengthLoadKgPerM = originalLimit;
    } finally {
      await app.close();
    }
  }, 20_000);

  it('prevents duplicate pallets across containers during repack-container and rejects invalid unitIds (P0 #5)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, units, readyOrder, trumpchiOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const plan = solvedPlans.find((p) => p.containers.length >= 2)!;
      expect(plan).toBeDefined();

      const c1 = plan.containers[0];
      const c2 = plan.containers[1];
      expect(c2.placements.length).toBeGreaterThan(0);

      // 1. Reject foreign/unknown unitId
      const foreignUnit = units.find((u) => u.order_id === trumpchiOrder.id)!;
      const unknownRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/repack-container`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containerId: c1.id,
          unitIds: [...c1.placements.map((p) => p.unitId), foreignUnit.id],
          expectedVersion: plan.version,
        },
      });
      expect(unknownRes.statusCode).toBe(422);
      expect(unknownRes.json().error.code).toBe('UNKNOWN_UNIT');

      // 2. Reject duplicate unitIds in payload
      const dupRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/repack-container`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containerId: c1.id,
          unitIds: [c1.placements[0].unitId, c1.placements[0].unitId],
          expectedVersion: plan.version,
        },
      });
      expect(dupRes.statusCode).toBe(422);
      expect(dupRes.json().error.code).toBe('DUPLICATE_UNIT');

      // 3. Transfer a unit from c2 into c1 via repack-container -> must remove from c2 atomically
      const c1BeforeIds = c1.placements.slice(0, Math.min(3, c1.placements.length)).map((p) => p.unitId);
      const c2BeforeIds = c2.placements.map((p) => p.unitId);
      const transferredUnitId = c2.placements[0].unitId;
      const expectedC1Ids = new Set([...c1BeforeIds, transferredUnitId]);
      const expectedC2Ids = new Set(c2BeforeIds.filter((id) => id !== transferredUnitId));
      const transferRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/repack-container`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containerId: c1.id,
          unitIds: [...c1BeforeIds, transferredUnitId],
          expectedVersion: plan.version,
        },
      });
      expect(transferRes.statusCode).toBe(200);
      const updatedPlan = transferRes.json().plan as LoadingPlanCandidate;
      const allPlacedIds = updatedPlan.containers.flatMap((c) => c.placements.map((p) => p.unitId));
      expect(new Set(allPlacedIds).size).toBe(allPlacedIds.length);
      expect(new Set(updatedPlan.containers[0].placements.map((p) => p.unitId))).toEqual(expectedC1Ids);
      expect(new Set(updatedPlan.containers[1].placements.map((p) => p.unitId))).toEqual(expectedC2Ids);
      expect(updatedPlan.containers[0].placements.some((p) => p.unitId === transferredUnitId)).toBe(true);
      expect(updatedPlan.containers[1].placements.some((p) => p.unitId === transferredUnitId)).toBe(false);

      const expectedTotalCargoKg = Math.round(
        updatedPlan.containers.reduce(
          (sum, c) => sum + c.placements.reduce((s, p) => s + p.grossWeightKg, 0),
          0,
        ),
      );
      expect(updatedPlan.totalCargoKg).toBe(expectedTotalCargoKg);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('acquires per-order locks in sorted order and blocks overlapping concurrent batches (P0 #8 & P1 #4)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, acquiredLocks, readyOrder, aionItOrder, aionOrder3 } = createPlansTestPool(users);
    const realRunner = createWorkerPackingRunner();

    let pauseBatchA!: () => void;
    const batchAPaused = new Promise<void>((resolve) => {
      pauseBatchA = resolve;
    });
    let releaseBatchA!: () => void;
    const batchARelease = new Promise<void>((resolve) => {
      releaseBatchA = resolve;
    });

    let callCount = 0;
    const deferredRunner: PackingRunner = {
      async solveBatch3(params, timeoutMs) {
        callCount++;
        if (callCount === 1) {
          pauseBatchA();
          await batchARelease;
        }
        return realRunner.solveBatch3(params, timeoutMs);
      },
      repackSingle: realRunner.repackSingle,
    };

    const app = await buildApp({ env, pool, logger: false, packingRunner: deferredRunner });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      // Submit Batch A with unsorted orderIds: [ord-aion-002, ord-aion-001]
      const batchAPromise = app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [aionItOrder.id, readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      await batchAPaused;

      // Locks must be acquired per order in sorted lexicographical order (ord-aion-001 before ord-aion-002)
      expect(acquiredLocks.slice(0, 2)).toEqual([
        `${orgId}:order:${readyOrder.id}`,
        `${orgId}:order:${aionItOrder.id}`,
      ]);

      // Overlapping Batch B ([ord-aion-002, ord-aion-003]) must be rejected with 409 while Batch A is RUNNING
      const overlappingRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [aionItOrder.id, aionOrder3.id], strategy: DEFAULT_STRATEGY },
      });
      expect(overlappingRes.statusCode).toBe(409);
      expect(overlappingRes.json().error.code).toBe('SOLVE_ALREADY_RUNNING');

      // Let Batch A finish
      releaseBatchA();
      const batchARes = await batchAPromise;
      expect(batchARes.statusCode).toBe(201);

      // Now Batch B can run and succeed
      const retryBatchBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [aionItOrder.id, aionOrder3.id], strategy: DEFAULT_STRATEGY },
      });
      expect(retryBatchBRes.statusCode).toBe(201);
      expect(retryBatchBRes.json().plans).toHaveLength(3);
    } finally {
      releaseBatchA?.();
      await app.close();
    }
  }, 20_000);

  it('prevents duplicate selection across overlapping batches and blocks solving already-SELECTED orders (P0 #8)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, orders, plans, readyOrder, aionItOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      // Batch 1: [readyOrder]
      const b1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(b1Res.statusCode).toBe(201);
      const b1Plans = b1Res.json().plans as LoadingPlanCandidate[];

      // Batch 2: [readyOrder, aionItOrder] (overlapping batch while readyOrder is still CANDIDATE)
      const b2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id, aionItOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(b2Res.statusCode).toBe(201);
      const b2Plans = b2Res.json().plans as LoadingPlanCandidate[];

      // Select Batch 1 plan -> must also mark overlapping Batch 2 candidates UNSELECTED
      const selectB1Res = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${b1Plans[0].id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: b1Plans[0].version },
      });
      expect(selectB1Res.statusCode).toBe(200);
      expect(orders.find((o) => o.id === readyOrder.id)?.plan_status).toBe('SELECTED');
      for (const b2p of b2Plans) {
        const dbRow = plans.find((p) => p.id === b2p.id);
        expect(dbRow?.plan_status).toBe('UNSELECTED');
      }

      // Solving an already-SELECTED order (alone or in batch) must return 409 ORDER_ALREADY_SELECTED
      const resolveSingleRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(resolveSingleRes.statusCode).toBe(409);
      expect(resolveSingleRes.json().error.code).toBe('ORDER_ALREADY_SELECTED');

      const resolveOverlapRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id, aionItOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(resolveOverlapRes.statusCode).toBe(409);
      expect(resolveOverlapRes.json().error.code).toBe('ORDER_ALREADY_SELECTED');

      // Even if a competing candidate remained CANDIDATE, selecting it must be rejected with 409 ORDER_ALREADY_SELECTED
      const staleCandidate = plans.find((p) => p.id === b2Plans[0].id)!;
      staleCandidate.plan_status = 'CANDIDATE';
      const dupSelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${b2Plans[0].id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: Number(staleCandidate.version) },
      });
      expect(dupSelectRes.statusCode).toBe(409);
      expect(dupSelectRes.json().error.code).toBe('ORDER_ALREADY_SELECTED');
    } finally {
      await app.close();
    }
  }, 20_000);

  it('cleans up RUNNING solve_tasks on post-worker DB failure and recovers stale RUNNING tasks (P0 #8)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, solveTasks, setFailNextPlanInsert, readyOrder, aionItOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      // Case A: post-worker persistence fails -> solve_tasks must transition RUNNING -> FAILED, allowing immediate retry
      setFailNextPlanInsert(true);
      const failedPersistRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(failedPersistRes.statusCode).toBe(500);
      expect(solveTasks).toHaveLength(1);
      expect(solveTasks[0].status).toBe('FAILED');

      const retryRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(retryRes.statusCode).toBe(201);
      expect(retryRes.json().plans).toHaveLength(3);

      // Case B: stale/interrupted RUNNING task older than cutoff is automatically cleaned up
      const staleId = crypto.randomUUID();
      solveTasks.push({
        id: staleId,
        task_no: 'TASK-STALE',
        order_ids: [aionItOrder.id],
        status: 'RUNNING',
        started_at: new Date(Date.now() - 10 * 60 * 1000),
      });
      const recoverRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [aionItOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(recoverRes.statusCode).toBe(201);
      expect(solveTasks.find((t) => t.id === staleId)?.status).toBe('FAILED');
    } finally {
      await app.close();
    }
  }, 20_000);

  it('rejects stale recovered v1 draft with 409 without overwriting v2 layout (P0 #7 & P1 #4)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const planV1 = (solveRes.json().plans as LoadingPlanCandidate[])[0];

      // User A saves v2
      const v2Containers: SolvedContainer[] = JSON.parse(JSON.stringify(planV1.containers));
      const v2Res = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${planV1.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containers: v2Containers,
          changeSummary: 'User A v2 update',
          expectedVersion: 1,
        },
      });
      expect(v2Res.statusCode).toBe(200);
      expect(v2Res.json().plan.version).toBe(2);

      // User B submits recovered v1 draft with its original baseVersion (expectedVersion = 1)
      const staleContainers: SolvedContainer[] = JSON.parse(JSON.stringify(planV1.containers));
      staleContainers[0].containerCode = '40GP';
      const conflictRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${planV1.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containers: staleContainers,
          changeSummary: 'Stale v1 draft',
          expectedVersion: 1,
        },
      });
      expect(conflictRes.statusCode).toBe(409);
      expect(conflictRes.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');

      const dbPlan = plans.find((p) => p.id === planV1.id)!;
      expect(dbPlan.version).toBe(2);
      expect((dbPlan.containers_json as SolvedContainer[])[0].containerCode).toBe(
        v2Containers[0].containerCode,
      );
    } finally {
      await app.close();
    }
  }, 20_000);

  it('blocks off-grid 1m floor-load peak and maxPayloadKg violations on draft save and select while allowing exact boundary layouts (R2-P0-2)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, containerSpecs, units, plans, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      const storedPlan = plans.find((p) => p.id === plan.id)!;

      const basePlacement = plan.containers.flatMap((c) => c.placements)[0];
      expect(basePlacement).toBeDefined();
      const targetUnit = units.find((u) => u.id === basePlacement.unitId)!;
      const c20 = containerSpecs.find((c) => c.code === '20GP')!;

      targetUnit.length_mm = 1000;
      targetUnit.width_mm = 1000;
      targetUnit.height_mm = 900;
      targetUnit.allow_yaw_90 = false;

      const build20gpDraft = (): SolvedContainer[] => [
        {
          ...plan.containers[0],
          containerSeq: 1,
          containerCode: '20GP',
          status: 'WAIT_OP',
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          placements: [
            {
              ...basePlacement,
              posXMm: 2500,
              posYMm: 676,
              posZMm: 0,
              sizeXMm: 1000,
              sizeYMm: 1000,
              sizeZMm: 900,
              rotated90: false,
              loadStepNo: 1,
            },
          ],
        },
      ];

      // Narrow the plan's participating pallet set to the single target pallet so the
      // layout is fully placed (unplacedCount === 0) and selectable.
      storedPlan.containers_json = build20gpDraft();
      storedPlan.unplaced_unit_ids = [];
      storedPlan.unplaced_count = 0;

      // 1. Off-grid 20GP floor-load regression: 4800 kg over 1000 mm starting at 100 mm (> 4500 kg/m) -> draft 422
      targetUnit.gross_weight_kg = 4800;
      const floorOverDraft = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: build20gpDraft(), expectedVersion: plan.version },
      });
      expect(floorOverDraft.statusCode).toBe(422);
      expect(floorOverDraft.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (floorOverDraft.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toContain('FLOOR_LOAD');

      // 2. Exact 4500 kg/m limit -> draft 200
      targetUnit.gross_weight_kg = 4500;
      const floorExactDraft = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: build20gpDraft(), expectedVersion: plan.version },
      });
      expect(floorExactDraft.statusCode).toBe(200);
      const v2Plan = floorExactDraft.json().plan as LoadingPlanCandidate;
      expect(v2Plan.containers[0].checks.floorPeakKgPerM).toBe(4500);

      // 3. Unit weight subsequently increased to 4800 -> select must block with 422 FLOOR_LOAD
      targetUnit.gross_weight_kg = 4800;
      const floorOverSelect = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: v2Plan.version },
      });
      expect(floorOverSelect.statusCode).toBe(422);
      expect(floorOverSelect.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (floorOverSelect.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toContain('FLOOR_LOAD');

      // 4. Independent container maxPayloadKg (1000 kg) vs 1100 kg (VGM still well below 24000 kg) -> draft 422 PAYLOAD
      c20.maxPayloadKg = 1000;
      targetUnit.gross_weight_kg = 1100;
      const payloadOverDraft = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: build20gpDraft(), expectedVersion: v2Plan.version },
      });
      expect(payloadOverDraft.statusCode).toBe(422);
      expect(payloadOverDraft.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (payloadOverDraft.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toEqual(['PAYLOAD']);

      // 5. Exact 1000 kg payload limit -> draft 200
      targetUnit.gross_weight_kg = 1000;
      const payloadExactDraft = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: build20gpDraft(), expectedVersion: v2Plan.version },
      });
      expect(payloadExactDraft.statusCode).toBe(200);
      const v3Plan = payloadExactDraft.json().plan as LoadingPlanCandidate;

      // 6. Unit weight exceeds 1000 kg maxPayloadKg before select -> select 422 PAYLOAD
      targetUnit.gross_weight_kg = 1100;
      const payloadOverSelect = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: v3Plan.version },
      });
      expect(payloadOverSelect.statusCode).toBe(422);
      expect(payloadOverSelect.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (payloadOverSelect.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toEqual(['PAYLOAD']);

      // 7. Restore exact 1000 kg limit -> select 200
      targetUnit.gross_weight_kg = 1000;
      const payloadExactSelect = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: v3Plan.version },
      });
      expect(payloadExactSelect.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('blocks allowCoLoad and maxCogEccentricMm violations on draft save and select while allowing compliant layouts (R2-P0-3)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, oceanRules, units, plans, readyOrder, aionItOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      // 1. Initial solve on TH (allowCoLoad=false) + IT (allowCoLoad=false) separates orders per container
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id, aionItOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      const storedPlan = plans.find((p) => p.id === plan.id)!;
      expect(plan.containers.length).toBeGreaterThanOrEqual(2);
      for (const c of plan.containers) {
        expect(new Set(c.placements.map((p) => p.orderId)).size).toBe(1);
      }

      const thPlacement = plan.containers.flatMap((c) => c.placements).find((p) => p.orderId === readyOrder.id)!;
      const itPlacement = plan.containers.flatMap((c) => c.placements).find((p) => p.orderId === aionItOrder.id)!;
      const thUnit = units.find((u) => u.id === thPlacement.unitId)!;
      const itUnit = units.find((u) => u.id === itPlacement.unitId)!;
      for (const u of [thUnit, itUnit]) {
        u.length_mm = 1000;
        u.width_mm = 1000;
        u.height_mm = 900;
        u.gross_weight_kg = 1000;
        u.allow_yaw_90 = false;
        u.is_hazmat = false;
      }

      // 2. Co-loading TH + IT in one container fails draft save with 422 CO_LOAD
      const coLoadDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containers: [
            {
              ...plan.containers[0],
              containerSeq: 1,
              containerCode: '20GP',
              status: 'WAIT_OP',
              placements: [
                { ...thPlacement, posXMm: 1800, posYMm: 676, posZMm: 0, sizeXMm: 1000, sizeYMm: 1000, sizeZMm: 900, loadStepNo: 1 },
                { ...itPlacement, posXMm: 3098, posYMm: 676, posZMm: 0, sizeXMm: 1000, sizeYMm: 1000, sizeZMm: 900, loadStepNo: 2 },
              ],
            },
          ],
          expectedVersion: plan.version,
        },
      });
      expect(coLoadDraftRes.statusCode).toBe(422);
      expect(coLoadDraftRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (coLoadDraftRes.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toContain('CO_LOAD');

      // 3. Separate containers: IT unit placed at 501 mm eccentricity on 20GP (maxCogEccentricMm = 500) -> draft 422 COG_ECCENTRIC
      const buildSeparate = (itPosXMm: number): SolvedContainer[] => [
        {
          ...plan.containers[0],
          containerSeq: 1,
          containerCode: '20GP',
          status: 'WAIT_OP',
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          placements: [
            { ...thPlacement, posXMm: 2449, posYMm: 676, posZMm: 0, sizeXMm: 1000, sizeYMm: 1000, sizeZMm: 900, loadStepNo: 1 },
          ],
        },
        {
          ...plan.containers[1],
          containerSeq: 2,
          containerCode: '20GP',
          status: 'WAIT_OP',
          orderId: aionItOrder.id,
          orderNo: aionItOrder.orderNo,
          placements: [
            { ...itPlacement, posXMm: itPosXMm, posYMm: 676, posZMm: 0, sizeXMm: 1000, sizeYMm: 1000, sizeZMm: 900, loadStepNo: 1 },
          ],
        },
      ];

      const overEccDraft = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: buildSeparate(2950), expectedVersion: plan.version },
      });
      expect(overEccDraft.statusCode).toBe(422);
      expect(overEccDraft.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (overEccDraft.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toEqual(['COG_ECCENTRIC']);

      // 4. Exact 500 mm eccentricity passes draft save (200), then tightening IT rule to 400 mm blocks select (422)
      storedPlan.containers_json = buildSeparate(2949);
      storedPlan.unplaced_unit_ids = [];
      storedPlan.unplaced_count = 0;
      const exactEccDraft = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: buildSeparate(2949), expectedVersion: plan.version },
      });
      expect(exactEccDraft.statusCode).toBe(200);
      const v2Plan = exactEccDraft.json().plan as LoadingPlanCandidate;

      const itRule = oceanRules.find((r) => r.destCountry === 'IT')!;
      itRule.maxCogEccentricMm = 400;
      const tightenedSelect = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: v2Plan.version },
      });
      expect(tightenedSelect.statusCode).toBe(422);
      expect(tightenedSelect.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (tightenedSelect.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toEqual(['COG_ECCENTRIC']);

      itRule.maxCogEccentricMm = 500;
      const compliantSelect = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: v2Plan.version },
      });
      expect(compliantSelect.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('validates draft structure, blocks tampered status/unknown/duplicate containers, empty select, and voided step export (R2-P0-4)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, readyOrder, aionItOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      expect(plan.containers.length).toBeGreaterThanOrEqual(2);

      // 1. Non-finite / malformed coordinate payload -> 400 VALIDATION_ERROR
      const badCoordsDraft = JSON.parse(JSON.stringify(plan.containers)) as Array<Record<string, unknown>>;
      ((badCoordsDraft[0].placements as Array<Record<string, unknown>>)[0]).posXMm = 'not-a-number';
      const badCoordsRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: badCoordsDraft, expectedVersion: plan.version },
      });
      expect(badCoordsRes.statusCode).toBe(400);
      expect(badCoordsRes.json().error.code).toBe('VALIDATION_ERROR');

      // 2. Duplicate container ID -> 422 DUPLICATE_CONTAINER
      const dupContainers = [
        plan.containers[0],
        { ...plan.containers[0], containerSeq: 2 },
      ];
      const dupCtnRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: dupContainers, expectedVersion: plan.version },
      });
      expect(dupCtnRes.statusCode).toBe(422);
      expect(dupCtnRes.json().error.code).toBe('DUPLICATE_CONTAINER');

      // 3. Unknown / forged container ID -> 422 UNKNOWN_CONTAINER
      const unknownCtnContainers = [
        { ...plan.containers[0], id: 'forged-container-id' },
        ...plan.containers.slice(1),
      ];
      const unknownCtnRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: unknownCtnContainers, expectedVersion: plan.version },
      });
      expect(unknownCtnRes.statusCode).toBe(422);
      expect(unknownCtnRes.json().error.code).toBe('UNKNOWN_CONTAINER');

      // 4. Forging status: 'VOIDED' on an active container with overlapping placements -> 422 INVALID_CONTAINER_STATUS
      const forgedVoided = JSON.parse(JSON.stringify(plan.containers)) as SolvedContainer[];
      forgedVoided[0].status = 'VOIDED';
      forgedVoided[0].placements[0].posXMm = 99999;
      const forgedVoidedRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: forgedVoided, expectedVersion: plan.version },
      });
      expect(forgedVoidedRes.statusCode).toBe(422);
      expect(forgedVoidedRes.json().error.code).toBe('INVALID_CONTAINER_STATUS');

      // 5. External unit ID from another order not in plan -> 422 UNKNOWN_UNIT
      const externalUnitDraft = JSON.parse(JSON.stringify(plan.containers)) as SolvedContainer[];
      externalUnitDraft[0].placements[0].unitId = `unit-${aionItOrder.id}-ext`;
      const extUnitRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: externalUnitDraft, expectedVersion: plan.version },
      });
      expect(extUnitRes.statusCode).toBe(422);
      expect(extUnitRes.json().error.code).toBe('UNKNOWN_UNIT');

      // 6. Valid draft with scrambled client loadStepNo -> 200 and server-derived sequential 1..N steps
      const scrambledStepsDraft = JSON.parse(JSON.stringify(plan.containers)) as SolvedContainer[];
      scrambledStepsDraft[0].placements.forEach((p, idx) => {
        p.loadStepNo = 999 - idx;
      });
      const validDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: scrambledStepsDraft, expectedVersion: plan.version },
      });
      expect(validDraftRes.statusCode).toBe(200);
      const v2Plan = validDraftRes.json().plan as LoadingPlanCandidate;
      expect(v2Plan.containers[0].placements.map((p) => p.loadStepNo)).toEqual(
        v2Plan.containers[0].placements.map((_, i) => i + 1),
      );

      // 7. Empty active container in draft -> select blocked with 422 and steps.csv blocked with 422
      const emptyActiveDraft = JSON.parse(JSON.stringify(v2Plan.containers)) as SolvedContainer[];
      const emptyTargetCtnId = emptyActiveDraft[emptyActiveDraft.length - 1].id;
      emptyActiveDraft[emptyActiveDraft.length - 1].placements = [];
      const saveEmptyCtnRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: emptyActiveDraft, expectedVersion: v2Plan.version },
      });
      expect(saveEmptyCtnRes.statusCode).toBe(200);
      const v3Plan = saveEmptyCtnRes.json().plan as LoadingPlanCandidate;

      const emptySelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: v3Plan.version },
      });
      expect(emptySelectRes.statusCode).toBe(422);

      const emptyCsvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${plan.id}/containers/${encodeURIComponent(emptyTargetCtnId)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(emptyCsvRes.statusCode).toBe(422);

      // 8. Restore non-empty layout, select plan, void container 2 -> voided container steps.csv returns 409, active container 1 returns 200
      const restoreDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: v2Plan.containers, expectedVersion: v3Plan.version },
      });
      expect(restoreDraftRes.statusCode).toBe(200);
      const v4Plan = restoreDraftRes.json().plan as LoadingPlanCandidate;

      const selectOkRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: v4Plan.version },
      });
      expect(selectOkRes.statusCode).toBe(200);
      const selectedPlan = selectOkRes.json().plan as LoadingPlanCandidate;

      const voidCtnRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [selectedPlan.containers[1].id], expectedVersion: selectedPlan.version },
      });
      expect(voidCtnRes.statusCode).toBe(200);

      const voidedCsvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${plan.id}/containers/${encodeURIComponent(selectedPlan.containers[1].id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(voidedCsvRes.statusCode).toBe(409);
      expect(voidedCsvRes.json().error.code).toBe('CONTAINER_VOIDED');

      const activeCsvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${plan.id}/containers/${encodeURIComponent(selectedPlan.containers[0].id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(activeCsvRes.statusCode).toBe(200);
      expect(activeCsvRes.headers['content-type']).toContain('text/csv');
    } finally {
      await app.close();
    }
  }, 20_000);

  it('rejects cross-container repack with 422 when removing a support pallet drops remaining pallets from source container (R2-P0-5)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, units, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          orderIds: [readyOrder.id],
          strategy: { ...DEFAULT_STRATEGY, crossPalletSupport: true },
        },
      });
      expect(solveRes.statusCode).toBe(201);
      const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      expect(plan.containers.length).toBeGreaterThanOrEqual(2);

      // Configure 7 non-hazmat units: 1 in container 1 (40HQ), 6 in container 2 (20GP) with a cross-pallet bridge on sup1+sup2
      const orderUnits = units.filter((u) => u.order_id === readyOrder.id);
      expect(orderUnits.length).toBeGreaterThanOrEqual(7);
      const [c1Unit, sup1, sup2, block1, block2, block3, bridgeTop] = orderUnits;
      const specs = [
        { u: c1Unit, l: 1200, w: 1000, h: 900, kg: 500, b: 'A' as const, x: 5400, y: 676, z: 0 },
        { u: sup1, l: 1400, w: 1150, h: 900, kg: 500, b: 'A' as const, x: 0, y: 0, z: 0 },
        { u: sup2, l: 1400, w: 1150, h: 900, kg: 500, b: 'A' as const, x: 1420, y: 0, z: 0 },
        { u: block1, l: 2900, w: 1150, h: 1600, kg: 500, b: 'D' as const, x: 2840, y: 0, z: 0 },
        { u: block2, l: 2850, w: 1150, h: 1600, kg: 500, b: 'D' as const, x: 0, y: 1170, z: 0 },
        { u: block3, l: 2850, w: 1150, h: 1600, kg: 500, b: 'D' as const, x: 2870, y: 1170, z: 0 },
        { u: bridgeTop, l: 2600, w: 1150, h: 900, kg: 400, b: 'D' as const, x: 100, y: 0, z: 900 },
      ];
      for (const s of specs) {
        s.u.length_mm = s.l;
        s.u.width_mm = s.w;
        s.u.height_mm = s.h;
        s.u.gross_weight_kg = s.kg;
        s.u.bearing_level = s.b;
        s.u.allow_yaw_90 = false;
        s.u.is_hazmat = false;
      }

      const toPlacement = (s: (typeof specs)[number], step: number): SolvedContainer['placements'][number] => ({
        unitId: s.u.id,
        unitCode: s.u.unit_code,
        unitName: s.u.unit_name,
        partSummary: s.u.part_summary,
        orderId: s.u.order_id,
        orderNo: s.u.order_no,
        loadStepNo: step,
        posXMm: s.x,
        posYMm: s.y,
        posZMm: s.z,
        sizeXMm: s.l,
        sizeYMm: s.w,
        sizeZMm: s.h,
        rotated90: false,
        layerNo: s.z > 0 ? 2 : 1,
        grossWeightKg: s.kg,
        bearingLevel: s.b,
        isHazmat: false,
      });

      const draftContainers: SolvedContainer[] = [
        {
          ...plan.containers[0],
          containerSeq: 1,
          containerCode: '40HQ',
          status: 'WAIT_OP',
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          placements: [toPlacement(specs[0], 1)],
        },
        {
          ...plan.containers[1],
          containerSeq: 2,
          containerCode: '20GP',
          status: 'WAIT_OP',
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          placements: specs.slice(1).map((s, idx) => toPlacement(s, idx + 1)),
        },
      ];

      const saveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: draftContainers, expectedVersion: plan.version },
      });
      expect(saveRes.statusCode).toBe(200);
      const savedPlan = saveRes.json().plan as LoadingPlanCandidate;
      const beforeSnapshot = JSON.stringify(savedPlan.containers);

      // Transfer sup1 from container 2 into container 1 -> bridgeTop loses support and cannot fit in container 2 -> must reject 422 and keep both containers + version intact
      const repackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/repack-container`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containerId: savedPlan.containers[0].id,
          unitIds: [c1Unit.id, sup1.id],
          expectedVersion: savedPlan.version,
        },
      });
      expect(repackRes.statusCode).toBe(422);
      expect(repackRes.json().error.code).toBe('SOURCE_CONTAINER_REPACK_DROPPED_UNITS');
      expect(repackRes.json().error.details.droppedUnitIds).toContain(bridgeTop.id);

      const storedPlan = plans.find((p) => p.id === plan.id)!;
      expect(storedPlan.version).toBe(savedPlan.version);
      expect(JSON.stringify(storedPlan.containers_json)).toBe(beforeSnapshot);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('rejects superseded stale solve tasks and enforces mutual exclusion between solve and repack-order (R2-P0-6)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, solveTasks, plans, versions, readyOrder } = createPlansTestPool(users);
    const realRunner = createWorkerPackingRunner();

    let pauseTask1!: () => void;
    const task1Paused = new Promise<void>((resolve) => {
      pauseTask1 = resolve;
    });
    let releaseTask1!: () => void;
    const task1Gate = new Promise<void>((resolve) => {
      releaseTask1 = resolve;
    });
    let pauseRepack!: () => void;
    const repackPaused = new Promise<void>((resolve) => {
      pauseRepack = resolve;
    });
    let releaseRepack!: () => void;
    const repackGate = new Promise<void>((resolve) => {
      releaseRepack = resolve;
    });

    let callIdx = 0;
    const gatedRunner: PackingRunner = {
      async solveBatch3(params, timeoutMs) {
        callIdx++;
        if (callIdx === 1) {
          pauseTask1();
          await task1Gate;
        }
        if (callIdx === 3) {
          pauseRepack();
          await repackGate;
        }
        return realRunner.solveBatch3(params, timeoutMs);
      },
      repackSingle: realRunner.repackSingle,
    };

    const app = await buildApp({ env, pool, logger: false, packingRunner: gatedRunner });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      // Part A: Stale task superseded by Task 2 while Task 1 worker is still running -> Task 1 cannot revert FAILED -> COMPLETED or write plans
      const task1Promise = app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      await task1Paused;

      // Age Task 1 past stale cutoff and trigger Task 2 (claims lock, marks Task 1 FAILED, completes Task 2)
      expect(solveTasks).toHaveLength(1);
      solveTasks[0].started_at = new Date(Date.now() - 120_000);

      const task2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(task2Res.statusCode).toBe(201);
      const task2No = task2Res.json().taskNo as string;
      const task2Plans = task2Res.json().plans as LoadingPlanCandidate[];
      expect(task2Plans).toHaveLength(3);

      // Release late Task 1 -> must fail with 409 SOLVE_TASK_SUPERSEDED and leave only Task 2's 3 plans/versions
      releaseTask1();
      const task1Res = await task1Promise;
      expect(task1Res.statusCode).toBe(409);
      expect(task1Res.json().error.code).toBe('SOLVE_TASK_SUPERSEDED');
      expect(solveTasks[0].status).toBe('FAILED');
      expect(solveTasks[1].status).toBe('COMPLETED');
      expect(plans).toHaveLength(3);
      expect(plans.every((p) => p.task_no === task2No)).toBe(true);
      expect(versions).toHaveLength(3);

      // Part B: repack-order must acquire exclusive solve_tasks lock -> concurrent solve on same order gets 409 SOLVE_ALREADY_RUNNING
      const repackPromise = app.inject({
        method: 'POST',
        url: `/api/v1/plans/${task2Plans[0].id}/repack-order`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: task2Plans[0].version },
      });
      await repackPaused;

      const concurrentSolveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(concurrentSolveRes.statusCode).toBe(409);
      expect(concurrentSolveRes.json().error.code).toBe('SOLVE_ALREADY_RUNNING');

      releaseRepack();
      const repackRes = await repackPromise;
      expect(repackRes.statusCode).toBe(200);
      expect(repackRes.json().plan.version).toBe(2);
    } finally {
      releaseTask1();
      releaseRepack();
      await app.close();
    }
  }, 20_000);

  it('reconciles multi-order batch void-plans, partial vs full void-containers, and preserves other SELECTED plans on UNSELECTED/repeated void (R2-P0-7)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, orders, units, readyOrder, aionOrder3 } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const getOrderStatus = (id: string) => orders.find((o) => o.id === id)?.plan_status;

      // 1. Multi-order batch solve + select -> void-plans on readyOrder releases both readyOrder & aionOrder3
      const batchSolve = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id, aionOrder3.id], strategy: DEFAULT_STRATEGY },
      });
      expect(batchSolve.statusCode).toBe(201);
      const batchPlans = batchSolve.json().plans as LoadingPlanCandidate[];
      const multiCtnPlan = batchPlans.find((p) => p.containers.length >= 2) ?? batchPlans[0];

      const selRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${multiCtnPlan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: multiCtnPlan.version },
      });
      expect(selRes.statusCode).toBe(200);
      const selectedPlan = selRes.json().plan as LoadingPlanCandidate;
      expect(getOrderStatus(readyOrder.id)).toBe('SELECTED');
      expect(getOrderStatus(aionOrder3.id)).toBe('SELECTED');
      for (const c of selectedPlan.containers) {
        for (const p of c.placements) {
          const u = units.find((row) => row.id === p.unitId);
          expect(u?.plan_status).toBe('PLANNED');
          expect(u?.current_plan_id).toBe(selectedPlan.id);
          expect(u?.current_container_id).toBe(c.id);
        }
      }

      const voidBatchRes = await app.inject({
        method: 'POST',
        url: `/api/v1/orders/${readyOrder.id}/void-plans`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(voidBatchRes.statusCode).toBe(200);
      expect(getOrderStatus(readyOrder.id)).toBe('VOIDED');
      expect(getOrderStatus(aionOrder3.id)).toBe('VOIDED');
      expect(
        units
          .filter((u) => u.order_id === readyOrder.id || u.order_id === aionOrder3.id)
          .every((u) => u.plan_status === 'UNPLANNED' && u.current_plan_id === null && u.current_container_id === null),
      ).toBe(true);

      // Re-solve on second order succeeds immediately
      const reSolveOrd3 = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [aionOrder3.id], strategy: DEFAULT_STRATEGY },
      });
      expect(reSolveOrd3.statusCode).toBe(201);

      // 2. Partial void keeps active order locked; voiding last container unlocks; voiding UNSELECTED plan preserves SELECTED units
      const solve1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solve1Res.statusCode).toBe(201);
      const singlePlans = solve1Res.json().plans as LoadingPlanCandidate[];
      const twoCtnSingle = singlePlans.find((p) => p.containers.length >= 2)!;
      const unselectedSingle = singlePlans.find((p) => p.id !== twoCtnSingle.id)!;

      const selSingleRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${twoCtnSingle.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: twoCtnSingle.version },
      });
      expect(selSingleRes.statusCode).toBe(200);
      const selSingle = selSingleRes.json().plan as LoadingPlanCandidate;

      // Voiding unknown container returns 404
      const unknownCtnRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selSingle.id}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: ['missing-container'], expectedVersion: selSingle.version },
      });
      expect(unknownCtnRes.statusCode).toBe(404);

      // Voiding container on UNSELECTED plan must NOT clear units of selSingle
      const voidUnselectedRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${unselectedSingle.id}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [unselectedSingle.containers[0].id], expectedVersion: unselectedSingle.version },
      });
      expect(voidUnselectedRes.statusCode).toBe(200);
      const ord1Units = units.filter((u) => u.order_id === readyOrder.id);
      expect(ord1Units.some((u) => u.plan_status === 'PLANNED' && u.current_plan_id === selSingle.id)).toBe(true);

      // Partial void on selSingle keeps readyOrder locked (409 ORDER_ALREADY_SELECTED)
      const partialRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selSingle.id}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [selSingle.containers[0].id], expectedVersion: selSingle.version },
      });
      expect(partialRes.statusCode).toBe(200);
      const partialPlan = partialRes.json().plan as LoadingPlanCandidate;
      expect(partialPlan.planStatus).toBe('PARTIAL_VOID');

      const blockedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(blockedRes.statusCode).toBe(409);
      expect(blockedRes.json().error.code).toBe('ORDER_ALREADY_SELECTED');

      // Void remaining containers -> plan/order VOIDED, all units released, re-solve returns 201
      const lastVoidRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selSingle.id}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containerIds: selSingle.containers.slice(1).map((c) => c.id),
          expectedVersion: partialPlan.version,
        },
      });
      expect(lastVoidRes.statusCode).toBe(200);
      expect(lastVoidRes.json().plan.planStatus).toBe('VOIDED');
      expect(getOrderStatus(readyOrder.id)).toBe('VOIDED');
      expect(ord1Units.every((u) => u.plan_status === 'UNPLANNED' && u.current_plan_id === null)).toBe(true);

      const reSolveOrd1 = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(reSolveOrd1.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('skips VOID versions for repeated void-containers and protects SELECT snapshots from version trimming (P1-2)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, units, thresholds, readyOrder, auditLogs, esbOutboundLogs, executedQueries } =
      createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };

      const fetchVersions = async (planId: string) => {
        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${planId}/versions`,
          headers,
        });
        expect(res.statusCode).toBe(200);
        return (
          res.json().versions as Array<{
            versionNo: number;
            changeType: string;
            changeSummary: string;
          }>
        ).sort((a, b) => a.versionNo - b.versionNo);
      };

      const solveAndSelect = async () => {
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers,
          payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const candidates = solveRes.json().plans as LoadingPlanCandidate[];
        const candidate =
          candidates.find((p) => p.containers.length >= 2 && p.unplacedCount === 0) ??
          candidates.find((p) => p.containers.length >= 2)!;
        expect(candidate).toBeDefined();
        const selectRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${candidate.id}/select`,
          headers,
          payload: { expectedVersion: candidate.version },
        });
        expect(selectRes.statusCode).toBe(200);
        return selectRes.json().plan as LoadingPlanCandidate;
      };

      // Plan 1: repeated void of the same container + mixed old/new voided containers.
      const selected = await solveAndSelect();
      expect((await fetchVersions(selected.id)).map((v) => `${v.versionNo}:${v.changeType}`)).toEqual([
        '1:INITIAL_SOLVE',
        '2:SELECT',
      ]);
      const [firstCtn, secondCtn] = selected.containers;
      expect(secondCtn).toBeDefined();

      const auditBeforeVoid = auditLogs.length;
      const esbBeforeVoid = esbOutboundLogs.length;

      const voidFirst = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selected.id}/void-containers`,
        headers,
        payload: { containerIds: [firstCtn.id], expectedVersion: selected.version },
      });
      expect(voidFirst.statusCode).toBe(200);
      const afterFirst = voidFirst.json().plan as LoadingPlanCandidate;
      expect(afterFirst.planStatus).toBe('PARTIAL_VOID');
      expect(afterFirst.version).toBe(selected.version! + 1);
      // P3-1: a real void writes exactly one audit_logs and one esb_outbound_logs row.
      expect(auditLogs).toHaveLength(auditBeforeVoid + 1);
      expect(auditLogs.at(-1)).toMatchObject({
        organizationId: orgId,
        action: 'VOID_CONTAINERS',
        resourceType: 'LOADING_PLAN',
        resourceId: selected.id,
      });
      expect(String(auditLogs.at(-1)?.summary)).toContain('作废 1 柜');
      expect(esbOutboundLogs).toHaveLength(esbBeforeVoid + 1);
      expect(esbOutboundLogs.at(-1)).toMatchObject({
        organizationId: orgId,
        brandCode: selected.brandCode,
        bizType: 'PLAN_VOIDED',
        bizRefNo: selected.planNo,
        sendStatus: 'SUCCESS',
      });
      expect(String(esbOutboundLogs.at(-1)?.summary)).toContain('作废 1 个集装箱');
      expect((await fetchVersions(selected.id)).map((v) => `${v.versionNo}:${v.changeType}`)).toEqual([
        '1:INITIAL_SOLVE',
        '2:SELECT',
        '3:VOID',
      ]);

      // 1) Repeating the same container void is a no-op: no version bump, no VOID snapshot,
      // and no ESB outbound or audit_logs write.
      const auditBeforeRepeat = auditLogs.length;
      const esbBeforeRepeat = esbOutboundLogs.length;
      const queriesBeforeRepeat = executedQueries.length;
      const repeatFirst = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selected.id}/void-containers`,
        headers,
        payload: { containerIds: [firstCtn.id], expectedVersion: afterFirst.version },
      });
      expect(repeatFirst.statusCode).toBe(200);
      const repeatFirstPlan = repeatFirst.json().plan as LoadingPlanCandidate;
      expect(repeatFirstPlan.version).toBe(afterFirst.version);
      expect(repeatFirstPlan.currentVersionNo).toBe(afterFirst.currentVersionNo);
      expect(repeatFirstPlan.planStatus).toBe('PARTIAL_VOID');
      expect(auditLogs).toHaveLength(auditBeforeRepeat);
      expect(esbOutboundLogs).toHaveLength(esbBeforeRepeat);
      const repeatQueries = executedQueries.slice(queriesBeforeRepeat);
      expect(repeatQueries.some((qq) => qq.startsWith('INSERT INTO audit_logs'))).toBe(false);
      expect(repeatQueries.some((qq) => qq.startsWith('INSERT INTO esb_outbound_logs'))).toBe(false);
      expect(repeatQueries.some((qq) => qq.startsWith('INSERT INTO loading_plan_versions'))).toBe(false);
      expect(await fetchVersions(selected.id)).toHaveLength(3);

      // 2) Mixing an already-VOIDED container with a new one creates exactly one new VOID
      // version that counts only the newly voided container and released pallets.
      const auditBeforeMixed = auditLogs.length;
      const esbBeforeMixed = esbOutboundLogs.length;
      const voidMixed = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selected.id}/void-containers`,
        headers,
        payload: {
          containerIds: [firstCtn.id, secondCtn.id],
          expectedVersion: repeatFirstPlan.version,
        },
      });
      expect(voidMixed.statusCode).toBe(200);
      const afterMixed = voidMixed.json().plan as LoadingPlanCandidate;
      expect(afterMixed.version).toBe(repeatFirstPlan.version! + 1);
      expect(auditLogs).toHaveLength(auditBeforeMixed + 1);
      expect(auditLogs.at(-1)).toMatchObject({
        action: 'VOID_CONTAINERS',
        resourceId: selected.id,
      });
      expect(String(auditLogs.at(-1)?.summary)).toContain('作废 1 柜');
      expect(esbOutboundLogs).toHaveLength(esbBeforeMixed + 1);
      expect(String(esbOutboundLogs.at(-1)?.summary)).toContain('作废 1 个集装箱');
      const mixedVersions = await fetchVersions(selected.id);
      expect(mixedVersions).toHaveLength(4);
      expect(`${mixedVersions[3].versionNo}:${mixedVersions[3].changeType}`).toBe('4:VOID');
      expect(mixedVersions[3].changeSummary).toContain('作废 1 个集装箱');
      expect(mixedVersions[3].changeSummary).toContain(`释放 ${secondCtn.placements.length} 托`);
      expect(afterMixed.containers.find((c) => c.id === secondCtn.id)?.status).toBe('VOIDED');

      // Repeating the mixed request (both containers now VOIDED) is also a no-op and
      // writes no version snapshot, ESB outbound log, or audit log.
      const auditBeforeRepeatMixed = auditLogs.length;
      const esbBeforeRepeatMixed = esbOutboundLogs.length;
      const repeatMixed = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selected.id}/void-containers`,
        headers,
        payload: {
          containerIds: [firstCtn.id, secondCtn.id],
          expectedVersion: afterMixed.version,
        },
      });
      expect(repeatMixed.statusCode).toBe(200);
      expect((repeatMixed.json().plan as LoadingPlanCandidate).version).toBe(afterMixed.version);
      expect(auditLogs).toHaveLength(auditBeforeRepeatMixed);
      expect(esbOutboundLogs).toHaveLength(esbBeforeRepeatMixed);
      expect(await fetchVersions(selected.id)).toHaveLength(4);

      // Finish voiding plan 1 so the order can be re-solved for the remaining scenarios.
      const stillActive = afterMixed.containers.filter((c) => c.status !== 'VOIDED');
      if (stillActive.length > 0) {
        const finishRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${selected.id}/void-containers`,
          headers,
          payload: {
            containerIds: stillActive.map((c) => c.id),
            expectedVersion: afterMixed.version,
          },
        });
        expect(finishRes.statusCode).toBe(200);
        expect((finishRes.json().plan as LoadingPlanCandidate).planStatus).toBe('VOIDED');
      }

      // Plan 2: voiding the last container transitions to VOIDED; low retention keeps SELECT.
      const selected2 = await solveAndSelect();
      expect(selected2.planStatus).toBe('SELECTED');
      expect((await fetchVersions(selected2.id)).map((v) => `${v.versionNo}:${v.changeType}`)).toEqual([
        '1:INITIAL_SOLVE',
        '2:SELECT',
      ]);
      thresholds.max_plan_versions = 1;

      const activeContainers = selected2.containers.filter((c) => c.status !== 'VOIDED');
      expect(activeContainers.length).toBeGreaterThanOrEqual(2);
      const lastCtn = activeContainers[activeContainers.length - 1];
      const earlierCtns = activeContainers.slice(0, -1);

      // Void all but the last active container -> PARTIAL_VOID. Trimming drops v1 but must
      // retain the SELECT snapshot (v2) alongside the newly appended VOID (v3).
      const voidPrefix = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selected2.id}/void-containers`,
        headers,
        payload: {
          containerIds: earlierCtns.map((c) => c.id),
          expectedVersion: selected2.version,
        },
      });
      expect(voidPrefix.statusCode).toBe(200);
      const prefixPlan = voidPrefix.json().plan as LoadingPlanCandidate;
      expect(prefixPlan.planStatus).toBe('PARTIAL_VOID');
      expect(prefixPlan.version).toBe(selected2.version! + 1);
      expect((await fetchVersions(selected2.id)).map((v) => `${v.versionNo}:${v.changeType}`)).toEqual([
        '2:SELECT',
        '3:VOID',
      ]);

      // 3) Voiding the final active container transitions the plan and orders to VOIDED.
      const voidLast = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selected2.id}/void-containers`,
        headers,
        payload: { containerIds: [lastCtn.id], expectedVersion: prefixPlan.version },
      });
      expect(voidLast.statusCode).toBe(200);
      const voidedPlan = voidLast.json().plan as LoadingPlanCandidate;
      expect(voidedPlan.planStatus).toBe('VOIDED');
      expect(voidedPlan.version).toBe(prefixPlan.version! + 1);
      const activeUnitIds = new Set(activeContainers.flatMap((c) => c.placements.map((p) => p.unitId)));
      expect(
        units
          .filter((u) => activeUnitIds.has(u.id))
          .every(
            (u) =>
              u.plan_status === 'UNPLANNED' &&
              u.current_plan_id === null &&
              u.current_container_id === null,
          ),
      ).toBe(true);

      // 4) Repeated retention trimming at max_plan_versions = 1 still preserves the SELECT snapshot.
      expect((await fetchVersions(selected2.id)).map((v) => `${v.versionNo}:${v.changeType}`)).toEqual([
        '2:SELECT',
        '4:VOID',
      ]);

      // Re-voiding the last container after the plan is already VOIDED stays a no-op
      // and must not emit another version, ESB outbound log, or audit log.
      const auditBeforeRepeatLast = auditLogs.length;
      const esbBeforeRepeatLast = esbOutboundLogs.length;
      const repeatLast = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selected2.id}/void-containers`,
        headers,
        payload: { containerIds: [lastCtn.id], expectedVersion: voidedPlan.version },
      });
      expect(repeatLast.statusCode).toBe(200);
      expect((repeatLast.json().plan as LoadingPlanCandidate).version).toBe(voidedPlan.version);
      expect(auditLogs).toHaveLength(auditBeforeRepeatLast);
      expect(esbOutboundLogs).toHaveLength(esbBeforeRepeatLast);
      expect((await fetchVersions(selected2.id)).map((v) => `${v.versionNo}:${v.changeType}`)).toEqual([
        '2:SELECT',
        '4:VOID',
      ]);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('omits full layout columns from version summary list while rollback still reads the full snapshot (P1-3)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, executedQueries, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const candidate = (solveRes.json().plans as LoadingPlanCandidate[]).find(
        (p) => p.containers.length > 0 && p.unplacedCount === 0,
      ) ?? (solveRes.json().plans as LoadingPlanCandidate[])[0];
      expect(candidate).toBeDefined();

      // Save a draft to create v2 so the version list has both v1 and v2 snapshots.
      const saveDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${candidate.id}/draft`,
        headers,
        payload: {
          containers: JSON.parse(JSON.stringify(candidate.containers)),
          changeSummary: 'P1-3 摘要查询回归',
          expectedVersion: candidate.version,
        },
      });
      expect(saveDraftRes.statusCode).toBe(200);

      executedQueries.length = 0;
      const versRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/versions`,
        headers,
      });
      expect(versRes.statusCode).toBe(200);
      const versions = versRes.json().versions as Array<Record<string, unknown>>;
      expect(versions.length).toBeGreaterThanOrEqual(2);

      const summaryQuery = executedQueries.find((q) =>
        q.includes('FROM loading_plan_versions') && q.includes('ORDER BY version_no DESC'),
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

      // Summary response carries metadata only; no full-layout fields leak into the API shape.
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

      executedQueries.length = 0;
      const rollbackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${candidate.id}/versions/1/rollback`,
        headers,
        payload: { expectedVersion: candidate.version! + 1 },
      });
      expect(rollbackRes.statusCode).toBe(200);

      // Rollback still fetches the full layout snapshot (containers_json + unplaced_unit_ids).
      const rollbackQuery = executedQueries.find(
        (q) => q.includes('FROM loading_plan_versions') && q.includes('version_no = $3'),
      );
      expect(rollbackQuery).toBeDefined();
      expect(rollbackQuery).toContain('containers_json');
      expect(rollbackQuery).toContain('unplaced_unit_ids');

      // P3-2: the mock projects version rows to the columns each query selected, so the
      // summary SELECT (metadata only) and rollback SELECT (full snapshot) return different
      // shapes. Rollback must still receive the full layout fields from the snapshot row,
      // otherwise revalidation would fail or return an empty layout.
      const restoredPlan = rollbackRes.json().plan as LoadingPlanCandidate;
      expect(restoredPlan.currentVersionNo).toBe(candidate.version! + 2);
      expect(Array.isArray(restoredPlan.containers)).toBe(true);
      expect(restoredPlan.containers.length).toBe(candidate.containers.length);
      expect(restoredPlan.containers.map((c) => c.id)).toEqual(candidate.containers.map((c) => c.id));
      expect(restoredPlan.containers[0].placements.length).toBeGreaterThan(0);
      expect(restoredPlan.containers.flatMap((c) => c.placements).length).toBe(
        candidate.containers.flatMap((c) => c.placements).length,
      );
      expect(new Set(restoredPlan.containers.flatMap((c) => c.placements.map((p) => p.unitId)))).toEqual(
        new Set(candidate.containers.flatMap((c) => c.placements.map((p) => p.unitId))),
      );
      expect(Array.isArray(restoredPlan.unplacedUnitIds)).toBe(true);
      expect(restoredPlan.unplacedUnitIds).toEqual(candidate.unplacedUnitIds);
    } finally {
      await app.close();
    }
  }, 30_000);

  it('keeps remaining effective containers operable after partial void and blocks voided or candidate-partial access (R3-P0-7)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, units, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const opToken = await signAccessToken(
        { sub: operatorId, orgId, role: 'OPERATOR', username: 'operator_aion' },
        env.JWT_SECRET,
      );

      // 1. Selected plan partially voided -> remaining active container stays operational for OPERATOR
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvePlans = solveRes.json().plans as LoadingPlanCandidate[];
      const selectedCandidate = solvePlans.find((p) => p.containers.length >= 2)!;
      expect(selectedCandidate).toBeDefined();

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectedCandidate.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: selectedCandidate.version },
      });
      expect(selectRes.statusCode).toBe(200);
      const selectedPlan = selectRes.json().plan as LoadingPlanCandidate;

      const voidedCtn = selectedPlan.containers[0];
      const activeCtn = selectedPlan.containers[1];
      const partialRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectedPlan.id}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [voidedCtn.id], expectedVersion: selectedPlan.version },
      });
      expect(partialRes.statusCode).toBe(200);
      const partialPlan = partialRes.json().plan as LoadingPlanCandidate;
      expect(partialPlan.planStatus).toBe('PARTIAL_VOID');

      // Occupancy: active container keeps units occupied, voided container releases its units.
      const activeUnitIds = new Set(activeCtn.placements.map((p) => p.unitId));
      const voidedUnitIds = new Set(voidedCtn.placements.map((p) => p.unitId));
      for (const u of units) {
        if (activeUnitIds.has(u.id)) {
          expect(u.plan_status).toBe('PLANNED');
          expect(u.current_plan_id).toBe(selectedPlan.id);
        }
        if (voidedUnitIds.has(u.id)) {
          expect(u.plan_status).toBe('UNPLANNED');
          expect(u.current_plan_id).toBeNull();
        }
      }

      // OPERATOR list exposes the partially voided plan with effective containers only.
      const opListRes = await app.inject({
        method: 'GET',
        url: '/api/v1/plans',
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opListRes.statusCode).toBe(200);
      const opPlans = opListRes.json().plans as LoadingPlanCandidate[];
      const visiblePartial = opPlans.find((p) => p.id === selectedPlan.id);
      expect(visiblePartial).toBeDefined();
      expect(visiblePartial!.planStatus).toBe('PARTIAL_VOID');
      expect(visiblePartial!.containers.every((c) => c.status !== 'VOIDED')).toBe(true);
      expect(visiblePartial!.containers.map((c) => c.id)).toContain(activeCtn.id);
      expect(visiblePartial!.containers.map((c) => c.id)).not.toContain(voidedCtn.id);

      // OPERATOR CSV: active container allowed, voided container rejected.
      const opActiveCsv = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${selectedPlan.id}/containers/${encodeURIComponent(activeCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opActiveCsv.statusCode).toBe(200);
      const opVoidedCsv = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${selectedPlan.id}/containers/${encodeURIComponent(voidedCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opVoidedCsv.statusCode).toBe(409);
      expect(opVoidedCsv.json().error.code).toBe('CONTAINER_VOIDED');

      // OPERATOR can still inspect selected-origin partial plan history.
      const opVersionsRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${selectedPlan.id}/versions`,
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opVersionsRes.statusCode).toBe(200);

      // Planner side: PARTIAL_VOID is locked read-only for edits/repack/rollback.
      const lockedDraftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${selectedPlan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: partialPlan.containers, expectedVersion: partialPlan.version },
      });
      expect(lockedDraftRes.statusCode).toBe(409);
      expect(lockedDraftRes.json().error.code).toBe('PLAN_LOCKED');
      const lockedRepackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectedPlan.id}/repack-order`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: partialPlan.version },
      });
      expect(lockedRepackRes.statusCode).toBe(409);
      expect(lockedRepackRes.json().error.code).toBe('PLAN_LOCKED');
      const lockedRollbackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectedPlan.id}/versions/1/rollback`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: partialPlan.version },
      });
      expect(lockedRollbackRes.statusCode).toBe(409);
      expect(lockedRollbackRes.json().error.code).toBe('PLAN_LOCKED');

      // Planner still exports effective container; voided container is rejected for planner too.
      const plannerActiveCsv = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${selectedPlan.id}/containers/${encodeURIComponent(activeCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(plannerActiveCsv.statusCode).toBe(200);
      const plannerVoidedCsv = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${selectedPlan.id}/containers/${encodeURIComponent(voidedCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(plannerVoidedCsv.statusCode).toBe(409);
      expect(plannerVoidedCsv.json().error.code).toBe('CONTAINER_VOIDED');

      // 2. Candidate plan partially voided must NOT gain operational permission for OPERATOR
      const candidateSource = solvePlans.find(
        (p) => p.id !== selectedCandidate.id && p.containers.length >= 2,
      )!;
      expect(candidateSource).toBeDefined();
      const plannerListRes = await app.inject({
        method: 'GET',
        url: '/api/v1/plans',
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(plannerListRes.statusCode).toBe(200);
      const candidatePlan = (plannerListRes.json().plans as LoadingPlanCandidate[]).find(
        (p) => p.id === candidateSource.id,
      )!;
      expect(candidatePlan).toBeDefined();

      const voidCandidateRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${candidatePlan.id}/void-containers`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containerIds: [candidatePlan.containers[0].id], expectedVersion: candidatePlan.version },
      });
      expect(voidCandidateRes.statusCode).toBe(200);
      const partialCandidate = voidCandidateRes.json().plan as LoadingPlanCandidate;
      expect(partialCandidate.planStatus).toBe('PARTIAL_VOID');
      expect(partialCandidate.containers.some((c) => c.status !== 'VOIDED')).toBe(true);

      const opListAfterCandidateVoid = await app.inject({
        method: 'GET',
        url: '/api/v1/plans',
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opListAfterCandidateVoid.statusCode).toBe(200);
      expect(
        (opListAfterCandidateVoid.json().plans as LoadingPlanCandidate[]).some(
          (p) => p.id === candidatePlan.id,
        ),
      ).toBe(false);

      const candidateActiveCtn = partialCandidate.containers.find((c) => c.status !== 'VOIDED')!;
      const opCandidateCsv = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidatePlan.id}/containers/${encodeURIComponent(candidateActiveCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opCandidateCsv.statusCode).toBe(403);
      expect(opCandidateCsv.json().error.code).toBe('FORBIDDEN');

      const opCandidateVersions = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidatePlan.id}/versions`,
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opCandidateVersions.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('hardens steps.csv RFC-4180 escaping, formula neutralization, and ?lang=en round-trip (R2-P1-6)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, orders: orderRows, units, readyOrder, containerSpecs, loadingRule, oceanRules } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      const storedPlan = plans.find((p) => p.id === solvedPlan.id)!;
      const baseCtn = (storedPlan.containers_json as SolvedContainer[])[0];

      storedPlan.order_nos = ['ORD, "SPECIAL"\n01'];
      const csvUnitId = baseCtn.placements[0].unitId;
      baseCtn.placements = [
        {
          ...baseCtn.placements[0],
          unitCode: '+PLT-CSV-1',
          unitName: 'Crate, "Heavy"\nTop',
          partSummary: '-PART-1\n@TAG',
          orderId: readyOrder.id,
          orderNo: 'ORD, "SPECIAL"\n01',
          posXMm: 5200,
          posYMm: 80,
          posZMm: 0,
          grossWeightKg: 512.25,
          loadStepNo: 1,
          braceNote: '=CMD("evil"), strap "A"\nverify',
        },
      ];
      baseCtn.unitCount = 1;
      // Keep the current pallet row consistent with the synthetic snapshot so the
      // R5-P0-4 freshness guard still treats this candidate as current input.
      const csvUnit = units.find((u) => u.id === csvUnitId)!;
      expect(csvUnit).toBeDefined();
      csvUnit.unit_code = '+PLT-CSV-1';
      csvUnit.gross_weight_kg = 512.25;
      const csvOrder = orderRows.find((o) => o.id === readyOrder.id)!;
      csvOrder.order_no = 'ORD, "SPECIAL"\n01';
      csvUnit.order_no = 'ORD, "SPECIAL"\n01';
      // Recompute the container snapshot after the synthetic placement edit so the
      // R6-P0-1 freshness guard sees consistent rule outputs (braces, thresholds).
      baseCtn.checks = evaluateContainer(
        baseCtn.placements,
        containerSpecs.find((s) => s.code === baseCtn.containerCode)!,
        loadingRule,
        SEED_REPACK_CONFIG,
        resolveOceanDestRuleForContainer({
          containerCode: baseCtn.containerCode,
          destRules: oceanRules,
          orders: orderRows.map((o) => ({
            id: o.id,
            destCountry: o.dest_country,
            shippingLine: o.shipping_line,
          })),
          placements: baseCtn.placements,
          fallbackOrderId: baseCtn.orderId,
          fallbackDestCountry: String(storedPlan.dest_country),
        }),
        Number(storedPlan.weighted_load_pct),
        storedPlan.strategy_snapshot_json as Parameters<typeof evaluateContainer>[6],
      ).checks;

      const enCsvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${storedPlan.id}/containers/${baseCtn.id}/steps.csv?lang=en`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(enCsvRes.statusCode).toBe(200);
      expect(enCsvRes.headers['content-type']).toContain('text/csv');

      const parsedEn = Papa.parse<string[]>(enCsvRes.payload.replace(/^\ufeff/, ''), {
        skipEmptyLines: false,
      });
      expect(parsedEn.errors).toEqual([]);
      expect(parsedEn.data[0][0]).toBe('SmartPack Container Loading Guide');
      expect(parsedEn.data[3]).toHaveLength(16);
      expect(parsedEn.data[3][3]).toBe('Cargo Name');
      expect(parsedEn.data[4]).toHaveLength(16);
      expect(parsedEn.data[4][2]).toBe("'+PLT-CSV-1");
      expect(parsedEn.data[4][3]).toBe('Crate, "Heavy"\nTop');
      expect(parsedEn.data[4][4]).toBe("'-PART-1\n@TAG");
      expect(parsedEn.data[4][5]).toBe('ORD, "SPECIAL"\n01');
      expect(Number(parsedEn.data[4][6])).toBe(5200);
      expect(Number(parsedEn.data[4][7])).toBe(80);
      expect(Number(parsedEn.data[4][12])).toBe(512.25);
      expect(parsedEn.data[4][15]).toBe('\'=CMD("evil"), strap "A"\nverify');

      const zhCsvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${storedPlan.id}/containers/${baseCtn.id}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(zhCsvRes.statusCode).toBe(200);
      const parsedZh = Papa.parse<string[]>(zhCsvRes.payload.replace(/^\ufeff/, ''), {
        skipEmptyLines: false,
      });
      expect(parsedZh.errors).toEqual([]);
      expect(parsedZh.data[0][0]).toBe('SmartPack 装柜作业指导书');
      expect(parsedZh.data[3]).toHaveLength(16);
      expect(parsedZh.data[4]).toHaveLength(16);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('blocks steps.csv export for candidates with hard-constraint failures while keeping diagnostics (R4-P0-3)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      expect(solvedPlans).toHaveLength(3);
      expect(solvedPlans.filter((p) => p.isRecommended)).toHaveLength(1);
      const feasiblePlan = solvedPlans.find((p) => p.isRecommended)!;
      const failedCandidate = solvedPlans.find((p) => !p.isRecommended)!;
      expect(solvedPlans.every((p) => p.unplacedCount === 0)).toBe(true);

      const failedStored = plans.find((p) => p.id === failedCandidate.id)!;
      const failedContainers = failedStored.containers_json as SolvedContainer[];
      const failingCtn = failedContainers[0];
      const floorItem = failingCtn.checks.items.find((item) => item.code === 'FLOOR_LOAD');
      expect(floorItem).toBeDefined();
      floorItem!.status = 'FAIL';
      floorItem!.actualText = '4800 kg/m';
      floorItem!.thresholdText = '≤ 4500 kg/m';

      // Candidate-level exclusion: the failing container and any sibling effective container
      // in the same candidate are both blocked from job output.
      const blockedRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${failedCandidate.id}/containers/${encodeURIComponent(failingCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(blockedRes.statusCode).toBe(422);
      expect(blockedRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(blockedRes.json().error.details.containerId).toBe(failingCtn.id);
      expect(
        (blockedRes.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toContain('FLOOR_LOAD');
      expect(failedStored.unplaced_count).toBe(0);

      const siblingCtn = failedContainers.find(
        (c) => c.id !== failingCtn.id && c.status !== 'VOIDED',
      );
      if (siblingCtn) {
        const siblingRes = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${failedCandidate.id}/containers/${encodeURIComponent(siblingCtn.id)}/steps.csv`,
          headers: { authorization: `Bearer ${plannerToken}` },
        });
        expect(siblingRes.statusCode).toBe(422);
        expect(siblingRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
        expect(siblingRes.json().error.details.containerId).toBe(failingCtn.id);
      }

      // Control: the feasible recommended candidate still exports normally.
      const feasibleStored = plans.find((p) => p.id === feasiblePlan.id)!;
      const feasibleCtn = (feasibleStored.containers_json as SolvedContainer[])[0];
      const okRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${feasiblePlan.id}/containers/${encodeURIComponent(feasibleCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.payload).toContain('SmartPack 装柜作业指导书');
    } finally {
      await app.close();
    }
  }, 20_000);

  it('blocks steps.csv for unplaced or physically dangling candidates and keeps selected partial-void containers operable (R5-P0-2)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, units, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const opToken = await signAccessToken(
        { sub: operatorId, orgId, role: 'OPERATOR', username: 'operator_aion' },
        env.JWT_SECRET,
      );
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const solvedPlan =
        solvedPlans.find((p) => p.isRecommended && p.containers.length >= 2) ??
        solvedPlans.find((p) => p.isRecommended) ??
        solvedPlans.find((p) => p.containers.length >= 2)!;
      expect(solvedPlan).toBeDefined();
      const storedPlan = plans.find((p) => p.id === solvedPlan.id)!;
      const originalContainers = structuredClone(storedPlan.containers_json);
      const originalUnplacedCount = storedPlan.unplaced_count;
      const originalUnplacedIds = structuredClone(storedPlan.unplaced_unit_ids);
      const originalTotalContainers = storedPlan.total_containers;
      const baseCtn = (originalContainers as SolvedContainer[])[0];

      // 1. Candidate with an unplaced participating pallet is blocked from step CSV export.
      storedPlan.unplaced_count = 1;
      storedPlan.unplaced_unit_ids = ['unit-unplaced-probe'];
      const unplacedRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${storedPlan.id}/containers/${encodeURIComponent(baseCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(unplacedRes.statusCode).toBe(422);
      expect(unplacedRes.json().error.code).toBe('UNPLACED_UNITS_REMAIN');
      expect(unplacedRes.json().error.details).toMatchObject({
        unplacedCount: 1,
        unplacedUnitIds: ['unit-unplaced-probe'],
      });

      // Count-only legacy indicator must also block export.
      storedPlan.unplaced_count = 1;
      storedPlan.unplaced_unit_ids = [];
      const countOnlyRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${storedPlan.id}/containers/${encodeURIComponent(baseCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(countOnlyRes.statusCode).toBe(422);
      expect(countOnlyRes.json().error.code).toBe('UNPLACED_UNITS_REMAIN');

      storedPlan.unplaced_count = originalUnplacedCount;
      storedPlan.unplaced_unit_ids = originalUnplacedIds;

      // 2. A dangling pallet (support removed) has no container hard-constraint failure but
      // must still be rejected by the per-pallet physical validation shared with the browser.
      const danglingUnit = units.find(
        (u) =>
          u.order_id === readyOrder.id &&
          u.length_mm <= 2000 &&
          u.width_mm <= 2000 &&
          u.height_mm <= 1200,
      )!;
      expect(danglingUnit).toBeDefined();
      const danglingCtn: SolvedContainer = {
        ...baseCtn,
        placements: [
          {
            unitId: danglingUnit.id,
            unitCode: danglingUnit.unit_code,
            unitName: danglingUnit.unit_name,
            partSummary: danglingUnit.part_summary,
            orderId: danglingUnit.order_id,
            orderNo: danglingUnit.order_no,
            loadStepNo: 1,
            posXMm: 100,
            posYMm: 0,
            posZMm: 1000,
            sizeXMm: danglingUnit.length_mm,
            sizeYMm: danglingUnit.width_mm,
            sizeZMm: danglingUnit.height_mm,
            rotated90: false,
            layerNo: 2,
            grossWeightKg: danglingUnit.gross_weight_kg,
            bearingLevel: danglingUnit.bearing_level,
            isHazmat: false,
          },
        ],
        unitCount: 1,
        cargoWeightKg: danglingUnit.gross_weight_kg,
      };
      storedPlan.containers_json = [danglingCtn];
      storedPlan.total_containers = 1;
      const danglingRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${storedPlan.id}/containers/${encodeURIComponent(danglingCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(danglingRes.statusCode).toBe(422);
      expect(danglingRes.json().error.code).toBe('PHYSICAL_VALIDATION_FAILED');
      expect(JSON.stringify(danglingRes.json().error.details)).toContain('悬空');

      storedPlan.containers_json = originalContainers;
      storedPlan.total_containers = originalTotalContainers;
      storedPlan.unplaced_count = originalUnplacedCount;
      storedPlan.unplaced_unit_ids = originalUnplacedIds;

      // 3. Selected plan partially voided keeps remaining effective container operable.
      if (solvedPlan.containers.length >= 2) {
        const selectRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${solvedPlan.id}/select`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { expectedVersion: Number(storedPlan.version) },
        });
        expect(selectRes.statusCode).toBe(200);
        const selectedPlan = selectRes.json().plan as LoadingPlanCandidate;
        const voidRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${solvedPlan.id}/void-containers`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { containerIds: [selectedPlan.containers[0].id], expectedVersion: selectedPlan.version },
        });
        expect(voidRes.statusCode).toBe(200);
        const activeCtn = (voidRes.json().plan as LoadingPlanCandidate).containers.find(
          (c) => c.status !== 'VOIDED',
        )!;
        expect(activeCtn).toBeDefined();
        const activeRes = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${solvedPlan.id}/containers/${encodeURIComponent(activeCtn.id)}/steps.csv`,
          headers: { authorization: `Bearer ${opToken}` },
        });
        expect(activeRes.statusCode).toBe(200);
      }
    } finally {
      await app.close();
    }
  }, 20_000);

  it('enforces plan hazmat isolation and no-merge strategy on repack, draft save and select (R3-P0-8)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, orders, units, plans, readyOrder, aionItOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });

    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );

      // Use a co-load-permitted destination so any CO_LOAD failure comes from the plan strategy itself.
      const order1Row = orders.find((o) => o.id === readyOrder.id)!;
      const order2Row = orders.find((o) => o.id === aionItOrder.id)!;
      order1Row.dest_country = 'KH';
      order2Row.dest_country = 'KH';
      order1Row.shipping_line = 'COSCO';
      order2Row.shipping_line = 'COSCO';

      const unit1 = units.find((u) => u.order_id === readyOrder.id)!;
      const unit2 = units.find((u) => u.order_id === aionItOrder.id)!;
      for (const [u, isHazmat] of [
        [unit1, false],
        [unit2, true],
      ] as const) {
        u.length_mm = 1000;
        u.width_mm = 1000;
        u.height_mm = 900;
        u.gross_weight_kg = 1000;
        u.bearing_level = 'A';
        u.allow_yaw_90 = false;
        u.is_hazmat = isHazmat;
        u.hazmat_class = isHazmat ? '9' : null;
      }

      const strictStrategy = {
        ...DEFAULT_STRATEGY,
        hazmatMixMode: 'FORBID' as const,
        allowOrderMerge: false,
      };
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          orderIds: [readyOrder.id, aionItOrder.id],
          unitIds: [unit1.id, unit2.id],
          strategy: strictStrategy,
        },
      });
      expect(solveRes.statusCode).toBe(201);
      const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      expect(plan.containers.length).toBeGreaterThanOrEqual(1);
      for (const ctn of plan.containers) {
        expect(new Set(ctn.placements.map((p) => p.orderId)).size).toBe(1);
        expect(ctn.placements.some((p) => p.isHazmat) && ctn.placements.some((p) => !p.isHazmat)).toBe(false);
      }
      const storedPlan = plans.find((p) => p.id === plan.id)!;
      const baseVersion = storedPlan.version as number;

      const buildUnitPlacement = (
        u: typeof unit1,
        posXMm: number,
        isHazmat: boolean,
        loadStepNo: number,
      ) => ({
        unitId: u.id,
        unitCode: u.unit_code,
        unitName: u.unit_name,
        partSummary: u.part_summary,
        orderId: u.order_id,
        orderNo: u.order_no,
        posXMm,
        posYMm: 676,
        posZMm: 0,
        sizeXMm: 1000,
        sizeYMm: 1000,
        sizeZMm: 900,
        grossWeightKg: 1000,
        bearingLevel: 'A' as const,
        isHazmat,
        ...(isHazmat ? { hazmatClass: '9' } : {}),
        rotated90: false,
        layerNo: 1,
        loadStepNo,
      });
      const mixedPlacements = [
        buildUnitPlacement(unit1, 1000, false, 1),
        buildUnitPlacement(unit2, 4000, true, 2),
      ];
      const mixedContainers = [
        {
          id: plan.containers[0].id,
          containerCode: '20GP',
          status: 'WAIT_OP' as const,
          orderId: null,
          orderNo: `${readyOrder.orderNo}+${aionItOrder.orderNo}`,
          placements: mixedPlacements,
        },
      ];

      const snapshotBeforeReject = {
        version: storedPlan.version,
        currentVersionNo: storedPlan.current_version_no,
        containers: JSON.stringify(storedPlan.containers_json),
      };

      // 1. Draft save under FORBID + allowOrderMerge=false rejects mixed hazmat / mixed order layout.
      const rejectSaveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: mixedContainers, expectedVersion: baseVersion },
      });
      expect(rejectSaveRes.statusCode).toBe(422);
      expect(rejectSaveRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (rejectSaveRes.json().error.details.failures as Array<{ code: string }>).map((f) => f.code).sort(),
      ).toEqual(['CO_LOAD', 'HAZMAT']);
      expect(storedPlan.version).toBe(snapshotBeforeReject.version);
      expect(storedPlan.current_version_no).toBe(snapshotBeforeReject.currentVersionNo);
      expect(JSON.stringify(storedPlan.containers_json)).toBe(snapshotBeforeReject.containers);

      // 2. Repack combining both orders/hazmat into one container is rejected under the same strategy.
      const rejectRepackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/repack-container`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containerId: plan.containers[0].id,
          containerCode: '20GP',
          unitIds: [unit1.id, unit2.id],
          expectedVersion: baseVersion,
        },
      });
      expect(rejectRepackRes.statusCode).toBe(422);
      expect(rejectRepackRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (rejectRepackRes.json().error.details.failures as Array<{ code: string }>).map((f) => f.code).sort(),
      ).toEqual(['CO_LOAD', 'HAZMAT']);
      expect(storedPlan.version).toBe(snapshotBeforeReject.version);
      expect(JSON.stringify(storedPlan.containers_json)).toBe(snapshotBeforeReject.containers);

      // 3. Allowed strategy control: same mixed layout saves and repacks successfully.
      const allowedStrategy = {
        ...DEFAULT_STRATEGY,
        hazmatMixMode: 'ALLOW' as const,
        allowOrderMerge: true,
      };
      storedPlan.strategy_snapshot_json = allowedStrategy;
      const allowedSaveRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { containers: mixedContainers, expectedVersion: baseVersion },
      });
      expect(allowedSaveRes.statusCode).toBe(200);
      const savedPlan = allowedSaveRes.json().plan as LoadingPlanCandidate;
      const savedCtn = savedPlan.containers[0];
      expect(savedCtn.checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('PASS');
      expect(savedCtn.checks.items.find((i) => i.code === 'CO_LOAD')?.status ?? 'PASS').toBe('PASS');

      const allowedRepackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/repack-container`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: {
          containerId: savedCtn.id,
          containerCode: '20GP',
          unitIds: [unit1.id, unit2.id],
          expectedVersion: savedPlan.version!,
        },
      });
      expect(allowedRepackRes.statusCode).toBe(200);
      const repackedPlan = allowedRepackRes.json().plan as LoadingPlanCandidate;
      expect(repackedPlan.containers[0].checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('PASS');

      // 4. Select rejects the mixed layout when the plan snapshot is strict, and accepts under allowed policy.
      storedPlan.strategy_snapshot_json = strictStrategy;
      const rejectSelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: repackedPlan.version! },
      });
      expect(rejectSelectRes.statusCode).toBe(422);
      expect(rejectSelectRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (rejectSelectRes.json().error.details.failures as Array<{ code: string }>).map((f) => f.code).sort(),
      ).toEqual(['CO_LOAD', 'HAZMAT']);
      expect(storedPlan.plan_status).toBe('CANDIDATE');
      expect(storedPlan.version).toBe(repackedPlan.version);

      storedPlan.strategy_snapshot_json = allowedStrategy;
      const allowedSelectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: repackedPlan.version! },
      });
      expect(allowedSelectRes.statusCode).toBe(200);
      expect(storedPlan.plan_status).toBe('SELECTED');
    } finally {
      await app.close();
    }
  }, 20_000);

  it('rejects stale solve results when participating pallet rows or route rules change during solve (R5-P0-4)', async () => {
    for (const change of ['weight', 'dimensions', 'unitCode', 'rule'] as const) {
      const env = loadEnv({ NODE_ENV: 'test' });
      const { pool, units, plans, versions, solveTasks, readyOrder, loadingRule } = createPlansTestPool(users);
      const runner = createWorkerPackingRunner();
      const app = await buildApp({
        env,
        pool,
        logger: false,
        packingRunner: {
          repackSingle: runner.repackSingle,
          async solveBatch3(params, timeoutMs) {
            const results = await runner.solveBatch3(params, timeoutMs);
            const unit = units.find((u) => u.id === params.units[0].id)!;
            if (change === 'weight') {
              unit.gross_weight_kg += 120;
              unit.version += 1;
            } else if (change === 'dimensions') {
              unit.length_mm += 40;
              unit.width_mm += 20;
              unit.version += 1;
            } else if (change === 'unitCode') {
              unit.unit_code = `${unit.unit_code}-X`;
              unit.version += 1;
            } else {
              loadingRule.voidBraceWarnMm += 10;
            }
            return results;
          },
        },
      });
      try {
        const plannerToken = await signAccessToken(
          { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
          env.JWT_SECRET,
        );
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
        });
        expect(res.statusCode, change).toBe(409);
        expect(res.json().error.code, change).toBe('OPTIMISTIC_LOCK_CONFLICT');
        expect(solveTasks.at(-1)?.status, change).toBe('FAILED');
        expect(plans, change).toHaveLength(0);
        expect(versions, change).toHaveLength(0);
        expect(units.every((u) => u.plan_status === 'UNPLANNED'), change).toBe(true);
      } finally {
        await app.close();
      }
    }
  }, 40_000);

  it('rejects stale repack-order results when pallet rows or route rules change during repack (R5-P0-4)', async () => {
    for (const change of ['weight', 'rule'] as const) {
      const env = loadEnv({ NODE_ENV: 'test' });
      const { pool, units, plans, versions, solveTasks, readyOrder, loadingRule } = createPlansTestPool(users);
      const runner = createWorkerPackingRunner();
      let mutateOnNext = false;
      const app = await buildApp({
        env,
        pool,
        logger: false,
        packingRunner: {
          repackSingle: runner.repackSingle,
          async solveBatch3(params, timeoutMs) {
            const results = await runner.solveBatch3(params, timeoutMs);
            if (mutateOnNext) {
              mutateOnNext = false;
              const unit = units.find((u) => u.id === params.units[0].id)!;
              if (change === 'weight') {
                unit.gross_weight_kg += 75;
                unit.version += 1;
              } else {
                loadingRule.voidBraceWarnMm += 15;
              }
            }
            return results;
          },
        },
      });
      try {
        const plannerToken = await signAccessToken(
          { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
          env.JWT_SECRET,
        );
        const solveRes = await app.inject({
          method: 'POST',
          url: '/api/v1/plans/solve',
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
        });
        expect(solveRes.statusCode).toBe(201);
        const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
        const versionsBefore = versions.length;
        mutateOnNext = true;
        const repackRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${plan.id}/repack-order`,
          headers: { authorization: `Bearer ${plannerToken}` },
          payload: { expectedVersion: plan.version },
        });
        expect(repackRes.statusCode, change).toBe(409);
        expect(repackRes.json().error.code, change).toBe('OPTIMISTIC_LOCK_CONFLICT');
        expect(solveTasks.at(-1)?.status, change).toBe('FAILED');
        expect(plans.find((p) => p.id === plan.id)?.version, change).toBe(1);
        expect(versions, change).toHaveLength(versionsBefore);
      } finally {
        await app.close();
      }
    }
  }, 40_000);

  it('blocks stale unselected candidate steps.csv export while selected plans export from their snapshot (R5-P0-4)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, units, oceanRules, readyOrder } = createPlansTestPool(users);
    const runner: PackingRunner = createWorkerPackingRunner();
    const app = await buildApp({ env, pool, logger: false, packingRunner: runner });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const selectable =
        solvedPlans.find((p) => p.isRecommended) ??
        solvedPlans.find((p) => p.unplacedCount === 0 && p.containers.length > 0)!;
      const candidate = solvedPlans.find(
        (p) => p.id !== selectable.id && p.containers[0]?.placements.length > 0,
      )!;
      expect(candidate).toBeDefined();
      const candidateCtn = candidate.containers[0];

      // Select the control plan before mutating shared inputs.
      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectable.id}/select`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { expectedVersion: selectable.version },
      });
      expect(selectRes.statusCode).toBe(200);
      const selectedPlan = selectRes.json().plan as LoadingPlanCandidate;
      const selectedCtn = selectedPlan.containers[0];

      // 1. Pallet weight change makes the unselected candidate stale.
      const candidateUnitId = candidateCtn.placements[0].unitId;
      const candidateUnit = units.find((u) => u.id === candidateUnitId)!;
      const originalWeight = candidateUnit.gross_weight_kg;
      candidateUnit.gross_weight_kg = originalWeight + 200;
      candidateUnit.version += 1;
      const staleWeightRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(candidateCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(staleWeightRes.statusCode).toBe(409);
      expect(staleWeightRes.json().error.code).toBe('STALE_PLAN_INPUTS');

      // Selected plan keeps exporting from its selected snapshot (simulated external edit).
      const selectedUnitId = selectedCtn.placements[0].unitId;
      const selectedUnit = units.find((u) => u.id === selectedUnitId)!;
      const selectedOriginalWeight = selectedUnit.gross_weight_kg;
      selectedUnit.gross_weight_kg = selectedOriginalWeight + 200;
      selectedUnit.version += 1;
      const selectedOkRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${selectedPlan.id}/containers/${encodeURIComponent(selectedCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(selectedOkRes.statusCode).toBe(200);
      expect(selectedOkRes.payload).toContain('SmartPack 装柜作业指导书');
      selectedUnit.gross_weight_kg = selectedOriginalWeight;
      selectedUnit.version -= 1;
      candidateUnit.gross_weight_kg = originalWeight;
      candidateUnit.version -= 1;

      // 2. Route rule change also makes the unselected candidate stale.
      for (const rule of oceanRules) {
        rule.maxCogEccentricMm = 5;
      }
      const staleRuleRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(candidateCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(staleRuleRes.statusCode).toBe(409);
      expect(staleRuleRes.json().error.code).toBe('STALE_PLAN_INPUTS');
      const selectedStillOk = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${selectedPlan.id}/containers/${encodeURIComponent(selectedCtn.id)}/steps.csv`,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
      expect(selectedStillOk.statusCode).toBe(200);
      expect(plans.find((p) => p.id === selectedPlan.id)?.plan_status).toBe('SELECTED');
    } finally {
      await app.close();
    }
  }, 20_000);

  it('blocks candidate steps.csv after lowering the FLOOR_LOAD limit or changing bracing rule hints (R6-P0-1)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const {
      pool,
      plans,
      containerSpecs,
      oceanRules,
      loadingRule,
      readyOrder,
    } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const candidate =
        solvedPlans.find((p) => p.containers[0]?.placements.length && p.unplacedCount === 0) ??
        solvedPlans.find((p) => p.containers[0]?.placements.length)!;
      expect(candidate).toBeDefined();
      const storedPlan = plans.find((p) => p.id === candidate.id)!;
      const ctn = (storedPlan.containers_json as SolvedContainer[])[0];
      const stepsUrl = `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(ctn.id)}/steps.csv`;
      const headers = { authorization: `Bearer ${plannerToken}` };

      // Control: unchanged inputs export normally.
      const okRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(okRes.statusCode).toBe(200);

      // 1) Lower the container floor-load limit below the snapshot's peak load.
      const spec = containerSpecs.find((s) => s.code === ctn.containerCode)!;
      expect(spec).toBeDefined();
      const originalLimit = spec.unitLengthLoadKgPerM;
      spec.unitLengthLoadKgPerM = Math.max(1, Math.floor(ctn.checks.floorPeakKgPerM) - 1);
      const floorRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(floorRes.statusCode).toBe(409);
      expect(floorRes.json().error.code).toBe('STALE_PLAN_INPUTS');
      expect(JSON.stringify(floorRes.json().error.details.currentHardFailures)).toContain('FLOOR_LOAD');
      spec.unitLengthLoadKgPerM = originalLimit;

      // 2) Route wood packaging notice change alters dynamic bracing/handling notes.
      const originalNotices = oceanRules.map((rule) => rule.ippcWoodNotice);
      for (const rule of oceanRules) rule.ippcWoodNotice = `${rule.ippcWoodNotice}（更新木质包装提示）`;
      const noticeRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(noticeRes.statusCode).toBe(409);
      expect(noticeRes.json().error.code).toBe('STALE_PLAN_INPUTS');
      expect(JSON.stringify(noticeRes.json().error.details)).toContain('加固与作业提示');
      oceanRules.forEach((rule, idx) => {
        rule.ippcWoodNotice = originalNotices[idx];
      });

      // 3) voidBraceWarnMm change alters gap-bracing suggestions.
      const originalVoidBraceWarnMm = loadingRule.voidBraceWarnMm;
      const hasGapWarning = ctn.checks.braceSuggestions.some(
        (suggestion) => suggestion.includes('空隙') || suggestion.includes('留白'),
      );
      loadingRule.voidBraceWarnMm = hasGapWarning ? 1_000_000 : 0;
      const braceRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(braceRes.statusCode).toBe(409);
      expect(braceRes.json().error.code).toBe('STALE_PLAN_INPUTS');
      expect(JSON.stringify(braceRes.json().error.details)).toContain('加固与作业提示');
      loadingRule.voidBraceWarnMm = originalVoidBraceWarnMm;

      const restoredRes = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(restoredRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('shares server job-output eligibility between browser formal print and steps.csv after pallet weight, rule or container type changes (R7-P0-1)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const {
      pool,
      plans,
      units,
      containerSpecs,
      oceanRules,
      readyOrder,
    } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    const originalCogLimits = oceanRules.map((rule) => rule.maxCogEccentricMm);
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      // Mirror the review scenario: 1,000 kg/m floor limit with a 300 kg pallet recorded in
      // the candidate snapshot, then the pallet row is raised to 1,200 kg (1,200 kg/m).
      // Conservative floor-load sliding windows keep the seed-like dense layout under 1,000 kg/m
      // only at low pallet weights; the qualification scenario uses integers to exercise both
      // input freshness and the floor failure after the weight increase.
      for (const spec of containerSpecs) spec.unitLengthLoadKgPerM = 1000;
      // Other route tests may have tightened shared seed rules; keep a COG limit that lets
      // the solver produce a clean candidate for this qualification scenario.
      for (const rule of oceanRules) rule.maxCogEccentricMm = 600;
      for (const unit of units.filter((u) => u.order_id === readyOrder.id)) {
        unit.gross_weight_kg = 80;
      }
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const candidate =
        solvedPlans.find(
          (p) =>
            p.containers[0]?.placements.length &&
            p.unplacedCount === 0 &&
            p.containers.every((c) => getHardConstraintFailures(c.checks).length === 0),
        ) ??
        solvedPlans.find((p) => p.containers[0]?.placements.length && p.unplacedCount === 0) ??
        solvedPlans.find((p) => p.containers[0]?.placements.length)!;
      expect(candidate).toBeDefined();
      const storedPlan = plans.find((p) => p.id === candidate.id)!;
      const ctn = (storedPlan.containers_json as SolvedContainer[])[0];
      const placement = ctn.placements[0];
      const headers = { authorization: `Bearer ${plannerToken}` };
      const stepsUrl = `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(ctn.id)}/steps.csv`;
      const version = candidate.version ?? 1;
      const qualUrl = `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(
        ctn.id,
      )}/job-output-qualification?version=${version}`;

      // Control: unchanged inputs are eligible for both browser formal print and CSV.
      const okCsv = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(okCsv.statusCode).toBe(200);
      const okVerdictRes = await app.inject({ method: 'GET', url: qualUrl, headers });
      expect(okVerdictRes.statusCode).toBe(200);
      const okEligibility = okVerdictRes.json().eligibility;
      expect(okEligibility.eligible).toBe(true);
      expect(okEligibility.planVersion).toBe(version);
      expect(okEligibility.versionMatch).toBe(true);

      // A malformed / missing plan version is rejected rather than silently qualifying another version.
      const badVersion = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(ctn.id)}/job-output-qualification`,
        headers,
      });
      expect(badVersion.statusCode).toBe(400);

      // 1) Pallet weight changed 80 kg -> 1,200 kg (over the 1,000 kg/m floor limit).
      const placedUnit = units.find((u) => u.id === placement.unitId)!;
      placedUnit.gross_weight_kg = 1200;
      const weightCsv = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(weightCsv.statusCode).toBe(409);
      expect(weightCsv.json().error.code).toBe('STALE_PLAN_INPUTS');
      const weightVerdictRes = await app.inject({ method: 'GET', url: qualUrl, headers });
      expect(weightVerdictRes.statusCode).toBe(200);
      const weightEligibility = weightVerdictRes.json().eligibility;
      expect(weightEligibility.eligible).toBe(false);
      expect(weightEligibility.blockers[0].code).toBe(weightCsv.json().error.code);
      expect(weightEligibility.blockers[0].message).toBe(weightCsv.json().error.message);
      expect(weightEligibility.blockers[0].details.unitId).toBe(placedUnit.id);
      placedUnit.gross_weight_kg = 80;

      // 2) Rule input change (route wood-packaging notices) blocks both outputs with the same verdict.
      const originalNotices = oceanRules.map((rule) => rule.ippcWoodNotice);
      for (const rule of oceanRules) rule.ippcWoodNotice = `${rule.ippcWoodNotice}（更新木质包装提示）`;
      const ruleCsv = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(ruleCsv.statusCode).toBe(409);
      expect(ruleCsv.json().error.code).toBe('STALE_PLAN_INPUTS');
      const ruleVerdict = (await app.inject({ method: 'GET', url: qualUrl, headers })).json().eligibility;
      expect(ruleVerdict.eligible).toBe(false);
      expect(ruleVerdict.blockers[0].code).toBe('STALE_PLAN_INPUTS');
      expect(ruleVerdict.blockers[0].message).toBe(ruleCsv.json().error.message);
      oceanRules.forEach((rule, idx) => {
        rule.ippcWoodNotice = originalNotices[idx];
      });

      // 3) Container type removed from current master data blocks both outputs instead of
      // falling back to the candidate snapshot.
      const specIdx = containerSpecs.findIndex((spec) => spec.code === ctn.containerCode);
      expect(specIdx).toBeGreaterThanOrEqual(0);
      const [removedSpec] = containerSpecs.splice(specIdx, 1);
      const typeCsv = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(typeCsv.statusCode).toBe(400);
      expect(typeCsv.json().error.code).toBe('INVALID_CONTAINER_CODE');
      const typeVerdict = (await app.inject({ method: 'GET', url: qualUrl, headers })).json().eligibility;
      expect(typeVerdict.eligible).toBe(false);
      expect(typeVerdict.blockers[0].code).toBe('INVALID_CONTAINER_CODE');
      expect(typeVerdict.blockers[0].message).toBe(typeCsv.json().error.message);
      containerSpecs.splice(specIdx, 0, removedSpec);

      // 4) A stale browser plan version is refused with PLAN_VERSION_CONFLICT before any
      // master-input evaluation, so print can never claim eligibility for a different version.
      const staleVersionRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(
          ctn.id,
        )}/job-output-qualification?version=${version + 1}`,
        headers,
      });
      expect(staleVersionRes.statusCode).toBe(200);
      const staleEligibility = staleVersionRes.json().eligibility;
      expect(staleEligibility.eligible).toBe(false);
      expect(staleEligibility.versionMatch).toBe(false);
      expect(staleEligibility.blockers[0].code).toBe('PLAN_VERSION_CONFLICT');

      // Inputs restored: both formal print and CSV become eligible again.
      const restoredCsv = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(restoredCsv.statusCode).toBe(200);
      const restoredVerdict = (await app.inject({ method: 'GET', url: qualUrl, headers })).json().eligibility;
      expect(restoredVerdict.eligible).toBe(true);
    } finally {
      oceanRules.forEach((rule, idx) => {
        rule.maxCogEccentricMm = originalCogLimits[idx];
      });
      await app.close();
    }
  }, 20_000);

  it('re-verifies same-version print eligibility and blocks a container voided after preview opened (R8-P0-2)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, readyOrder } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const candidate =
        solvedPlans.find(
          (p) => p.containers.length >= 2 && p.unplacedCount === 0 && p.containers[0]?.placements.length,
        ) ??
        solvedPlans.find((p) => p.containers[0]?.placements.length && p.unplacedCount === 0) ??
        solvedPlans.find((p) => p.containers[0]?.placements.length)!;
      expect(candidate).toBeDefined();
      const storedPlan = plans.find((p) => p.id === candidate.id)!;
      const version = Number(storedPlan.version);
      const ctn = (storedPlan.containers_json as SolvedContainer[])[0];
      expect(ctn.placements.length).toBeGreaterThan(0);
      const qualUrl = `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(
        ctn.id,
      )}/job-output-qualification?version=${version}`;

      // Preview opens: same-version qualification is eligible and includes the printable snapshot.
      const previewRes = await app.inject({ method: 'GET', url: qualUrl, headers });
      expect(previewRes.statusCode).toBe(200);
      const preview = previewRes.json();
      expect(preview.eligibility.eligible).toBe(true);
      expect(preview.printData).not.toBeNull();
      expect(preview.printData.planId).toBe(candidate.id);
      expect(preview.printData.containerId).toBe(ctn.id);
      expect(preview.printData.planVersion).toBe(version);
      expect(preview.printData.orderNos).toEqual(storedPlan.order_nos);
      expect(preview.printData.container.id).toBe(ctn.id);
      expect(preview.printData.container.placements).toHaveLength(ctn.placements.length);

      // Another session voids the container after the preview opened (plan version advances).
      const voidRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${candidate.id}/void-containers`,
        headers,
        payload: { containerIds: [ctn.id], expectedVersion: version },
      });
      expect(voidRes.statusCode).toBe(200);
      expect(Number(voidRes.json().plan.version)).toBe(version + 1);

      // Actual print trigger re-fetches the same plan version and container: the now-stale
      // preview response is ineligible with no print payload, and CSV export is blocked too.
      const triggerRes = await app.inject({ method: 'GET', url: qualUrl, headers });
      expect(triggerRes.statusCode).toBe(200);
      const trigger = triggerRes.json();
      expect(trigger.eligibility.eligible).toBe(false);
      expect(trigger.eligibility.versionMatch).toBe(false);
      expect(trigger.eligibility.blockers[0].code).toBe('PLAN_VERSION_CONFLICT');
      expect(trigger.printData).toBeNull();
      const voidCsv = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(ctn.id)}/steps.csv`,
        headers,
      });
      expect(voidCsv.statusCode).toBe(409);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('blocks formal print re-verification when a pallet changes after preview opened (R8-P0-2)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, units, readyOrder } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const candidate =
        solvedPlans.find((p) => p.containers[0]?.placements.length && p.unplacedCount === 0) ??
        solvedPlans.find((p) => p.containers[0]?.placements.length)!;
      expect(candidate).toBeDefined();
      const storedPlan = plans.find((p) => p.id === candidate.id)!;
      const version = Number(storedPlan.version);
      const ctn = (storedPlan.containers_json as SolvedContainer[])[0];
      const placement = ctn.placements[0];
      const placedUnit = units.find((u) => u.id === placement.unitId)!;
      expect(placedUnit).toBeDefined();
      const qualUrl = `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(
        ctn.id,
      )}/job-output-qualification?version=${version}`;

      // Preview opens with a qualified print payload.
      const previewRes = await app.inject({ method: 'GET', url: qualUrl, headers });
      expect(previewRes.statusCode).toBe(200);
      const preview = previewRes.json();
      expect(preview.eligibility.eligible).toBe(true);
      expect(preview.printData).not.toBeNull();
      expect(preview.printData.containerId).toBe(ctn.id);

      // 改托: the pallet row changes after the preview opened.
      const originalWeight = placedUnit.gross_weight_kg;
      placedUnit.gross_weight_kg = originalWeight + 250;

      // Print trigger re-fetch at the same version returns the same server verdict as CSV.
      const changedRes = await app.inject({ method: 'GET', url: qualUrl, headers });
      expect(changedRes.statusCode).toBe(200);
      const changed = changedRes.json();
      expect(changed.eligibility.eligible).toBe(false);
      expect(changed.eligibility.versionMatch).toBe(true);
      expect(changed.eligibility.blockers[0].code).toBe('STALE_PLAN_INPUTS');
      expect(changed.printData).toBeNull();
      const changedCsv = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(ctn.id)}/steps.csv`,
        headers,
      });
      expect(changedCsv.statusCode).toBe(409);
      expect(changedCsv.json().error.code).toBe('STALE_PLAN_INPUTS');
      expect(changed.eligibility.blockers[0].message).toBe(changedCsv.json().error.message);

      // Restored pallet attributes make the same-version print package eligible again.
      placedUnit.gross_weight_kg = originalWeight;
      const restoredRes = await app.inject({ method: 'GET', url: qualUrl, headers });
      expect(restoredRes.statusCode).toBe(200);
      const restored = restoredRes.json();
      expect(restored.eligibility.eligible).toBe(true);
      expect(restored.printData?.containerId).toBe(ctn.id);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('blocks candidate output when yaw permission is revoked while layouts stay rotated, for square and non-square pallets (R8-P0-6)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const {
      pool,
      plans,
      units,
      orders: orderRows,
      containerSpecs,
      loadingRule,
      oceanRules,
      readyOrder,
    } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const candidate =
        solvedPlans.find((p) => p.containers[0]?.placements.length && p.unplacedCount === 0) ??
        solvedPlans.find((p) => p.containers[0]?.placements.length)!;
      expect(candidate).toBeDefined();
      const storedPlan = plans.find((p) => p.id === candidate.id)!;
      const ctn = (storedPlan.containers_json as SolvedContainer[])[0];
      const firstPlacement = ctn.placements[0];
      const unitRow = units.find((u) => u.id === firstPlacement.unitId)!;
      expect(unitRow).toBeDefined();
      const spec = containerSpecs.find((s) => s.code === ctn.containerCode)!;
      expect(spec).toBeDefined();
      const version = Number(candidate.version ?? 1);
      const stepsUrl = `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(ctn.id)}/steps.csv?lang=en`;
      const qualUrl = `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(
        ctn.id,
      )}/job-output-qualification?version=${version}`;

      const configureScenario = (params: {
        lengthMm: number;
        widthMm: number;
        rotated90: boolean;
        allowYaw90: boolean;
      }) => {
        unitRow.length_mm = params.lengthMm;
        unitRow.width_mm = params.widthMm;
        unitRow.height_mm = firstPlacement.sizeZMm;
        unitRow.gross_weight_kg = 300;
        unitRow.allow_yaw_90 = params.allowYaw90;
        unitRow.max_load_on_top_kg = firstPlacement.maxLoadOnTopKg ?? null;
        unitRow.is_hazmat = false;
        unitRow.hazmat_class = null;
        const sizeXMm = params.rotated90 ? params.widthMm : params.lengthMm;
        const sizeYMm = params.rotated90 ? params.lengthMm : params.widthMm;
        const synthetic = {
          ...firstPlacement,
          posXMm: Math.max(0, Math.round((spec.innerLengthMm - sizeXMm) / 2)),
          posYMm: Math.max(0, Math.round((spec.innerWidthMm - sizeYMm) / 2)),
          posZMm: 0,
          sizeXMm,
          sizeYMm,
          sizeZMm: unitRow.height_mm,
          rotated90: params.rotated90,
          layerNo: 1,
          grossWeightKg: unitRow.gross_weight_kg,
          isHazmat: false,
          hazmatClass: undefined,
        };
        ctn.placements = [synthetic];
        ctn.unitCount = 1;
        // Keep the stored container snapshot consistent with the synthetic layout so the
        // rejection is solely caused by the orientation permission change.
        const evalRes = evaluateContainer(
          ctn.placements,
          spec,
          loadingRule,
          SEED_REPACK_CONFIG,
          resolveOceanDestRuleForContainer({
            containerCode: ctn.containerCode,
            destRules: oceanRules,
            orders: orderRows.map((o) => ({
              id: o.id,
              destCountry: o.dest_country,
              shippingLine: o.shipping_line,
            })),
            placements: ctn.placements,
            fallbackOrderId: ctn.orderId,
            fallbackDestCountry: String(storedPlan.dest_country),
          }),
          Number(storedPlan.weighted_load_pct),
          storedPlan.strategy_snapshot_json as Parameters<typeof evaluateContainer>[6],
        );
        ctn.cargoWeightKg = evalRes.cargoWeightKg;
        ctn.usedVolumeM3 = evalRes.usedVolumeM3;
        ctn.volumeLoadPct = evalRes.volumeLoadPct;
        ctn.hasHazmat = evalRes.hasHazmat;
        ctn.checks = evalRes.checks;
      };

      // Square pallet: rotated dimensions equal the default orientation, so dimension-only
      // freshness checks used to pass after yaw permission was revoked.
      configureScenario({ lengthMm: 1000, widthMm: 1000, rotated90: true, allowYaw90: true });
      const squareAllowed = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(squareAllowed.statusCode).toBe(200);
      expect(squareAllowed.payload).toContain('Yaw 90 deg');

      unitRow.allow_yaw_90 = false;
      const squareBlocked = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(squareBlocked.statusCode).toBe(409);
      expect(squareBlocked.json().error.code).toBe('STALE_PLAN_INPUTS');
      expect(squareBlocked.json().error.message).toContain('不允许水平旋转 90°');
      const squareVerdict = (
        await app.inject({ method: 'GET', url: qualUrl, headers })
      ).json();
      expect(squareVerdict.eligibility.eligible).toBe(false);
      expect(squareVerdict.eligibility.blockers[0].code).toBe('STALE_PLAN_INPUTS');
      expect(squareVerdict.printData).toBeNull();

      // Unrotated control with yaw already revoked still exports normally.
      configureScenario({ lengthMm: 1000, widthMm: 1000, rotated90: false, allowYaw90: false });
      const squareUnrotated = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(squareUnrotated.statusCode).toBe(200);
      expect(squareUnrotated.payload).not.toContain('Yaw 90 deg');

      // Non-square pallet contrast: revoking yaw must block the rotated layout as well.
      configureScenario({ lengthMm: 1200, widthMm: 1000, rotated90: true, allowYaw90: true });
      const rectAllowed = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(rectAllowed.statusCode).toBe(200);
      expect(rectAllowed.payload).toContain('Yaw 90 deg');

      unitRow.allow_yaw_90 = false;
      const rectBlocked = await app.inject({ method: 'GET', url: stepsUrl, headers });
      expect(rectBlocked.statusCode).toBe(409);
      expect(rectBlocked.json().error.code).toBe('STALE_PLAN_INPUTS');
      const rectVerdict = (
        await app.inject({ method: 'GET', url: qualUrl, headers })
      ).json();
      expect(rectVerdict.eligibility.eligible).toBe(false);
      expect(rectVerdict.eligibility.blockers[0].code).toBe('STALE_PLAN_INPUTS');
    } finally {
      await app.close();
    }
  }, 20_000);

  it('rejects selecting or exporting a full-batch candidate after a pallet is added post-solve (R7-P0-2)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, orders, units, readyOrder } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const candidate =
        solvedPlans.find((p) => p.containers[0]?.placements.length && p.unplacedCount === 0) ??
        solvedPlans.find((p) => p.containers[0]?.placements.length)!;
      expect(candidate).toBeDefined();
      const storedPlan = plans.find((p) => p.id === candidate.id)!;
      const scope = (storedPlan.strategy_snapshot_json as Record<string, unknown>)
        .participationScope as { mode?: string; unitIds?: string[] } | undefined;
      expect(scope?.mode).toBe('FULL_ORDER');
      expect(scope?.unitIds).toEqual(
        units
          .filter((u) => u.order_id === readyOrder.id)
          .map((u) => u.id)
          .sort(),
      );
      const ctn = (storedPlan.containers_json as SolvedContainer[])[0];

      // Control: before the pallet addition the full-batch candidate is selectable
      // and exportable; the rejection below is caused solely by the new pallet.
      const okCsv = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(ctn.id)}/steps.csv`,
        headers,
      });
      expect(okCsv.statusCode).toBe(200);

      // A new pallet is added to the order after the candidate was persisted.
      units.push({
        id: `${orgId}:unit-added-r7p02`,
        order_id: readyOrder.id,
        order_no: readyOrder.orderNo,
        unit_code: 'PLT-ADD-R7P02',
        unit_name: '运行期新增托盘',
        part_summary: '运行期新增托盘',
        length_mm: 1200,
        width_mm: 1000,
        height_mm: 900,
        gross_weight_kg: 500,
        bearing_level: 'A',
        bearing_source: 'MANUAL',
        max_load_on_top_kg: null,
        allow_yaw_90: true,
        allow_side_lying: false,
        load_priority: 1,
        is_hazmat: false,
        hazmat_class: null,
        un_number: null,
        is_irregular: false,
        plan_status: 'UNPLANNED',
        current_plan_id: null,
        current_container_id: null,
        version: 1,
      });

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${candidate.id}/select`,
        headers,
        payload: { expectedVersion: candidate.version },
      });
      expect(selectRes.statusCode).toBe(409);
      expect(selectRes.json().error.code).toBe('STALE_PLAN_INPUTS');
      expect(plans.find((p) => p.id === candidate.id)).toMatchObject({
        plan_status: 'CANDIDATE',
        version: candidate.version,
      });
      expect(orders.find((o) => o.id === readyOrder.id)?.plan_status).not.toBe('SELECTED');

      const staleCsv = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(ctn.id)}/steps.csv`,
        headers,
      });
      expect(staleCsv.statusCode).toBe(409);
      expect(staleCsv.json().error.code).toBe('STALE_PLAN_INPUTS');

      const eligibilityRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(
          ctn.id,
        )}/job-output-qualification?version=${candidate.version}`,
        headers,
      });
      expect(eligibilityRes.statusCode).toBe(200);
      const eligibility = eligibilityRes.json().eligibility;
      expect(eligibility.eligible).toBe(false);
      expect(eligibility.blockers[0].code).toBe('STALE_PLAN_INPUTS');
      expect(eligibility.blockers[0].message).toBe(staleCsv.json().error.message);
    } finally {
      await app.close();
    }
  }, 20_000);

  it('keeps an explicit unitIds candidate selectable and exportable when an unselected pallet is added (R7-P0-2)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, units, readyOrder } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };
      const explicitUnit = units.find((u) => u.order_id === readyOrder.id)!;
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: {
          orderIds: [readyOrder.id],
          unitIds: [explicitUnit.id],
          strategy: DEFAULT_STRATEGY,
        },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      for (const plan of solvedPlans) {
        const stored = plans.find((p) => p.id === plan.id)!;
        const scope = (stored.strategy_snapshot_json as Record<string, unknown>)
          .participationScope as { mode?: string; unitIds?: string[] } | undefined;
        expect(scope).toEqual({ mode: 'EXPLICIT', unitIds: [explicitUnit.id] });
      }
      const candidate =
        solvedPlans.find((p) => p.containers[0]?.placements.length && p.unplacedCount === 0) ??
        solvedPlans.find((p) => p.containers[0]?.placements.length)!;
      expect(candidate).toBeDefined();
      const storedPlan = plans.find((p) => p.id === candidate.id)!;
      const ctn = (storedPlan.containers_json as SolvedContainer[])[0];

      // An extra pallet outside the explicit scope is added after solve.
      units.push({
        id: `${orgId}:unit-added-explicit-r7p02`,
        order_id: readyOrder.id,
        order_no: readyOrder.orderNo,
        unit_code: 'PLT-ADD-EXPLICIT-R7P02',
        unit_name: '显式范围外新增托盘',
        part_summary: '显式范围外新增托盘',
        length_mm: 1200,
        width_mm: 1000,
        height_mm: 900,
        gross_weight_kg: 500,
        bearing_level: 'A',
        bearing_source: 'MANUAL',
        max_load_on_top_kg: null,
        allow_yaw_90: true,
        allow_side_lying: false,
        load_priority: 1,
        is_hazmat: false,
        hazmat_class: null,
        un_number: null,
        is_irregular: false,
        plan_status: 'UNPLANNED',
        current_plan_id: null,
        current_container_id: null,
        version: 1,
      } as (typeof units)[number]);

      const csvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${candidate.id}/containers/${encodeURIComponent(ctn.id)}/steps.csv`,
        headers,
      });
      expect(csvRes.statusCode).toBe(200);

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${candidate.id}/select`,
        headers,
        payload: { expectedVersion: candidate.version },
      });
      expect(selectRes.statusCode).toBe(200);
      expect(selectRes.json().plan.planStatus).toBe('SELECTED');
    } finally {
      await app.close();
    }
  }, 20_000);

  it('enforces realtime pallet limit and refreshes full-order scope on order-level repack (R10-P1-1)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, units, versions, solveTasks, thresholds, readyOrder } =
      createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const plan = solvedPlans[0];
      expect(plan).toBeDefined();
      const initialVersion = plan.version!;
      const versionsBefore = versions.length;
      const tasksBefore = solveTasks.length;

      // Manager lowers the live per-solve pallet threshold after the candidate exists.
      thresholds.max_pallets_per_solve = 5;
      const limitedRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/repack-order`,
        headers,
        payload: { expectedVersion: initialVersion },
      });
      expect(limitedRes.statusCode).toBe(400);
      expect(limitedRes.json().error.code).toBe('PALLET_LIMIT_EXCEEDED');
      expect(plans.find((p) => p.id === plan.id)).toMatchObject({
        plan_status: 'CANDIDATE',
        version: initialVersion,
      });
      expect(versions).toHaveLength(versionsBefore);
      expect(solveTasks).toHaveLength(tasksBefore);
      expect(solveTasks.every((t) => t.status !== 'RUNNING')).toBe(true);

      // Restore the threshold and add a pallet to the order: full-order repack must cover
      // the new pallet and persist the refreshed scope with the new layout and version.
      thresholds.max_pallets_per_solve = 300;
      const addedUnitId = `${orgId}:unit-added-r10p11`;
      units.push({
        id: addedUnitId,
        order_id: readyOrder.id,
        order_no: readyOrder.orderNo,
        unit_code: 'PLT-ADD-R10P11',
        unit_name: '全量重排新增托盘',
        part_summary: '全量重排新增托盘',
        length_mm: 1200,
        width_mm: 1000,
        height_mm: 900,
        gross_weight_kg: 500,
        bearing_level: 'A',
        bearing_source: 'MANUAL',
        max_load_on_top_kg: null,
        allow_yaw_90: true,
        allow_side_lying: false,
        load_priority: 1,
        is_hazmat: false,
        hazmat_class: null,
        un_number: null,
        is_irregular: false,
        plan_status: 'UNPLANNED',
        current_plan_id: null,
        current_container_id: null,
        version: 1,
      });
      const repackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/repack-order`,
        headers,
        payload: { expectedVersion: initialVersion },
      });
      expect(repackRes.statusCode, repackRes.payload).toBe(200);
      const repacked = repackRes.json().plan as LoadingPlanCandidate;
      expect(repacked.version).toBe(initialVersion + 1);
      const resultIds = new Set([
        ...repacked.containers.flatMap((c) => c.placements.map((p) => p.unitId)),
        ...repacked.unplacedUnitIds,
      ]);
      const orderUnitIds = units
        .filter((u) => u.order_id === readyOrder.id)
        .map((u) => u.id)
        .sort();
      expect([...resultIds].sort()).toEqual(orderUnitIds);
      expect(resultIds.has(addedUnitId)).toBe(true);
      const stored = plans.find((p) => p.id === plan.id)!;
      const scope = (stored.strategy_snapshot_json as Record<string, unknown>)
        .participationScope as { mode?: string; unitIds?: string[] } | undefined;
      expect(scope).toEqual({ mode: 'FULL_ORDER', unitIds: orderUnitIds });
      expect(versions.filter((v) => v.plan_id === plan.id)).toHaveLength(2);
    } finally {
      await app.close();
    }
  }, 40_000);

  it('keeps explicit participation scope during order-level repack after new pallets are added (R10-P1-1)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, units, solveTasks, readyOrder } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };
      const explicitUnit = units.find((u) => u.order_id === readyOrder.id)!;
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: {
          orderIds: [readyOrder.id],
          unitIds: [explicitUnit.id],
          strategy: DEFAULT_STRATEGY,
        },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const plan = solvedPlans[0];
      expect(plan).toBeDefined();
      const initialVersion = plan.version!;
      const tasksBefore = solveTasks.length;

      // An out-of-scope pallet is added to the order after the explicit-scope candidate.
      const addedUnitId = `${orgId}:unit-added-explicit-r10p11`;
      units.push({
        id: addedUnitId,
        order_id: readyOrder.id,
        order_no: readyOrder.orderNo,
        unit_code: 'PLT-ADD-EXPLICIT-R10P11',
        unit_name: '显式范围外新增托盘',
        part_summary: '显式范围外新增托盘',
        length_mm: 1200,
        width_mm: 1000,
        height_mm: 900,
        gross_weight_kg: 500,
        bearing_level: 'A',
        bearing_source: 'MANUAL',
        max_load_on_top_kg: null,
        allow_yaw_90: true,
        allow_side_lying: false,
        load_priority: 1,
        is_hazmat: false,
        hazmat_class: null,
        un_number: null,
        is_irregular: false,
        plan_status: 'UNPLANNED',
        current_plan_id: null,
        current_container_id: null,
        version: 1,
      } as (typeof units)[number]);

      const repackRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/repack-order`,
        headers,
        payload: { expectedVersion: initialVersion },
      });
      expect(repackRes.statusCode).toBe(200);
      const repacked = repackRes.json().plan as LoadingPlanCandidate;
      expect(repacked.version).toBe(initialVersion + 1);
      expect(solveTasks).toHaveLength(tasksBefore + 1);
      const resultIds = [
        ...new Set([
          ...repacked.containers.flatMap((c) => c.placements.map((p) => p.unitId)),
          ...repacked.unplacedUnitIds,
        ]),
      ];
      expect(resultIds).toEqual([explicitUnit.id]);
      expect(repacked.unplacedUnitIds).not.toContain(addedUnitId);
      const stored = plans.find((p) => p.id === plan.id)!;
      const scope = (stored.strategy_snapshot_json as Record<string, unknown>)
        .participationScope as { mode?: string; unitIds?: string[] } | undefined;
      expect(scope).toEqual({ mode: 'EXPLICIT', unitIds: [explicitUnit.id] });

      // The explicit-scope plan stays selectable even though an out-of-scope pallet exists.
      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${plan.id}/select`,
        headers,
        payload: { expectedVersion: repacked.version },
      });
      expect(selectRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  }, 30_000);

  it('keeps selected and partially-voided operational plans exportable after lowering the same-code container door height (R6-P0-3)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, units, containerSpecs, readyOrder } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };

      // Raise one participating pallet to 1,300 mm so it only clears the original door
      // height (2,280 / 2,585 mm) but not the later-lowered 1,200 mm master value.
      const tallUnit = units.find((u) => u.order_id === readyOrder.id)!;
      tallUnit.height_mm = 1300;
      const tallUnitId = tallUnit.id;

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const selectable =
        solvedPlans.find(
          (p) =>
            p.unplacedCount === 0 &&
            p.containers.length >= 2 &&
            p.containers.some((c) => c.placements.some((pl) => pl.unitId === tallUnitId)),
        ) ??
        solvedPlans.find(
          (p) =>
            p.unplacedCount === 0 &&
            p.containers.some((c) => c.placements.some((pl) => pl.unitId === tallUnitId)),
        )!;
      expect(selectable).toBeDefined();

      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectable.id}/select`,
        headers,
        payload: { expectedVersion: selectable.version },
      });
      expect(selectRes.statusCode).toBe(200);
      const selectedPlan = selectRes.json().plan as LoadingPlanCandidate;
      const tallContainer = selectedPlan.containers.find((c) =>
        c.placements.some((pl) => pl.unitId === tallUnitId),
      )!;
      expect(tallContainer.placements.find((pl) => pl.unitId === tallUnitId)?.sizeZMm).toBe(1300);

      // Frozen snapshot is persisted alongside strategy switches on the stored plan.
      const storedSelected = plans.find((p) => p.id === selectedPlan.id)!;
      const frozen = (storedSelected.strategy_snapshot_json as Record<string, unknown>)
        .operationalSnapshot as { schemaVersion?: number; containerSpecs?: unknown[] } | undefined;
      expect(frozen?.schemaVersion).toBe(1);
      expect(Array.isArray(frozen?.containerSpecs)).toBe(true);

      // Lower the current same-code door height to 1,200 mm for every used container code.
      for (const container of selectedPlan.containers) {
        const spec = containerSpecs.find((s) => s.code === container.containerCode)!;
        spec.doorHeightMm = 1200;
      }

      // Selected operational plan still exports from its frozen selection snapshot.
      const selectedCsv = await app.inject({
        method: 'GET',
        url: `/api/v1/plans/${selectedPlan.id}/containers/${encodeURIComponent(tallContainer.id)}/steps.csv`,
        headers,
      });
      expect(selectedCsv.statusCode).toBe(200);
      expect(selectedCsv.payload).toContain('SmartPack 装柜作业指导书');
      expect(selectedCsv.payload).toContain(tallContainer.placements.find((pl) => pl.unitId === tallUnitId)!.unitCode);

      // Partially void another container while operational occupancy remains: the
      // remaining effective container still exports from the frozen snapshot.
      const otherContainer = selectedPlan.containers.find((c) => c.id !== tallContainer.id);
      if (otherContainer) {
        const voidRes = await app.inject({
          method: 'POST',
          url: `/api/v1/plans/${selectedPlan.id}/void-containers`,
          headers,
          payload: { containerIds: [otherContainer.id], expectedVersion: selectedPlan.version },
        });
        expect(voidRes.statusCode).toBe(200);
        const partial = voidRes.json().plan as LoadingPlanCandidate;
        expect(partial.planStatus).toBe('PARTIAL_VOID');
        const partialCsv = await app.inject({
          method: 'GET',
          url: `/api/v1/plans/${selectedPlan.id}/containers/${encodeURIComponent(tallContainer.id)}/steps.csv`,
          headers,
        });
        expect(partialCsv.statusCode).toBe(200);
        expect(partialCsv.payload).toContain('SmartPack 装柜作业指导书');
      }
    } finally {
      await app.close();
    }
  }, 20_000);

  it('blocks legacy selected records without operationalSnapshot and supports explicit selection revalidation (R7-P0-3)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, units, containerSpecs, readyOrder, versions } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };

      const tallUnit = units.find((u) => u.order_id === readyOrder.id)!;
      tallUnit.height_mm = 1300;
      const tallUnitId = tallUnit.id;

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const selectable =
        solvedPlans.find(
          (p) =>
            p.unplacedCount === 0 &&
            p.containers.some((c) => c.placements.some((pl) => pl.unitId === tallUnitId)),
        )!;
      expect(selectable).toBeDefined();
      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectable.id}/select`,
        headers,
        payload: { expectedVersion: selectable.version },
      });
      expect(selectRes.statusCode).toBe(200);
      const selectedPlan = selectRes.json().plan as LoadingPlanCandidate;
      const tallContainer = selectedPlan.containers.find((c) =>
        c.placements.some((pl) => pl.unitId === tallUnitId),
      )!;
      expect(tallContainer.placements.find((pl) => pl.unitId === tallUnitId)?.sizeZMm).toBe(1300);

      // Simulate a legacy selected record persisted before operationalSnapshot existed.
      const storedSelected = plans.find((p) => p.id === selectedPlan.id)!;
      const legacySnapshot = { ...(storedSelected.strategy_snapshot_json as Record<string, unknown>) };
      delete legacySnapshot.operationalSnapshot;
      storedSelected.strategy_snapshot_json = legacySnapshot;
      const legacyVersion = Number(storedSelected.version);

      const qualificationUrl = (planId: string, containerId: string, version: number) =>
        `/api/v1/plans/${planId}/containers/${encodeURIComponent(containerId)}/job-output-qualification?version=${version}`;
      const csvUrl = (planId: string, containerId: string) =>
        `/api/v1/plans/${planId}/containers/${encodeURIComponent(containerId)}/steps.csv`;

      // Even with the original door height, legacy records must not silently fall back to
      // current master data: both CSV and print eligibility return the same explicit blocker.
      const legacyCsv = await app.inject({
        method: 'GET',
        url: csvUrl(selectedPlan.id, tallContainer.id),
        headers,
      });
      expect(legacyCsv.statusCode).toBe(409);
      expect(legacyCsv.json().error.code).toBe('SELECTION_SNAPSHOT_MISSING');
      const legacyEligibilityRes = await app.inject({
        method: 'GET',
        url: qualificationUrl(selectedPlan.id, tallContainer.id, legacyVersion),
        headers,
      });
      expect(legacyEligibilityRes.statusCode).toBe(200);
      const legacyEligibility = legacyEligibilityRes.json().eligibility;
      expect(legacyEligibility.eligible).toBe(false);
      expect(legacyEligibility.operationalSelected).toBe(true);
      expect(legacyEligibility.blockers[0].code).toBe('SELECTION_SNAPSHOT_MISSING');
      expect(legacyEligibility.blockers[0].message).toBe(legacyCsv.json().error.message);

      // Lower the same-code door height below the pallet height: revalidation cannot pass.
      const originalDoorHeightMm = containerSpecs.find((s) => s.code === tallContainer.containerCode)!.doorHeightMm;
      for (const container of selectedPlan.containers) {
        const spec = containerSpecs.find((s) => s.code === container.containerCode)!;
        spec.doorHeightMm = 1200;
      }
      const conflictRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectedPlan.id}/revalidate-selection`,
        headers,
        payload: { expectedVersion: legacyVersion + 5 },
      });
      expect(conflictRes.statusCode).toBe(409);
      expect(conflictRes.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');

      const failedRevalidate = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectedPlan.id}/revalidate-selection`,
        headers,
        payload: { expectedVersion: legacyVersion },
      });
      expect(failedRevalidate.statusCode).toBe(422);
      expect(['PHYSICAL_VALIDATION_FAILED', 'HARD_CONSTRAINT_FAILED']).toContain(
        failedRevalidate.json().error.code,
      );
      expect(Number(storedSelected.version)).toBe(legacyVersion);
      expect(storedSelected.plan_status).toBe('SELECTED');
      expect(
        (storedSelected.strategy_snapshot_json as Record<string, unknown>).operationalSnapshot,
      ).toBeUndefined();

      // Restore the master spec: explicit selection revalidation freezes a verifiable snapshot.
      const restoredSpec = containerSpecs.find((s) => s.code === tallContainer.containerCode)!;
      restoredSpec.doorHeightMm = originalDoorHeightMm;
      const versionsBefore = versions.filter((v) => v.plan_id === selectedPlan.id).length;
      const revalidateRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectedPlan.id}/revalidate-selection`,
        headers,
        payload: { expectedVersion: legacyVersion },
      });
      expect(revalidateRes.statusCode).toBe(200);
      const revalidated = revalidateRes.json().plan as LoadingPlanCandidate;
      expect(revalidated.planStatus).toBe('SELECTED');
      expect(revalidated.version).toBe(legacyVersion + 1);
      const revalidatedFrozen = (
        revalidated.strategySnapshot as unknown as Record<string, unknown>
      ).operationalSnapshot as
        | { containerSpecs?: Array<{ code: string; doorHeightMm: number }>; units?: unknown[] }
        | undefined;
      expect(revalidatedFrozen?.containerSpecs?.find((s) => s.code === tallContainer.containerCode)?.doorHeightMm).toBe(
        originalDoorHeightMm,
      );
      expect(revalidatedFrozen?.units?.length).toBeGreaterThan(0);
      expect(
        revalidated.containers
          .find((c) => c.id === tallContainer.id)!
          .placements.find((pl) => pl.unitId === tallUnitId)?.sizeZMm,
      ).toBe(1300);
      expect(Number(storedSelected.version)).toBe(legacyVersion + 1);
      expect(
        (storedSelected.strategy_snapshot_json as Record<string, unknown>).operationalSnapshot,
      ).toBeDefined();
      expect(versions.filter((v) => v.plan_id === selectedPlan.id).length).toBe(versionsBefore + 1);

      // Lower the door again after freezing: the frozen snapshot keeps formal output working.
      restoredSpec.doorHeightMm = 1200;
      const postFreezeCsv = await app.inject({
        method: 'GET',
        url: csvUrl(selectedPlan.id, tallContainer.id),
        headers,
      });
      expect(postFreezeCsv.statusCode).toBe(200);
      expect(postFreezeCsv.payload).toContain('SmartPack 装柜作业指导书');
      const postFreezeEligibilityRes = await app.inject({
        method: 'GET',
        url: qualificationUrl(selectedPlan.id, tallContainer.id, legacyVersion + 1),
        headers,
      });
      expect(postFreezeEligibilityRes.statusCode).toBe(200);
      expect(postFreezeEligibilityRes.json().eligibility.eligible).toBe(true);
      restoredSpec.doorHeightMm = originalDoorHeightMm;
    } finally {
      await app.close();
    }
  }, 20_000);

  it('rejects export of selected and partially-voided legacy snapshots whose old floor-load formula understated an overload (R8-P0-4)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const { pool, plans, readyOrder } = createPlansTestPool(users);
    const app = await buildApp({
      env,
      pool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const plannerToken = await signAccessToken(
        { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: 'planner_aion' },
        env.JWT_SECRET,
      );
      const headers = { authorization: `Bearer ${plannerToken}` };

      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers,
        payload: { orderIds: [readyOrder.id], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const solvedPlans = solveRes.json().plans as LoadingPlanCandidate[];
      const selectable = solvedPlans.find(
        (p) => p.unplacedCount === 0 && p.containers.some((c) => c.placements.length > 0),
      );
      expect(selectable).toBeDefined();
      const selectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectable!.id}/select`,
        headers,
        payload: { expectedVersion: selectable!.version },
      });
      expect(selectRes.statusCode).toBe(200);
      const selectedPlan = selectRes.json().plan as LoadingPlanCandidate;
      const storedSelected = plans.find((p) => p.id === selectedPlan.id)!;
      const strategySnapshot = storedSelected.strategy_snapshot_json as Record<string, unknown>;
      const frozenSnapshot = strategySnapshot.operationalSnapshot as {
        containerSpecs: ContainerTypeSpec[];
        loadingRule: LoadingRuleConfig;
        repackConfig: typeof SEED_REPACK_CONFIG;
        oceanRules: OceanDestRule[];
        orders: Array<{ id: string; destCountry: string; shippingLine: string }>;
        units: LoadingUnit[];
      };
      expect(frozenSnapshot).toBeDefined();
      const activeSelected = selectedPlan.containers.find((c) => c.placements.length > 0)!;
      const spec = frozenSnapshot.containerSpecs.find((s) => s.code === activeSelected.containerCode)!;
      expect(spec).toBeDefined();

      const makeFrozenUnit = (
        id: string,
        unitCode: string,
        sizeXMm: number,
        sizeYMm: number,
        heightMm: number,
        grossWeightKg: number,
        bearingLevel: 'A' | 'B',
        maxLoadOnTopKg: number,
      ): LoadingUnit => ({
        id,
        orderId: readyOrder.id,
        orderNo: readyOrder.orderNo,
        unitCode,
        unitName: unitCode,
        partSummary: unitCode,
        lengthMm: sizeXMm,
        widthMm: sizeYMm,
        heightMm,
        grossWeightKg,
        bearingLevel,
        bearingSource: 'MANUAL',
        maxLoadOnTopKg,
        allowYaw90: false,
        allowSideLying: false,
        loadPriority: 1,
        isHazmat: false,
        isIrregular: false,
        planStatus: 'PLANNED',
      });
      const bottomUnit = makeFrozenUnit(
        `${readyOrder.id}:r8p04-bottom`,
        'PLT-R8P04-BOTTOM',
        1000,
        1000,
        900,
        3500,
        'A',
        5000,
      );
      const topUnit = makeFrozenUnit(
        `${readyOrder.id}:r8p04-top`,
        'PLT-R8P04-TOP',
        1100,
        1000,
        900,
        1090,
        'B',
        1000,
      );
      // Old formula (naive per-item spreading) gave 4,490.91 kg/m PASS; the current
      // support-transferred floor-load algorithm gives 4,590 kg/m > 4,500 kg/m FAIL.
      // Positioned at the container center so every other hard constraint passes.
      const placements = [
        {
          unitId: bottomUnit.id,
          unitCode: bottomUnit.unitCode,
          unitName: bottomUnit.unitName,
          partSummary: bottomUnit.partSummary,
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          loadStepNo: 1,
          posXMm: 2449,
          posYMm: 676,
          posZMm: 0,
          sizeXMm: 1000,
          sizeYMm: 1000,
          sizeZMm: 900,
          rotated90: false,
          layerNo: 1,
          grossWeightKg: 3500,
          bearingLevel: 'A' as const,
          maxLoadOnTopKg: 5000,
          isHazmat: false,
        },
        {
          unitId: topUnit.id,
          unitCode: topUnit.unitCode,
          unitName: topUnit.unitName,
          partSummary: topUnit.partSummary,
          orderId: readyOrder.id,
          orderNo: readyOrder.orderNo,
          loadStepNo: 2,
          posXMm: 2449,
          posYMm: 676,
          posZMm: 900,
          sizeXMm: 1100,
          sizeYMm: 1000,
          sizeZMm: 900,
          rotated90: false,
          layerNo: 2,
          grossWeightKg: 1090,
          bearingLevel: 'B' as const,
          maxLoadOnTopKg: 1000,
          isHazmat: false,
        },
      ];
      const currentEval = evaluateContainer(
        placements,
        spec,
        frozenSnapshot.loadingRule,
        frozenSnapshot.repackConfig,
      );
      expect(currentEval.checks.floorPeakKgPerM).toBe(4590);
      const legacyChecks = {
        ...currentEval.checks,
        floorPeakKgPerM: 4490.91,
        items: currentEval.checks.items.map((item) =>
          item.code === 'FLOOR_LOAD'
            ? { ...item, actualText: '4,490.91 kg/m', status: 'PASS' as const }
            : item,
        ),
      };
      expect(legacyChecks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('PASS');
      const legacyContainer: SolvedContainer = {
        ...activeSelected,
        containerSeq: 1,
        containerCode: spec.code,
        status: 'WAIT_OP',
        placements,
        unitCount: placements.length,
        cargoWeightKg: currentEval.cargoWeightKg,
        volumeLoadPct: currentEval.volumeLoadPct,
        usedVolumeM3: currentEval.usedVolumeM3,
        hasHazmat: false,
        checks: legacyChecks,
      };
      (storedSelected.strategy_snapshot_json as Record<string, unknown>).operationalSnapshot = {
        ...frozenSnapshot,
        units: [bottomUnit, topUnit],
      };
      storedSelected.containers_json = [legacyContainer];
      storedSelected.unplaced_count = 0;
      storedSelected.unplaced_unit_ids = [];
      const csvUrl = `/api/v1/plans/${selectedPlan.id}/containers/${encodeURIComponent(legacyContainer.id)}/steps.csv`;
      const qualUrl = (version: number) =>
        `/api/v1/plans/${selectedPlan.id}/containers/${encodeURIComponent(
          legacyContainer.id,
        )}/job-output-qualification?version=${version}`;

      // 1) Selected snapshot: stored legacy checks still say PASS, but current-algorithm
      // hard-constraint re-evaluation rejects formal CSV and browser print eligibility.
      const selectedVersion = Number(storedSelected.version);
      const selectedRejected = await app.inject({ method: 'GET', url: csvUrl, headers });
      expect(selectedRejected.statusCode).toBe(422);
      expect(selectedRejected.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(selectedRejected.json().error.details.currentAlgorithmRecheck).toBe(true);
      expect(
        (selectedRejected.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toContain('FLOOR_LOAD');
      const selectedVerdictRes = await app.inject({
        method: 'GET',
        url: qualUrl(selectedVersion),
        headers,
      });
      expect(selectedVerdictRes.statusCode).toBe(200);
      const selectedVerdict = selectedVerdictRes.json();
      expect(selectedVerdict.eligibility.eligible).toBe(false);
      expect(selectedVerdict.eligibility.operationalSelected).toBe(true);
      expect(selectedVerdict.eligibility.blockers[0].code).toBe('HARD_CONSTRAINT_FAILED');
      expect(selectedVerdict.printData).toBeNull();

      // 2) Partially-voided snapshot: voiding one sibling container keeps the remaining
      // legacy overloaded container blocked from export.
      const voidContainer: SolvedContainer = {
        ...legacyContainer,
        id: `${legacyContainer.id}-to-void`,
        containerSeq: 2,
        placements: [
          {
            ...placements[0],
            unitId: `${readyOrder.id}:r8p04-void`,
            unitCode: 'PLT-R8P04-VOID',
            unitName: 'PLT-R8P04-VOID',
            partSummary: 'PLT-R8P04-VOID',
          },
        ],
        unitCount: 1,
      };
      storedSelected.containers_json = [legacyContainer, voidContainer];
      const voidRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plans/${selectedPlan.id}/void-containers`,
        headers,
        payload: { containerIds: [voidContainer.id], expectedVersion: selectedVersion },
      });
      expect(voidRes.statusCode).toBe(200);
      expect(voidRes.json().plan.planStatus).toBe('PARTIAL_VOID');

      const partialVersion = Number(storedSelected.version);
      const partialRejected = await app.inject({ method: 'GET', url: csvUrl, headers });
      expect(partialRejected.statusCode).toBe(422);
      expect(partialRejected.json().error.code).toBe('HARD_CONSTRAINT_FAILED');
      expect(
        (partialRejected.json().error.details.failures as Array<{ code: string }>).map((f) => f.code),
      ).toContain('FLOOR_LOAD');
      const partialVerdictRes = await app.inject({
        method: 'GET',
        url: qualUrl(partialVersion),
        headers,
      });
      expect(partialVerdictRes.statusCode).toBe(200);
      const partialVerdict = partialVerdictRes.json();
      expect(partialVerdict.eligibility.eligible).toBe(false);
      expect(partialVerdict.eligibility.operationalSelected).toBe(true);
      expect(partialVerdict.eligibility.blockers[0].code).toBe('HARD_CONSTRAINT_FAILED');
      expect(partialVerdict.printData).toBeNull();
    } finally {
      await app.close();
    }
  }, 20_000);
});

describe('server canonical ordering is independent of host locale (P3-5)', () => {
  const samples = ['a', 'B', 'z', 'Z', 'ä', 'é', '中', '10', '2', '_', '-', 'AION', 'aion', 'a_b', 'aB'];

  it('compares strings by code unit, matching JS default sort and disagreeing with locale collators', () => {
    const expected = [...samples].sort();
    expect([...samples].sort(compareCodeUnits)).toEqual(expected);
    expect(compareCodeUnits('same', 'same')).toBe(0);
    expect(compareCodeUnits('a', 'b')).toBe(-1);
    expect(compareCodeUnits('b', 'a')).toBe(1);

    // Locale collators reorder these samples relative to code-unit order, so the test distinguishes the two.
    expect(new Intl.Collator('de').compare('z', 'ä')).toBeGreaterThan(0);
    expect(compareCodeUnits('z', 'ä')).toBeLessThan(0);
    expect(new Intl.Collator('en').compare('a', 'B')).toBeLessThan(0);
    expect(compareCodeUnits('a', 'B')).toBeGreaterThan(0);
    expect(new Intl.Collator('tr').compare('a', 'B')).toBeLessThan(0);
    expect(compareCodeUnits('a', 'B')).toBeGreaterThan(0);
  });

  it('keeps canonicalJson and masterInputsFingerprint identical when the host localeCompare changes', () => {
    const value = { z: 1, a: { y: 2, ä: 4, B: 3, 中: 5 }, M: [{ b: 1, a: 2 }] };
    const master = {
      containerSpecs: [...SEED_CONTAINERS].reverse(),
      oceanRules: [...SEED_OCEAN_RULES].reverse(),
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    };
    const baselineJson = canonicalJson(value);
    const baselineFingerprint = masterInputsFingerprint(master);
    expect(baselineJson).toBe('{"M":[{"a":2,"b":1}],"a":{"B":3,"y":2,"ä":4,"中":5},"z":1}');

    // Input order must not affect the canonical output: specs and rules are sorted by code unit.
    expect(
      masterInputsFingerprint({
        ...master,
        containerSpecs: [...master.containerSpecs].reverse(),
        oceanRules: [...master.oceanRules].reverse(),
      }),
    ).toBe(baselineFingerprint);

    // Different host locales: reversed localeCompare and a throwing localeCompare must not affect ordering.
    const original = String.prototype.localeCompare;
    try {
      String.prototype.localeCompare = function (this: string, that: string) {
        return original.call(that, this);
      } as typeof String.prototype.localeCompare;
      expect(canonicalJson(value)).toBe(baselineJson);
      expect(masterInputsFingerprint(master)).toBe(baselineFingerprint);
      expect([...samples].sort(compareCodeUnits)).toEqual([...samples].sort());

      String.prototype.localeCompare = (() => {
        throw new Error('host localeCompare must not be used by canonical ordering');
      }) as typeof String.prototype.localeCompare;
      expect(canonicalJson(value)).toBe(baselineJson);
      expect(masterInputsFingerprint(master)).toBe(baselineFingerprint);
    } finally {
      String.prototype.localeCompare = original;
    }
  });
});
