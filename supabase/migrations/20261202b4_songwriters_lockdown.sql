-- Lane B / ENG-6 — B4: lock down the writer list. Before: ANY signed-in user could read/edit/delete ANY writer
-- (policy "All authenticated users can manage songwriters" = auth.uid() IS NOT NULL).
-- After: a card is visible/editable only to the account that owns it (manager, plus that manager's artist(s) and team) and to the
-- writer it is linked to (existing user_id feature). Other accounts reach shared writers only through search_writers()/add_writer_to_account().
-- Backward compatible: every existing row has owner_account_id (set by B1 backfill; new rows get it from a trigger), so the deployed app's
-- plain table queries (select *, insert with created_by, update, ilike lookups) keep working for the owning account.

drop policy if exists "All authenticated users can manage songwriters" on public.songwriters;
drop policy if exists "Authenticated users can read songwriter registry" on public.songwriters;
drop policy if exists "Managers can update any songwriter entry" on public.songwriters;
drop policy if exists "Managers and artists can create songwriter entries" on public.songwriters;
drop policy if exists "Account members read own writer cards" on public.songwriters;
drop policy if exists "Account members update own writer cards" on public.songwriters;
drop policy if exists "Account members delete own writer cards" on public.songwriters;
drop policy if exists "Account members create own writer cards" on public.songwriters;

create policy "Account members read own writer cards" on public.songwriters
  for select to authenticated
  using (owner_account_id in (select public.my_account_ids()) or user_id = auth.uid());

create policy "Account members create own writer cards" on public.songwriters
  for insert to authenticated
  with check (
    owner_account_id in (select public.my_account_ids())
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = any (array['manager','artist','writer']))
  );

create policy "Account members update own writer cards" on public.songwriters
  for update to authenticated
  using (owner_account_id in (select public.my_account_ids()))
  with check (owner_account_id in (select public.my_account_ids()));

create policy "Account members delete own writer cards" on public.songwriters
  for delete to authenticated
  using (owner_account_id in (select public.my_account_ids()));
-- kept as-is: "Writers can update their own entry" (UPDATE using user_id = auth.uid())

-- anon never needs this table (policies already required auth.uid(); remove the table grant as defence in depth)
revoke all on public.songwriters from anon;
