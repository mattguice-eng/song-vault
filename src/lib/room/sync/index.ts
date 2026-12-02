import { supabaseBroadcastAdapter } from './supabaseBroadcast'
import { liveblocksAdapter } from './liveblocks'
import type { RoomSyncConnection, SyncAdapter, SyncContext } from './types'

export type { RoomSyncConnection, SyncContext, SyncStatus, SyncAdapter } from './types'

const adapters: Record<string, SyncAdapter> = {
  supabase: supabaseBroadcastAdapter,
  liveblocks: liveblocksAdapter,
}

/** Picks the backend the server says this room uses (Liveblocks once its key is configured, else the dev fallback). */
export async function connectRoomSync(ctx: SyncContext): Promise<RoomSyncConnection> {
  const adapter = adapters[ctx.session.provider] ?? supabaseBroadcastAdapter
  try {
    return await adapter.connect(ctx)
  } catch (e) {
    if (adapter !== supabaseBroadcastAdapter) {
      console.warn('[room sync] hosted backend failed, using fallback', e)
      return supabaseBroadcastAdapter.connect(ctx)
    }
    throw e
  }
}
