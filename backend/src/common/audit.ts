import { Logger } from '@nestjs/common';
import type { DbService } from '../db/db.service';

const logger = new Logger('AuditTrail');

/**
 * Records who did what from the panel in the platform audit trail (public.record_audit_event).
 * Call it after the change is committed. A failure here never undoes the change: it is logged instead.
 */
export async function recordAudit(
  db: Pick<DbService, 'exec'>,
  e: { actorId: string; action: string; entityType: string; entityId: string; meta?: Record<string, unknown> },
): Promise<void> {
  try {
    await db.exec(
      `select public.record_audit_event('USER', $1::uuid, null::uuid, 'API', $2, $3, $4::uuid, null::text, null::uuid, null::uuid,
              null::text, null::text, null::text, null::jsonb, null::jsonb, $5::jsonb, '[]'::jsonb, null::bytea, null::bytea)`,
      [e.actorId, e.action, e.entityType, e.entityId, JSON.stringify(e.meta ?? {})],
    );
  } catch (err: any) {
    logger.warn(`audit ${e.action} ${e.entityType} ${e.entityId}: ${err?.message ?? err}`);
  }
}
