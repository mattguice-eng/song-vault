import React, { useState } from 'react'
import { ActivityIndicator, Alert, Platform, StyleSheet, Text, TouchableOpacity, ViewStyle } from 'react-native'
import { useRouter } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Fonts, Radius, Spacing } from '../../utils/constants'
import { createRoomForWrite } from '../../lib/room'

interface Props {
  /** write_sessions.id */
  writeId: string
  label?: string
  /** Smaller pill for use inside list rows. */
  compact?: boolean
  style?: ViewStyle
}

/**
 * Drop-in button for the Writes screen (Lane A): creates the write's live room if needed (idempotent)
 * and opens it. Usage: <OpenRoomButton writeId={write.id} compact />
 */
export default function OpenRoomButton({ writeId, label = 'Open live room', compact = false, style }: Props) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)

  const onPress = async () => {
    if (busy) return
    setBusy(true)
    try {
      const r = await createRoomForWrite(writeId)
      router.push(`/room/${r.member_token}`)
    } catch (e: any) {
      const msg = e?.message ?? 'Could not open the room'
      if (Platform.OS === 'web') window.alert(msg)
      else Alert.alert('Live room', msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={busy}
      activeOpacity={0.8}
      style={[styles.btn, compact && styles.compact, style]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      {busy ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="people" size={compact ? 14 : 16} color="#fff" />}
      <Text style={[styles.text, compact && styles.textCompact]}>{label}</Text>
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  btn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm,
    backgroundColor: Colors.primary, borderRadius: Radius.md, paddingVertical: 12, paddingHorizontal: Spacing.md,
  },
  compact: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: Radius.full, gap: 6 },
  text: { color: '#fff', fontSize: Fonts.sizes.md, fontWeight: '700' },
  textCompact: { fontSize: Fonts.sizes.sm },
})
