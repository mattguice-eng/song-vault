-- Lane A (ENG-5): calendar writes, phase 0 + Writes screen support.
-- Additive only: new nullable columns, a new UPDATE policy, a new table.
-- Backward compatible with the deployed app (which reads status IN ('upcoming','past')
-- and never selects the new columns).
-- Rollback: /workspace/song-vault-db-rollback/laneA/03_ROLLBACK_writes_phase0.sql

-- 1. Lifecycle columns on write_sessions.
--    status stays free text. Values used by the app:
--      upcoming | past (= needs logging) | logged | archived | cancelled | dismissed (declined at sync review)
ALTER TABLE public.write_sessions
  ADD COLUMN IF NOT EXISTS checked_in_at timestamptz,
  ADD COLUMN IF NOT EXISTS checked_in_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS room_id uuid,          -- live room (Lane C); no FK until that table ships
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_write_sessions_artist_status_date
  ON public.write_sessions (artist_id, status, event_date);
CREATE INDEX IF NOT EXISTS idx_write_sessions_song_id
  ON public.write_sessions (song_id) WHERE song_id IS NOT NULL;

DROP TRIGGER IF EXISTS write_sessions_set_updated_at ON public.write_sessions;
CREATE TRIGGER write_sessions_set_updated_at
  BEFORE UPDATE ON public.write_sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2. The app could never UPDATE a write (no UPDATE policy), so "Link to song" and the
--    "Log song marks the write done" step failed silently. Allow the artist, their
--    manager and their team (same rule as has_artist_access) to update their writes.
--    artist_id is pinned by WITH CHECK so a row can't be moved to another artist.
DROP POLICY IF EXISTS "Artist, manager and team can update write sessions" ON public.write_sessions;
CREATE POLICY "Artist, manager and team can update write sessions"
  ON public.write_sessions FOR UPDATE
  TO authenticated
  USING (public.has_artist_access(artist_id))
  WITH CHECK (public.has_artist_access(artist_id));

-- Team members could not see writes at all (SELECT was artist or any manager). Additive:
DROP POLICY IF EXISTS "Team members can view write sessions" ON public.write_sessions;
CREATE POLICY "Team members can view write sessions"
  ON public.write_sessions FOR SELECT
  TO authenticated
  USING (public.has_artist_access(artist_id));

-- 3. Remembered group emails (a band / management / publisher address that stands for
--    several writers). Private per artist. songwriter_ids point at today's songwriters
--    table; Lane B (writer identity) can migrate these ids when it ships.
CREATE TABLE IF NOT EXISTS public.write_email_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artist_id uuid NOT NULL REFERENCES public.artists(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND email <> ''),
  label text,
  songwriter_ids uuid[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (artist_id, email)
);

ALTER TABLE public.write_email_groups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.write_email_groups FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.write_email_groups TO authenticated;

DROP POLICY IF EXISTS "Artist, manager and team manage email groups" ON public.write_email_groups;
CREATE POLICY "Artist, manager and team manage email groups"
  ON public.write_email_groups FOR ALL
  TO authenticated
  USING (public.has_artist_access(artist_id))
  WITH CHECK (public.has_artist_access(artist_id));

DROP TRIGGER IF EXISTS write_email_groups_set_updated_at ON public.write_email_groups;
CREATE TRIGGER write_email_groups_set_updated_at
  BEFORE UPDATE ON public.write_email_groups
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
