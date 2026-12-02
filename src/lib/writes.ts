/**
 * Calendar writes (write_sessions): lifecycle, buckets and actions.
 * Every call goes through withAuthRetry and THROWS on error so screens can show it
 * (the old dashboard code ignored errors, which is why Link/Log failed silently).
 */
import { supabase, withAuthRetry } from './supabase'
import { todayLocal } from '../utils/date'
import type { WriteSession } from '../types/database'
import { ARTIST_COLUMNS } from './artistColumns'

export type WriteBucket = 'upcoming' | 'today' | 'needs_logging' | 'done' | 'archived'

export const WRITE_BUCKETS: { key: WriteBucket; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'needs_logging', label: 'Needs logging' },
  { key: 'done', label: 'Done' },
  { key: 'archived', label: 'Archived' },
]

/** Statuses that appear in the Writes screen (dismissed = declined at sync review). */
const LISTED_STATUSES = ['upcoming', 'past', 'logged', 'archived', 'cancelled']

/** Which tab a write belongs in, derived from its date so it can never be stale. */
export function writeBucket(w: Pick<WriteSession, 'status' | 'event_date' | 'song_id'>, today = todayLocal()): WriteBucket | null {
  if (w.status === 'dismissed') return null
  if (w.status === 'archived' || w.status === 'cancelled') return 'archived'
  if (w.status === 'logged' || w.song_id) return 'done'
  if (w.event_date === today) return 'today'
  if (w.event_date > today) return 'upcoming'
  return 'needs_logging'
}

export function sortForBucket(bucket: WriteBucket, list: WriteSession[]): WriteSession[] {
  const asc = bucket === 'upcoming' || bucket === 'today'
  return [...list].sort((a, b) => {
    const d = asc ? a.event_date.localeCompare(b.event_date) : b.event_date.localeCompare(a.event_date)
    if (d !== 0) return d
    return (a.start_time ?? '').localeCompare(b.start_time ?? '')
  })
}

/** Display line: parsed co-writer names, else the raw calendar title. */
export function writeTitle(w: Pick<WriteSession, 'parsed_cowriters' | 'raw_title'>): string {
  const names = Array.isArray(w.parsed_cowriters) ? w.parsed_cowriters : []
  return names.length > 0 ? names.join(', ') : (w.raw_title || 'Write')
}

function fail(error: any, what: string): never {
  throw new Error(`${what}: ${error?.message ?? 'unknown error'}`)
}

/**
 * Persist the date rollover (upcoming -> past once the day is over). Best effort: the
 * UI derives buckets from the date anyway, this keeps the stored status (and the
 * deployed app's "Unlogged writes" list) in step.
 */
export async function rollWriteStatuses(artistId: string): Promise<void> {
  const { error } = await withAuthRetry(() =>
    supabase.from('write_sessions')
      .update({ status: 'past' })
      .eq('artist_id', artistId)
      .eq('status', 'upcoming')
      .lt('event_date', todayLocal())
  )
  if (error) console.warn('[writes] rollover failed:', error.message)
}

export async function fetchWrites(artistId: string, opts: { includeArchived?: boolean } = {}): Promise<WriteSession[]> {
  const statuses = opts.includeArchived ? LISTED_STATUSES : ['upcoming', 'past', 'logged']
  const { data, error } = await withAuthRetry(() =>
    supabase.from('write_sessions')
      .select('*')
      .eq('artist_id', artistId)
      .in('status', statuses)
      .order('event_date', { ascending: true })
  )
  if (error) fail(error, 'Could not load writes')
  return (data ?? []) as WriteSession[]
}

export async function fetchWrite(id: string): Promise<WriteSession | null> {
  const { data, error } = await withAuthRetry(() =>
    supabase.from('write_sessions').select('*').eq('id', id).maybeSingle()
  )
  if (error) fail(error, 'Could not load this write')
  return (data as WriteSession) ?? null
}

/** Update one write and confirm a row actually changed (RLS denials return 0 rows, not an error). */
async function updateWrite(id: string, fields: Record<string, any>, what: string): Promise<WriteSession> {
  const { data, error } = await withAuthRetry(() =>
    supabase.from('write_sessions').update(fields).eq('id', id).select('*')
  )
  if (error) fail(error, what)
  const row = (data ?? [])[0]
  if (!row) throw new Error(`${what}: you don't have permission to change this write.`)
  return row as WriteSession
}

async function currentUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession()
  return data.session?.user?.id ?? null
}

/** Archive instead of delete: the row stays, so the next calendar sync won't offer it again. */
export async function archiveWrite(id: string): Promise<WriteSession> {
  return updateWrite(id, { status: 'archived', archived_at: new Date().toISOString(), archived_by: await currentUserId() }, 'Could not archive')
}

export async function unarchiveWrite(w: WriteSession): Promise<WriteSession> {
  const status = w.song_id ? 'logged' : (w.event_date >= todayLocal() ? 'upcoming' : 'past')
  return updateWrite(w.id, { status, archived_at: null, archived_by: null }, 'Could not restore')
}

export async function checkInWrite(id: string): Promise<WriteSession> {
  return updateWrite(id, { checked_in_at: new Date().toISOString(), checked_in_by: await currentUserId() }, 'Could not check in')
}

export async function undoCheckIn(id: string): Promise<WriteSession> {
  return updateWrite(id, { checked_in_at: null, checked_in_by: null }, 'Could not undo check-in')
}

/** Link to an existing song and mark the write done. */
export async function linkWriteToSong(id: string, songId: string): Promise<WriteSession> {
  return updateWrite(id, { song_id: songId, status: 'logged' }, 'Could not link the write to the song')
}

export async function unlinkWriteFromSong(w: WriteSession): Promise<WriteSession> {
  const status = w.event_date >= todayLocal() ? 'upcoming' : 'past'
  return updateWrite(w.id, { song_id: null, status }, 'Could not unlink')
}

/** Roles that can act on writes. Writers (credited co-writers) only read their songs. */
export function canManageWrites(role: string | undefined | null): boolean {
  return role === 'manager' || role === 'artist'
}

/** The artist whose writes the current user is looking at (manager: active artist). */
export async function resolveWritesArtist(
  profile: { id: string; role: string } | null,
  activeArtist: { id: string } | null,
): Promise<import('../types/database').Artist | null> {
  if (!profile) return null
  if (profile.role === 'manager') {
    if (!activeArtist) return null
    const { data, error } = await withAuthRetry(() =>
      supabase.from('artists').select(ARTIST_COLUMNS).eq('id', activeArtist.id).maybeSingle()
    )
    if (error) fail(error, 'Could not load the artist')
    return (data as any) ?? null
  }
  const { data, error } = await withAuthRetry(() =>
    supabase.from('artists').select(ARTIST_COLUMNS).eq('user_id', profile.id).maybeSingle()
  )
  if (error) fail(error, 'Could not load your artist profile')
  return (data as any) ?? null
}
