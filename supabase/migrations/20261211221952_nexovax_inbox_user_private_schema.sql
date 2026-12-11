-- Security advisor 0029 (authenticated_security_definer_function_executable):
-- public.nx_current_inbox_user() is SECURITY DEFINER and executable by `authenticated`,
-- so any signed-in user could call it through /rest/v1/rpc/nx_current_inbox_user.
--
-- It has to stay SECURITY DEFINER (authenticated has no SELECT on public.users) and
-- executable by authenticated (the Realtime policy nx_realtime_inbox_receive runs as the
-- connecting user). So move it to rd_authz, the non-exposed schema that already holds the
-- other RLS helpers (authenticated has USAGE there; PostgREST does not serve it).
-- The function body, its owner and its privileges are unchanged; no app code calls it.

alter function public.nx_current_inbox_user() set schema rd_authz;

revoke all on function rd_authz.nx_current_inbox_user() from public, anon;
grant execute on function rd_authz.nx_current_inbox_user() to authenticated;

-- The policy already follows the function by OID after the move; recreate it with the
-- qualified name so the definition reads correctly in dumps and later migrations.
drop policy if exists nx_realtime_inbox_receive on realtime.messages;
create policy nx_realtime_inbox_receive on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and realtime.topic() = 'user:' || (select rd_authz.nx_current_inbox_user())::text
  );
