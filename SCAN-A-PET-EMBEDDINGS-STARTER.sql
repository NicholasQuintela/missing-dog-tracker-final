-- Pet Alert PH: persistent Scan a Pet image embeddings
-- Run this once in Supabase SQL Editor before using the Admin photo-index button.
-- Uses the existing ONNX model's 512-dimensional normalized embeddings.

create extension if not exists vector with schema extensions;

create table if not exists public.pet_scan_embeddings (
  id uuid primary key default gen_random_uuid(),
  source_type text not null check (source_type in ('missing_report', 'sighting')),
  source_id uuid not null,
  owner_id uuid references auth.users(id) on delete set null,
  model_version text not null,
  embedding extensions.vector(512) not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_type, source_id, model_version)
);

-- Older draft versions made owner_id mandatory. Legacy posts may not have an owner.
alter table public.pet_scan_embeddings alter column owner_id drop not null;

create index if not exists pet_scan_embeddings_source_idx
  on public.pet_scan_embeddings (source_type, source_id);
create index if not exists pet_scan_embeddings_model_idx
  on public.pet_scan_embeddings (model_version);
create index if not exists pet_scan_embeddings_vector_idx
  on public.pet_scan_embeddings using hnsw (embedding extensions.vector_cosine_ops);

-- Embeddings are private. Only the server's service-role client writes them.
alter table public.pet_scan_embeddings enable row level security;
revoke all on public.pet_scan_embeddings from anon, authenticated;
grant all on public.pet_scan_embeddings to service_role;

-- Search returns only active public report/sighting identifiers and similarity scores.
-- The function is intentionally callable by visitors who are not signed in.
create or replace function public.search_pet_scan_matches(
  p_embedding extensions.vector(512),
  p_model_version text,
  p_limit integer default 20
)
returns table (
  source_type text,
  source_id uuid,
  similarity double precision
)
language sql
stable
security definer
set search_path = public, extensions
as $$
  with missing_matches as (
    select 'missing_report'::text as source_type, d.id as source_id, e.embedding
    from public.pet_scan_embeddings e
    join public.missing_dogs d on d.id = e.source_id
    where e.source_type = 'missing_report'
      and e.model_version = p_model_version
      and d.status = 'active'
    order by e.embedding operator(extensions.<=>) p_embedding
    limit greatest(1, least(coalesce(p_limit, 20), 50))
  ),
  sighting_matches as (
    select 'sighting'::text as source_type, s.id as source_id, e.embedding
    from public.pet_scan_embeddings e
    join public.sightings s on s.id = e.source_id
    where e.source_type = 'sighting'
      and e.model_version = p_model_version
      and s.status = 'active'
    order by e.embedding operator(extensions.<=>) p_embedding
    limit greatest(1, least(coalesce(p_limit, 20), 50))
  ),
  candidates as (
    select * from missing_matches
    union all
    select * from sighting_matches
  )
  select
    c.source_type,
    c.source_id,
    (1 - (c.embedding operator(extensions.<=>) p_embedding))::double precision as similarity
  from candidates c
  order by c.embedding operator(extensions.<=>) p_embedding
  limit greatest(1, least(coalesce(p_limit, 20), 50));
$$;

revoke all on function public.search_pet_scan_matches(extensions.vector(512), text, integer) from public;
grant execute on function public.search_pet_scan_matches(extensions.vector(512), text, integer) to anon, authenticated;
