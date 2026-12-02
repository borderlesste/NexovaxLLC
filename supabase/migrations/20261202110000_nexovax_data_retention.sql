-- Data retention (audit 2026-12-02, suggestion 7). The API calls this once a day (JobsService.dataRetention)
-- with the periods set in Admin → Configuración → Seguridad. The API role can't delete these rows itself,
-- so the function does it with its owner's rights, and only for rows past their period:
--  · email_deliveries: the e-mail log (recipient, subject) older than p_email_days (at least 90).
--  · integration_webhook_receipts: the rows stay (deduplication and audit; deleting them is blocked);
--    only the raw provider payload (names, e-mails, addresses) is cleared after p_webhook_days (at least 30).
--  · notifications: read or dismissed ones older than p_notification_days (at least 30). Unread ones stay,
--    and so do those with delivery records (notification_deliveries references them).
-- At most 5000 rows per table and call, so it never holds long locks; the next day continues.
-- Idempotent: safe to run more than once.
create or replace function public.nx_apply_data_retention(p_email_days integer, p_webhook_days integer, p_notification_days integer)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $function$
declare
  n_email integer := 0;
  n_hooks integer := 0;
  n_notifications integer := 0;
begin
  delete from public.email_deliveries
   where id in (select id from public.email_deliveries
                 where created_at < now() - make_interval(days => greatest(coalesce(p_email_days, 365), 90))
                 order by created_at limit 5000);
  get diagnostics n_email = row_count;

  update public.integration_webhook_receipts set payload = null
   where id in (select id from public.integration_webhook_receipts
                 where payload is not null and status in ('PROCESSED', 'IGNORED', 'FAILED')
                   and received_at < now() - make_interval(days => greatest(coalesce(p_webhook_days, 90), 30))
                 order by received_at limit 5000);
  get diagnostics n_hooks = row_count;

  delete from public.notifications
   where id in (select x.id from public.notifications x
                 where (x.read_at is not null or x.dismissed_at is not null or x.status = 'READ')
                   and x.created_at < now() - make_interval(days => greatest(coalesce(p_notification_days, 365), 30))
                   and not exists (select 1 from public.notification_deliveries d where d.notification_id = x.id)
                 order by x.created_at limit 5000);
  get diagnostics n_notifications = row_count;

  return jsonb_build_object('emailDeliveries', n_email, 'webhookPayloads', n_hooks, 'notifications', n_notifications);
end;
$function$;

revoke all on function public.nx_apply_data_retention(integer, integer, integer) from public;
grant execute on function public.nx_apply_data_retention(integer, integer, integer) to nexovax_api_runtime;

-- Describe the new periods in the existing security.controls setting.
update public.system_setting_definitions
   set description = 'Seguridad: retención de fondos tras la entrega, reservas por transferencia, límites anti-abuso (recuperación de contraseña, cupones inexistentes, reportes del chat), Ofertas y plazos de conservación de datos (documentos, correos, webhooks, notificaciones).'
 where key = 'security.controls';
