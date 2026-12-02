import React from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Fonts, Radius } from '../utils/constants'

/** Green check = the writer confirmed this info themselves. Otherwise "Unconfirmed" (could be bad data). */
export function VerifiedBadge({ verified, hasInfo = true, compact = false }: { verified: boolean; hasInfo?: boolean; compact?: boolean }) {
  if (!hasInfo) return null
  const color = verified ? Colors.success : Colors.warning
  return (
    <View style={[styles.badge, { backgroundColor: `${color}18`, borderColor: `${color}50` }]}>
      <Ionicons name={verified ? 'checkmark-circle' : 'help-circle-outline'} size={compact ? 12 : 14} color={color} />
      <Text style={[styles.text, { color }]}>{verified ? (compact ? 'Verified' : 'Verified by writer') : 'Unconfirmed'}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: Radius.full, borderWidth: 1, alignSelf: 'flex-start' },
  text: { fontSize: Fonts.sizes.xs, fontWeight: '700' },
})
