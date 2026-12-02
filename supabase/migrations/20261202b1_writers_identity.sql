-- Lane B / ENG-6 — B1: shared writer identity + dated publishing info (ADDITIVE, backward compatible).
-- Existing `songwriters` rows stay as the per-account private contact card (the deployed app keeps
-- reading/writing it unchanged). Adds: writers (identity), writer_identifiers, writer_affiliations (+ publishers),
-- audit + duplicate-candidate tables, owner_account_id/writer_id on songwriters, writer_id/affiliation_id on cowriters.
-- Does NOT change any RLS on existing tables (see B2). Snapshot of pre-change data: schema lane_b_backup.

-- ───────────── helpers: accounts ─────────────
create or replace function public.primary_account_id(p_uid uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select p_uid where exists (select 1 from public.artists where manager_id = p_uid)),
    (select a.manager_id from public.artist_team_members atm join public.artists a on a.id = atm.artist_id
       where atm.user_id = p_uid and a.manager_id is not null limit 1),
    (select manager_id from public.artists where user_id = p_uid and manager_id is not null limit 1),
    p_uid)
$$;

create or replace function public.my_account_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select auth.uid() where auth.uid() is not null
  union select a.manager_id from public.artists a where a.user_id = auth.uid() and a.manager_id is not null
  union select a.manager_id from public.artist_team_members atm join public.artists a on a.id = atm.artist_id
        where atm.user_id = auth.uid() and a.manager_id is not null
$$;

create or replace function public.can_manage_song(p_song_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.songs s join public.artists a on a.id = s.artist_id
                  where s.id = p_song_id and (a.user_id = auth.uid() or a.manager_id = auth.uid()))
      or exists (select 1 from public.songs s join public.artist_team_members atm on atm.artist_id = s.artist_id
                  where s.id = p_song_id and atm.user_id = auth.uid())
$$;

-- ───────────── tables ─────────────
create table public.writers (
  id uuid primary key default gen_random_uuid(),
  display_name text not null,
  legal_name text,
  verification text not null default 'entered' check (verification in ('entered','self_confirmed','verified')),
  claimed_by_user_id uuid references public.profiles(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  merged_into_id uuid references public.writers(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index writers_claimed_by_uidx on public.writers(claimed_by_user_id) where claimed_by_user_id is not null;
create index writers_name_lower_idx on public.writers (lower(display_name));

create table public.writer_identifiers (
  id uuid primary key default gen_random_uuid(),
  writer_id uuid not null references public.writers(id) on delete cascade,
  kind text not null check (kind in ('email','phone','ipi','pro_member_no')),
  value_normalized text not null,
  value_display text,
  verified_at timestamptz,
  verified_method text,
  source text not null default 'contact',
  created_at timestamptz not null default now(),
  unique (writer_id, kind, value_normalized)
);
create index writer_identifiers_lookup_idx on public.writer_identifiers (kind, value_normalized);

create table public.writer_affiliations (
  id uuid primary key default gen_random_uuid(),
  writer_id uuid not null references public.writers(id) on delete cascade,
  effective_from date not null,
  effective_to date,
  pro text check (pro in ('ASCAP','BMI','SESAC','GMR','SOCAN','PRS','other')),
  ipi_number text,
  pro_member_no text,
  admin_name text,
  source text not null check (source in ('migration','contact_legacy','manager','writer_link','writer_account')),
  confirmed_at timestamptz,          -- set only when the WRITER confirmed it (link+code, or their own account)
  confirmed_method text,
  entered_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from),
  unique (writer_id, effective_from)
);
create index writer_affiliations_writer_idx on public.writer_affiliations (writer_id, effective_from desc);

create table public.writer_affiliation_publishers (
  id uuid primary key default gen_random_uuid(),
  affiliation_id uuid not null references public.writer_affiliations(id) on delete cascade,
  publisher_id uuid references public.publishers(id) on delete set null,
  publisher_name text,
  share_pct numeric(5,2) check (share_pct is null or (share_pct >= 0 and share_pct <= 100)),
  position int not null default 0,
  created_at timestamptz not null default now()
);
create index writer_aff_pub_idx on public.writer_affiliation_publishers (affiliation_id);

create table public.writer_affiliation_audit (
  id uuid primary key default gen_random_uuid(),
  writer_id uuid references public.writers(id) on delete cascade,
  affiliation_id uuid,
  action text not null,              -- create_forward | correct | apply_to_credits | writer_submit | migrate
  old_values jsonb,
  new_values jsonb,
  acted_by uuid,
  acted_via text,
  acted_at timestamptz not null default now()
);

create table public.writer_duplicate_candidates (
  id uuid primary key default gen_random_uuid(),
  writer_a uuid not null references public.writers(id) on delete cascade,
  writer_b uuid not null references public.writers(id) on delete cascade,
  reason text not null,
  status text not null default 'open',
  created_at timestamptz not null default now(),
  unique (writer_a, writer_b, reason),
  check (writer_a < writer_b)
);

alter table public.songwriters
  add column if not exists owner_account_id uuid references public.profiles(id) on delete set null,
  add column if not exists writer_id uuid references public.writers(id) on delete set null;
create index if not exists songwriters_owner_idx on public.songwriters (owner_account_id);
create index if not exists songwriters_writer_idx on public.songwriters (writer_id);

alter table public.cowriters
  add column if not exists writer_id uuid references public.writers(id) on delete set null,
  add column if not exists affiliation_id uuid references public.writer_affiliations(id) on delete set null;
create index if not exists cowriters_writer_idx on public.cowriters (writer_id);
create index if not exists cowriters_affiliation_idx on public.cowriters (affiliation_id);

-- ───────────── normalizers / lookups ─────────────
create or replace function public.wn_email(t text) returns text language sql immutable as $$ select nullif(lower(btrim(t)), '') $$;
create or replace function public.wn_digits(t text) returns text language sql immutable as $$
  select nullif(case when length(d) = 11 and left(d,1) = '1' then substr(d,2) else d end, '')
  from (select regexp_replace(coalesce(t,''), '\D', '', 'g') as d) x
$$;
create or replace function public.wn_ipi(t text) returns text language sql immutable as $$
  select nullif(regexp_replace(coalesce(t,''), '\D', '', 'g'), '') $$;

create or replace function public.writer_affiliation_on(p_writer uuid, p_date date) returns public.writer_affiliations
language sql stable security definer set search_path = public as $$
  select a.* from public.writer_affiliations a
   where a.writer_id = p_writer and a.effective_from <= p_date and (a.effective_to is null or a.effective_to >= p_date)
   order by a.effective_from desc limit 1
$$;

create or replace function public.i_have_contact_for(p_writer uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.songwriters s where s.writer_id = p_writer
                   and s.owner_account_id in (select public.my_account_ids()))
      or exists (select 1 from public.writers w where w.id = p_writer and w.claimed_by_user_id = auth.uid())
$$;

-- ───────────── internal helpers (not callable by clients) ─────────────
create or replace function public._writer_upsert_identifier(p_writer uuid, p_kind text, p_value text, p_source text,
                                                            p_verified boolean default false, p_method text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_norm text;
begin
  v_norm := case p_kind when 'email' then public.wn_email(p_value) when 'phone' then public.wn_digits(p_value)
                        else public.wn_ipi(p_value) end;
  if v_norm is null then return; end if;
  insert into public.writer_identifiers (writer_id, kind, value_normalized, value_display, verified_at, verified_method, source)
  values (p_writer, p_kind, v_norm, btrim(p_value), case when p_verified then now() end, case when p_verified then p_method end, p_source)
  on conflict (writer_id, kind, value_normalized) do update
    set verified_at = coalesce(public.writer_identifiers.verified_at, excluded.verified_at),
        verified_method = coalesce(public.writer_identifiers.verified_method, excluded.verified_method);
  insert into public.writer_duplicate_candidates (writer_a, writer_b, reason)
  select least(p_writer, i.writer_id), greatest(p_writer, i.writer_id), p_kind
    from public.writer_identifiers i
   where i.kind = p_kind and i.value_normalized = v_norm and i.writer_id <> p_writer
  on conflict do nothing;
end $$;

create or replace function public._writer_set_publishers(p_aff uuid, p_publishers jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare e jsonb; i int := 0; v_pid uuid; v_name text; v_share numeric; v_total numeric := 0;
begin
  delete from public.writer_affiliation_publishers where affiliation_id = p_aff;
  if p_publishers is null or jsonb_typeof(p_publishers) <> 'array' then return; end if;
  for e in select * from jsonb_array_elements(p_publishers) loop
    v_pid := nullif(e->>'publisher_id','')::uuid;
    v_name := nullif(btrim(coalesce(e->>'name', e->>'publisher_name', '')), '');
    v_share := nullif(e->>'share_pct','')::numeric;
    if v_pid is not null and v_name is null then select name into v_name from public.publishers where id = v_pid; end if;
    continue when v_pid is null and v_name is null;
    if v_share is not null and (v_share < 0 or v_share > 100) then raise exception 'Publisher share must be between 0 and 100'; end if;
    v_total := v_total + coalesce(v_share, 0);
    insert into public.writer_affiliation_publishers (affiliation_id, publisher_id, publisher_name, share_pct, position)
    values (p_aff, v_pid, left(v_name, 200), v_share, i);
    i := i + 1;
  end loop;
  if v_total > 100.0001 then raise exception 'Publisher shares add up to more than 100%%'; end if;
end $$;

create or replace function public._writer_aff_json(p_aff public.writer_affiliations, p_full boolean default true) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when p_aff.id is null then null else jsonb_build_object(
    'id', p_aff.id, 'effective_from', p_aff.effective_from, 'effective_to', p_aff.effective_to,
    'pro', p_aff.pro, 'ipi_number', p_aff.ipi_number, 'admin_name', p_aff.admin_name,
    'pro_member_no', case when p_full then p_aff.pro_member_no end,
    'verified', p_aff.confirmed_at is not null, 'confirmed_at', p_aff.confirmed_at, 'source', p_aff.source,
    'publishers', coalesce((select jsonb_agg(jsonb_build_object('publisher_id', p.publisher_id, 'name', p.publisher_name, 'share_pct', p.share_pct) order by p.position)
                              from public.writer_affiliation_publishers p where p.affiliation_id = p_aff.id), '[]'::jsonb)) end
$$;

-- Keep the identity's OPEN, not-yet-confirmed version in step with legacy contact fields (old app edits).
create or replace function public._writer_sync_legacy_affiliation(p_writer uuid, p_pro text, p_ipi text, p_pub_id uuid, p_pub_name text, p_source text)
returns void language plpgsql security definer set search_path = public as $$
declare v_open public.writer_affiliations; v_name text;
begin
  v_name := coalesce(nullif(btrim(p_pub_name),''), (select name from public.publishers where id = p_pub_id));
  select * into v_open from public.writer_affiliations where writer_id = p_writer and effective_to is null order by effective_from desc limit 1;
  if v_open.id is null then
    if p_pro is null and nullif(btrim(coalesce(p_ipi,'')),'') is null and p_pub_id is null and v_name is null then return; end if;
    insert into public.writer_affiliations (writer_id, effective_from, pro, ipi_number, source)
    values (p_writer, date '1900-01-01', p_pro, nullif(btrim(coalesce(p_ipi,'')),''), p_source) returning * into v_open;
  elsif v_open.confirmed_at is null then
    update public.writer_affiliations set pro = p_pro, ipi_number = nullif(btrim(coalesce(p_ipi,'')),''), updated_at = now() where id = v_open.id;
  else
    return;  -- writer-confirmed version: legacy edits never overwrite it
  end if;
  delete from public.writer_affiliation_publishers where affiliation_id = v_open.id;
  if p_pub_id is not null or v_name is not null then
    insert into public.writer_affiliation_publishers (affiliation_id, publisher_id, publisher_name) values (v_open.id, p_pub_id, v_name);
  end if;
end $$;

-- ───────────── triggers: songwriters ─────────────
create or replace function public.trg_songwriters_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.owner_account_id is null then
    new.owner_account_id := public.primary_account_id(coalesce(auth.uid(), new.created_by));
  end if;
  if new.writer_id is null then
    insert into public.writers (display_name, legal_name, created_by)
    values (new.name, new.legal_name, coalesce(new.created_by, auth.uid())) returning id into new.writer_id;
    perform public._writer_upsert_identifier(new.writer_id, 'email', new.email, 'contact');
    perform public._writer_upsert_identifier(new.writer_id, 'phone', new.phone, 'contact');
    perform public._writer_upsert_identifier(new.writer_id, 'ipi', new.ipi_number, 'contact');
    perform public._writer_sync_legacy_affiliation(new.writer_id, new.pro, new.ipi_number, new.publisher_id, new.publisher_name, 'contact_legacy');
  end if;
  return new;
end $$;
create trigger songwriters_before_insert before insert on public.songwriters
  for each row execute function public.trg_songwriters_before_insert();

create or replace function public.trg_songwriters_before_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- ownership and identity link are immutable once set (clients can't move a card to another account)
  if old.owner_account_id is not null then new.owner_account_id := old.owner_account_id; end if;
  if old.writer_id is not null then new.writer_id := old.writer_id; end if;
  return new;
end $$;
create trigger songwriters_before_update before update on public.songwriters
  for each row execute function public.trg_songwriters_before_update();

create or replace function public.trg_songwriters_after_update() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_other int;
begin
  if coalesce(current_setting('songvault.skip_sync', true), '') = '1' or new.writer_id is null then return new; end if;
  -- identifiers: add the new value; drop the replaced value if it was only ever an unverified contact entry
  if new.email is distinct from old.email then
    perform public._writer_upsert_identifier(new.writer_id, 'email', new.email, 'contact');
    if public.wn_email(old.email) is not null and public.wn_email(old.email) is distinct from public.wn_email(new.email) then
      delete from public.writer_identifiers where writer_id = new.writer_id and kind = 'email'
        and value_normalized = public.wn_email(old.email) and verified_at is null and source = 'contact'
        and not exists (select 1 from public.songwriters s where s.writer_id = new.writer_id and s.id <> new.id and public.wn_email(s.email) = public.wn_email(old.email));
    end if;
  end if;
  if new.phone is distinct from old.phone then
    perform public._writer_upsert_identifier(new.writer_id, 'phone', new.phone, 'contact');
    if public.wn_digits(old.phone) is not null and public.wn_digits(old.phone) is distinct from public.wn_digits(new.phone) then
      delete from public.writer_identifiers where writer_id = new.writer_id and kind = 'phone'
        and value_normalized = public.wn_digits(old.phone) and verified_at is null and source = 'contact'
        and not exists (select 1 from public.songwriters s where s.writer_id = new.writer_id and s.id <> new.id and public.wn_digits(s.phone) = public.wn_digits(old.phone));
    end if;
  end if;
  if new.ipi_number is distinct from old.ipi_number then
    perform public._writer_upsert_identifier(new.writer_id, 'ipi', new.ipi_number, 'contact');
    if public.wn_ipi(old.ipi_number) is not null and public.wn_ipi(old.ipi_number) is distinct from public.wn_ipi(new.ipi_number) then
      delete from public.writer_identifiers where writer_id = new.writer_id and kind = 'ipi'
        and value_normalized = public.wn_ipi(old.ipi_number) and verified_at is null and source = 'contact'
        and not exists (select 1 from public.songwriters s where s.writer_id = new.writer_id and s.id <> new.id and public.wn_ipi(s.ipi_number) = public.wn_ipi(old.ipi_number));
    end if;
  end if;
  if new.pro is distinct from old.pro or new.ipi_number is distinct from old.ipi_number
     or new.publisher_id is distinct from old.publisher_id or new.publisher_name is distinct from old.publisher_name then
    perform public._writer_sync_legacy_affiliation(new.writer_id, new.pro, new.ipi_number, new.publisher_id, new.publisher_name, 'contact_legacy');
  end if;
  if new.name is distinct from old.name or new.legal_name is distinct from old.legal_name then
    select count(*) into v_other from public.songwriters s where s.writer_id = new.writer_id and s.id <> new.id;
    if v_other = 0 then
      update public.writers set display_name = new.name, legal_name = coalesce(new.legal_name, legal_name), updated_at = now()
       where id = new.writer_id and claimed_by_user_id is null and verification = 'entered';
    end if;
  end if;
  return new;
end $$;
create trigger songwriters_after_update after update of name, legal_name, email, phone, ipi_number, pro, publisher_id, publisher_name
  on public.songwriters for each row execute function public.trg_songwriters_after_update();

create or replace function public.trg_songwriters_after_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.writer_id is not null
     and not exists (select 1 from public.songwriters s where s.writer_id = old.writer_id)
     and not exists (select 1 from public.writers w where w.id = old.writer_id and (w.claimed_by_user_id is not null or w.verification <> 'entered'))
     and not exists (select 1 from public.writer_affiliations a where a.writer_id = old.writer_id and a.confirmed_at is not null) then
    delete from public.writers where id = old.writer_id;
  end if;
  return old;
end $$;
create trigger songwriters_after_delete after delete on public.songwriters
  for each row execute function public.trg_songwriters_after_delete();

-- ───────────── cowriters: link to identity + snapshot of the version valid on date written (INSERT only) ─────────────
create or replace function public.trg_cowriters_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_date date; aff public.writer_affiliations; pub record;
begin
  if new.writer_id is null and new.songwriter_id is not null then
    select writer_id into new.writer_id from public.songwriters where id = new.songwriter_id;
  end if;
  if new.writer_id is not null and new.affiliation_id is null then
    select date_written into v_date from public.songs where id = new.song_id;
    aff := public.writer_affiliation_on(new.writer_id, coalesce(v_date, current_date));
    if aff.id is not null then
      new.affiliation_id := aff.id;
      -- fill ONLY blanks; values the user typed are never overwritten
      new.pro := coalesce(new.pro, aff.pro);
      new.ipi_number := coalesce(nullif(btrim(coalesce(new.ipi_number,'')), ''), aff.ipi_number);
      if new.publisher_id is null and nullif(btrim(coalesce(new.publisher_name,'')), '') is null then
        select p.publisher_id, p.publisher_name into pub from public.writer_affiliation_publishers p
         where p.affiliation_id = aff.id order by p.position limit 1;
        new.publisher_id := pub.publisher_id; new.publisher_name := pub.publisher_name;
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger cowriters_before_insert before insert on public.cowriters
  for each row execute function public.trg_cowriters_before_insert();

-- ───────────── backfill (75 existing writers; nothing on songwriters/cowriters data is altered except the new link columns) ─────────────
do $$
declare r record; v_default_acct uuid; v_wid uuid; v_open public.writer_affiliations;
begin
  select manager_id into v_default_acct from public.artists where manager_id is not null group by manager_id order by count(*) desc limit 1;
  for r in select * from public.songwriters where writer_id is null order by created_at loop
    insert into public.writers (display_name, legal_name, created_by, created_at)
    values (r.name, r.legal_name, r.created_by, r.created_at) returning id into v_wid;
    update public.songwriters sw set
      writer_id = v_wid,
      owner_account_id = coalesce(sw.owner_account_id,
        (select a.manager_id from public.cowriters c join public.songs s on s.id = c.song_id join public.artists a on a.id = s.artist_id
          where c.songwriter_id = sw.id and a.manager_id is not null group by a.manager_id order by count(*) desc limit 1),
        public.primary_account_id(sw.created_by), v_default_acct)
     where sw.id = r.id;
    perform public._writer_upsert_identifier(v_wid, 'email', r.email, 'migration');
    perform public._writer_upsert_identifier(v_wid, 'phone', r.phone, 'migration');
    perform public._writer_upsert_identifier(v_wid, 'ipi', r.ipi_number, 'migration');
    perform public._writer_sync_legacy_affiliation(v_wid, r.pro, r.ipi_number, r.publisher_id, r.publisher_name, 'migration');
    update public.writer_affiliations set source = 'migration' where writer_id = v_wid;
  end loop;
  update public.cowriters c set writer_id = sw.writer_id from public.songwriters sw where sw.id = c.songwriter_id and c.writer_id is null;
  insert into public.writer_affiliation_audit (writer_id, action, new_values, acted_via)
    select writer_id, 'migrate', jsonb_build_object('from_songwriter', id), 'migration B1' from public.songwriters;
end $$;

-- ───────────── RLS on new tables (reads for linked accounts only; all writes go through RPCs) ─────────────
alter table public.writers enable row level security;
alter table public.writer_identifiers enable row level security;
alter table public.writer_affiliations enable row level security;
alter table public.writer_affiliation_publishers enable row level security;
alter table public.writer_affiliation_audit enable row level security;
alter table public.writer_duplicate_candidates enable row level security;
revoke all on public.writers, public.writer_identifiers, public.writer_affiliations, public.writer_affiliation_publishers,
              public.writer_affiliation_audit, public.writer_duplicate_candidates from anon, authenticated;
grant select on public.writers, public.writer_affiliations, public.writer_affiliation_publishers to authenticated;
create policy "linked accounts read writers" on public.writers for select to authenticated using (public.i_have_contact_for(id));
create policy "linked accounts read affiliations" on public.writer_affiliations for select to authenticated using (public.i_have_contact_for(writer_id));
create policy "linked accounts read affiliation publishers" on public.writer_affiliation_publishers for select to authenticated
  using (exists (select 1 from public.writer_affiliations a where a.id = affiliation_id and public.i_have_contact_for(a.writer_id)));

-- ───────────── function privileges ─────────────
revoke execute on function public.primary_account_id(uuid), public.my_account_ids(), public.can_manage_song(uuid),
  public.writer_affiliation_on(uuid, date), public.i_have_contact_for(uuid),
  public._writer_upsert_identifier(uuid, text, text, text, boolean, text), public._writer_set_publishers(uuid, jsonb),
  public._writer_aff_json(public.writer_affiliations, boolean), public._writer_sync_legacy_affiliation(uuid, text, text, uuid, text, text),
  public.trg_songwriters_before_insert(), public.trg_songwriters_before_update(), public.trg_songwriters_after_update(),
  public.trg_songwriters_after_delete(), public.trg_cowriters_before_insert()
  from public, anon, authenticated;
-- RLS helpers must be callable by authenticated (policies evaluate them as the caller)
grant execute on function public.my_account_ids(), public.i_have_contact_for(uuid), public.can_manage_song(uuid) to authenticated;
