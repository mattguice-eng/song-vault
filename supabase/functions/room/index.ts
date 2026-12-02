// Supabase Edge Function — live write room (Lane C)
// Deployed with verify_jwt=false; this function authenticates every call itself:
//   • Management actions (create/open/list/close/reopen/regenerate_link) need a signed-in SongVault user
//     with access to the room's artist (manager, artist, or team member) — same rule as sync-calendar.
//   • Room actions (join/session/save_state/...) use a room-scoped, expiring HMAC token:
//       invite token  "i.<roomId>.<sig>"  (guest link; revoked by bumping invite_version)
//       member token  "m.<memberId>.<sig>" (issued on join/open; dies when the room closes/expires or member is revoked)
//     Tokens are derived, never stored. HMAC key = ROOM_TOKEN_SECRET, falling back to the service role key.
//
// Optional secrets: LIVEBLOCKS_SECRET_KEY (switches the sync backend to Liveblocks), ROOM_TOKEN_SECRET.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import * as Y from 'npm:yjs@13.6.33'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const TOKEN_SECRET = Deno.env.get('ROOM_TOKEN_SECRET') ?? SERVICE_KEY
const LIVEBLOCKS_SECRET = Deno.env.get('LIVEBLOCKS_SECRET_KEY') ?? ''
const BUCKET = 'room-tapes'

const MAX_DOC_B64 = 1_500_000
const MAX_MEMBERS_PER_ROOM = 100
const MAX_JOINS_PER_10_MIN = 40
const MAX_TAPES_PER_ROOM = 60
const ROOM_DAYS = 30
const COLORS = ['#8B5CF6', '#F59E0B', '#10B981', '#3B82F6', '#EF4444', '#EC4899', '#14B8A6', '#F97316', '#6366F1', '#84CC16']

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })

class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message) }
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

// ─── Token helpers ──────────────────────────────────────────────────────────
const enc = new TextEncoder()
let hmacKey: CryptoKey | null = null
async function hmac(msg: string): Promise<string> {
  hmacKey ??= await crypto.subtle.importKey('raw', enc.encode(TOKEN_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, enc.encode(msg)))
  return b64url(sig)
}
function b64url(b: Uint8Array) {
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}
const hex = (uuid: string) => uuid.replace(/-/g, '')
const unhex = (h: string) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
const HEX32 = /^[0-9a-f]{32}$/

async function makeInviteToken(room: { id: string; invite_version: number }) {
  return `i.${hex(room.id)}.${await hmac(`invite:${room.id}:${room.invite_version}`)}`
}
async function makeMemberToken(memberId: string) {
  return `m.${hex(memberId)}.${await hmac(`member:${memberId}`)}`
}
function parseToken(token: unknown, kind: 'i' | 'm'): { id: string; sig: string } {
  const parts = typeof token === 'string' ? token.split('.') : []
  if (parts.length !== 3 || parts[0] !== kind || !HEX32.test(parts[1]) || parts[2].length < 20 || parts[2].length > 60) {
    throw new HttpError(404, 'This link is not valid', 'invalid')
  }
  return { id: unhex(parts[1]), sig: parts[2] }
}

// ─── Room state checks ──────────────────────────────────────────────────────
function assertRoomOpen(room: any) {
  if (!room) throw new HttpError(404, 'This link is not valid', 'invalid')
  if (room.closed_at) throw new HttpError(410, 'This room has been closed by its owner', 'closed')
  if (new Date(room.expires_at).getTime() < Date.now()) throw new HttpError(410, 'This room link has expired', 'expired')
}
async function loadRoom(id: string) {
  const { data } = await admin.from('room_sessions').select('*').eq('id', id).maybeSingle()
  return data
}
async function memberFromToken(token: unknown) {
  const { id, sig } = parseToken(token, 'm')
  if (!timingSafeEqual(sig, await hmac(`member:${id}`))) throw new HttpError(404, 'This link is not valid', 'invalid')
  const { data: member } = await admin.from('room_members').select('*').eq('id', id).maybeSingle()
  if (!member || member.revoked_at) throw new HttpError(404, 'This link is not valid', 'invalid')
  const room = await loadRoom(member.room_id)
  assertRoomOpen(room)
  return { member, room }
}

// ─── Signed-in user helpers ─────────────────────────────────────────────────
async function requireUser(req: Request) {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!jwt) throw new HttpError(401, 'Not signed in')
  const { data, error } = await admin.auth.getUser(jwt)
  if (error || !data?.user?.id) throw new HttpError(401, 'Not signed in')
  return data.user
}
async function assertArtistAccess(userId: string, artistId: string | null) {
  if (!artistId) throw new HttpError(400, 'artist_id is required')
  const { data: artist } = await admin.from('artists').select('id, manager_id, user_id, stage_name').eq('id', artistId).maybeSingle()
  if (!artist) throw new HttpError(404, 'Artist not found')
  if (artist.manager_id === userId || artist.user_id === userId) return artist
  const { data: tm } = await admin.from('artist_team_members').select('role').eq('artist_id', artistId).eq('user_id', userId).maybeSingle()
  if (tm) return artist
  throw new HttpError(403, 'Not allowed for this artist')
}
async function requireRoomAccess(userId: string, roomId: unknown) {
  if (typeof roomId !== 'string') throw new HttpError(400, 'room_id is required')
  const room = await loadRoom(roomId)
  if (!room) throw new HttpError(404, 'Room not found')
  await assertArtistAccess(userId, room.artist_id)
  return room
}
async function userDisplayName(user: any) {
  const { data: p } = await admin.from('profiles').select('full_name, email').eq('id', user.id).maybeSingle()
  const n = (p?.full_name || '').trim() || String(p?.email || user.email || 'SongVault member').split('@')[0]
  return n.slice(0, 60)
}
function colorFor(id: string) {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return COLORS[h % COLORS.length]
}
async function upsertUserMember(room: any, user: any, role: 'owner' | 'member') {
  const { data: existing } = await admin.from('room_members').select('*').eq('room_id', room.id).eq('user_id', user.id).maybeSingle()
  if (existing) {
    if (existing.revoked_at) await admin.from('room_members').update({ revoked_at: null }).eq('id', existing.id)
    return existing
  }
  const { data, error } = await admin.from('room_members').insert({
    room_id: room.id, user_id: user.id, display_name: await userDisplayName(user),
    color: colorFor(user.id), role,
  }).select('*').single()
  if (error) throw new HttpError(500, 'Could not join room')
  return data
}

// ─── Doc seeding ────────────────────────────────────────────────────────────
function seedDocState(names: string[]): string {
  const doc = new Y.Doc()
  const arr = doc.getArray('splits')
  const n = Math.max(names.length, 1)
  const even = Math.floor((100 / n) * 100) / 100
  const rows = (names.length ? names : ['']).map((name, i) => {
    const m = new Y.Map()
    // Give the remainder to the first row so the grid starts at exactly 100%.
    const pct = i === 0 ? Math.round((100 - even * (n - 1)) * 100) / 100 : even
    m.set('id', crypto.randomUUID())
    m.set('name', name)
    m.set('pct', String(pct))
    m.set('pro', '')
    m.set('ipi', '')
    return m
  })
  arr.push(rows)
  return toB64(Y.encodeStateAsUpdate(doc))
}
const toB64 = (u: Uint8Array) => {
  let s = ''
  const CH = 0x8000
  for (let i = 0; i < u.length; i += CH) s += String.fromCharCode(...u.subarray(i, i + CH))
  return btoa(s)
}
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

function splitNames(artistName: string | null, write: any): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (n?: string) => {
    const name = (n ?? '').trim().replace(/\s+/g, ' ').slice(0, 80)
    const k = name.toLowerCase()
    if (!name || seen.has(k)) return
    seen.add(k)
    out.push(name)
  }
  add(artistName ?? '')
  for (const n of write?.parsed_cowriters ?? []) add(n)
  for (const a of write?.attendees ?? []) if (a?.name) add(a.name)
  return out.slice(0, 12)
}

// ─── Persist merged document ────────────────────────────────────────────────
async function mergeDoc(room: any, updateB64: string) {
  if (updateB64.length > MAX_DOC_B64) throw new HttpError(413, 'Update too large')
  let update: Uint8Array
  try { update = fromB64(updateB64) } catch { throw new HttpError(400, 'Bad update') }
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data: cur } = await admin.from('room_sessions').select('doc_state, doc_version').eq('id', room.id).single()
    const doc = new Y.Doc()
    try {
      if (cur?.doc_state) Y.applyUpdate(doc, fromB64(cur.doc_state))
      Y.applyUpdate(doc, update)
    } catch { throw new HttpError(400, 'Bad update') }
    const merged = toB64(Y.encodeStateAsUpdate(doc))
    if (merged.length > MAX_DOC_B64) throw new HttpError(413, 'Document too large')
    const { data: upd } = await admin.from('room_sessions').update({
      doc_state: merged, doc_version: (cur?.doc_version ?? 0) + 1, doc_updated_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', room.id).eq('doc_version', cur?.doc_version ?? 0).select('id')
    if (upd && upd.length) return
  }
  throw new HttpError(409, 'Busy, retry')
}

// ─── Shapes returned to clients ─────────────────────────────────────────────
const roomSummary = (r: any) => ({
  id: r.id, title: r.title, artist_id: r.artist_id, write_session_id: r.write_session_id,
  expires_at: r.expires_at, closed_at: r.closed_at, created_at: r.created_at,
})
const provider = () => (LIVEBLOCKS_SECRET ? 'liveblocks' : 'supabase')
const liveblocksRoomId = (r: any) => `sv-${r.id}-${String(r.sync_key).slice(0, 8)}`

async function tapesFor(roomId: string) {
  const { data: tapes } = await admin.from('room_tapes')
    .select('id, member_id, storage_path, file_name, mime_type, size_bytes, duration_seconds, kind, created_at')
    .eq('room_id', roomId).is('deleted_at', null).order('created_at', { ascending: true })
  const rows = tapes ?? []
  const urls: Record<string, string> = {}
  if (rows.length) {
    const { data: signed } = await admin.storage.from(BUCKET).createSignedUrls(rows.map((t: any) => t.storage_path), 3600)
    for (const s of signed ?? []) if (s.path && s.signedUrl) urls[s.path] = s.signedUrl
  }
  const { data: members } = await admin.from('room_members').select('id, display_name').eq('room_id', roomId)
  const names = new Map((members ?? []).map((m: any) => [m.id, m.display_name]))
  return rows.map((t: any) => ({
    id: t.id, file_name: t.file_name, mime_type: t.mime_type, size_bytes: t.size_bytes,
    duration_seconds: t.duration_seconds, kind: t.kind, created_at: t.created_at,
    uploaded_by: names.get(t.member_id) ?? 'Someone', url: urls[t.storage_path] ?? null,
  }))
}

async function sessionPayload(room: any, member: any) {
  const prov = provider()
  if (room.provider !== prov) await admin.from('room_sessions').update({ provider: prov }).eq('id', room.id)
  const { data: members } = await admin.from('room_members').select('id, display_name, color, role, last_seen_at')
    .eq('room_id', room.id).is('revoked_at', null).order('joined_at')
  return {
    room: roomSummary(room),
    me: { id: member.id, name: member.display_name, color: member.color, role: member.role },
    can_manage: member.role === 'owner' || member.role === 'member', // signed-in SongVault users
    invite_token: member.role === 'guest' ? null : await makeInviteToken(room),
    provider: prov,
    sync_key: room.sync_key,
    liveblocks_room: prov === 'liveblocks' ? liveblocksRoomId(room) : null,
    doc_state: room.doc_state,
    members: members ?? [],
    tapes: await tapesFor(room.id),
  }
}

const SAFE_EXT: Record<string, string> = {
  'audio/webm': 'webm', 'video/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a',
  'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/aac': 'aac',
  'audio/flac': 'flac', 'audio/x-caf': 'caf', 'audio/3gpp': '3gp',
}
const cleanName = (s: unknown, max = 60) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max)

// ─── Handler ────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  try {
    let body: any
    try { body = await req.json() } catch { throw new HttpError(400, 'Invalid JSON') }
    const action = body?.action

    // ═══ Management (signed-in users) ═══
    if (action === 'create' || action === 'open' || action === 'list' || action === 'close' || action === 'reopen' || action === 'regenerate_link') {
      const user = await requireUser(req)

      if (action === 'create') {
        let artistId: string | null = body.artist_id ?? null
        let write: any = null
        if (body.write_session_id) {
          const { data } = await admin.from('write_sessions').select('id, artist_id, raw_title, parsed_cowriters, attendees, event_date').eq('id', body.write_session_id).maybeSingle()
          if (!data) throw new HttpError(404, 'Write not found')
          write = data
          artistId = data.artist_id
        }
        const artist = await assertArtistAccess(user.id, artistId)
        if (write) {
          // Idempotent: reuse the write's live room if it has one.
          const { data: existing } = await admin.from('room_sessions').select('*').eq('write_session_id', write.id)
            .is('closed_at', null).gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(1)
          if (existing?.length) {
            const member = await upsertUserMember(existing[0], user, 'owner')
            return json({ room: roomSummary(existing[0]), invite_token: await makeInviteToken(existing[0]), member_token: await makeMemberToken(member.id), reused: true })
          }
        }
        const title = cleanName(body.title, 200) || cleanName(write?.raw_title, 200) || `${artist.stage_name ?? 'Write'} — ${new Date().toISOString().slice(0, 10)}`
        const { data: room, error } = await admin.from('room_sessions').insert({
          artist_id: artist.id, write_session_id: write?.id ?? null, title, created_by: user.id,
          provider: provider(), doc_state: seedDocState(splitNames(artist.stage_name, write)), doc_version: 1,
          doc_updated_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + ROOM_DAYS * 86400_000).toISOString(),
        }).select('*').single()
        if (error || !room) throw new HttpError(500, 'Could not create room')
        const member = await upsertUserMember(room, user, 'owner')
        return json({ room: roomSummary(room), invite_token: await makeInviteToken(room), member_token: await makeMemberToken(member.id), reused: false })
      }

      if (action === 'list') {
        let q = admin.from('room_sessions').select('*').order('created_at', { ascending: false }).limit(50)
        if (body.write_session_id) {
          const { data: w } = await admin.from('write_sessions').select('artist_id').eq('id', body.write_session_id).maybeSingle()
          if (!w) throw new HttpError(404, 'Write not found')
          await assertArtistAccess(user.id, w.artist_id)
          q = q.eq('write_session_id', body.write_session_id)
        } else {
          await assertArtistAccess(user.id, body.artist_id ?? null)
          q = q.eq('artist_id', body.artist_id)
        }
        const { data: rooms } = await q
        return json({ rooms: await Promise.all((rooms ?? []).map(async (r: any) => ({ ...roomSummary(r), invite_token: await makeInviteToken(r) }))) })
      }

      const room = await requireRoomAccess(user.id, body.room_id)
      const now = new Date().toISOString()
      if (action === 'open') {
        assertRoomOpen(room)
        const member = await upsertUserMember(room, user, 'owner')
        return json({ room: roomSummary(room), invite_token: await makeInviteToken(room), member_token: await makeMemberToken(member.id) })
      }
      if (action === 'close') {
        await admin.from('room_sessions').update({ closed_at: now, closed_by: user.id, updated_at: now }).eq('id', room.id)
        return json({ ok: true })
      }
      if (action === 'reopen') {
        const days = Math.min(Math.max(Number(body.days) || ROOM_DAYS, 1), 365)
        await admin.from('room_sessions').update({ closed_at: null, closed_by: null, expires_at: new Date(Date.now() + days * 86400_000).toISOString(), updated_at: now }).eq('id', room.id)
        return json({ ok: true })
      }
      if (action === 'regenerate_link') {
        const { data: upd } = await admin.from('room_sessions').update({ invite_version: room.invite_version + 1, updated_at: now }).eq('id', room.id).select('*').single()
        return json({ invite_token: await makeInviteToken(upd) })
      }
    }

    // ═══ Guest join (invite token) ═══
    if (action === 'join') {
      const { id, sig } = parseToken(body.invite_token, 'i')
      const room = await loadRoom(id)
      if (!room || !timingSafeEqual(sig, await hmac(`invite:${room.id}:${room.invite_version}`))) throw new HttpError(404, 'This link is not valid', 'invalid')
      assertRoomOpen(room)
      const name = cleanName(body.name)
      if (name.length < 1) throw new HttpError(400, 'Please type your name')
      const since = new Date(Date.now() - 10 * 60_000).toISOString()
      const [{ count: recent }, { count: total }] = await Promise.all([
        admin.from('room_members').select('id', { count: 'exact', head: true }).eq('room_id', room.id).gt('joined_at', since),
        admin.from('room_members').select('id', { count: 'exact', head: true }).eq('room_id', room.id),
      ])
      if ((recent ?? 0) >= MAX_JOINS_PER_10_MIN || (total ?? 0) >= MAX_MEMBERS_PER_ROOM) throw new HttpError(429, 'Too many people have joined this room. Ask the owner for a new link.', 'rate_limited')
      const mid = crypto.randomUUID()
      const { data: member, error } = await admin.from('room_members').insert({
        id: mid, room_id: room.id, display_name: name, color: colorFor(mid), role: 'guest',
      }).select('*').single()
      if (error || !member) throw new HttpError(500, 'Could not join room')
      return json({ member_token: await makeMemberToken(member.id), room: roomSummary(room) })
    }

    // ═══ Member actions (member token) ═══
    const { member, room } = await memberFromToken(body.member_token)
    const now = new Date().toISOString()

    if (action === 'session') {
      await admin.from('room_members').update({ last_seen_at: now }).eq('id', member.id)
      return json(await sessionPayload(room, member))
    }
    if (action === 'touch') {
      await admin.from('room_members').update({ last_seen_at: now }).eq('id', member.id)
      return json({ ok: true })
    }
    if (action === 'rename') {
      const name = cleanName(body.name)
      if (!name) throw new HttpError(400, 'Please type your name')
      await admin.from('room_members').update({ display_name: name }).eq('id', member.id)
      return json({ ok: true, name })
    }
    if (action === 'save_state') {
      if (typeof body.update !== 'string') throw new HttpError(400, 'update is required')
      await mergeDoc(room, body.update)
      return json({ ok: true })
    }
    if (action === 'liveblocks_auth') {
      if (!LIVEBLOCKS_SECRET) throw new HttpError(400, 'Liveblocks is not configured')
      const res = await fetch('https://api.liveblocks.io/v2/authorize-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LIVEBLOCKS_SECRET}` },
        body: JSON.stringify({
          userId: member.id,
          userInfo: { name: member.display_name, color: member.color },
          permissions: { [liveblocksRoomId(room)]: ['room:write'] },
        }),
      })
      if (!res.ok) throw new HttpError(502, 'Live sync service refused the connection')
      return new Response(await res.text(), { headers: { ...cors, 'Content-Type': 'application/json' } })
    }
    if (action === 'member_close' || action === 'member_new_link') {
      // Member tokens for role owner/member are only ever issued to signed-in users with access to the artist.
      if (member.role === 'guest') throw new HttpError(403, 'Only SongVault members can do this')
      if (action === 'member_close') {
        await admin.from('room_sessions').update({ closed_at: now, closed_by: member.user_id, updated_at: now }).eq('id', room.id)
        return json({ ok: true })
      }
      const { data: upd } = await admin.from('room_sessions').update({ invite_version: room.invite_version + 1, updated_at: now }).eq('id', room.id).select('*').single()
      return json({ invite_token: await makeInviteToken(upd) })
    }
    if (action === 'tapes') return json({ tapes: await tapesFor(room.id) })

    if (action === 'tape_upload_url') {
      const mime = String(body.mime_type ?? '').split(';')[0].trim().toLowerCase()
      const ext = SAFE_EXT[mime]
      if (!ext) throw new HttpError(400, 'Unsupported audio format')
      const { count } = await admin.from('room_tapes').select('id', { count: 'exact', head: true }).eq('room_id', room.id).is('deleted_at', null)
      if ((count ?? 0) >= MAX_TAPES_PER_ROOM) throw new HttpError(429, 'This room has reached its upload limit')
      const path = `${room.id}/${crypto.randomUUID()}.${ext}`
      const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path)
      if (error || !data) throw new HttpError(500, 'Could not start upload')
      return json({ path, token: data.token })
    }
    if (action === 'tape_commit') {
      const path = String(body.path ?? '')
      if (!path.startsWith(`${room.id}/`) || path.split('/').length !== 2) throw new HttpError(400, 'Bad path')
      const fileName = path.split('/')[1]
      const { data: found } = await admin.storage.from(BUCKET).list(room.id, { search: fileName, limit: 5 })
      const obj = (found ?? []).find((f: any) => f.name === fileName)
      if (!obj) throw new HttpError(400, 'Upload not found')
      const kind = body.kind === 'demo' ? 'demo' : 'work_tape'
      const dur = Number(body.duration_seconds)
      const { data: tape, error } = await admin.from('room_tapes').insert({
        room_id: room.id, member_id: member.id, storage_path: path,
        file_name: cleanName(body.file_name, 120) || (kind === 'demo' ? 'Demo' : 'Work tape'),
        mime_type: String(body.mime_type ?? '').split(';')[0].slice(0, 60),
        size_bytes: (obj as any).metadata?.size ?? null,
        duration_seconds: Number.isFinite(dur) && dur > 0 && dur < 86400 ? dur : null, kind,
      }).select('id').single()
      if (error || !tape) throw new HttpError(500, 'Could not save tape')
      return json({ ok: true, tapes: await tapesFor(room.id) })
    }
    if (action === 'tape_delete') {
      const { data: tape } = await admin.from('room_tapes').select('id, member_id, storage_path').eq('id', body.tape_id).eq('room_id', room.id).is('deleted_at', null).maybeSingle()
      if (!tape) throw new HttpError(404, 'Tape not found')
      if (tape.member_id !== member.id && member.role === 'guest') throw new HttpError(403, 'Only the uploader or a SongVault member can remove this')
      await admin.from('room_tapes').update({ deleted_at: now }).eq('id', tape.id)
      await admin.storage.from(BUCKET).remove([tape.storage_path]) // also free the file itself
      return json({ ok: true, tapes: await tapesFor(room.id) })
    }

    throw new HttpError(400, 'Unknown action')
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status)
    console.error('room function error', e)
    return json({ error: 'Something went wrong' }, 500)
  }
})
