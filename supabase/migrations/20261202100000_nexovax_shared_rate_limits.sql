-- Shared rate-limit counters (audit 2026-12-02, suggestion 3).
-- Used only when the API runs with RATE_LIMIT_STORE=postgres (more than one instance behind a load
-- balancer); otherwise each instance keeps its counters in memory and this table stays empty.
-- Unlogged: the counters are throwaway (a database crash only resets them) and cheaper to write.
-- Idempotent: safe to run more than once.
create unlogged table if not exists public.nx_rate_limits (
  key text not null check (char_length(key) between 1 and 200),
  throttler text not null check (char_length(throttler) between 1 and 60),
  hits integer not null default 1 check (hits >= 1),
  window_ends_at timestamptz not null,
  primary key (key, throttler)
);
create index if not exists ix_nx_rate_limits_window on public.nx_rate_limits (window_ends_at);
alter table public.nx_rate_limits enable row level security;
revoke all on public.nx_rate_limits from anon, authenticated;
grant select, insert, update, delete on public.nx_rate_limits to nexovax_api_runtime;
