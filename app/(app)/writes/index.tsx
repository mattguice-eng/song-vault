import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl, FlatList } from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { SafeAreaView } from 'react-native-safe-area-context'
import { TAB_SCREEN_EDGES, useIsCompact } from '../../../src/utils/layout'
import { useAuthStore } from '../../../src/store/authStore'
import { Colors, Spacing, Fonts, Radius } from '../../../src/utils/constants'
import { todayLocal } from '../../../src/utils/date'
import type { Artist, WriteSession } from '../../../src/types/database'
import {
  WRITE_BUCKETS, type WriteBucket, writeBucket, sortForBucket, fetchWrites, rollWriteStatuses,
  archiveWrite, unarchiveWrite, checkInWrite, canManageWrites, resolveWritesArtist,
} from '../../../src/lib/writes'
import { WriteCard } from '../../../src/components/writes/WriteCard'
import { LinkSongModal } from '../../../src/components/writes/LinkSongModal'

const EMPTY_TEXT: Record<WriteBucket, string> = {
  today: 'No writes on the calendar today.',
  upcoming: 'No upcoming writes. Sync your calendar from Home to pull them in.',
  needs_logging: 'Nothing waiting to be logged.',
  done: 'Writes you log or link to a song show up here.',
  archived: 'Archived writes stay here so a calendar sync never brings them back.',
}

export default function WritesScreen() {
  const { tab: tabParam } = useLocalSearchParams<{ tab?: string }>()
  const { profile, activeArtist } = useAuthStore()
  const isCompact = useIsCompact()
  const canManage = canManageWrites(profile?.role)
  const [artist, setArtist] = useState<Artist | null>(null)
  const [writes, setWrites] = useState<WriteSession[]>([])
  const [tab, setTab] = useState<WriteBucket>('today')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [linking, setLinking] = useState<WriteSession | null>(null)
  const fetchIdRef = useRef(0)
  const tabChosenRef = useRef(false)

  useEffect(() => {
    if (tabParam && WRITE_BUCKETS.some((b) => b.key === tabParam)) {
      setTab(tabParam as WriteBucket)
      tabChosenRef.current = true
    }
  }, [tabParam])

  const load = useCallback(async () => {
    const id = ++fetchIdRef.current
    setError(null)
    try {
      const a = await resolveWritesArtist(profile, activeArtist)
      if (id !== fetchIdRef.current) return
      setArtist(a)
      if (!a) { setWrites([]); return }
      if (canManage) await rollWriteStatuses(a.id)
      const list = await fetchWrites(a.id, { includeArchived: true })
      if (id !== fetchIdRef.current) return
      setWrites(list)
      // First load: open the most useful tab that has something in it.
      if (!tabChosenRef.current) {
        const today = todayLocal()
        const counts = list.reduce<Record<string, number>>((m, w) => {
          const b = writeBucket(w, today); if (b) m[b] = (m[b] ?? 0) + 1; return m
        }, {})
        const first = (['today', 'needs_logging', 'upcoming', 'done'] as WriteBucket[]).find((b) => counts[b])
        if (first) setTab(first)
        tabChosenRef.current = true
      }
    } catch (e: any) {
      if (id === fetchIdRef.current) setError(e.message)
    } finally {
      if (id === fetchIdRef.current) { setLoading(false); setRefreshing(false) }
    }
  }, [profile?.id, activeArtist?.id, canManage])

  // Reset when the artist context changes, then refetch on focus.
  useEffect(() => {
    setWrites([]); setArtist(null); setLoading(true); tabChosenRef.current = !!tabParam
  }, [activeArtist?.id, profile?.id])
  useFocusEffect(useCallback(() => { load() }, [load]))

  const today = todayLocal()
  const grouped = useMemo(() => {
    const g: Record<WriteBucket, WriteSession[]> = { today: [], upcoming: [], needs_logging: [], done: [], archived: [] }
    for (const w of writes) {
      const b = writeBucket(w, today)
      if (b) g[b].push(w)
    }
    for (const k of Object.keys(g) as WriteBucket[]) g[k] = sortForBucket(k, g[k])
    return g
  }, [writes, today])

  const replace = (row: WriteSession) => setWrites((prev) => prev.map((w) => (w.id === row.id ? row : w)))

  const run = async (w: WriteSession, fn: () => Promise<WriteSession>) => {
    setBusyId(w.id); setError(null)
    try { replace(await fn()) } catch (e: any) { setError(e.message) } finally { setBusyId(null) }
  }

  const openWrite = (w: WriteSession) => {
    if (writeBucket(w, today) === 'done' && w.song_id) router.push(`/(app)/songs/${w.song_id}`)
    else router.push(`/(app)/writes/${w.id}`)
  }

  const list = grouped[tab]

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      <View style={[styles.header, isCompact && styles.headerCompact]}>
        <TouchableOpacity onPress={() => (router.canGoBack() ? router.back() : router.replace('/(app)/dashboard'))} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Ionicons name="arrow-back" size={24} color={Colors.textPrimary} />
        </TouchableOpacity>
        <View style={{ flex: 1, marginLeft: Spacing.sm }}>
          <Text style={styles.heading}>Writes</Text>
          {artist && <Text style={styles.sub} numberOfLines={1}>{artist.stage_name}</Text>}
        </View>
      </View>

      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>
          {WRITE_BUCKETS.map((b) => {
            const active = b.key === tab
            const n = grouped[b.key].length
            return (
              <TouchableOpacity key={b.key} style={[styles.tab, active && styles.tabActive]} onPress={() => setTab(b.key)}>
                <Text style={[styles.tabText, active && styles.tabTextActive]}>{b.label}</Text>
                {n > 0 && (
                  <View style={[styles.count, active && styles.countActive, b.key === 'needs_logging' && !active && styles.countWarn]}>
                    <Text style={[styles.countText, active && { color: Colors.primary }]}>{n}</Text>
                  </View>
                )}
              </TouchableOpacity>
            )
          })}
        </ScrollView>
      </View>

      {error && (
        <View style={styles.errorBox}>
          <Ionicons name="alert-circle" size={16} color={Colors.error} />
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity onPress={() => setError(null)}><Ionicons name="close" size={16} color={Colors.textMuted} /></TouchableOpacity>
        </View>
      )}

      {loading ? (
        <ActivityIndicator color={Colors.primary} style={{ marginTop: Spacing.xl }} />
      ) : !artist ? (
        <Text style={styles.empty}>{profile?.role === 'manager' ? 'Pick an artist on Home first.' : 'No artist profile found.'}</Text>
      ) : (
        <FlatList
          data={list}
          keyExtractor={(w) => w.id}
          contentContainerStyle={[styles.list, !isCompact && styles.listWide]}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load() }} tintColor={Colors.primary} />}
          ListEmptyComponent={<Text style={styles.empty}>{EMPTY_TEXT[tab]}</Text>}
          renderItem={({ item }) => (
            <WriteCard
              write={item}
              bucket={writeBucket(item, today) ?? tab}
              busy={busyId === item.id}
              canManage={canManage}
              compact={isCompact}
              onOpen={() => openWrite(item)}
              onCheckIn={() => run(item, () => checkInWrite(item.id))}
              onLog={() => router.push({ pathname: '/(app)/writes/[id]', params: { id: item.id, convert: '1' } })}
              onLink={() => setLinking(item)}
              onArchive={() => run(item, () => archiveWrite(item.id))}
              onRestore={() => run(item, () => unarchiveWrite(item))}
            />
          )}
        />
      )}

      <LinkSongModal
        visible={!!linking}
        write={linking}
        onClose={() => setLinking(null)}
        onLinked={(row) => { replace(row); setLinking(null) }}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, paddingTop: Spacing.md, paddingBottom: Spacing.sm },
  headerCompact: { paddingHorizontal: Spacing.md },
  heading: { color: Colors.textPrimary, fontSize: Fonts.sizes.xxl, fontWeight: '700' },
  sub: { color: Colors.textSecondary, fontSize: Fonts.sizes.sm },
  tabs: { paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, gap: Spacing.sm },
  tab: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 14, paddingVertical: 8, minHeight: 36,
    borderRadius: Radius.full, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.surface,
  },
  tabActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  tabText: { color: Colors.textSecondary, fontSize: Fonts.sizes.sm, fontWeight: '600' },
  tabTextActive: { color: '#fff' },
  count: { minWidth: 20, paddingHorizontal: 6, borderRadius: Radius.full, backgroundColor: Colors.surfaceElevated, alignItems: 'center' },
  countActive: { backgroundColor: '#fff' },
  countWarn: { backgroundColor: Colors.warning + '33' },
  countText: { color: Colors.textSecondary, fontSize: 11, fontWeight: '700', lineHeight: 18 },
  list: { paddingHorizontal: Spacing.md, paddingTop: Spacing.sm, paddingBottom: Spacing.xl },
  listWide: { paddingHorizontal: Spacing.lg, maxWidth: 760, width: '100%', alignSelf: 'center' },
  empty: { color: Colors.textMuted, textAlign: 'center', marginTop: Spacing.xl, paddingHorizontal: Spacing.lg, fontSize: Fonts.sizes.sm },
  errorBox: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    marginHorizontal: Spacing.md, marginTop: Spacing.sm, padding: Spacing.sm,
    borderRadius: Radius.sm, backgroundColor: Colors.error + '18', borderWidth: 1, borderColor: Colors.error + '55',
  },
  errorText: { color: Colors.error, flex: 1, fontSize: Fonts.sizes.sm },
})
