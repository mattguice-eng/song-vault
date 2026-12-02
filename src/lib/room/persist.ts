import * as Y from 'yjs'
import { toB64 } from './sync/encoding'
import { roomCall } from './api'
import type { RoomSyncConnection } from './sync/types'

/**
 * Saves this client's own edits to room_sessions.doc_state through the `room` function (which merges
 * them server-side), independent of the live sync backend. Remote edits are saved by whoever made them.
 */
export function attachPersistence(conn: RoomSyncConnection, memberToken: string, onState?: (s: 'saved' | 'saving' | 'error') => void) {
  let pending: Uint8Array[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight = false
  let failures = 0
  let dead = false

  const onUpdate = (u: Uint8Array, origin: unknown) => {
    if (origin === conn.remoteOrigin || origin === 'server-load') return
    pending.push(u)
    onState?.('saving')
    schedule(1500)
  }
  function schedule(ms: number) {
    if (dead) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(flush, ms)
  }
  async function flush() {
    timer = null
    if (inFlight || !pending.length || dead) return
    inFlight = true
    const batch = pending
    pending = []
    try {
      await roomCall('save_state', { member_token: memberToken, update: toB64(Y.mergeUpdates(batch)) })
      failures = 0
      if (!pending.length) onState?.('saved')
    } catch (e: any) {
      pending = [...batch, ...pending]
      failures++
      onState?.('error')
      if (e?.status && e.status >= 400 && e.status < 500 && e.status !== 429 && e.status !== 409) { dead = true; return } // closed/expired/invalid: stop retrying
      schedule(Math.min(30000, 2000 * 2 ** failures))
    } finally {
      inFlight = false
      if (pending.length && !timer) schedule(failures ? 4000 : 500)
    }
  }
  conn.doc.on('update', onUpdate)

  const onHide = () => {
    if (!pending.length || dead) return
    // Best effort on tab close.
    try {
      const url = `${process.env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/room`
      fetch(url, {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json', apikey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!, Authorization: `Bearer ${process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!}` },
        body: JSON.stringify({ action: 'save_state', member_token: memberToken, update: toB64(Y.mergeUpdates(pending)) }),
      }).catch(() => {})
      pending = []
    } catch { /* ignore */ }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onHide)
    document.addEventListener('visibilitychange', () => { if (document.hidden) { if (timer) clearTimeout(timer); flush() } })
  }

  return {
    flushNow: flush,
    destroy() {
      conn.doc.off('update', onUpdate)
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onHide)
      if (pending.length && !dead) onHide()
      dead = true
      if (timer) clearTimeout(timer)
    },
  }
}
