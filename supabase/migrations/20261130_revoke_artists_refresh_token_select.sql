-- APPLIED 2026-11-30 ~10:20 AM CT (migration revoke_artists_refresh_token_select), after the
-- Vercel deploy is live. The currently deployed web app (main @ e3b30bf) runs
-- select('*') on public.artists, which fails with "permission denied" once table-level
-- SELECT is replaced by column-level SELECT. (iOS build 5+ already selects explicit columns.)
--
-- Effect: signed-in users can read every artists column EXCEPT google_refresh_token.
-- The sync-calendar edge function uses the service role and is unaffected.
-- NOTE: any column added to public.artists later must be added to this grant.

revoke select on public.artists from anon, authenticated;
grant select (
  id, user_id, manager_id, stage_name, real_name, created_at, updated_at,
  avatar_url, spotify_url, invite_email, invite_sent_at,
  google_calendar_id, google_calendar_name, google_calendar_connected,
  calendar_sync_from, calendar_last_synced_at
) on public.artists to authenticated;

-- Verify afterwards (should be false / true):
-- select has_column_privilege('authenticated','public.artists','google_refresh_token','SELECT'),
--        has_column_privilege('authenticated','public.artists','stage_name','SELECT');
