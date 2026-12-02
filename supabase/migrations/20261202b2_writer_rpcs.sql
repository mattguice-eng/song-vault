-- Lane B / ENG-6 — B2: client RPCs (search across accounts, add-to-account link, dated publishing info actions).
-- Additive. Every function is SECURITY DEFINER with a fixed search_path and checks auth.uid() itself.

create table if not exists public.writer_credit_updates (
  id uuid primary key default gen_random_uuid(),
  cowriter_id uuid not null references public.cowriters(id) on delete cascade,
  affiliation_id uuid not null references public.writer_affiliations(id) on delete cascade,
  writer_id uuid not null references public.writers(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','applied','dismissed')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid
);
create index if not exists writer_credit_updates_writer_idx on public.writer_credit_updates (writer_id, status);
alter table public.writer_credit_updates enable row level security;
revoke all on public.writer_credit_updates from anon, authenticated;

-- ── validation ──
create or replace function public._writer_clean_aff_input(p_pro text, p_ipi text, out o_pro text, out o_ipi text)
language plpgsql immutable as $$
begin
  o_pro := nullif(btrim(coalesce(p_pro, '')), '');
  if o_pro is not null and o_pro not in ('ASCAP','BMI','SESAC','GMR','SOCAN','PRS','other') then
    raise exception 'Unknown PRO "%"', o_pro using errcode = '22023';
  end if;
  o_ipi := public.wn_ipi(p_ipi);
  if o_ipi is not null and (length(o_ipi) < 5 or length(o_ipi) > 11) then
    raise exception 'IPI numbers are 5 to 11 digits' using errcode = '22023';
  end if;
end $$;

create or replace function public._writer_assert_can_edit(p_writer uuid, p_aff public.writer_affiliations default null) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare w public.writers; v_claimant boolean;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into w from public.writers where id = p_writer and merged_into_id is null;
  if not found then raise exception 'Writer not found' using errcode = 'P0002'; end if;
  v_claimant := coalesce(w.claimed_by_user_id = auth.uid(), false);
  if not v_claimant then
    if not public.i_have_contact_for(p_writer) then raise exception 'Not allowed' using errcode = '42501'; end if;
    if w.claimed_by_user_id is not null then
      raise exception 'This writer manages their own info. Use Request info to ask them to update it.' using errcode = '42501';
    end if;
    if p_aff.id is not null and p_aff.confirmed_at is not null then
      raise exception 'This info was confirmed by the writer. Use Request info to ask them to update it.' using errcode = '42501';
    end if;
  end if;
  return v_claimant;
end $$;

-- Point the legacy fields on the caller's own contact cards at the version valid today (keeps older app builds in step).
create or replace function public._writer_refresh_my_contacts(p_writer uuid) returns void
language plpgsql security definer set search_path = public as $$
declare aff public.writer_affiliations; pub record;
begin
  aff := public.writer_affiliation_on(p_writer, current_date);
  select publisher_id, publisher_name into pub from public.writer_affiliation_publishers where affiliation_id = aff.id order by position limit 1;
  perform set_config('songvault.skip_sync', '1', true);
  update public.songwriters set pro = aff.pro, ipi_number = coalesce(aff.ipi_number, ipi_number),
         publisher_id = pub.publisher_id, publisher_name = case when pub.publisher_id is null then pub.publisher_name end
   where writer_id = p_writer and owner_account_id in (select public.my_account_ids()) and aff.id is not null;
  perform set_config('songvault.skip_sync', '0', true);
end $$;

-- ── "from this date forward": new dated version; nothing before the date and no existing song is touched ──
create or replace function public.writer_set_affiliation_from(
  p_writer_id uuid, p_effective_from date, p_pro text, p_ipi text, p_pro_member_no text, p_admin_name text, p_publishers jsonb default '[]'
) returns jsonb language plpgsql security definer set search_path = public as $$
declare cur public.writer_affiliations; n public.writer_affiliations; v_claimant boolean; nxt date; v_pro text; v_ipi text;
begin
  if p_effective_from is null then raise exception 'Choose the date this takes effect' using errcode = '22023'; end if;
  perform 1 from public.writers where id = p_writer_id for update;
  select * into cur from public.writer_affiliations where writer_id = p_writer_id and effective_from <= p_effective_from
     and (effective_to is null or effective_to >= p_effective_from) order by effective_from desc limit 1;
  v_claimant := public._writer_assert_can_edit(p_writer_id, cur);
  select o_pro, o_ipi into v_pro, v_ipi from public._writer_clean_aff_input(p_pro, p_ipi);
  if cur.id is not null and cur.effective_from = p_effective_from then
    raise exception 'A version already starts on that date. Use "Fix a past error" to change it, or pick a different date.' using errcode = '23505';
  end if;
  select min(effective_from) - 1 into nxt from public.writer_affiliations where writer_id = p_writer_id and effective_from > p_effective_from;
  if cur.id is not null then
    update public.writer_affiliations set effective_to = p_effective_from - 1, updated_at = now() where id = cur.id;
  end if;
  insert into public.writer_affiliations (writer_id, effective_from, effective_to, pro, ipi_number, pro_member_no, admin_name, source, confirmed_at, confirmed_method, entered_by)
  values (p_writer_id, p_effective_from, nxt, v_pro, v_ipi, nullif(btrim(coalesce(p_pro_member_no,'')),''), nullif(btrim(coalesce(p_admin_name,'')),''),
          case when v_claimant then 'writer_account' else 'manager' end,
          case when v_claimant then now() end, case when v_claimant then 'account' end, auth.uid())
  returning * into n;
  perform public._writer_set_publishers(n.id, p_publishers);
  if v_ipi is not null then perform public._writer_upsert_identifier(p_writer_id, 'ipi', v_ipi, case when v_claimant then 'writer_account' else 'manager' end, v_claimant, 'account'); end if;
  insert into public.writer_affiliation_audit (writer_id, affiliation_id, action, old_values, new_values, acted_by, acted_via)
  values (p_writer_id, n.id, 'create_forward', public._writer_aff_json(cur), public._writer_aff_json(n), auth.uid(), 'app');
  perform public._writer_refresh_my_contacts(p_writer_id);
  return public._writer_aff_json(n);
end $$;

-- ── shared core for "fix a past error" (used by the app and by the public writer link) ──
create or replace function public._writer_apply_correction(
  p_aff_id uuid, p_pro text, p_ipi text, p_pro_member_no text, p_admin_name text, p_publishers jsonb,
  p_confirm boolean, p_method text, p_by uuid, p_via text
) returns int language plpgsql security definer set search_path = public as $$
declare old public.writer_affiliations; old_json jsonb; old_pub text; v_n int := 0; v_same boolean;
begin
  select * into old from public.writer_affiliations where id = p_aff_id for update;
  if not found then raise exception 'Version not found' using errcode = 'P0002'; end if;
  old_json := public._writer_aff_json(old);
  select publisher_name into old_pub from public.writer_affiliation_publishers where affiliation_id = old.id order by position limit 1;
  -- credits that currently carry exactly the old values are the ones a correction should offer to update
  insert into public.writer_credit_updates (cowriter_id, affiliation_id, writer_id)
  select c.id, old.id, old.writer_id from public.cowriters c
   where c.affiliation_id = old.id
     and c.pro is not distinct from old.pro
     and coalesce(c.ipi_number, '') = coalesce(old.ipi_number, '')
     and coalesce(c.publisher_name, (select name from public.publishers where id = c.publisher_id), '') = coalesce(old_pub, '')
     and not exists (select 1 from public.writer_credit_updates u where u.cowriter_id = c.id and u.affiliation_id = old.id and u.status = 'pending');
  update public.writer_affiliations set pro = p_pro, ipi_number = p_ipi, pro_member_no = nullif(btrim(coalesce(p_pro_member_no,'')),''),
         admin_name = nullif(btrim(coalesce(p_admin_name,'')),''), updated_at = now(),
         confirmed_at = case when p_confirm then now() else confirmed_at end,
         confirmed_method = case when p_confirm then p_method else confirmed_method end,
         source = case when p_confirm and p_via = 'writer_link' then 'writer_link' when p_confirm then 'writer_account' else source end
   where id = old.id;
  perform public._writer_set_publishers(old.id, p_publishers);
  -- if nothing actually changed for credits, withdraw the queued updates
  select (pro is not distinct from old.pro and coalesce(ipi_number,'') = coalesce(old.ipi_number,'')
          and coalesce((select publisher_name from public.writer_affiliation_publishers where affiliation_id = old.id order by position limit 1),'') = coalesce(old_pub,''))
    into v_same from public.writer_affiliations where id = old.id;
  if v_same then
    delete from public.writer_credit_updates where affiliation_id = old.id and status = 'pending' and created_at = now();
  end if;
  select count(*) into v_n from public.writer_credit_updates where affiliation_id = old.id and status = 'pending';
  insert into public.writer_affiliation_audit (writer_id, affiliation_id, action, old_values, new_values, acted_by, acted_via)
  values (old.writer_id, old.id, 'correct', old_json, public._writer_aff_json((select a from public.writer_affiliations a where a.id = old.id)), p_by, p_via);
  return v_n;
end $$;

create or replace function public.writer_correct_affiliation(
  p_affiliation_id uuid, p_pro text, p_ipi text, p_pro_member_no text, p_admin_name text, p_publishers jsonb default '[]'
) returns jsonb language plpgsql security definer set search_path = public as $$
declare cur public.writer_affiliations; v_claimant boolean; v_pro text; v_ipi text; v_pending int;
begin
  select * into cur from public.writer_affiliations where id = p_affiliation_id;
  if not found then raise exception 'Version not found' using errcode = 'P0002'; end if;
  v_claimant := public._writer_assert_can_edit(cur.writer_id, cur);
  select o_pro, o_ipi into v_pro, v_ipi from public._writer_clean_aff_input(p_pro, p_ipi);
  v_pending := public._writer_apply_correction(cur.id, v_pro, v_ipi, p_pro_member_no, p_admin_name, p_publishers, v_claimant, 'account', auth.uid(), 'app');
  if v_ipi is not null then perform public._writer_upsert_identifier(cur.writer_id, 'ipi', v_ipi, case when v_claimant then 'writer_account' else 'manager' end, v_claimant, 'account'); end if;
  perform public._writer_refresh_my_contacts(cur.writer_id);
  return jsonb_build_object('affiliation', public._writer_aff_json((select a from public.writer_affiliations a where a.id = cur.id)), 'pending_credit_updates', v_pending);
end $$;

-- ── approval step for corrections: songs keep their snapshot until someone approves ──
create or replace function public.writer_pending_credit_updates(p_contact_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_writer uuid;
begin
  select writer_id into v_writer from public.songwriters where id = p_contact_id and owner_account_id in (select public.my_account_ids());
  if v_writer is null then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'update_id', u.id, 'cowriter_id', c.id, 'song_id', s.id, 'title', s.title, 'date_written', s.date_written,
      'current', jsonb_build_object('pro', c.pro, 'ipi_number', c.ipi_number, 'publisher', coalesce(c.publisher_name, (select name from public.publishers where id = c.publisher_id))),
      'proposed', jsonb_build_object('pro', a.pro, 'ipi_number', a.ipi_number,
                  'publisher', (select publisher_name from public.writer_affiliation_publishers where affiliation_id = a.id order by position limit 1))
    ) order by s.date_written desc)
    from public.writer_credit_updates u
    join public.cowriters c on c.id = u.cowriter_id join public.songs s on s.id = c.song_id
    join public.writer_affiliations a on a.id = u.affiliation_id
    where u.writer_id = v_writer and u.status = 'pending' and public.can_manage_song(s.id)), '[]'::jsonb);
end $$;

create or replace function public.writer_apply_credit_updates(p_update_ids uuid[]) returns int
language plpgsql security definer set search_path = public as $$
declare v_n int := 0; r record; pub record;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  for r in select u.id, u.cowriter_id, u.affiliation_id, c.song_id from public.writer_credit_updates u
             join public.cowriters c on c.id = u.cowriter_id
            where u.id = any(p_update_ids) and u.status = 'pending' loop
    continue when not public.can_manage_song(r.song_id);
    select publisher_id, publisher_name into pub from public.writer_affiliation_publishers where affiliation_id = r.affiliation_id order by position limit 1;
    update public.cowriters c set pro = a.pro, ipi_number = a.ipi_number, publisher_id = pub.publisher_id, publisher_name = case when pub.publisher_id is null then pub.publisher_name end
      from public.writer_affiliations a where a.id = r.affiliation_id and c.id = r.cowriter_id;
    update public.writer_credit_updates set status = 'applied', resolved_at = now(), resolved_by = auth.uid() where id = r.id;
    insert into public.writer_affiliation_audit (writer_id, affiliation_id, action, new_values, acted_by, acted_via)
      select writer_id, affiliation_id, 'apply_to_credits', jsonb_build_object('cowriter_id', cowriter_id), auth.uid(), 'app' from public.writer_credit_updates where id = r.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create or replace function public.writer_dismiss_credit_updates(p_update_ids uuid[]) returns int
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  update public.writer_credit_updates u set status = 'dismissed', resolved_at = now(), resolved_by = auth.uid()
   where u.id = any(p_update_ids) and u.status = 'pending'
     and exists (select 1 from public.cowriters c where c.id = u.cowriter_id and public.can_manage_song(c.song_id));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ── search across accounts: name / exact email / exact IPI. Only name, email, IPI + publishing info; never address/phone/notes ──
create or replace function public.search_writers(p_query text, p_as_of date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := btrim(coalesce(p_query, '')); v_email text; v_ipi text; v_like text; v_asof date := coalesce(p_as_of, current_date); res jsonb;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  if length(q) < 3 then return '[]'::jsonb; end if;
  v_email := case when position('@' in q) > 1 then lower(q) end;
  v_ipi := case when q ~ '^[0-9 .-]{5,}$' then public.wn_ipi(q) end;
  v_like := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  select coalesce(jsonb_agg(x.r order by (x.r->>'in_my_account')::boolean desc, x.r->>'display_name'), '[]'::jsonb) into res from (
    select jsonb_build_object(
      'writer_id', w.id, 'display_name', w.display_name,
      'email', (select i.value_display from public.writer_identifiers i where i.writer_id = w.id and i.kind = 'email' order by (i.verified_at is not null) desc, i.created_at limit 1),
      'email_verified', coalesce((select bool_or(i.verified_at is not null) from public.writer_identifiers i where i.writer_id = w.id and i.kind = 'email'), false),
      'ipi', coalesce(a.ipi_number, (select i.value_display from public.writer_identifiers i where i.writer_id = w.id and i.kind = 'ipi' order by (i.verified_at is not null) desc, i.created_at limit 1)),
      'pro', a.pro, 'admin_name', a.admin_name,
      'publishers', coalesce((select jsonb_agg(jsonb_build_object('name', p.publisher_name, 'share_pct', p.share_pct) order by p.position)
                               from public.writer_affiliation_publishers p where p.affiliation_id = a.id), '[]'::jsonb),
      'verified', a.confirmed_at is not null, 'as_of', v_asof,
      'is_member', w.claimed_by_user_id is not null,
      'contact_id', mine.id, 'in_my_account', mine.id is not null) as r
    from public.writers w
    left join lateral public.writer_affiliation_on(w.id, v_asof) a on true
    left join lateral (select s.id from public.songwriters s where s.writer_id = w.id and s.owner_account_id in (select public.my_account_ids()) limit 1) mine on true
    where w.merged_into_id is null and (
      w.display_name ilike v_like
      or (v_email is not null and exists (select 1 from public.writer_identifiers i where i.writer_id = w.id and i.kind = 'email' and i.value_normalized = v_email))
      or (v_ipi is not null and exists (select 1 from public.writer_identifiers i where i.writer_id = w.id and i.kind = 'ipi' and i.value_normalized = v_ipi)))
    order by (mine.id is not null) desc, w.display_name limit 25
  ) x;
  return res;
end $$;

-- ── link an existing writer into the caller's account (no duplicates) ──
create or replace function public.add_writer_to_account(p_writer_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare w public.writers; cid uuid; aff public.writer_affiliations; pub record; v_email text; v_ipi text;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select id into cid from public.songwriters where writer_id = p_writer_id and owner_account_id in (select public.my_account_ids()) limit 1;
  if cid is not null then return cid; end if;
  select * into w from public.writers where id = p_writer_id and merged_into_id is null;
  if not found then raise exception 'Writer not found' using errcode = 'P0002'; end if;
  aff := public.writer_affiliation_on(p_writer_id, current_date);
  select publisher_id, publisher_name into pub from public.writer_affiliation_publishers where affiliation_id = aff.id order by position limit 1;
  select i.value_display into v_email from public.writer_identifiers i where i.writer_id = p_writer_id and i.kind = 'email' order by (i.verified_at is not null) desc, i.created_at limit 1;
  select coalesce(aff.ipi_number, (select i.value_display from public.writer_identifiers i where i.writer_id = p_writer_id and i.kind = 'ipi' order by (i.verified_at is not null) desc limit 1)) into v_ipi;
  perform set_config('songvault.skip_sync', '1', true);
  insert into public.songwriters (name, legal_name, email, ipi_number, pro, publisher_id, publisher_name, created_by, owner_account_id, writer_id)
  values (w.display_name, w.legal_name, v_email, v_ipi, aff.pro, pub.publisher_id, case when pub.publisher_id is null then pub.publisher_name end,
          auth.uid(), public.primary_account_id(auth.uid()), p_writer_id) returning id into cid;
  perform set_config('songvault.skip_sync', '0', true);
  return cid;
end $$;

-- ── privileges ──
revoke execute on function public._writer_clean_aff_input(text, text), public._writer_assert_can_edit(uuid, public.writer_affiliations),
  public._writer_refresh_my_contacts(uuid), public._writer_apply_correction(uuid, text, text, text, text, jsonb, boolean, text, uuid, text),
  public.writer_set_affiliation_from(uuid, date, text, text, text, text, jsonb), public.writer_correct_affiliation(uuid, text, text, text, text, jsonb),
  public.writer_pending_credit_updates(uuid), public.writer_apply_credit_updates(uuid[]), public.writer_dismiss_credit_updates(uuid[]),
  public.search_writers(text, date), public.add_writer_to_account(uuid) from public, anon, authenticated;
grant execute on function public.writer_set_affiliation_from(uuid, date, text, text, text, text, jsonb), public.writer_correct_affiliation(uuid, text, text, text, text, jsonb),
  public.writer_pending_credit_updates(uuid), public.writer_apply_credit_updates(uuid[]), public.writer_dismiss_credit_updates(uuid[]),
  public.search_writers(text, date), public.add_writer_to_account(uuid) to authenticated;
