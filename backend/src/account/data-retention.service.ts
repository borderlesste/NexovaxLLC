import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';

export type RetentionResult = { emailDeliveries: number; webhookPayloads: number; notifications: number };

/**
 * Deletes or clears personal data past its retention period (Admin → Configuración → Seguridad):
 * the e-mail log, raw webhook payloads (the records stay) and read notifications.
 * The work happens in public.nx_apply_data_retention (migration 20261202110000), at most 5000 rows per table per run.
 */
@Injectable()
export class DataRetentionService {
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
  ) {}

  async apply(): Promise<RetentionResult> {
    const sc = await this.settings.get('security.controls');
    const r = await this.db.one<{ result: RetentionResult }>(`select public.nx_apply_data_retention($1, $2, $3) as result`, [
      sc.emailLogRetentionDays,
      sc.webhookPayloadRetentionDays,
      sc.readNotificationRetentionDays,
    ]);
    return r!.result;
  }
}
