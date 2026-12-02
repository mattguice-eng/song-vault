/**
 * Live write room entry point on a write (Lane C / ENG-7 button).
 * Creates the write's room if needed (idempotent) and opens it.
 */
import React from 'react'
import { View, Text, StyleSheet } from 'react-native'
import type { WriteSession } from '../../types/database'
import OpenRoomButton from '../room/OpenRoomButton'
import { Colors, Spacing, Fonts, Radius } from '../../utils/constants'

export interface WriteRoomSlotProps {
  write: WriteSession
  /** Called after a room is created/opened so the parent can refetch (room_id). */
  onChanged?: () => void
  compact?: boolean
}

export function WriteRoomSlot({ write, compact }: WriteRoomSlotProps) {
  // No room for archived/cancelled writes or ones already logged as a song.
  if (write.status === 'archived' || write.status === 'cancelled' || write.song_id) return null
  return (
    <View style={styles.box}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.title}>Live write room</Text>
        <Text style={styles.sub}>Shared lyrics, splits and work tapes. Anyone you send the link to can join.</Text>
      </View>
      <OpenRoomButton writeId={write.id} compact={compact} label={compact ? 'Open room' : 'Open live room'} />
    </View>
  )
}

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md, marginTop: Spacing.md, padding: Spacing.md,
    borderRadius: Radius.md, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.primary + '55',
  },
  title: { color: Colors.textPrimary, fontSize: Fonts.sizes.md, fontWeight: '700' },
  sub: { color: Colors.textMuted, fontSize: Fonts.sizes.xs, marginTop: 2 },
})
