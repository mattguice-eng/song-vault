/**
 * Writer matching for "convert a write into a song".
 *
 * THIS IS THE ONLY MODULE THAT KNOWS HOW WRITERS ARE STORED. It reads today's
 * `songwriters` table as-is. Lane B (ENG-6) is building the new writer identity model;
 * when it lands, swap the internals of the functions marked [storage] and keep the
 * exported types/signatures. Nothing else in the Writes feature touches `songwriters`.
 */
import { supabase, withAuthRetry } from './supabase'
import type { WriteSession } from '../types/database'

export interface WriterRecord {
  id: string
  name: string
  email: string | null
  ipi_number: string | null
  pro: string | null
  publisher_id: string | null
  publisher_name: string | null
}

export type MatchConfidence = 'artist' | 'email' | 'name' | 'partial' | 'none' | 'group'

export interface Participant {
  key: string
  source: 'artist' | 'attendee' | 'title' | 'manual'
  /** Name as it appeared on the invite/title (or typed). */
  label: string
  email: string | null
  /** Matched writer, null when unmatched (a new writer is created on save). */
  writer: WriterRecord | null
  confidence: MatchConfidence
  /** Possible matches to pick from when confidence is partial. */
  candidates: WriterRecord[]
  /** A band / company / publisher email that stands for several writers. */
  isGroup: boolean
  groupMembers: WriterRecord[]
  /** Whether this person is credited. Calendar owners/assistants can be switched off. */
  include: boolean
}

export interface ArtistLike {
  id: string
  stage_name: string
  real_name?: string | null
  user_id?: string | null
  invite_email?: string | null
}

const WRITER_SELECT = 'id, name, email, ipi_number, pro, publisher_name, publisher_id, publisher:publishers(id, name)'

function toRecord(row: any): WriterRecord {
  return {
    id: row.id,
    name: row.name,
    email: row.email ?? null,
    ipi_number: row.ipi_number ?? null,
    pro: row.pro ?? null,
    publisher_id: row.publisher?.id ?? row.publisher_id ?? null,
    publisher_name: row.publisher?.name ?? row.publisher_name ?? null,
  }
}

/** Escape LIKE wildcards so names with % or _ match literally. */
function likeEscape(v: string): string {
  return v.replace(/[\\%_]/g, (m) => `\\${m}`)
}

export function normalizeEmail(e: string | null | undefined): string | null {
  const v = (e ?? '').trim().toLowerCase()
  return v && v.includes('@') ? v : null
}

function normName(n: string | null | undefined): string {
  return (n ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Calendar plumbing addresses that are never people. */
export function isNonPersonEmail(email: string): boolean {
  return /@(group\.|resource\.|group\.v\.)?calendar\.google\.com$/i.test(email) ||
    /@(group\.calendar|resource\.calendar)\./i.test(email)
}

/** Readable name from an email local part: "harrisonhackettmusic@..." stays as-is. */
function nameFromEmail(email: string): string {
  return email.split('@')[0].replace(/[._-]+/g, ' ').trim()
}

// ─── [storage] lookups ─────────────────────────────────────────────────────

export async function findWriterByEmail(email: string): Promise<WriterRecord | null> {
  const { data, error } = await withAuthRetry(() =>
    supabase.from('songwriters').select(WRITER_SELECT).ilike('email', likeEscape(email)).limit(1)
  )
  if (error) throw new Error(`Writer lookup failed: ${error.message}`)
  return data && data[0] ? toRecord(data[0]) : null
}

export async function findWritersByName(name: string, limit = 6): Promise<WriterRecord[]> {
  const q = name.trim()
  if (!q) return []
  const { data, error } = await withAuthRetry(() =>
    supabase.from('songwriters').select(WRITER_SELECT).ilike('name', `%${likeEscape(q)}%`).order('name').limit(limit)
  )
  if (error) throw new Error(`Writer search failed: ${error.message}`)
  return (data ?? []).map(toRecord)
}

/** Free-text search for the "pick a writer" box. */
export async function searchWriters(query: string): Promise<WriterRecord[]> {
  return findWritersByName(query, 8)
}

async function fetchWritersByIds(ids: string[]): Promise<WriterRecord[]> {
  if (ids.length === 0) return []
  const { data, error } = await withAuthRetry(() =>
    supabase.from('songwriters').select(WRITER_SELECT).in('id', ids)
  )
  if (error) throw new Error(`Writer lookup failed: ${error.message}`)
  const byId = new Map((data ?? []).map((r: any) => [r.id, toRecord(r)]))
  return ids.map((id) => byId.get(id)).filter(Boolean) as WriterRecord[]
}

/** The artist's own writer record (by login, then by name), as songs/new does. */
export async function resolveArtistWriter(artist: ArtistLike): Promise<WriterRecord | null> {
  if (artist.user_id) {
    const { data } = await withAuthRetry(() =>
      supabase.from('songwriters').select(WRITER_SELECT).eq('user_id', artist.user_id!).limit(1)
    )
    if (data && data[0]) return toRecord(data[0])
  }
  for (const n of [artist.real_name, artist.stage_name]) {
    if (!n) continue
    const { data } = await withAuthRetry(() =>
      supabase.from('songwriters').select(WRITER_SELECT).ilike('name', likeEscape(n.trim())).limit(1)
    )
    if (data && data[0]) return toRecord(data[0])
  }
  return null
}

/**
 * Find a writer by exact name (case-insensitive) or create one. Used on save for
 * participants nobody matched. Email is only stored for a real person (not a group).
 */
export async function ensureWriter(input: { name: string; email?: string | null }): Promise<WriterRecord> {
  const name = input.name.trim()
  if (!name) throw new Error('A writer needs a name')
  const email = normalizeEmail(input.email)
  if (email) {
    const byEmail = await findWriterByEmail(email)
    if (byEmail) return byEmail
  }
  const { data: existing } = await withAuthRetry(() =>
    supabase.from('songwriters').select(WRITER_SELECT).ilike('name', likeEscape(name)).limit(1)
  )
  if (existing && existing[0]) return toRecord(existing[0])
  const { data: { session } } = await supabase.auth.getSession()
  const { data, error } = await withAuthRetry(() =>
    supabase.from('songwriters')
      .insert({ name, email, created_by: session?.user?.id ?? null })
      .select(WRITER_SELECT)
      .single()
  )
  if (error || !data) throw new Error(`Could not add writer "${name}": ${error?.message ?? 'unknown error'}`)
  return toRecord(data)
}

// ─── Remembered group emails (write_email_groups, private per artist) ─────

export async function loadEmailGroups(artistId: string): Promise<Map<string, { label: string | null; writerIds: string[] }>> {
  const { data, error } = await withAuthRetry(() =>
    supabase.from('write_email_groups').select('email, label, songwriter_ids').eq('artist_id', artistId)
  )
  if (error) {
    console.warn('[writerMatch] email groups unavailable:', error.message)
    return new Map()
  }
  return new Map((data ?? []).map((g: any) => [g.email, { label: g.label ?? null, writerIds: g.songwriter_ids ?? [] }]))
}

export async function saveEmailGroup(artistId: string, email: string, writerIds: string[], label?: string | null): Promise<void> {
  const e = normalizeEmail(email)
  if (!e) throw new Error('Not a valid email')
  const { error } = await withAuthRetry(() =>
    supabase.from('write_email_groups').upsert(
      { artist_id: artistId, email: e, songwriter_ids: writerIds, label: label ?? null },
      { onConflict: 'artist_id,email' }
    )
  )
  if (error) throw new Error(`Could not remember the group email: ${error.message}`)
}

// ─── Matching ─────────────────────────────────────────────────────────────

function newKey(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`
}

export function blankParticipant(label = ''): Participant {
  return {
    key: newKey('manual'), source: 'manual', label, email: null, writer: null,
    confidence: 'none', candidates: [], isGroup: false, groupMembers: [], include: true,
  }
}

function isArtistName(name: string, artist: ArtistLike): boolean {
  const n = normName(name)
  if (!n) return false
  return [artist.stage_name, artist.real_name].some((a) => {
    const an = normName(a)
    return !!an && (n === an || n.includes(an) || (an.includes(n) && n.split(" ").length > 1))
  })
}

async function matchByName(name: string): Promise<{ writer: WriterRecord | null; confidence: MatchConfidence; candidates: WriterRecord[] }> {
  const n = normName(name)
  if (!n) return { writer: null, confidence: 'none', candidates: [] }
  const full = await findWritersByName(name.trim(), 6)
  const exact = full.find((w) => normName(w.name) === n)
  if (exact) return { writer: exact, confidence: 'name', candidates: [] }
  let candidates = full
  const parts = n.split(' ')
  const last = parts.length > 1 ? parts[parts.length - 1] : parts[0]
  if (candidates.length === 0 && last && last.length >= 3) candidates = await findWritersByName(last, 6)
  return { writer: null, confidence: candidates.length ? 'partial' : 'none', candidates }
}

/**
 * Build the people list for a write: the artist first, then invite attendees (matched by
 * email, then display name, with remembered group emails expanded), then names parsed
 * from the event title that no attendee already covers. Everything stays editable.
 */
export async function buildParticipants(
  write: Pick<WriteSession, 'attendees' | 'parsed_cowriters' | 'artist_id'>,
  artist: ArtistLike,
  opts: { currentUserEmail?: string | null } = {},
): Promise<Participant[]> {
  const out: Participant[] = []
  const usedWriterIds = new Set<string>()
  const me = normalizeEmail(opts.currentUserEmail)
  const artistEmail = normalizeEmail(artist.invite_email)

  // 1. Artist
  const artistWriter = await resolveArtistWriter(artist).catch(() => null)
  out.push({
    key: 'artist', source: 'artist', label: artist.real_name || artist.stage_name,
    email: artistEmail, writer: artistWriter, confidence: artistWriter ? 'artist' : 'none',
    candidates: [], isGroup: false, groupMembers: [], include: true,
  })
  if (artistWriter) usedWriterIds.add(artistWriter.id)

  const groups = await loadEmailGroups(write.artist_id)

  // 2. Attendees
  const attendees = Array.isArray(write.attendees) ? write.attendees : []
  const titleNames = (Array.isArray(write.parsed_cowriters) ? write.parsed_cowriters : [])
    .map((n) => String(n ?? '').trim()).filter(Boolean)
  const squash = (v: string) => normName(v).replace(/ /g, '')
  // Invite with no display name: borrow a title name the address contains
  // (harrisonhackettmusic@... + "Harrison Hackett" in the title).
  const guessName = (email: string): string | null => {
    const local = squash(email.split('@')[0])
    return titleNames.find((n) => squash(n).length >= 4 && local.includes(squash(n))) ?? null
  }
  const seenEmails = new Set<string>()
  for (const a of attendees) {
    const email = normalizeEmail(a?.email)
    if (!email || seenEmails.has(email) || isNonPersonEmail(email)) continue
    seenEmails.add(email)
    if (email === artistEmail || (a?.name && isArtistName(a.name, artist))) continue

    const displayName = (a?.name ?? '').trim() || guessName(email)
    const label = displayName || nameFromEmail(email)
    const base: Participant = {
      key: newKey('att'), source: 'attendee', label, email, writer: null,
      confidence: 'none', candidates: [], isGroup: false, groupMembers: [],
      include: email !== me, // the person syncing the calendar is usually not a writer
    }

    const group = groups.get(email)
    if (group) {
      const members = await fetchWritersByIds(group.writerIds).catch(() => [])
      members.forEach((m) => usedWriterIds.add(m.id))
      out.push({ ...base, label: group.label || label, isGroup: true, groupMembers: members, confidence: 'group' })
      continue
    }

    const byEmail = await findWriterByEmail(email).catch(() => null)
    if (byEmail) {
      if (usedWriterIds.has(byEmail.id)) continue
      usedWriterIds.add(byEmail.id)
      out.push({ ...base, writer: byEmail, confidence: 'email' })
      continue
    }
    if (displayName) {
      const m = await matchByName(displayName).catch(() => ({ writer: null, confidence: 'none' as const, candidates: [] }))
      if (m.writer && usedWriterIds.has(m.writer.id)) continue
      if (m.writer) usedWriterIds.add(m.writer.id)
      out.push({ ...base, ...m })
      continue
    }
    out.push(base)
  }

  // 3. Names from the event title not already covered
  for (const name of titleNames) {
    if (isArtistName(name, artist)) continue
    const nn = normName(name)
    const coveredByLabel = out.some((p) => {
      const pl = normName(p.label)
      const wl = normName(p.writer?.name)
      return pl === nn || wl === nn || (nn.split(' ').length === 1 && (pl.split(' ').includes(nn) || wl.split(' ').includes(nn)))
    })
    if (coveredByLabel) continue
    const m = await matchByName(name).catch(() => ({ writer: null, confidence: 'none' as const, candidates: [] }))
    if (m.writer && usedWriterIds.has(m.writer.id)) continue
    if (m.writer) usedWriterIds.add(m.writer.id)
    out.push({
      key: newKey('title'), source: 'title', label: name, email: null,
      isGroup: false, groupMembers: [], include: true, ...m,
    })
  }

  return out
}

export interface CreditDraft {
  key: string
  participantKey: string
  writer: WriterRecord | null
  name: string
  email: string | null
}

/** Flatten included participants into one credit per person (groups expand to members). */
export function participantsToCredits(participants: Participant[]): CreditDraft[] {
  const credits: CreditDraft[] = []
  const seen = new Set<string>()
  for (const p of participants) {
    if (!p.include) continue
    if (p.isGroup) {
      for (const m of p.groupMembers) {
        if (seen.has(m.id)) continue
        seen.add(m.id)
        credits.push({ key: `${p.key}:${m.id}`, participantKey: p.key, writer: m, name: m.name, email: null })
      }
      continue
    }
    if (p.writer) {
      if (seen.has(p.writer.id)) continue
      seen.add(p.writer.id)
    }
    credits.push({
      key: p.key, participantKey: p.key, writer: p.writer,
      name: p.writer?.name ?? p.label, email: p.email,
    })
  }
  return credits
}
