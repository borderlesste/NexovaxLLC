-- Store notices (Admin → Configuración → General → Opciones del marketplace):
--   features.low_stock_notices: daily bell + e-mail to store owners with variants at or below their «Stock mínimo».
--   features.follower_new_product_notices: followers of a store hear when it publishes a new product (max one per store and day).
-- Until an admin saves, the API uses its defaults (both on, settings.service.ts); the rows are only needed to save them.
insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values
  ('features.low_stock_notices', 'Aviso diario (campana y correo) al dueño de la tienda con las variantes en su stock mínimo o por debajo.', 'BOOLEAN', '["GLOBAL"]', 'PUBLIC', true, true),
  ('features.follower_new_product_notices', 'Aviso a los seguidores de una tienda cuando publica un producto nuevo (máximo uno por tienda y día).', 'BOOLEAN', '["GLOBAL"]', 'PUBLIC', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
