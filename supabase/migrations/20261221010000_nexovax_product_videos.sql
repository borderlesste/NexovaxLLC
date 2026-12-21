-- NEXOVAX: one video per product (2026-12-21).
--  * Bucket nx-product-videos (PRIVATE): the seller's browser uploads the file straight to Storage with a
--    one-time signed upload URL issued by the API, so large files never pass through the API server.
--    Shoppers get it through /api/media/:id, which answers with a short-lived signed URL (Storage serves
--    byte ranges, which iPhone/Safari need to play video).
--  * public.nx_product_videos: the product's video (one row per product), its cover frame (a normal
--    product image in rd-product-images) and its duration. Kept apart from product_media on purpose:
--    every photo query (cards, cart, orders, feeds, photos by color) keeps reading photos only.
--  * Limits (on/off, max seconds, max MB) live in setting catalog.listing.video
--    (Admin → Configuración → General → Catálogo). 100 MB here is only the hard ceiling of the bucket.
-- Idempotent: safe to run more than once. Run BEFORE the Render deploy.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('nx-product-videos', 'nx-product-videos', false, 104857600, array['video/mp4','video/webm','video/quicktime'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Video files always belong to a store and live under that store's folder (same rule as product images).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'nx_assets_product_video_bucket_seller_key_scope') then
    alter table public.assets add constraint nx_assets_product_video_bucket_seller_key_scope check (
      storage_bucket is distinct from 'nx-product-videos'
      or (storage_provider = 'SUPABASE' and owner_seller_id is not null and storage_key like owner_seller_id::text || '/%')
    ) not valid;
  end if;
end $$;
alter table public.assets validate constraint nx_assets_product_video_bucket_seller_key_scope;

create table if not exists public.nx_product_videos (
  product_id uuid primary key,
  seller_id uuid not null,
  asset_id uuid not null,
  poster_asset_id uuid,
  duration_seconds numeric(8,2) not null check (duration_seconds > 0),
  width_pixels integer check (width_pixels is null or width_pixels > 0),
  height_pixels integer check (height_pixels is null or height_pixels > 0),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nx_product_videos_product_fk foreign key (product_id, seller_id) references public.products (id, seller_id) on delete cascade,
  constraint nx_product_videos_asset_fk foreign key (asset_id, seller_id) references public.assets (id, owner_seller_id) on delete restrict,
  constraint nx_product_videos_poster_fk foreign key (poster_asset_id, seller_id) references public.assets (id, owner_seller_id) on delete restrict
);
create unique index if not exists nx_product_videos_asset on public.nx_product_videos (asset_id);
create index if not exists nx_product_videos_poster on public.nx_product_videos (poster_asset_id) where poster_asset_id is not null;
create index if not exists nx_product_videos_seller on public.nx_product_videos (seller_id);

alter table public.nx_product_videos enable row level security;
revoke all on public.nx_product_videos from anon, authenticated;
grant select, insert, update, delete on public.nx_product_videos to nexovax_api_runtime;
