import React from 'react'
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import type { WriteSession } from '../../types/database'
import { Colors, Spacing, Fonts, Radius } from '../../utils/constants'
import { formatEventDate, formatEventTime } from '../../lib/google-calendar'
import { writeTitle, type WriteBucket } from '../../lib/writes'

export interface WriteCardActions {
  onOpen?: () => void
  onCheckIn?: () => void
  onLog?: () => void
  onLink?: () => void
  onArchive?: () => void
  onRestore?: () => void
}

interface Props extends WriteCardActions {
  write: WriteSession
  bucket: WriteBucket
  busy?: boolean
  canManage: boolean
  compact?: boolean
}

const ACCENT: Record<WriteBucket, string> = {
  today: Colors.success,
  upcoming: Colors.primary,
  needs_logging: Colors.warning,
  done: Colors.statusComplete,
  archived: Colors.textMuted,
}

function ActionBtn({ icon, label, onPress, primary, compact }: {
  icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; primary?: boolean; compact?: boolean
}) {
  return (
    <TouchableOpacity
      style={[styles.action, primary && styles.actionPrimary, compact && styles.actionCompact]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
    >
      <Ionicons name={icon} size={14} color={primary ? '#fff' : Colors.primaryLight} />
      <Text style={[styles.actionText, primary && styles.actionTextPrimary]} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  )
}

export function WriteCard({ write: w, bucket, busy, canManage, compact, onOpen, onCheckIn, onLog, onLink, onArchive, onRestore }: Props) {
  const accent = ACCENT[bucket]
  const time = w.start_time ? `${formatEventTime(w.start_time)}${w.end_time ? ` – ${formatEventTime(w.end_time)}` : ''}` : null
  const checkedIn = !!w.checked_in_at

  return (
    <View style={[styles.card, { borderLeftColor: accent }]}>
      <TouchableOpacity onPress={onOpen} disabled={!onOpen} activeOpacity={0.7}>
        <View style={styles.topRow}>
          <Ionicons name="calendar-outline" size={14} color={accent} />
          <Text style={styles.date}>{formatEventDate(w.event_date)}</Text>
          {time && <Text style={styles.time} numberOfLines={1}>{time}</Text>}
          <View style={{ flex: 1 }} />
          {checkedIn && bucket !== 'done' && (
            <View style={[styles.pill, { backgroundColor: Colors.success + '22' }]}>
              <Text style={[styles.pillText, { color: Colors.success }]}>Checked in</Text>
            </View>
          )}
          {w.status === 'cancelled' && (
            <View style={[styles.pill, { backgroundColor: Colors.error + '22' }]}>
              <Text style={[styles.pillText, { color: Colors.error }]}>Cancelled</Text>
            </View>
          )}
          {busy && <ActivityIndicator size="small" color={Colors.primary} />}
        </View>
        <Text style={styles.title} numberOfLines={2}>{writeTitle(w)}</Text>
        {!!w.location && (
          <View style={styles.locRow}>
            <Ionicons name="location-outline" size={12} color={Colors.textMuted} />
            <Text style={styles.loc} numberOfLines={1}>{w.location}</Text>
          </View>
        )}
      </TouchableOpacity>

      {canManage && !busy && (
        <View style={styles.actions}>
          {bucket === 'today' && !checkedIn && onCheckIn && (
            <ActionBtn icon="log-in-outline" label="Check in" onPress={onCheckIn} primary compact={compact} />
          )}
          {(bucket === 'today' || bucket === 'needs_logging') && onLog && (
            <ActionBtn icon="add" label="Log song" onPress={onLog} primary={bucket === 'needs_logging' || checkedIn} compact={compact} />
          )}
          {(bucket === 'today' || bucket === 'needs_logging' || bucket === 'upcoming') && onLink && (
            <ActionBtn icon="link-outline" label="Link song" onPress={onLink} compact={compact} />
          )}
          {bucket === 'upcoming' && onOpen && (
            <ActionBtn icon="open-outline" label="Details" onPress={onOpen} compact={compact} />
          )}
          {bucket !== 'archived' && bucket !== 'done' && onArchive && (
            <ActionBtn icon="archive-outline" label="Archive" onPress={onArchive} compact={compact} />
          )}
          {bucket === 'archived' && onRestore && (
            <ActionBtn icon="arrow-undo-outline" label="Restore" onPress={onRestore} compact={compact} />
          )}
          {bucket === 'done' && w.song_id && onOpen && (
            <ActionBtn icon="musical-notes-outline" label="Open" onPress={onOpen} compact={compact} />
          )}
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.surface,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.border,
    borderLeftWidth: 3,
    padding: Spacing.md,
    marginBottom: Spacing.sm,
  },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  date: { color: Colors.textPrimary, fontSize: Fonts.sizes.sm, fontWeight: '600' },
  time: { color: Colors.textSecondary, fontSize: Fonts.sizes.xs, flexShrink: 1 },
  title: { color: Colors.textPrimary, fontSize: Fonts.sizes.md, fontWeight: '600', marginTop: 6 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  loc: { color: Colors.textMuted, fontSize: Fonts.sizes.xs, flex: 1 },
  pill: { borderRadius: Radius.full, paddingHorizontal: 8, paddingVertical: 2 },
  pillText: { fontSize: 10, fontWeight: '700' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.sm },
  action: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.full,
    paddingHorizontal: 12, paddingVertical: 7, minHeight: 34,
    backgroundColor: Colors.surfaceElevated,
  },
  actionCompact: { paddingHorizontal: 10 },
  actionPrimary: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  actionText: { color: Colors.primaryLight, fontSize: Fonts.sizes.xs, fontWeight: '600' },
  actionTextPrimary: { color: '#fff' },
})
