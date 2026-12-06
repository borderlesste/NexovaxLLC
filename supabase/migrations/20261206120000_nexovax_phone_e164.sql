-- Phones in E.164: "+1 809-121-3344" → "+18091213344".
-- Only numbers already written with "+" (international) are rewritten; local numbers are left as typed.
-- Order address snapshots are historical records and stay as they were.
update public.addresses
   set phone = '+' || regexp_replace(phone, '\D', '', 'g')
 where phone ~ '^\s*\+' and phone !~ '^\+[0-9]+$';

update public.user_profiles
   set phone = '+' || regexp_replace(phone, '\D', '', 'g')
 where phone ~ '^\s*\+' and phone !~ '^\+[0-9]+$';

update public.seller_store_profiles
   set support_phone = '+' || regexp_replace(support_phone, '\D', '', 'g')
 where support_phone ~ '^\s*\+' and support_phone !~ '^\+[0-9]+$';
