-- NEXOVAX: the commissions text of /ayuda and /vende-en-nexovax said that the commission is «visible en tu panel de
-- finanzas». That breakdown is hidden from stores (features.seller_commission_breakdown), so the sentence was false.
-- Only that first sentence changes, in the 5 languages, and only where it still reads exactly as published: anything
-- customised in Admin → Configuración → Ayuda y redes is kept. The rate itself is not touched. Idempotent.

create or replace function pg_temp.nx_publish(p_key text, p_value jsonb) returns void language plpgsql as $$
declare v_cur jsonb; v_id uuid; v_actor uuid;
begin
  select value into v_cur from public.system_setting_values
   where setting_key = p_key and scope_type = 'GLOBAL' and status = 'ACTIVE' order by version_number desc limit 1;
  if v_cur is null or p_value is null or v_cur = p_value then return; end if;
  select u.id into v_actor from public.users u
    join public.user_roles ur on ur.user_id = u.id and ur.revoked_at is null join public.roles r on r.id = ur.role_id
   where r.code in ('SUPER_ADMIN', 'ADMIN') order by u.created_at limit 1;
  if v_actor is null then return; end if;
  insert into public.system_setting_values (setting_key, version_number, scope_type, value, checksum, status, created_by_user_id)
  values (p_key, (select max(version_number) from public.system_setting_values where setting_key = p_key) + 1,
          'GLOBAL', p_value, extensions.digest(p_value::text, 'sha256'), 'DRAFT', v_actor)
  returning id into v_id;
  perform public.activate_system_setting_value(v_id, v_actor, now());
end $$;

do $$
declare
  v_new jsonb := $nx${"body": ["La plataforma cobra una comisión por venta sobre el valor de los productos (sin envío ni impuestos), configurada por la administración y visible en tu panel de finanzas.", "La comisión se calcula sobre el valor de los productos, sin envío ni impuestos."], "bodyEn": ["The platform charges a commission per sale on the value of the products (excluding shipping and taxes), set by the administration and shown in your finance dashboard.", "The commission is calculated on the value of the products, excluding shipping and taxes."], "bodyFr": ["La plateforme prélève une commission par vente sur la valeur des produits (hors livraison et taxes), fixée par l’administration et visible dans votre tableau de bord financier.", "La commission est calculée sur la valeur des produits, hors livraison et taxes."], "bodyHt": ["Platfòm nan pran yon komisyon sou chak vant sou valè pwodwi yo (san livrezon ni taks), administrasyon an fikse l epi li parèt nan tablo finans ou.", "Yo kalkile komisyon an sou valè pwodwi yo, san livrezon ni taks."], "bodyPt": ["A plataforma cobra uma comissão por venda sobre o valor dos produtos (sem envio nem impostos), configurada pela administração e visível no seu painel de finanças.", "A comissão é calculada sobre o valor dos produtos, sem envio nem impostos."]}$nx$;
  v jsonb; k text; pair jsonb;
begin
  select value into v from public.system_setting_values
   where setting_key = 'help.commissions' and scope_type = 'GLOBAL' and status = 'ACTIVE' order by version_number desc limit 1;
  if v is null then return; end if;
  for k, pair in select * from jsonb_each(v_new) loop
    if starts_with(v ->> k, pair ->> 0) then
      v := jsonb_set(v, array[k], to_jsonb((pair ->> 1) || substr(v ->> k, length(pair ->> 0) + 1)));
    end if;
  end loop;
  perform pg_temp.nx_publish('help.commissions', v);
end $$;
