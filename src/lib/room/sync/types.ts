import type * as Y from 'yjs'
import type { Awareness } from 'y-protocols/awareness'
import type { RoomSession } from '../api'

export type SyncStatus = 'connecting' | 'connected' | 'offline'

export interface SyncContext {
  session: RoomSession
  memberToken: string
}

/** One live connection to a room's shared document, regardless of backend. */
export interface RoomSyncConnection {
  readonly provider: 'supabase' | 'liveblocks'
  readonly doc: Y.Doc
  readonly awareness: Awareness
  /**
   * Origin tag used for updates that arrived from other people. Local persistence skips these
   * so each edit is saved once, by the person who made it.
   */
  readonly remoteOrigin: unknown
  getStatus(): SyncStatus
  onStatus(cb: (s: SyncStatus) => void): () => void
  destroy(): void
}

/**
 * Sync backend adapter. To change vendors, add a file next to this one implementing connect()
 * and register it in ./index.ts. The editor and splits grid only ever see Y.Doc + Awareness.
 */
export interface SyncAdapter {
  name: 'supabase' | 'liveblocks'
  connect(ctx: SyncContext): Promise<RoomSyncConnection>
}
