import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_PARTS,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import { loadEnv, type AppEnv } from '../config/env';
import { createPool, withTenantTx, withTx, type DbPool } from './pool';

export function hashScryptPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(`scrypt$${salt}$${derivedKey.toString('hex')}`);
    });
  });
}

export async function runInitialSeed(
  pool: DbPool,
  env: AppEnv,
): Promise<{ organizationId: string; adminCreated: boolean }> {
  const orgId = await withTx(pool, async (client) => {
    await client.query(
      `INSERT INTO organizations (code, name, status)
       VALUES ($1, $2, 'ACTIVE')
       ON CONFLICT (code) DO NOTHING`,
      [env.DEFAULT_ORG_CODE, env.DEFAULT_ORG_NAME],
    );
    const orgRes = await client.query<{ id: string }>(
      'SELECT id FROM organizations WHERE code = $1',
      [env.DEFAULT_ORG_CODE],
    );
    if (orgRes.rows.length === 0) {
      throw new Error(`Failed to initialize default organization: ${env.DEFAULT_ORG_CODE}`);
    }
    return orgRes.rows[0].id;
  });

  const adminPasswordHash = await hashScryptPassword(env.DEFAULT_ADMIN_PASSWORD);

  const adminCreated = await withTenantTx(pool, orgId, async (client) => {
    await client.query(
      `INSERT INTO system_thresholds (organization_id)
       VALUES ($1)
       ON CONFLICT (organization_id) DO NOTHING`,
      [orgId],
    );

    const existingAdmin = await client.query<{ id: string }>(
      "SELECT id FROM users WHERE organization_id = $1 AND role_code = 'BIZ_ADMIN' LIMIT 1",
      [orgId],
    );
    let created = false;
    if (existingAdmin.rows.length === 0) {
      await client.query(
        `INSERT INTO users (
           organization_id, username, display_name, password_hash,
           role_code, allowed_brands, status, must_change_password
         ) VALUES ($1, $2, $3, $4, 'BIZ_ADMIN', ARRAY['GAC_AION', 'GAC_TRUMPCHI']::TEXT[], 'ACTIVE', TRUE)
         ON CONFLICT (organization_id, username) DO NOTHING`,
        [orgId, env.DEFAULT_ADMIN_USERNAME, '系统管理员', adminPasswordHash],
      );
      created = true;
    }

    for (const c of SEED_CONTAINERS) {
      await client.query(
        `INSERT INTO container_type_specs (organization_id, code, spec_json)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (organization_id, code) DO NOTHING`,
        [orgId, c.code, JSON.stringify(c)],
      );
    }

    for (const p of SEED_PARTS) {
      await client.query(
        `INSERT INTO part_loading_attrs (organization_id, part_no, brand_code, attr_json)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (organization_id, part_no) DO NOTHING`,
        [orgId, p.partNo, p.brandCode, JSON.stringify(p)],
      );
    }

    for (const r of SEED_OCEAN_RULES) {
      const scopedId = `${orgId}:${r.id}`;
      await client.query(
        `INSERT INTO ocean_dest_rules (id, organization_id, dest_country, shipping_line, container_code, rule_json)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [scopedId, orgId, r.destCountry, r.shippingLine, r.containerCode, JSON.stringify({ ...r, id: scopedId })],
      );
    }

    await client.query(
      `INSERT INTO org_rule_configs (organization_id, loading_rule_json, repack_config_json)
       VALUES ($1, $2::jsonb, $3::jsonb)
       ON CONFLICT (organization_id) DO NOTHING`,
      [orgId, JSON.stringify(SEED_LOADING_RULE), JSON.stringify(SEED_REPACK_CONFIG)],
    );

    return created;
  });

  return { organizationId: orgId, adminCreated };
}

async function main() {
  const env = loadEnv();
  const pool = createPool(env.DATABASE_ADMIN_URL);
  try {
    const res = await runInitialSeed(pool, env);
    console.log(
      `Seed complete for org=${res.organizationId}, adminCreated=${String(res.adminCreated)}`,
    );
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}
