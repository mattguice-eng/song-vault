/**
 * DEV FALLBACK sync backend: Yjs over Supabase Realtime broadcast (no vendor key needed).
 *
 * The channel name contains an unguessable per-room key handed out only to authenticated members, so
 * only people with a valid room token can find the channel. Broadcast is not persisted: each client
 * loads the saved document from the server first, then peers exchange missing updates (Yjs sync
 * protocol, minimal version) and everyone saves their own edits through the `room` function.
 *
 * Limits to know: no server-side auth on the channel itself (security-by-unguessable-name), best-effort
 * delivery (healed by a 15s state-vector resync), and Supabase Realtime message-rate quotas.
 */
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { createClient, type RealtimeChannel } from '@supabase/supabase-js'
import { fromB64, toB64 } from './encoding'
import type { RoomSyncConnection, SyncAdapter, SyncContext, SyncStatus } from './types'

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL!
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!

type Msg =
  | { k: 'u'; from: number; d: string }            // document update
  | { k: 'req'; from: number; d: string }          // "here is my state vector, send me what I'm missing"
  | { k: 'res'; from: number; to: number; d: string } // reply with missing updates
  | { k: 'aw'; from: number; d: string }           // awareness (presence / cursors)

export const supabaseBroadcastAdapter: SyncAdapter = {
  name: 'supabase',
  async connect(ctx: SyncContext): Promise<RoomSyncConnection> {
    const REMOTE = { remote: 'supabase-broadcast' }
    const doc = new Y.Doc()
    if (ctx.session.doc_state) Y.applyUpdate(doc, fromB64(ctx.session.doc_state), 'server-load')
    const awareness = new Awareness(doc)

    // Own client so guests (no login) and signed-in users behave identically, and the app's auth client is untouched.
    const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: `sv-room-rt-${ctx.session.sync_key.slice(0, 8)}` },
      realtime: { params: { eventsPerSecond: 30 } },
    })
    const channel: RealtimeChannel = client.channel(`sv-room-${ctx.session.sync_key}`, {
      config: { broadcast: { self: false, ack: false } },
    })

    let status: SyncStatus = 'connecting'
    const listeners = new Set<(s: SyncStatus) => void>()
    const setStatus = (s: SyncStatus) => {
      if (s === status) return
      status = s
      listeners.forEach((l) => l(s))
    }
    let destroyed = false
    const me = doc.clientID

    const send = (m: Msg) => {
      if (destroyed || status !== 'connected') return
      channel.send({ type: 'broadcast', event: 'y', payload: m })
    }

    // ── incoming ──
    channel.on('broadcast', { event: 'y' }, ({ payload }: { payload: Msg }) => {
      if (!payload || payload.from === me) return
      try {
        switch (payload.k) {
          case 'u':
            Y.applyUpdate(doc, fromB64(payload.d), REMOTE)
            break
          case 'req': {
            const diff = Y.encodeStateAsUpdate(doc, fromB64(payload.d))
            send({ k: 'res', from: me, to: payload.from, d: toB64(diff) })
            // Let the newcomer see us in presence right away.
            if (awareness.getLocalState()) send({ k: 'aw', from: me, d: toB64(encodeAwarenessUpdate(awareness, [me])) })
            break
          }
          case 'res':
            if (payload.to === me) Y.applyUpdate(doc, fromB64(payload.d), REMOTE)
            break
          case 'aw':
            applyAwarenessUpdate(awareness, fromB64(payload.d), REMOTE)
            break
        }
      } catch (e) {
        console.warn('[room sync] bad message', e)
      }
    })

    // ── outgoing: batch document updates (≈20/s max) ──
    let pending: Uint8Array[] = []
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    const flush = () => {
      flushTimer = null
      if (!pending.length) return
      const merged = pending.length === 1 ? pending[0] : Y.mergeUpdates(pending)
      pending = []
      send({ k: 'u', from: me, d: toB64(merged) })
    }
    const onDocUpdate = (u: Uint8Array, origin: unknown) => {
      if (origin === REMOTE || origin === 'server-load') return
      pending.push(u)
      if (status !== 'connected') return // will resync on (re)connect via state vector
      if (!flushTimer) flushTimer = setTimeout(flush, 50)
    }
    doc.on('update', onDocUpdate)

    const changedClients = new Set<number>()
    let awTimer: ReturnType<typeof setTimeout> | null = null
    const onAwareness = ({ added, updated, removed }: any, origin: unknown) => {
      if (origin === REMOTE) return
      for (const c of [...added, ...updated, ...removed]) changedClients.add(c)
      if (!awTimer) {
        awTimer = setTimeout(() => {
          awTimer = null
          const ids = [...changedClients]
          changedClients.clear()
          if (ids.length) send({ k: 'aw', from: me, d: toB64(encodeAwarenessUpdate(awareness, ids)) })
        }, 100)
      }
    }
    awareness.on('update', onAwareness)

    const requestSync = () => send({ k: 'req', from: me, d: toB64(Y.encodeStateVector(doc)) })

    let resyncTimer: ReturnType<typeof setInterval> | null = null
    await new Promise<void>((resolve) => {
      let resolved = false
      const done = () => { if (!resolved) { resolved = true; resolve() } }
      channel.subscribe((s: string) => {
        if (s === 'SUBSCRIBED') {
          setStatus('connected')
          // Anything we edited while offline goes out via the state-vector exchange.
          pending = []
          requestSync()
          if (awareness.getLocalState()) send({ k: 'aw', from: me, d: toB64(encodeAwarenessUpdate(awareness, [me])) })
          done()
        } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' || s === 'CLOSED') {
          setStatus('offline')
          done() // never block the UI on realtime; editing still works and saves to the server
        }
      })
      setTimeout(done, 8000)
    })
    resyncTimer = setInterval(() => { if (!document.hidden) requestSync() }, 15000)

    return {
      provider: 'supabase',
      doc,
      awareness,
      remoteOrigin: REMOTE,
      getStatus: () => status,
      onStatus: (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
      destroy() {
        if (destroyed) return
        // Tell peers we left, then tear down.
        awareness.setLocalState(null)
        send({ k: 'aw', from: me, d: toB64(encodeAwarenessUpdate(awareness, [me])) })
        destroyed = true
        if (flushTimer) clearTimeout(flushTimer)
        if (awTimer) clearTimeout(awTimer)
        if (resyncTimer) clearInterval(resyncTimer)
        doc.off('update', onDocUpdate)
        awareness.off('update', onAwareness)
        removeAwarenessStates(awareness, [me], 'destroy')
        awareness.destroy()
        client.removeChannel(channel)
        doc.destroy()
      },
    }
  },
}
