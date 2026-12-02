-- ══════════════════════════════════════════════════════════════════════════════
-- Live write room (Lane C / ENG-7) — ADDITIVE ONLY. New tables + one new storage bucket.
-- Nothing existing is altered, so currently deployed code is unaffected.
--
-- Access model: every table is RLS-locked with NO policies for anon/authenticated and has
-- all grants revoked. All reads/writes go through the `room` edge function (service role),
-- which authenticates either a signed-in SongVault user (artist/manager/team) or a
-- room-scoped HMAC token (guest/member). Tokens are never stored: they are derived
-- (HMAC-SHA256) from the room id + invite_version / member id, so the DB holds no secrets.
-- ══════════════════════════════════════════════════════════════════════════════

create table if not exists public.room_sessions (
  id              uuid primary key default gen_random_uuid(),
  artist_id       uuid references public.artists(id) on delete cascade,
  write_session_id uuid references public.write_sessions(id) on delete set null,
  song_id         uuid references public.songs(id) on delete set null,
  title           text not null check (char_length(title) between 1 and 200),
  created_by      uuid references auth.users(id) on delete set null,
  -- Provider the room was created for: 'supabase' (dev fallback broadcast) or 'liveblocks'.
  provider        text not null default 'supabase' check (provider in ('supabase','liveblocks')),
  -- Unguessable per-room key: Supabase Realtime channel name suffix / Liveblocks room suffix.
  sync_key        text not null default encode(gen_random_bytes(18), 'hex'),
  -- Bump to revoke every outstanding guest link for this room (members already joined keep access).
  invite_version  int  not null default 1,
  -- Last saved copy of the shared document (base64 Yjs state). Always kept, so the vendor can be swapped.
  doc_state       text,
  doc_version     int  not null default 0,
  doc_updated_at  timestamptz,
  expires_at      timestamptz not null default (now() + interval '30 days'),
  closed_at       timestamptz,
  closed_by       uuid references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists idx_room_sessions_write on public.room_sessions(write_session_id);
create index if not exists idx_room_sessions_artist on public.room_sessions(artist_id, created_at desc);

create table if not exists public.room_members (
  id            uuid primary key default gen_random_uuid(),
  room_id       uuid not null references public.room_sessions(id) on delete cascade,
  user_id       uuid references auth.users(id) on delete set null,   -- null for guests
  display_name  text not null check (char_length(display_name) between 1 and 60),
  color         text not null default '#8B5CF6',
  role          text not null default 'guest' check (role in ('owner','member','guest')),
  joined_at     timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  revoked_at    timestamptz
);
create index if not exists idx_room_members_room on public.room_members(room_id);
create unique index if not exists uq_room_members_user on public.room_members(room_id, user_id) where user_id is not null;

create table if not exists public.room_tapes (
  id               uuid primary key default gen_random_uuid(),
  room_id          uuid not null references public.room_sessions(id) on delete cascade,
  member_id        uuid references public.room_members(id) on delete set null,
  storage_path     text not null,             -- inside bucket room-tapes: <room_id>/<uuid>.<ext>
  file_name        text not null,
  mime_type        text,
  size_bytes       bigint,
  duration_seconds numeric,
  kind             text not null default 'work_tape' check (kind in ('work_tape','demo')),
  created_at       timestamptz not null default now(),
  deleted_at       timestamptz
);
create index if not exists idx_room_tapes_room on public.room_tapes(room_id, created_at);

alter table public.room_sessions enable row level security;
alter table public.room_members  enable row level security;
alter table public.room_tapes    enable row level security;
-- Intentionally no policies: deny-all for anon/authenticated; service role (edge function) bypasses RLS.
revoke all on public.room_sessions from anon, authenticated;
revoke all on public.room_members  from anon, authenticated;
revoke all on public.room_tapes    from anon, authenticated;

-- Private bucket for room audio. Uploads use one-time signed upload URLs minted by the edge
-- function for a single path inside one room; there are no storage policies for anon/authenticated.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('room-tapes', 'room-tapes', false, 52428800,
        array['audio/webm','audio/ogg','audio/mp4','audio/x-m4a','audio/m4a','audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/aac','audio/flac','audio/x-caf','audio/3gpp','video/mp4','video/webm'])
on conflict (id) do nothing;
