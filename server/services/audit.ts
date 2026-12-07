import type { DbClient } from '../db/pool';

export async function recordAuditLog(
  client: DbClient,
  params: {
    organizationId: string;
    actorUserId: string | null;
    actorUsername: string;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    summary: string;
    payload?: Record<string, unknown>;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (
       organization_id, actor_user_id, actor_username,
       action, resource_type, resource_id, summary, payload_json
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      params.organizationId,
      params.actorUserId,
      params.actorUsername,
      params.action,
      params.resourceType,
      params.resourceId ?? null,
      params.summary,
      JSON.stringify(params.payload ?? {}),
    ],
  );
}
