-- Lane B / ENG-6 — B3: "Request info" tokenized link flow (public, no login), claim-by-verified-email, writer_profile RPC.
-- Additive. Token/code/session tables have RLS on and NO policies (service-role edge function only).

create table public.writer_info_requests (
  id uuid primary key default gen_random_uuid(),
  writer_id uuid not null references public.writers(id) on delete cascade,
  contact_id uuid references public.songwriters(id) on delete set null,
  requested_by uuid references public.profiles(id) on delete set null,
  requester_name text,
  token_hash text not null unique,
  purpose text not null default 'writer_info' check (purpose = 'writer_info'),   -- single-purpose token
  contact_email text,                 -- artist-entered channel (used only if nothing better is on file)
  contact_phone text,
  expires_at timestamptz not null,
  completed_at timestamptz,
  revoked_at timestamptz,
  session_hash text,
  session_expires_at timestamptz,
  verified_email text,
  verified_at timestamptz,
  result_affiliation_id uuid references public.writer_affiliations(id) on delete set null,
  created_at timestamptz not null default now()
);
create index writer_info_requests_writer_idx on public.writer_info_requests (writer_id, created_at desc);
create index writer_info_requests_contact_idx on public.writer_info_requests (contact_id, created_at desc);

create table public.writer_info_codes (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.writer_info_requests(id) on delete cascade,
  destination text not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index writer_info_codes_req_idx on public.writer_info_codes (request_id, created_at desc);

create table public.writer_info_events (
  id bigint generated always as identity primary key,
  request_id uuid references public.writer_info_requests(id) on delete cascade,
  ip_hash text,
  kind text not null,
  at timestamptz not null default now()
);
create index writer_info_events_ip_idx on public.writer_info_events (ip_hash, kind, at desc);
create index writer_info_events_req_idx on public.writer_info_events (request_id, kind, at desc);

alter table public.writer_info_requests enable row level security;
alter table public.writer_info_codes enable row level security;
alter table public.writer_info_events enable row level security;
revoke all on public.writer_info_requests, public.writer_info_codes, public.writer_info_events from anon, authenticated;

-- patch from B1: member numbers can contain letters
create or replace function public._writer_upsert_identifier(p_writer uuid, p_kind text, p_value text, p_source text,
                                                            p_verified boolean default false, p_method text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_norm text;
begin
  v_norm := case p_kind when 'email' then public.wn_email(p_value) when 'phone' then public.wn_digits(p_value)
                        when 'pro_member_no' then nullif(upper(regexp_replace(coalesce(p_value,''), '\s', '', 'g')), '')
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
   where i.kind = p_kind and i.value_normalized = v_norm and i.writer_id <> p_writer and p_kind <> 'phone'
  on conflict do nothing;
end $$;

-- ───────────── shared core: insert a dated version ("from this date forward") ─────────────
create or replace function public._writer_insert_forward(
  p_writer uuid, p_eff date, p_pro text, p_ipi text, p_pmn text, p_admin text, p_pubs jsonb,
  p_confirmed boolean, p_method text, p_source text, p_by uuid, p_via text
) returns public.writer_affiliations language plpgsql security definer set search_path = public as $$
declare cur public.writer_affiliations; n public.writer_affiliations; nxt date;
begin
  select * into cur from public.writer_affiliations where writer_id = p_writer and effective_from <= p_eff
     and (effective_to is null or effective_to >= p_eff) order by effective_from desc limit 1;
  if cur.id is not null and cur.effective_from = p_eff then
    raise exception 'A version already starts on that date. Use "Fix a past error" to change it, or pick a different date.' using errcode = '23505';
  end if;
  select min(effective_from) - 1 into nxt from public.writer_affiliations where writer_id = p_writer and effective_from > p_eff;
  if cur.id is not null then
    update public.writer_affiliations set effective_to = p_eff - 1, updated_at = now() where id = cur.id;
  end if;
  insert into public.writer_affiliations (writer_id, effective_from, effective_to, pro, ipi_number, pro_member_no, admin_name, source, confirmed_at, confirmed_method, entered_by)
  values (p_writer, p_eff, nxt, p_pro, p_ipi, nullif(btrim(coalesce(p_pmn,'')),''), nullif(btrim(coalesce(p_admin,'')),''), p_source,
          case when p_confirmed then now() end, case when p_confirmed then p_method end, p_by)
  returning * into n;
  perform public._writer_set_publishers(n.id, p_pubs);
  insert into public.writer_affiliation_audit (writer_id, affiliation_id, action, old_values, new_values, acted_by, acted_via)
  values (p_writer, n.id, 'create_forward', public._writer_aff_json(cur), public._writer_aff_json(n), p_by, p_via);
  return n;
end $$;

create or replace function public.writer_set_affiliation_from(
  p_writer_id uuid, p_effective_from date, p_pro text, p_ipi text, p_pro_member_no text, p_admin_name text, p_publishers jsonb default '[]'
) returns jsonb language plpgsql security definer set search_path = public as $$
declare cur public.writer_affiliations; n public.writer_affiliations; v_claimant boolean; v_pro text; v_ipi text;
begin
  if p_effective_from is null then raise exception 'Choose the date this takes effect' using errcode = '22023'; end if;
  perform 1 from public.writers where id = p_writer_id for update;
  select * into cur from public.writer_affiliations where writer_id = p_writer_id and effective_from <= p_effective_from
     and (effective_to is null or effective_to >= p_effective_from) order by effective_from desc limit 1;
  v_claimant := public._writer_assert_can_edit(p_writer_id, cur);
  select o_pro, o_ipi into v_pro, v_ipi from public._writer_clean_aff_input(p_pro, p_ipi);
  n := public._writer_insert_forward(p_writer_id, p_effective_from, v_pro, v_ipi, p_pro_member_no, p_admin_name, p_publishers,
         v_claimant, 'account', case when v_claimant then 'writer_account' else 'manager' end, auth.uid(), 'app');
  if v_ipi is not null then perform public._writer_upsert_identifier(p_writer_id, 'ipi', v_ipi, case when v_claimant then 'writer_account' else 'manager' end, v_claimant, 'account'); end if;
  perform public._writer_refresh_my_contacts(p_writer_id);
  return public._writer_aff_json(n);
end $$;

-- ───────────── app side: create / revoke a request ─────────────
create or replace function public.create_writer_info_request(p_contact_id uuid, p_email text default null, p_phone text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.songwriters; v_token text; v_email text; v_phone text; v_id uuid; v_exp timestamptz; v_name text; w public.writers;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into c from public.songwriters where id = p_contact_id and owner_account_id in (select public.my_account_ids());
  if not found or c.writer_id is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select count(*) from public.writer_info_requests where requested_by = auth.uid() and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many requests. Try again later.' using errcode = '54000';
  end if;
  v_email := public.wn_email(p_email);
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email address does not look right' using errcode = '22023'; end if;
  v_phone := public.wn_digits(p_phone);
  if v_phone is not null and length(v_phone) < 7 then raise exception 'That phone number does not look right' using errcode = '22023'; end if;
  -- an older unfinished link for the same card stops working
  update public.writer_info_requests set revoked_at = now()
   where contact_id = c.id and requested_by = auth.uid() and completed_at is null and revoked_at is null;
  v_token := translate(rtrim(encode(extensions.gen_random_bytes(24), 'base64'), '='), '+/', '-_');
  v_exp := now() + interval '14 days';
  select full_name into v_name from public.profiles where id = auth.uid();
  insert into public.writer_info_requests (writer_id, contact_id, requested_by, requester_name, token_hash, contact_email, contact_phone, expires_at)
  values (c.writer_id, c.id, auth.uid(), nullif(btrim(coalesce(v_name,'')),''), encode(extensions.digest(v_token, 'sha256'), 'hex'),
          v_email, nullif(btrim(coalesce(p_phone,'')),''), v_exp) returning id into v_id;
  -- remember what the artist typed on the private card if it was blank (feeds the identity, unverified)
  if (v_email is not null and nullif(btrim(coalesce(c.email,'')),'') is null) or (v_phone is not null and nullif(btrim(coalesce(c.phone,'')),'') is null) then
    update public.songwriters set email = coalesce(nullif(btrim(coalesce(email,'')),''), v_email),
                                  phone = coalesce(nullif(btrim(coalesce(phone,'')),''), nullif(btrim(coalesce(p_phone,'')),'')) where id = c.id;
  end if;
  select * into w from public.writers where id = c.writer_id;
  return jsonb_build_object('request_id', v_id, 'token', v_token, 'expires_at', v_exp, 'writer_name', w.display_name,
                            'requester_name', v_name,
                            'has_channel', v_email is not null or exists (select 1 from public.writer_identifiers i where i.writer_id = c.writer_id and i.kind = 'email'));
end $$;

create or replace function public.revoke_writer_info_request(p_request_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  update public.writer_info_requests r set revoked_at = now()
   where r.id = p_request_id and r.completed_at is null and r.revoked_at is null
     and (r.requested_by = auth.uid() or exists (select 1 from public.songwriters s where s.id = r.contact_id and s.owner_account_id in (select public.my_account_ids())));
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

-- ───────────── writer screen payload ─────────────
create or replace function public.writer_profile(p_contact_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c public.songwriters; w public.writers; cur public.writer_affiliations; r public.writer_info_requests;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  select * into c from public.songwriters where id = p_contact_id and owner_account_id in (select public.my_account_ids());
  if not found or c.writer_id is null then return null; end if;
  select * into w from public.writers where id = c.writer_id;
  cur := public.writer_affiliation_on(w.id, current_date);
  select * into r from public.writer_info_requests where contact_id = c.id order by created_at desc limit 1;
  return jsonb_build_object(
    'writer', jsonb_build_object('id', w.id, 'display_name', w.display_name, 'legal_name', w.legal_name, 'verification', w.verification,
                                  'is_member', w.claimed_by_user_id is not null),
    'contact_id', c.id,
    'current', public._writer_aff_json(cur),
    'history', coalesce((select jsonb_agg(public._writer_aff_json(a) order by a.effective_from desc) from public.writer_affiliations a where a.writer_id = w.id), '[]'::jsonb),
    'emails', coalesce((select jsonb_agg(jsonb_build_object('value', i.value_display, 'verified', i.verified_at is not null) order by (i.verified_at is not null) desc, i.created_at)
                         from public.writer_identifiers i where i.writer_id = w.id and i.kind = 'email'), '[]'::jsonb),
    'ipis', coalesce((select jsonb_agg(jsonb_build_object('value', i.value_display, 'verified', i.verified_at is not null) order by (i.verified_at is not null) desc, i.created_at)
                         from public.writer_identifiers i where i.writer_id = w.id and i.kind = 'ipi'), '[]'::jsonb),
    'latest_request', case when r.id is null then null else jsonb_build_object(
        'id', r.id, 'created_at', r.created_at, 'expires_at', r.expires_at, 'completed_at', r.completed_at,
        'status', case when r.completed_at is not null then 'completed' when r.revoked_at is not null then 'revoked'
                       when r.expires_at < now() then 'expired' else 'pending' end) end,
    'pending_credit_updates', (select count(*) from public.writer_credit_updates u join public.cowriters cw on cw.id = u.cowriter_id
                                where u.writer_id = w.id and u.status = 'pending' and public.can_manage_song(cw.song_id)),
    'can_edit', (w.claimed_by_user_id is null or w.claimed_by_user_id = auth.uid()));
end $$;

-- ───────────── sign-up claim: a confirmed account email that the writer verified claims the identity ─────────────
create or replace function public.claim_writer_records() returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_email text; v_pick uuid;
begin
  if auth.uid() is null then return jsonb_build_object('claimed', null); end if;
  if exists (select 1 from public.writers where claimed_by_user_id = auth.uid()) then
    return jsonb_build_object('claimed', (select id from public.writers where claimed_by_user_id = auth.uid()));
  end if;
  select public.wn_email(email) into v_email from auth.users where id = auth.uid() and email_confirmed_at is not null;
  if v_email is null then return jsonb_build_object('claimed', null); end if;
  select w.id into v_pick from public.writers w
   where w.claimed_by_user_id is null and w.merged_into_id is null
     and exists (select 1 from public.writer_identifiers i where i.writer_id = w.id and i.kind = 'email' and i.value_normalized = v_email and i.verified_at is not null)
   order by (select count(*) from public.cowriters c where c.writer_id = w.id) desc, w.created_at limit 1;
  if v_pick is null then return jsonb_build_object('claimed', null); end if;
  update public.writers set claimed_by_user_id = auth.uid(), verification = case when verification = 'verified' then 'verified' else 'self_confirmed' end, updated_at = now() where id = v_pick;
  insert into public.writer_duplicate_candidates (writer_a, writer_b, reason)
  select least(v_pick, w.id), greatest(v_pick, w.id), 'email' from public.writers w
   where w.id <> v_pick and w.claimed_by_user_id is null and exists (select 1 from public.writer_identifiers i where i.writer_id = w.id and i.kind = 'email' and i.value_normalized = v_email)
  on conflict do nothing;
  return jsonb_build_object('claimed', v_pick);
end $$;

-- ───────────── PUBLIC LINK ENGINE (service_role only; called by the writer-info edge function) ─────────────
create or replace function public._wi_hash(p text) returns text language sql immutable set search_path = public, extensions as $$
  select encode(extensions.digest(p, 'sha256'), 'hex') $$;

create or replace function public._wi_mask_email(e text) returns text language sql immutable as $$
  select left(split_part(e, '@', 1), 1) || repeat('•', least(greatest(length(split_part(e, '@', 1)) - 1, 2), 6)) || '@' || split_part(e, '@', 2) $$;

create or replace function public._wi_destinations(p_req public.writer_info_requests) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(e order by ord), '{}') from (
    select e, min(ord) ord from (
      select public.wn_email(p_req.contact_email) e, 0 ord
      union all
      select i.value_normalized, 1 + row_number() over (order by (i.verified_at is not null) desc, i.created_at)
        from public.writer_identifiers i where i.writer_id = p_req.writer_id and i.kind = 'email'
    ) t where e is not null group by e) u
$$;

-- request row for a token, or null; p_stage: 'open' (not completed/expired/revoked)
create or replace function public._wi_find(p_token text) returns public.writer_info_requests
language sql stable security definer set search_path = public, extensions as $$
  select * from public.writer_info_requests where token_hash = encode(extensions.digest(coalesce(p_token,''), 'sha256'), 'hex')
$$;

create or replace function public._wi_throttle(p_ip text, p_kind text, p_limit int, p_window interval) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_ip is null then return true; end if;
  return (select count(*) from public.writer_info_events where ip_hash = p_ip and kind = p_kind and at > now() - p_window) < p_limit;
end $$;

create or replace function public.wi_status(p_token text, p_ip_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.writer_info_requests; d text[]; w public.writers;
begin
  if not public._wi_throttle(p_ip_hash, 'load', 200, interval '1 hour') then return jsonb_build_object('status', 'rate_limited'); end if;
  insert into public.writer_info_events (ip_hash, kind) values (p_ip_hash, 'load');
  r := public._wi_find(p_token);
  if r.id is null or r.revoked_at is not null then return jsonb_build_object('status', 'invalid'); end if;
  if r.completed_at is not null then return jsonb_build_object('status', 'completed'); end if;
  if r.expires_at < now() then return jsonb_build_object('status', 'expired'); end if;
  select * into w from public.writers where id = r.writer_id;
  d := public._wi_destinations(r);
  return jsonb_build_object('status', 'ok', 'requester_name', r.requester_name, 'first_name', split_part(w.display_name, ' ', 1),
    'destinations', coalesce((select jsonb_agg(jsonb_build_object('index', ord - 1, 'masked', public._wi_mask_email(e))) from unnest(d) with ordinality as t(e, ord)), '[]'::jsonb),
    'needs_email', coalesce(array_length(d, 1), 0) = 0,
    'verified', r.session_expires_at is not null and r.session_expires_at > now());
end $$;

create or replace function public.wi_send_code(p_token text, p_dest_index int, p_free_email text, p_ip_hash text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.writer_info_requests; d text[]; v_dest text; v_code text; v_free text;
begin
  r := public._wi_find(p_token);
  if r.id is null or r.revoked_at is not null or r.completed_at is not null or r.expires_at < now() then return jsonb_build_object('ok', false, 'error', 'invalid'); end if;
  delete from public.writer_info_events where at < now() - interval '3 days';
  if not public._wi_throttle(p_ip_hash, 'send_code', 10, interval '1 hour')
     or (select count(*) from public.writer_info_events where request_id = r.id and kind = 'send_code' and at > now() - interval '1 hour') >= 3 then
    return jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;
  if exists (select 1 from public.writer_info_codes where request_id = r.id and created_at > now() - interval '30 seconds') then
    return jsonb_build_object('ok', false, 'error', 'too_soon');
  end if;
  d := public._wi_destinations(r);
  if coalesce(array_length(d, 1), 0) > 0 then
    v_dest := d[coalesce(p_dest_index, 0) + 1];
    if v_dest is null then return jsonb_build_object('ok', false, 'error', 'bad_destination'); end if;
  else
    -- no channel on file: link possession + a code to an email the writer types proves they control that mailbox
    v_free := public.wn_email(p_free_email);
    if v_free is null or v_free !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_free) > 200 then return jsonb_build_object('ok', false, 'error', 'bad_email'); end if;
    v_dest := v_free;
  end if;
  v_code := lpad((abs(('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
  update public.writer_info_codes set consumed_at = now() where request_id = r.id and consumed_at is null;
  insert into public.writer_info_codes (request_id, destination, code_hash, expires_at)
  values (r.id, v_dest, encode(extensions.digest(v_code || ':' || r.id::text, 'sha256'), 'hex'), now() + interval '10 minutes');
  insert into public.writer_info_events (request_id, ip_hash, kind) values (r.id, p_ip_hash, 'send_code');
  return jsonb_build_object('ok', true, 'code', v_code, 'destination', v_dest, 'masked', public._wi_mask_email(v_dest), 'writer_name', (select display_name from public.writers where id = r.writer_id), 'requester_name', r.requester_name);
end $$;

create or replace function public.wi_verify_code(p_token text, p_code text, p_ip_hash text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.writer_info_requests; c public.writer_info_codes; v_session text;
begin
  r := public._wi_find(p_token);
  if r.id is null or r.revoked_at is not null or r.completed_at is not null or r.expires_at < now() then return jsonb_build_object('ok', false, 'error', 'invalid'); end if;
  if not public._wi_throttle(p_ip_hash, 'verify_fail', 20, interval '1 hour')
     or (select count(*) from public.writer_info_events where request_id = r.id and kind = 'verify_fail' and at > now() - interval '1 hour') >= 15 then
    return jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;
  select * into c from public.writer_info_codes where request_id = r.id and consumed_at is null and expires_at > now() order by created_at desc limit 1 for update;
  if c.id is null then return jsonb_build_object('ok', false, 'error', 'no_code'); end if;
  if c.attempts >= 5 then
    update public.writer_info_codes set consumed_at = now() where id = c.id;
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  end if;
  if c.code_hash <> encode(extensions.digest(btrim(coalesce(p_code,'')) || ':' || r.id::text, 'sha256'), 'hex') then
    update public.writer_info_codes set attempts = attempts + 1 where id = c.id;
    insert into public.writer_info_events (request_id, ip_hash, kind) values (r.id, p_ip_hash, 'verify_fail');
    return jsonb_build_object('ok', false, 'error', 'wrong_code', 'attempts_left', greatest(4 - c.attempts, 0));
  end if;
  update public.writer_info_codes set consumed_at = now() where id = c.id;
  v_session := translate(rtrim(encode(extensions.gen_random_bytes(24), 'base64'), '='), '+/', '-_');
  update public.writer_info_requests set session_hash = public._wi_hash(v_session), session_expires_at = now() + interval '60 minutes',
         verified_email = c.destination, verified_at = now() where id = r.id;
  insert into public.writer_info_events (request_id, ip_hash, kind) values (r.id, p_ip_hash, 'verify_ok');
  return jsonb_build_object('ok', true, 'session', v_session);
end $$;

create or replace function public._wi_session(p_token text, p_session text) returns public.writer_info_requests
language plpgsql stable security definer set search_path = public as $$
declare r public.writer_info_requests;
begin
  r := public._wi_find(p_token);
  if r.id is null or r.revoked_at is not null or r.completed_at is not null or r.expires_at < now()
     or r.session_hash is null or r.session_expires_at is null or r.session_expires_at < now()
     or r.session_hash <> public._wi_hash(coalesce(p_session, '')) then
    return null;
  end if;
  return r;
end $$;

create or replace function public.wi_get_form(p_token text, p_session text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.writer_info_requests; w public.writers; cur public.writer_affiliations; v_phone text; c public.songwriters;
begin
  r := public._wi_session(p_token, p_session);
  if r.id is null then return jsonb_build_object('ok', false, 'error', 'session'); end if;
  select * into w from public.writers where id = r.writer_id;
  cur := public.writer_affiliation_on(w.id, current_date);
  select * into c from public.songwriters where id = r.contact_id;
  select coalesce(nullif(btrim(coalesce(r.contact_phone,'')), ''), nullif(btrim(coalesce(c.phone,'')), ''),
                  (select i.value_display from public.writer_identifiers i where i.writer_id = w.id and i.kind = 'phone' order by i.created_at limit 1)) into v_phone;
  return jsonb_build_object('ok', true,
    'display_name', w.display_name, 'legal_name', w.legal_name, 'email', r.verified_email, 'phone', v_phone,
    'current', public._writer_aff_json(cur), 'has_confirmed', exists (select 1 from public.writer_affiliations a where a.writer_id = w.id and a.confirmed_at is not null),
    'requester_name', r.requester_name, 'today', current_date);
end $$;

create or replace function public.wi_submit(p_token text, p_session text, p_form jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.writer_info_requests; w public.writers; cur public.writer_affiliations; n public.writer_affiliations; v_pro text; v_ipi text;
        v_mode text; v_eff date; v_pending int := 0; v_name text; v_legal text; v_phone text; v_email2 text; pub record; aff_id uuid;
begin
  select * into r from public.writer_info_requests where token_hash = public._wi_hash(coalesce(p_token,'')) for update;
  if r.id is null or r.revoked_at is not null or r.completed_at is not null or r.expires_at < now()
     or r.session_hash is null or r.session_expires_at is null or r.session_expires_at < now() or r.session_hash <> public._wi_hash(coalesce(p_session,'')) then
    return jsonb_build_object('ok', false, 'error', 'session');
  end if;
  perform 1 from public.writers where id = r.writer_id for update;
  select * into w from public.writers where id = r.writer_id;
  v_name := nullif(btrim(coalesce(p_form->>'display_name','')), '');
  v_legal := nullif(btrim(coalesce(p_form->>'legal_name','')), '');
  v_phone := nullif(btrim(coalesce(p_form->>'phone','')), '');
  v_email2 := public.wn_email(p_form->>'email');
  if length(coalesce(v_name,'')) > 120 or length(coalesce(v_legal,'')) > 160 or length(coalesce(v_phone,'')) > 40 or length(coalesce(p_form->>'admin_name','')) > 160 or length(coalesce(p_form->>'pro_member_no','')) > 40 then
    return jsonb_build_object('ok', false, 'error', 'too_long');
  end if;
  if v_email2 is not null and (v_email2 !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email2) > 200) then return jsonb_build_object('ok', false, 'error', 'bad_email'); end if;
  if v_phone is not null and length(public.wn_digits(v_phone)) < 7 then return jsonb_build_object('ok', false, 'error', 'bad_phone'); end if;
  begin
    select o_pro, o_ipi into v_pro, v_ipi from public._writer_clean_aff_input(p_form->>'pro', p_form->>'ipi_number');
  exception when others then return jsonb_build_object('ok', false, 'error', 'invalid', 'message', sqlerrm); end;
  if jsonb_typeof(coalesce(p_form->'publishers', '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_form->'publishers', '[]'::jsonb)) > 6 then
    return jsonb_build_object('ok', false, 'error', 'invalid', 'message', 'Too many publishers'); end if;
  v_mode := case when p_form->>'mode' = 'correct' then 'correct' else 'forward' end;
  begin
    v_eff := coalesce(nullif(p_form->>'effective_from','')::date, current_date);
  exception when others then return jsonb_build_object('ok', false, 'error', 'bad_date'); end;
  if v_eff < date '1950-01-01' or v_eff > current_date + 366 then return jsonb_build_object('ok', false, 'error', 'bad_date'); end if;

  cur := public.writer_affiliation_on(w.id, case when v_mode = 'correct' then current_date else v_eff end);
  begin
    if cur.id is not null and (v_mode = 'correct' or cur.effective_from = v_eff) then
      v_pending := public._writer_apply_correction(cur.id, v_pro, v_ipi, p_form->>'pro_member_no', p_form->>'admin_name', coalesce(p_form->'publishers','[]'::jsonb), true, 'link_code', null, 'writer_link');
      aff_id := cur.id;
    else
      -- no version to fix: first version starts at the chosen date, or covers all earlier history when "always been"
      n := public._writer_insert_forward(w.id, case when v_mode = 'correct' then date '1900-01-01' else v_eff end, v_pro, v_ipi, p_form->>'pro_member_no', p_form->>'admin_name',
             coalesce(p_form->'publishers','[]'::jsonb), true, 'link_code', 'writer_link', null, 'writer_link');
      aff_id := n.id;
    end if;
  exception when others then return jsonb_build_object('ok', false, 'error', 'invalid', 'message', sqlerrm); end;

  perform public._writer_upsert_identifier(w.id, 'email', r.verified_email, 'writer_link', true, 'link_code');
  if v_email2 is not null and v_email2 <> public.wn_email(r.verified_email) then perform public._writer_upsert_identifier(w.id, 'email', v_email2, 'writer_link'); end if;
  if v_phone is not null then perform public._writer_upsert_identifier(w.id, 'phone', v_phone, 'writer_link'); end if;
  if v_ipi is not null then perform public._writer_upsert_identifier(w.id, 'ipi', v_ipi, 'writer_link', true, 'link_code'); end if;
  if p_form->>'pro_member_no' is not null then perform public._writer_upsert_identifier(w.id, 'pro_member_no', p_form->>'pro_member_no', 'writer_link', true, 'link_code'); end if;
  update public.writers set display_name = coalesce(v_name, display_name), legal_name = coalesce(v_legal, legal_name),
         verification = case when verification = 'verified' then 'verified' else 'self_confirmed' end, updated_at = now() where id = w.id;

  -- the card that asked gets the confirmed values too (keeps older app builds in step); the card's own nickname/notes are untouched
  if r.contact_id is not null then
    perform set_config('songvault.skip_sync', '1', true);
    cur := public.writer_affiliation_on(w.id, current_date);
    select publisher_id, publisher_name into pub from public.writer_affiliation_publishers where affiliation_id = cur.id order by position limit 1;
    update public.songwriters set legal_name = coalesce(v_legal, legal_name), email = coalesce(public.wn_email(r.verified_email), email),
           phone = coalesce(v_phone, phone), ipi_number = coalesce(cur.ipi_number, ipi_number), pro = cur.pro,
           publisher_id = pub.publisher_id, publisher_name = case when pub.publisher_id is null then pub.publisher_name end
     where id = r.contact_id and writer_id = w.id;
    perform set_config('songvault.skip_sync', '0', true);
  end if;

  update public.writer_info_requests set completed_at = now(), session_hash = null, session_expires_at = null, result_affiliation_id = aff_id where id = r.id;
  insert into public.writer_info_events (request_id, kind) values (r.id, 'submit');
  insert into public.writer_affiliation_audit (writer_id, affiliation_id, action, new_values, acted_via)
  values (w.id, aff_id, 'writer_submit', jsonb_build_object('mode', v_mode, 'effective_from', v_eff, 'request_id', r.id), 'writer_link');
  return jsonb_build_object('ok', true, 'verified_email', r.verified_email, 'pending_credit_updates', v_pending,
                            'can_claim', not exists (select 1 from public.writers where id = w.id and claimed_by_user_id is not null));
end $$;

-- ───────────── privileges ─────────────
revoke execute on function
  public._writer_insert_forward(uuid, date, text, text, text, text, jsonb, boolean, text, text, uuid, text),
  public.writer_set_affiliation_from(uuid, date, text, text, text, text, jsonb),
  public.create_writer_info_request(uuid, text, text), public.revoke_writer_info_request(uuid), public.writer_profile(uuid), public.claim_writer_records(),
  public._writer_upsert_identifier(uuid, text, text, text, boolean, text),
  public._wi_hash(text), public._wi_mask_email(text), public._wi_destinations(public.writer_info_requests), public._wi_find(text),
  public._wi_throttle(text, text, int, interval), public._wi_session(text, text),
  public.wi_status(text, text), public.wi_send_code(text, int, text, text), public.wi_verify_code(text, text, text),
  public.wi_get_form(text, text), public.wi_submit(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.writer_set_affiliation_from(uuid, date, text, text, text, text, jsonb),
  public.create_writer_info_request(uuid, text, text), public.revoke_writer_info_request(uuid), public.writer_profile(uuid), public.claim_writer_records() to authenticated;
grant execute on function public.wi_status(text, text), public.wi_send_code(text, int, text, text), public.wi_verify_code(text, text, text),
  public.wi_get_form(text, text), public.wi_submit(text, text, jsonb) to service_role;
