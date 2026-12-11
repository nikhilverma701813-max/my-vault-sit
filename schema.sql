-- ============================================================================
-- MY VAULT — Family Multi-User PostgreSQL & Private Storage Schema
-- Run this entire script in your Supabase Project -> SQL Editor.
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. Profiles Table
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  full_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Families Table (Shared Family Workspace)
create table if not exists public.families (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_by uuid not null references auth.users(id) on delete cascade,
  storage_quota_bytes bigint not null default 5368709120 check (storage_quota_bytes > 0), -- 5 GB default
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Family Members Table (Admin & Member Roles + Invitations)
create table if not exists public.family_members (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  invited_email text not null,
  role text not null default 'member' check (role in ('admin', 'member')),
  status text not null default 'pending' check (status in ('pending', 'active')),
  invite_code text not null unique default encode(gen_random_bytes(12), 'hex'),
  invited_by uuid references auth.users(id) on delete set null,
  joined_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_family_members_unique_email
  on public.family_members (family_id, lower(invited_email));

create unique index if not exists idx_family_members_unique_user
  on public.family_members (family_id, user_id)
  where user_id is not null;

-- 4. Albums Table
create table if not exists public.albums (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5. Media Table (Photos & Videos)
create table if not exists public.media (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  uploaded_by uuid not null references auth.users(id) on delete cascade,
  album_id uuid references public.albums(id) on delete set null,
  media_type text not null check (media_type in ('photo', 'video')),
  file_name text not null,
  storage_path text not null,
  thumbnail_path text,
  mime_type text,
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  width integer,
  height integer,
  duration_seconds integer,
  is_favorite boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 6. Activity Logs Table
create table if not exists public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  item_name text not null default '',
  media_type text,
  details text not null default '',
  created_at timestamptz not null default now()
);

-- Indexes
create index if not exists idx_family_members_user on public.family_members(user_id);
create index if not exists idx_family_members_family on public.family_members(family_id);
create index if not exists idx_albums_family on public.albums(family_id);
create index if not exists idx_media_family_created on public.media(family_id, created_at desc);
create index if not exists idx_media_album_id on public.media(album_id);
create index if not exists idx_activity_family_created on public.activity_logs(family_id, created_at desc);

-- Updated-at Trigger
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists trg_families_updated_at on public.families;
create trigger trg_families_updated_at
  before update on public.families
  for each row execute function public.set_updated_at();

drop trigger if exists trg_family_members_updated_at on public.family_members;
create trigger trg_family_members_updated_at
  before update on public.family_members
  for each row execute function public.set_updated_at();

drop trigger if exists trg_albums_updated_at on public.albums;
create trigger trg_albums_updated_at
  before update on public.albums
  for each row execute function public.set_updated_at();

drop trigger if exists trg_media_updated_at on public.media;
create trigger trg_media_updated_at
  before update on public.media
  for each row execute function public.set_updated_at();

-- Auto-create Profile on User Sign-Up
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(lower(new.email), ''),
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(new.email, '@', 1))
  )
  on conflict (id) do update
    set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================================
-- Security Definer RLS Helpers (Prevent RLS Recursion)
-- ============================================================================
create or replace function public.is_family_member(p_family_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.family_members fm
    where fm.family_id = p_family_id
      and fm.user_id = auth.uid()
      and fm.status = 'active'
  );
$$;

create or replace function public.is_family_admin(p_family_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.family_members fm
    where fm.family_id = p_family_id
      and fm.user_id = auth.uid()
      and fm.status = 'active'
      and fm.role = 'admin'
  );
$$;

create or replace function public.shares_family_with(p_other_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.family_members me
    join public.family_members them on me.family_id = them.family_id
    where me.user_id = auth.uid()
      and me.status = 'active'
      and them.user_id = p_other_user_id
      and them.status = 'active'
  );
$$;

-- ============================================================================
-- Family Workspace RPCs (Onboarding & Invitations)
-- ============================================================================

-- Create a new family workspace and assign creator as 'admin'
create or replace function public.create_family_workspace(p_family_name text)
returns public.families
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text := coalesce(lower(auth.jwt() ->> 'email'), '');
  v_family public.families;
  v_clean_name text := trim(coalesce(p_family_name, ''));
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;
  if v_clean_name = '' then
    raise exception 'Family workspace name is required';
  end if;

  insert into public.families (name, created_by)
  values (v_clean_name, v_user_id)
  returning * into v_family;

  insert into public.family_members (
    family_id, user_id, invited_email, role, status, invited_by, joined_at
  )
  values (
    v_family.id, v_user_id, v_email, 'admin', 'active', v_user_id, now()
  );

  return v_family;
end;
$$;

-- Automatically activate any pending invites matching the signed-in user's email
create or replace function public.claim_pending_family_invites()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text := coalesce(lower(auth.jwt() ->> 'email'), '');
  v_count integer := 0;
begin
  if v_user_id is null or v_email = '' then
    return 0;
  end if;

  update public.family_members
  set
    user_id = v_user_id,
    status = 'active',
    joined_at = coalesce(joined_at, now())
  where status = 'pending'
    and lower(invited_email) = v_email;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Join a family workspace using an admin-generated invite code
create or replace function public.join_family_by_code(p_invite_code text)
returns public.family_members
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text := coalesce(lower(auth.jwt() ->> 'email'), '');
  v_code text := trim(coalesce(p_invite_code, ''));
  v_member public.family_members;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;
  if v_code = '' then
    raise exception 'Invite code is required';
  end if;

  select * into v_member
  from public.family_members
  where invite_code = v_code
    and status = 'pending'
  limit 1;

  if not found then
    raise exception 'Invalid or already-used invite code';
  end if;

  -- Enforce that if an email was specified on the invite, either it matches or no other user claimed it
  if v_member.invited_email <> '' and lower(v_member.invited_email) <> v_email then
    raise exception 'This invite was issued for %. Please sign in with that email.', v_member.invited_email;
  end if;

  update public.family_members
  set
    user_id = v_user_id,
    status = 'active',
    joined_at = now()
  where id = v_member.id
  returning * into v_member;

  return v_member;
end;
$$;

grant execute on function public.create_family_workspace(text) to authenticated;
grant execute on function public.claim_pending_family_invites() to authenticated;
grant execute on function public.join_family_by_code(text) to authenticated;

-- ============================================================================
-- Row Level Security (RLS)
-- ============================================================================
alter table public.profiles enable row level security;
alter table public.families enable row level security;
alter table public.family_members enable row level security;
alter table public.albums enable row level security;
alter table public.media enable row level security;
alter table public.activity_logs enable row level security;

-- Profiles
drop policy if exists "Users can view own and family profiles" on public.profiles;
create policy "Users can view own and family profiles"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id or public.shares_family_with(id));

drop policy if exists "Users can insert own profile" on public.profiles;
create policy "Users can insert own profile"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "Users can update own profile" on public.profiles;
create policy "Users can update own profile"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Families
drop policy if exists "Active members can view family" on public.families;
create policy "Active members can view family"
  on public.families for select
  to authenticated
  using (public.is_family_member(id));

drop policy if exists "Admins can update family" on public.families;
create policy "Admins can update family"
  on public.families for update
  to authenticated
  using (public.is_family_admin(id))
  with check (public.is_family_admin(id));

drop policy if exists "Admins can delete family" on public.families;
create policy "Admins can delete family"
  on public.families for delete
  to authenticated
  using (public.is_family_admin(id));

-- Family Members
drop policy if exists "Members can view family roster" on public.family_members;
create policy "Members can view family roster"
  on public.family_members for select
  to authenticated
  using (
    public.is_family_member(family_id)
    or user_id = auth.uid()
  );

drop policy if exists "Admins can invite family members" on public.family_members;
create policy "Admins can invite family members"
  on public.family_members for insert
  to authenticated
  with check (
    public.is_family_admin(family_id)
    and invited_by = auth.uid()
  );

drop policy if exists "Admins can update member roles" on public.family_members;
create policy "Admins can update member roles"
  on public.family_members for update
  to authenticated
  using (public.is_family_admin(family_id))
  with check (public.is_family_admin(family_id));

drop policy if exists "Admins can remove members or member can leave" on public.family_members;
create policy "Admins can remove members or member can leave"
  on public.family_members for delete
  to authenticated
  using (
    public.is_family_admin(family_id)
    or user_id = auth.uid()
  );

-- Albums
drop policy if exists "Family members can view albums" on public.albums;
create policy "Family members can view albums"
  on public.albums for select
  to authenticated
  using (public.is_family_member(family_id));

drop policy if exists "Family members can create albums" on public.albums;
create policy "Family members can create albums"
  on public.albums for insert
  to authenticated
  with check (
    public.is_family_member(family_id)
    and created_by = auth.uid()
  );

drop policy if exists "Family members can update albums" on public.albums;
create policy "Family members can update albums"
  on public.albums for update
  to authenticated
  using (public.is_family_member(family_id))
  with check (public.is_family_member(family_id));

drop policy if exists "Admins or creators can delete albums" on public.albums;
create policy "Admins or creators can delete albums"
  on public.albums for delete
  to authenticated
  using (
    public.is_family_admin(family_id)
    or (public.is_family_member(family_id) and created_by = auth.uid())
  );

-- Media
drop policy if exists "Family members can view media" on public.media;
create policy "Family members can view media"
  on public.media for select
  to authenticated
  using (public.is_family_member(family_id));

drop policy if exists "Family members can upload media metadata" on public.media;
create policy "Family members can upload media metadata"
  on public.media for insert
  to authenticated
  with check (
    public.is_family_member(family_id)
    and uploaded_by = auth.uid()
  );

drop policy if exists "Family members can update media metadata" on public.media;
create policy "Family members can update media metadata"
  on public.media for update
  to authenticated
  using (public.is_family_member(family_id))
  with check (public.is_family_member(family_id));

drop policy if exists "Admins or uploaders can delete media" on public.media;
create policy "Admins or uploaders can delete media"
  on public.media for delete
  to authenticated
  using (
    public.is_family_admin(family_id)
    or (public.is_family_member(family_id) and uploaded_by = auth.uid())
  );

-- Activity Logs
drop policy if exists "Family members can view activity" on public.activity_logs;
create policy "Family members can view activity"
  on public.activity_logs for select
  to authenticated
  using (public.is_family_member(family_id));

drop policy if exists "Family members can insert activity" on public.activity_logs;
create policy "Family members can insert activity"
  on public.activity_logs for insert
  to authenticated
  with check (
    public.is_family_member(family_id)
    and user_id = auth.uid()
  );

-- ============================================================================
-- Private Storage Bucket & Family-Scoped Storage RLS Policies
-- ============================================================================
insert into storage.buckets (id, name, public, file_size_limit)
values ('vault-media', 'vault-media', false, 524288000) -- 500 MB per file limit
on conflict (id) do update
  set public = false;

drop policy if exists "Family members can view vault objects" on storage.objects;
create policy "Family members can view vault objects"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'vault-media'
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and public.is_family_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists "Family members can upload vault objects" on storage.objects;
create policy "Family members can upload vault objects"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'vault-media'
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and public.is_family_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists "Family members can update vault objects" on storage.objects;
create policy "Family members can update vault objects"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'vault-media'
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and public.is_family_member(((storage.foldername(name))[1])::uuid)
  )
  with check (
    bucket_id = 'vault-media'
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and public.is_family_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists "Family members can delete vault objects" on storage.objects;
create policy "Family members can delete vault objects"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'vault-media'
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and public.is_family_member(((storage.foldername(name))[1])::uuid)
  );
