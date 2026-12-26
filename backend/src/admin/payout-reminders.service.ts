import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { NotificationsService } from '../notifications/notifications.service';

const DAY = 86_400_000;

/** Days an approved payout has been waiting for its payment, and whether that is over the limit (0 = no limit). */
export function unpaidPayout(p: { status: string; approvedAt: Date | string | null }, alertDays: number, now = Date.now()): { days: number; overdue: boolean } | null {
  if (!['APPROVED', 'PROCESSING'].includes(p.status) || !p.approvedAt) return null;
  const days = Math.max(0, Math.floor((now - new Date(p.approvedAt).getTime()) / DAY));
  return { days, overdue: alertDays > 0 && days >= alertDays };
}

/**
 * Approved payouts that nobody paid. Approving takes a payout out of the «por aprobar» queue, so without a notice
 * it can be forgotten with the store's money set aside. The administrators hear about each one when it reaches the
 * days of Admin → Pagos por lote and again every time the same number of days goes by.
 */
@Injectable()
export class PayoutRemindersService {
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  async remindUnpaid(now = Date.now()): Promise<number> {
    const { unpaidAlertDays } = await this.settings.get('finance.payout_batches');
    if (!(unpaidAlertDays > 0)) return 0;
    const rows = await this.db.many<{ id: string; number: string; seller: string; amount: string; currency: string; status: string; approvedAt: Date }>(
      `select p.id, 'PO-' || p.public_number as number, coalesce(ssp.display_name, s.slug) as seller, p.requested_amount::numeric(18,2)::text as amount,
              p.currency_code as currency, p.status, p.approved_at as "approvedAt"
         from public.payouts p join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where p.status in ('APPROVED','PROCESSING') and p.approved_at <= to_timestamp($1::double precision / 1000) - make_interval(days => $2::int)
        order by p.approved_at limit 50`,
      [now, unpaidAlertDays],
    );
    if (!rows.length) return 0;
    const admins = await this.db.many<{ id: string }>(
      `select distinct u.id from public.users u join public.user_roles ur on ur.user_id = u.id and ur.revoked_at is null and (ur.expires_at is null or ur.expires_at > now())
         join public.roles r on r.id = ur.role_id where r.code in ('ADMIN','SUPER_ADMIN') and u.status = 'ACTIVE'`,
    );
    for (const p of rows) {
      const { days } = unpaidPayout(p, unpaidAlertDays, now)!;
      const what = `${p.number} · ${p.seller} · ${p.amount} ${p.currency}`;
      // «Iniciar pago» was pressed: the transfer may already be out, so the notice never asks for another one.
      const localized = p.status === 'PROCESSING' ? {
        es: { title: `Pago iniciado sin registrar: ${p.number}`, body: `${what}. No hagas otra transferencia: revisa en el banco si salió y regístrala con «Liquidar», o usa «No se pagó».` },
        en: { title: `Payment started but not recorded: ${p.number}`, body: `${what}. Don’t send another transfer: check with the bank whether it went out and record it with “Settle”, or use “Not paid”.` },
        fr: { title: `Paiement commencé mais non enregistré : ${p.number}`, body: `${what}. Ne faites pas d’autre virement : vérifiez auprès de la banque s’il est parti et enregistrez-le avec « Régler », ou utilisez « Non payé ».` },
        ht: { title: `Peman kòmanse men li pa anrejistre: ${p.number}`, body: `${what}. Pa fè yon lòt transfè: verifye nan bank lan si li pati epi anrejistre l ak «Regle», oswa sèvi ak «Li pa peye».` },
        pt: { title: `Pagamento iniciado sem registro: ${p.number}`, body: `${what}. Não faça outra transferência: verifique no banco se ela saiu e registre-a com «Liquidar», ou use «Não foi pago».` },
      } : {
        es: { title: `Retiro aprobado sin pagar: ${p.number}`, body: `${what}. Lleva ${days} día(s) aprobado. Pulsa «Iniciar pago», haz la transferencia y regístrala con «Liquidar».` },
        en: { title: `Approved payout not paid yet: ${p.number}`, body: `${what}. Approved ${days} day(s) ago. Click “Start payment”, send the transfer and record it with “Settle”.` },
        fr: { title: `Versement approuvé non payé : ${p.number}`, body: `${what}. Approuvé il y a ${days} jour(s). Cliquez sur « Commencer le paiement », envoyez le virement et enregistrez-le avec « Régler ».` },
        ht: { title: `Peman apwouve ki poko peye: ${p.number}`, body: `${what}. Li apwouve depi ${days} jou. Peze «Kòmanse peman an», voye transfè a epi anrejistre l ak «Regle».` },
        pt: { title: `Saque aprovado sem pagamento: ${p.number}`, body: `${what}. Aprovado há ${days} dia(s). Clique em «Iniciar pagamento», envie a transferência e registre-a com «Liquidar».` },
      };
      for (const a of admins)
        await this.notifications.notify(a.id, {
          category: 'PAYMENTS', eventType: 'PAYOUT_APPROVED_UNPAID', title: localized.es.title, body: localized.es.body, localized,
          url: `/admin/solicitudes?stage=approved&q=${p.number}`, entityType: 'PAYOUT', entityId: p.id,
          // One notice per payout for every full period of days waited.
          dedupeKey: `payout-unpaid:${p.id}:${unpaidAlertDays}:${Math.floor(days / unpaidAlertDays)}`,
        });
    }
    return rows.length;
  }
}
