/**
 * Placeholder for the live write room (Lane C / ENG-7).
 *
 * Lane C will export `createRoomForWrite(writeId)` and a button component. To wire it in,
 * replace the body of this component with that button (pass `write`), and nothing else in
 * the Writes screens needs to change. Until then this renders nothing, so Writes never
 * depends on the room code.
 */
import React from 'react'
import type { WriteSession } from '../../types/database'

export interface WriteRoomSlotProps {
  write: WriteSession
  /** Called after a room is created/opened so the parent can refetch (room_id). */
  onChanged?: () => void
  compact?: boolean
}

export function WriteRoomSlot(_props: WriteRoomSlotProps) {
  return null
}
