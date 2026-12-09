-- NEXOVAX: seller recruitment, phase 2 (Admin → Captación → Prospectos y Tareas).
-- nx_recruitment_prospects: people the team contacted to sell on NEXOVAX. Minimal personal data (name,
-- e-mail, phone in E.164, language, what they sell, notes). A prospect is linked to the store its owner
-- opens (same e-mail or phone), and from then on its stage follows the store's real data (products,
-- payout method, first sale). Prospects marked NOT_INTERESTED are deleted after
-- recruitment.kit.discardedRetentionDays without changes (daily job).
-- nx_recruitment_tasks: the recruitment plan as dated tasks (loaded from recruitment.kit.plan or added by hand).
-- Admin only, through the API. Idempotent: safe to run more than once.

create table if not exists public.nx_recruitment_prospects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  email text check (email is null or (char_length(email) <= 254 and email = lower(email) and email like '%_@_%')),
  phone text check (phone is null or phone ~ '^\+[1-9][0-9]{6,14}$'),
  handle text check (handle is null or char_length(handle) <= 120),
  locale text check (locale is null or locale in ('es','en','fr','ht','pt')),
  channel_id text check (channel_id is null or channel_id ~ '^[a-z0-9._-]{1,40}$'),
  sells text check (sells is null or char_length(sells) <= 200),
  notes text check (notes is null or char_length(notes) <= 2000),
  status text not null default 'CONTACTED' check (status in ('CONTACTED','REPLIED','INTERESTED','NOT_INTERESTED')),
  seller_id uuid references public.sellers(id) on delete set null,
  next_step text check (next_step is null or char_length(next_step) <= 200),
  next_step_at date,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status_changed_at timestamptz not null default now()
);
create index if not exists ix_nx_recruitment_prospects_next on public.nx_recruitment_prospects (next_step_at) where seller_id is null;
create index if not exists ix_nx_recruitment_prospects_email on public.nx_recruitment_prospects (email) where email is not null;
create index if not exists ix_nx_recruitment_prospects_phone on public.nx_recruitment_prospects (phone) where phone is not null;
create index if not exists ix_nx_recruitment_prospects_seller on public.nx_recruitment_prospects (seller_id) where seller_id is not null;

create table if not exists public.nx_recruitment_tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  description text check (description is null or char_length(description) <= 1000),
  due_date date not null,
  channel_id text check (channel_id is null or channel_id ~ '^[a-z0-9._-]{1,40}$'),
  template_id text check (template_id is null or template_id ~ '^[a-z0-9._-]{1,40}$'),
  done_at timestamptz,
  done_by uuid references public.users(id) on delete set null,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists ix_nx_recruitment_tasks_due on public.nx_recruitment_tasks (due_date, created_at);

alter table public.nx_recruitment_prospects enable row level security;
alter table public.nx_recruitment_tasks enable row level security;
revoke all on public.nx_recruitment_prospects, public.nx_recruitment_tasks from anon, authenticated;
grant select, insert, update, delete on public.nx_recruitment_prospects, public.nx_recruitment_tasks to nexovax_api_runtime;
