-- Lane B / ENG-6 — B5 (requested by Lane A): two policies compared artist_team_members.artist_id to ITSELF
-- (atm.artist_id = atm.artist_id), so ANY team member of ANY artist matched every row.
--   songs: "Managers and team can view artist songs"  (SELECT)
--   publishing_deals: "Managers and team can manage deals"  (ALL)
-- Fix: compare to the row's artist. Legit team members of that artist keep access; manager/artist branches untouched.
alter policy "Managers and team can view artist songs" on public.songs
  using (
    (exists (select 1 from public.artists a where a.id = songs.artist_id and a.manager_id = auth.uid()))
    or (exists (select 1 from public.artist_team_members atm where atm.artist_id = songs.artist_id and atm.user_id = auth.uid()))
  );
alter policy "Managers and team can manage deals" on public.publishing_deals
  using (
    (exists (select 1 from public.artists a where a.id = publishing_deals.artist_id and a.manager_id = auth.uid()))
    or (exists (select 1 from public.artist_team_members atm where atm.artist_id = publishing_deals.artist_id and atm.user_id = auth.uid()))
  );
