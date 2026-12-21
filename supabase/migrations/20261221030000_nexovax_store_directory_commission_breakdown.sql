-- Two switches (2026-12-21):
--   features.store_directory: public store directory /vendedores and its links (menu, footer, home, breadcrumbs).
--     Admin → Configuración → General → Opciones del marketplace. Default off.
--   features.seller_commission_breakdown: sellers see the platform commission (amount and %) in Vendedor → Finanzas,
--     their orders and the «new sale» e-mail. Admin → Configuración → Comisiones. Default off. Calculations, ledger
--     and payouts are not affected; the statement and the commission invoices keep the detail.
-- Until an admin saves, the API uses its defaults (both off, settings.service.ts); the rows are only needed to save them.
insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values
  ('features.store_directory', 'Directorio público de tiendas (/vendedores) y sus enlaces en el menú, pie de página, portada y migas de pan.', 'BOOLEAN', '["GLOBAL"]', 'PUBLIC', true, true),
  ('features.seller_commission_breakdown', 'El vendedor ve la comisión de la plataforma (monto y %) en Finanzas, en sus pedidos y en el correo de nueva venta.', 'BOOLEAN', '["GLOBAL"]', 'PUBLIC', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
