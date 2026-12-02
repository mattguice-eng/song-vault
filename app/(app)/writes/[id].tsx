import React, { useCallback, useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, KeyboardAvoidingView, Platform } from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useIsCompact } from '../../../src/utils/layout'
import { useAuthStore } from '../../../src/store/authStore'
import { supabase, withAuthRetry } from '../../../src/lib/supabase'
import { Colors, Spacing, Fonts, Radius } from '../../../src/utils/constants'
import { todayLocal } from '../../../src/utils/date'
import { formatEventDate, formatEventTime } from '../../../src/lib/google-calendar'
import type { Artist, WriteSession } from '../../../src/types/database'
import { ARTIST_COLUMNS } from '../../../src/lib/artistColumns'
import {
  fetchWrite, writeBucket, writeTitle, archiveWrite, unarchiveWrite, checkInWrite, undoCheckIn,
  unlinkWriteFromSong, canManageWrites, resolveWritesArtist, WRITE_BUCKETS,
} from '../../../src/lib/writes'
import { isNonPersonEmail } from '../../../src/lib/writerMatch'
import { LinkSongModal } from '../../../src/components/writes/LinkSongModal'
import { ConvertWriteForm } from '../../../src/components/writes/ConvertWriteForm'
import { WriteRoomSlot } from '../../../src/components/writes/WriteRoomSlot'

export default function WriteDetailScreen() {
  const { id, convert } = useLocalSearchParams<{ id: string; convert?: string }>()
  const { profile, activeArtist } = useAuthStore()
  const isCompact = useIsCompact()
  const canManage = canManageWrites(profile?.role)
  const [write, setWrite] = useState<WriteSession | null>(null)
  const [artist, setArtist] = useState<Artist | null>(null)
  const [songTitle, setSongTitle] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showConvert, setShowConvert] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const loadSeq = useRef(0)

  // Reset all state when the route id changes (screens are reused by the router).
  useEffect(() => {
    setWrite(null); setArtist(null); setSongTitle(null); setError(null)
    setShowConvert(convert === '1'); setLinkOpen(false); setLoading(true)
  }, [id, convert])

  const load = useCallback(async () => {
    if (!id) return
    const seq = ++loadSeq.current
    try {
      const [w, a] = await Promise.all([fetchWrite(id), resolveWritesArtist(profile, activeArtist)])
      if (seq !== loadSeq.current) return
      setWrite(w)
      // The write's artist is authoritative (a manager may have switched artists).
      if (w && a && a.id !== w.artist_id) {
        const { data } = await withAuthRetry(() => supabase.from('artists').select(ARTIST_COLUMNS).eq('id', w.artist_id).maybeSingle())
        setArtist((data as any) ?? null)
      } else {
        setArtist(a)
      }
      if (w?.song_id) {
        const { data } = await withAuthRetry(() => supabase.from('songs').select('title').eq('id', w.song_id!).maybeSingle())
        if (seq === loadSeq.current) setSongTitle((data as any)?.title ?? null)
      } else {
        setSongTitle(null)
      }
    } catch (e: any) {
      if (seq === loadSeq.current) setError(e.message)
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [id, profile?.id, activeArtist?.id])

  useFocusEffect(useCallback(() => { load() }, [load]))

  const run = async (fn: () => Promise<WriteSession>) => {
    setBusy(true); setError(null)
    try { setWrite(await fn()) } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

  const back = () => (router.canGoBack() ? router.back() : router.replace('/(app)/writes'))

  if (loading) {
    return (
      <SafeAreaView style={styles.container}>
        <ActivityIndicator color={Colors.primary} style={{ marginTop: Spacing.xxl }} />
      </SafeAreaView>
    )
  }

  if (!write) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <TouchableOpacity onPress={back}><Ionicons name="arrow-back" size={24} color={Colors.textPrimary} /></TouchableOpacity>
        </View>
        <Text style={styles.empty}>{error ?? 'This write was not found.'}</Text>
      </SafeAreaView>
    )
  }

  const bucket = writeBucket(write, todayLocal())
  const bucketLabel = WRITE_BUCKETS.find((b) => b.key === bucket)?.label ?? write.status
  const time = write.start_time ? `${formatEventTime(write.start_time)}${write.end_time ? ` – ${formatEventTime(write.end_time)}` : ''}` : null
  const attendees = (Array.isArray(write.attendees) ? write.attendees : []).filter((a) => a?.email && !isNonPersonEmail(a.email))
  const linked = !!write.song_id
  const archived = bucket === 'archived'

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={[styles.scroll, !isCompact && styles.scrollWide]} keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            <TouchableOpacity onPress={back} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Ionicons name="arrow-back" size={24} color={Colors.textPrimary} />
            </TouchableOpacity>
            <View style={styles.badge}><Text style={styles.badgeText}>{write.status === 'cancelled' ? 'Cancelled' : bucketLabel}</Text></View>
          </View>

          <Text style={styles.title}>{writeTitle(write)}</Text>
          {write.raw_title && writeTitle(write) !== write.raw_title && <Text style={styles.raw}>{write.raw_title}</Text>}
          <View style={styles.metaRow}>
            <Ionicons name="calendar-outline" size={14} color={Colors.textSecondary} />
            <Text style={styles.meta}>{formatEventDate(write.event_date)}{time ? ` · ${time}` : ''}</Text>
          </View>
          {!!write.location && (
            <View style={styles.metaRow}>
              <Ionicons name="location-outline" size={14} color={Colors.textSecondary} />
              <Text style={styles.meta}>{write.location}</Text>
            </View>
          )}
          {write.checked_in_at && (
            <View style={styles.metaRow}>
              <Ionicons name="checkmark-circle" size={14} color={Colors.success} />
              <Text style={[styles.meta, { color: Colors.success }]}>Checked in at {formatEventTime(write.checked_in_at)}</Text>
            </View>
          )}

          {error && (
            <View style={styles.errorBox}>
              <Ionicons name="alert-circle" size={16} color={Colors.error} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}

          {linked && (
            <TouchableOpacity style={styles.songBox} onPress={() => router.push(`/(app)/songs/${write.song_id}`)}>
              <Ionicons name="musical-notes" size={18} color={Colors.primary} />
              <View style={{ flex: 1 }}>
                <Text style={styles.songLabel}>Logged as</Text>
                <Text style={styles.songTitle} numberOfLines={1}>{songTitle ?? 'Open song'}</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={Colors.textMuted} />
            </TouchableOpacity>
          )}

          {canManage && (
            <View style={styles.actions}>
              {busy && <ActivityIndicator color={Colors.primary} />}
              {!busy && bucket === 'today' && !write.checked_in_at && (
                <Action icon="log-in-outline" label="Check in" primary onPress={() => run(() => checkInWrite(write.id))} />
              )}
              {!busy && write.checked_in_at && !linked && (
                <Action icon="arrow-undo-outline" label="Undo check-in" onPress={() => run(() => undoCheckIn(write.id))} />
              )}
              {!busy && !linked && !archived && !showConvert && (
                <Action icon="add" label="Turn into song" primary={bucket !== 'upcoming'} onPress={() => setShowConvert(true)} />
              )}
              {!busy && !linked && !archived && (
                <Action icon="link-outline" label="Link existing song" onPress={() => setLinkOpen(true)} />
              )}
              {!busy && linked && (
                <Action icon="unlink-outline" label="Unlink song" onPress={() => run(() => unlinkWriteFromSong(write))} />
              )}
              {!busy && !archived && !linked && (
                <Action icon="archive-outline" label="Archive" onPress={() => run(() => archiveWrite(write.id))} />
              )}
              {!busy && archived && (
                <Action icon="arrow-undo-outline" label="Restore" onPress={() => run(() => unarchiveWrite(write))} />
              )}
            </View>
          )}

          {/* Live room (Lane C) drops in here. Renders nothing until then. */}
          <WriteRoomSlot write={write} onChanged={load} compact={isCompact} />

          {attendees.length > 0 && (
            <View style={styles.card}>
              <Text style={styles.h3}>On the invite</Text>
              {attendees.map((a) => (
                <View key={a.email} style={styles.attendee}>
                  <Ionicons name="person-circle-outline" size={18} color={Colors.textMuted} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    {!!a.name && <Text style={styles.attName} numberOfLines={1}>{a.name}</Text>}
                    <Text style={styles.attEmail} numberOfLines={1}>{a.email}</Text>
                  </View>
                </View>
              ))}
            </View>
          )}

          {showConvert && canManage && !linked && artist && (
            <ConvertWriteForm
              write={write}
              artist={artist}
              onCancel={() => setShowConvert(false)}
              onDone={(songId) => router.replace(`/(app)/songs/${songId}`)}
            />
          )}
          {showConvert && !artist && <Text style={styles.empty}>Could not load the artist for this write.</Text>}
        </ScrollView>
      </KeyboardAvoidingView>

      <LinkSongModal
        visible={linkOpen}
        write={write}
        onClose={() => setLinkOpen(false)}
        onLinked={(row) => { setWrite(row); setLinkOpen(false); load() }}
      />
    </SafeAreaView>
  )
}

function Action({ icon, label, onPress, primary }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; primary?: boolean }) {
  return (
    <TouchableOpacity style={[styles.action, primary && styles.actionPrimary]} onPress={onPress} accessibilityRole="button">
      <Ionicons name={icon} size={15} color={primary ? '#fff' : Colors.primaryLight} />
      <Text style={[styles.actionText, primary && { color: '#fff' }]}>{label}</Text>
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: Spacing.md, paddingBottom: Spacing.xxl },
  scrollWide: { padding: Spacing.lg, maxWidth: 760, width: '100%', alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: Spacing.md, paddingHorizontal: 0 },
  badge: { backgroundColor: Colors.primaryGlow, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 4 },
  badgeText: { color: Colors.primaryLight, fontSize: Fonts.sizes.xs, fontWeight: '700' },
  title: { color: Colors.textPrimary, fontSize: Fonts.sizes.xxl, fontWeight: '700' },
  raw: { color: Colors.textMuted, fontSize: Fonts.sizes.sm, marginTop: 4 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  meta: { color: Colors.textSecondary, fontSize: Fonts.sizes.sm, flex: 1 },
  errorBox: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.md, padding: Spacing.sm,
    borderRadius: Radius.sm, backgroundColor: Colors.error + '18', borderWidth: 1, borderColor: Colors.error + '55',
  },
  errorText: { color: Colors.error, flex: 1, fontSize: Fonts.sizes.sm },
  songBox: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.md, padding: Spacing.md,
    borderRadius: Radius.md, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.primary + '66',
  },
  songLabel: { color: Colors.textMuted, fontSize: Fonts.sizes.xs },
  songTitle: { color: Colors.textPrimary, fontSize: Fonts.sizes.md, fontWeight: '600' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.md },
  action: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40,
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: Radius.full,
    borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.surface,
  },
  actionPrimary: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  actionText: { color: Colors.primaryLight, fontSize: Fonts.sizes.sm, fontWeight: '600' },
  card: { backgroundColor: Colors.surface, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginTop: Spacing.md },
  h3: { color: Colors.textPrimary, fontSize: Fonts.sizes.md, fontWeight: '700', marginBottom: Spacing.sm },
  attendee: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: 6 },
  attName: { color: Colors.textPrimary, fontSize: Fonts.sizes.sm, fontWeight: '600' },
  attEmail: { color: Colors.textMuted, fontSize: Fonts.sizes.xs },
  empty: { color: Colors.textMuted, textAlign: 'center', marginTop: Spacing.xl, paddingHorizontal: Spacing.lg },
})
