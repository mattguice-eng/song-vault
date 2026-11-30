-- Applied 2026-11-29 via Supabase connector (migration: security_hardening_backward_compatible)
-- Every statement here is compatible with the currently deployed web app (main @ e3b30bf).

-- 1) Non-secret "is Google Calendar connected" flag, so the client no longer needs to read
--    google_refresh_token. Old code selecting * just gets one extra column.
alter table public.artists
  add column if not exists google_calendar_connected boolean
  generated always as (google_refresh_token is not null) stored;

-- 2) Pin search_path on functions flagged by the advisor (all bodies use schema-qualified names)
alter function public.has_artist_access(uuid) set search_path = public;
alter function public.is_team_member(uuid, uuid) set search_path = public;
alter function public.lookup_profile_by_email(text) set search_path = public;
alter function public.handle_team_invite_on_signup() set search_path = public;
alter function public.update_song_splits() set search_path = public;
alter function public.handle_new_user() set search_path = public;
alter function public.advance_song_status() set search_path = public;
alter function public.set_updated_at() set search_path = public;

-- 3) EXECUTE on SECURITY DEFINER functions
--    Trigger functions: never called directly (Postgres doesn't check EXECUTE when a trigger fires).
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.handle_team_invite_on_signup() from public, anon, authenticated;
revoke execute on function public.update_song_splits() from public, anon, authenticated;
revoke execute on function public.advance_song_status() from public, anon, authenticated;
grant execute on function public.handle_new_user() to supabase_auth_admin, service_role;
grant execute on function public.handle_team_invite_on_signup() to supabase_auth_admin, service_role;
grant execute on function public.update_song_splits() to service_role;
grant execute on function public.advance_song_status() to service_role;
--    Email -> profile lookup: not called by the app or any edge function; was callable by anyone
--    with the anon key (user/email enumeration).
revoke execute on function public.lookup_profile_by_email(text) from public, anon, authenticated;
grant execute on function public.lookup_profile_by_email(text) to service_role;
--    RLS helpers: needed by signed-in users (used in policies), not by signed-out callers.
revoke execute on function public.has_artist_access(uuid) from public, anon;
revoke execute on function public.is_team_member(uuid, uuid) from public, anon;
revoke execute on function public.user_is_credited_on_song(uuid) from public, anon;
grant execute on function public.has_artist_access(uuid) to authenticated, service_role;
grant execute on function public.is_team_member(uuid, uuid) to authenticated, service_role;
grant execute on function public.user_is_credited_on_song(uuid) to authenticated, service_role;

-- 4) handle_new_user: only honor raw_user_meta_data.artist_id for users created by an admin
--    invite (invite-artist edge function). A self sign-up could otherwise pass any artist_id
--    in signUp() metadata and become that artist's user_id (full access via RLS).
create or replace function public.handle_new_user()
 returns trigger
 language plpgsql
 security definer
 set search_path = public
as $function$
declare
  artist_id_meta text;
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'full_name', ''),
    coalesce(new.raw_user_meta_data->>'role', 'artist')
  );

  artist_id_meta := new.raw_user_meta_data->>'artist_id';
  if artist_id_meta is not null and new.invited_at is not null then
    update public.artists
      set user_id = new.id
      where id = artist_id_meta::uuid;
  end if;

  return new;
end;
$function$;
