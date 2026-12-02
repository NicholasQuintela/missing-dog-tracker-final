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

-- Lazy-indexing support (also supplied separately as
-- SCAN-A-PET-LAZY-INDEXING-MIGRATION.sql for projects that already ran this file).
grant usage on schema public to service_role;
grant select on table public.missing_dogs, public.sightings to service_role;
create table if not exists public.pet_scan_index_claims (
  source_type text not null check (source_type in ('missing_report', 'sighting')),
  source_id uuid not null,
  model_version text not null,
  claim_token uuid not null,
  claimed_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '5 minutes'),
  primary key (source_type, source_id, model_version)
);
create index if not exists pet_scan_index_claims_token_idx on public.pet_scan_index_claims (claim_token);
create index if not exists pet_scan_index_claims_expiry_idx on public.pet_scan_index_claims (expires_at);
alter table public.pet_scan_index_claims enable row level security;
revoke all on public.pet_scan_index_claims from anon, authenticated;
grant select, insert, update, delete on public.pet_scan_index_claims to service_role;

create or replace function public.claim_pet_scan_pending(
  p_model_version text, p_claim_token uuid, p_limit integer default 10
)
returns table (source_type text, source_id uuid, title text, photo_url text, photo_path text)
language plpgsql security definer set search_path = public, extensions
as $$
declare candidate record; did_claim boolean; claimed_count integer := 0;
begin
  delete from public.pet_scan_index_claims where expires_at <= now();

  for candidate in
    select candidates.source_type, candidates.source_id, candidates.title, candidates.photo_url, candidates.photo_path
    from (
      select 'missing_report'::text as source_type, d.id as source_id,
        coalesce(nullif(d.name, ''), 'Missing pet') as title, d.photo_url, d.photo_path, d.created_at
      from public.missing_dogs d
      where d.status = 'active' and (nullif(d.photo_url, '') is not null or nullif(d.photo_path, '') is not null)
        and not exists (select 1 from public.pet_scan_embeddings e where e.source_type = 'missing_report' and e.source_id = d.id and e.model_version = p_model_version)
      union all
      select 'sighting'::text as source_type, s.id as source_id,
        coalesce(nullif(s.title, ''), 'Pet sighting') as title, s.photo_url, s.photo_path, s.created_at
      from public.sightings s
      where s.status = 'active' and (nullif(s.photo_url, '') is not null or nullif(s.photo_path, '') is not null)
        and not exists (select 1 from public.pet_scan_embeddings e where e.source_type = 'sighting' and e.source_id = s.id and e.model_version = p_model_version)
    ) candidates
    where not exists (select 1 from public.pet_scan_index_claims c where c.source_type = candidates.source_type and c.source_id = candidates.source_id and c.model_version = p_model_version and c.expires_at > now())
    order by candidates.created_at asc nulls first
    limit greatest(1, least(coalesce(p_limit, 10), 10))
  loop
    did_claim := false;
    insert into public.pet_scan_index_claims (source_type, source_id, model_version, claim_token, claimed_at, expires_at)
    values (candidate.source_type, candidate.source_id, p_model_version, p_claim_token, now(), now() + interval '5 minutes')
    on conflict (source_type, source_id, model_version) do update
      set claim_token = excluded.claim_token, claimed_at = now(), expires_at = now() + interval '5 minutes'
      where public.pet_scan_index_claims.expires_at <= now()
    returning true into did_claim;
    if did_claim then
      source_type := candidate.source_type; source_id := candidate.source_id; title := candidate.title;
      photo_url := candidate.photo_url; photo_path := candidate.photo_path; return next;
      claimed_count := claimed_count + 1;
      exit when claimed_count >= greatest(1, least(coalesce(p_limit, 10), 10));
    end if;
  end loop;
end;
$$;
revoke all on function public.claim_pet_scan_pending(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_pet_scan_pending(text, uuid, integer) to service_role;
