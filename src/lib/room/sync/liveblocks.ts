/**
 * HOSTED sync backend: Liveblocks (Yjs). Active automatically once the `room` edge function has the
 * LIVEBLOCKS_SECRET_KEY secret (the function then reports provider = 'liveblocks').
 * No key is needed in the app bundle: the browser asks the `room` function for a short-lived token
 * scoped to this one Liveblocks room (permission room:write on `sv-<roomId>-<key>` only).
 *
 * UNTESTED against a live account (no key yet). The saved copy in room_sessions.doc_state is still
 * written by the app, so the vendor can be swapped without losing content.
 */
import * as Y from 'yjs'
import type { Awareness } from 'y-protocols/awareness'
import { fromB64 } from './encoding'
import { roomCall } from '../api'
import type { RoomSyncConnection, SyncAdapter, SyncContext, SyncStatus } from './types'

export const liveblocksAdapter: SyncAdapter = {
  name: 'liveblocks',
  async connect(ctx: SyncContext): Promise<RoomSyncConnection> {
    // Loaded on demand so the vendor SDK is not in the bundle unless it's used.
    const [{ createClient }, { getYjsProviderForRoom }] = await Promise.all([
      import('@liveblocks/client'),
      import('@liveblocks/yjs'),
    ])
    const roomId = ctx.session.liveblocks_room
    if (!roomId) throw new Error('Liveblocks room missing')

    const client = createClient({
      authEndpoint: async () => roomCall('liveblocks_auth', { member_token: ctx.memberToken }),
      throttle: 100,
    })
    const { room, leave } = client.enterRoom(roomId, { initialPresence: {} })
    const provider = getYjsProviderForRoom(room)
    const doc = provider.getYDoc() as Y.Doc
    const awareness = provider.awareness as unknown as Awareness
    // Seed with the last saved copy (idempotent: same item ids merge cleanly with whatever the vendor holds).
    if (ctx.session.doc_state) Y.applyUpdate(doc, fromB64(ctx.session.doc_state), 'server-load')

    let status: SyncStatus = 'connecting'
    const listeners = new Set<(s: SyncStatus) => void>()
    const map = (s: string): SyncStatus => (s === 'connected' ? 'connected' : s === 'connecting' || s === 'initial' ? 'connecting' : 'offline')
    const unsub = room.events.status.subscribe((s: string) => {
      status = map(s)
      listeners.forEach((l) => l(status))
    })
    status = map(room.getStatus())

    return {
      provider: 'liveblocks',
      doc,
      awareness,
      remoteOrigin: provider,
      getStatus: () => status,
      onStatus: (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
      destroy() {
        unsub()
        leave()
      },
    }
  },
}
