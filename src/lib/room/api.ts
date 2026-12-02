/**
 * Client for the `room` edge function (live write room).
 *  - Management calls (create/open/list/close/...) use the signed-in user's session, wrapped in withAuthRetry.
 *  - Room calls (join/session/save_state/tapes...) use a room-scoped token and NO login (guests).
 */
import { Platform } from 'react-native'
import { supabase, withAuthRetry } from '../supabase'

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL!
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!
const FN_URL = `${SUPABASE_URL}/functions/v1/room`

export class RoomApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message)
  }
}

export interface RoomSummary {
  id: string
  title: string
  artist_id: string | null
  write_session_id: string | null
  expires_at: string
  closed_at: string | null
  created_at: string
}
export interface RoomMemberInfo { id: string; display_name: string; color: string; role: 'owner' | 'member' | 'guest'; last_seen_at: string }
export interface RoomTape {
  id: string
  file_name: string
  mime_type: string | null
  size_bytes: number | null
  duration_seconds: number | null
  kind: 'work_tape' | 'demo'
  created_at: string
  uploaded_by: string
  url: string | null
}
export interface RoomSession {
  room: RoomSummary
  me: { id: string; name: string; color: string; role: 'owner' | 'member' | 'guest' }
  can_manage: boolean
  provider: 'supabase' | 'liveblocks'
  sync_key: string
  liveblocks_room: string | null
  doc_state: string | null
  invite_token: string | null
  members: RoomMemberInfo[]
  tapes: RoomTape[]
}
export interface RoomHandle {
  room: RoomSummary
  invite_token: string
  member_token: string
  reused?: boolean
}

async function post(body: unknown, jwt?: string) {
  const res = await fetch(FN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${jwt ?? SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify(body),
  })
  let data: any = null
  try { data = await res.json() } catch { /* non-JSON error */ }
  if (!res.ok) return { data: null, error: { message: data?.error ?? `Request failed (${res.status})`, status: res.status, code: data?.code as string | undefined } }
  return { data, error: null }
}

/** Room-token call: no login needed. */
export async function roomCall<T = any>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await post({ action, ...payload })
  if (error) throw new RoomApiError(error.message, error.status, error.code)
  return data as T
}

/** Signed-in call for management actions. */
export async function authedRoomCall<T = any>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await withAuthRetry(async () => {
    const { data: s } = await supabase.auth.getSession()
    const jwt = s.session?.access_token
    if (!jwt) return { data: null, error: { message: 'Not signed in', status: 401, code: undefined as string | undefined } }
    return post({ action, ...payload }, jwt)
  })
  if (error) throw new RoomApiError(error.message, error.status, error.code)
  return data as T
}

// ─── Public helpers ──────────────────────────────────────────────────────────

/** Web origin guests use. On web it follows the current deployment; native falls back to production. */
export function getWebBaseUrl(): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.origin) return window.location.origin
  return (process.env.EXPO_PUBLIC_WEB_URL ?? 'https://y-beta-lyart-64.vercel.app').replace(/\/$/, '')
}
export const roomUrl = (token: string) => `${getWebBaseUrl()}/room/${token}`

/**
 * Create (or reuse) the live room for a write. Lane A's Writes screen calls this; see OpenRoomButton.
 * Idempotent per write: returns the write's open room if it already has one.
 */
export async function createRoomForWrite(writeId: string): Promise<RoomHandle & { inviteUrl: string }> {
  const r = await authedRoomCall<RoomHandle>('create', { write_session_id: writeId })
  return { ...r, inviteUrl: roomUrl(r.invite_token) }
}
/** Create a standalone room (not tied to a write) for an artist. */
export async function createRoomForArtist(artistId: string, title?: string) {
  const r = await authedRoomCall<RoomHandle>('create', { artist_id: artistId, title })
  return { ...r, inviteUrl: roomUrl(r.invite_token) }
}
export const listRoomsForWrite = (writeId: string) =>
  authedRoomCall<{ rooms: (RoomSummary & { invite_token: string })[] }>('list', { write_session_id: writeId })
export const openRoom = (roomId: string) => authedRoomCall<RoomHandle>('open', { room_id: roomId })
export const closeRoom = (roomId: string) => authedRoomCall<{ ok: true }>('close', { room_id: roomId })
export const reopenRoom = (roomId: string, days = 30) => authedRoomCall<{ ok: true }>('reopen', { room_id: roomId, days })
export const regenerateRoomLink = (roomId: string) => authedRoomCall<{ invite_token: string }>('regenerate_link', { room_id: roomId })

/** Room id (uuid) encoded in a token, without verifying it. */
export function roomOrMemberHex(token: string): string | null {
  const p = token.split('.')
  return p.length === 3 && /^[0-9a-f]{32}$/.test(p[1]) ? p[1] : null
}
