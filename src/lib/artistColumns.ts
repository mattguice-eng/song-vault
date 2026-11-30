/**
 * Columns the app reads from public.artists. Never select '*': the table also holds
 * google_refresh_token, which must stay server-side (only the sync-calendar edge
 * function uses it). Use google_calendar_connected to know whether a calendar is linked.
 * (Kept as one string literal so supabase-js can infer the row type.)
 */
export const ARTIST_COLUMNS =
  'id, user_id, manager_id, stage_name, real_name, created_at, updated_at, avatar_url, spotify_url, invite_email, invite_sent_at, google_calendar_id, google_calendar_name, google_calendar_connected, calendar_sync_from, calendar_last_synced_at' as const
