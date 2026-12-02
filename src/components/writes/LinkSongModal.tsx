import React, { useEffect, useState } from 'react'
import { View, Text, StyleSheet, Modal, TouchableOpacity, TextInput, FlatList, ActivityIndicator, Platform, KeyboardAvoidingView } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { supabase, withAuthRetry } from '../../lib/supabase'
import { Colors, Spacing, Fonts, Radius } from '../../utils/constants'
import { formatEventDate } from '../../lib/google-calendar'
import { writeTitle, linkWriteToSong } from '../../lib/writes'
import type { WriteSession } from '../../types/database'

interface SongRow { id: string; title: string; date_written: string | null; cowriters: { name: string | null }[] }

interface Props {
  visible: boolean
  write: WriteSession | null
  onClose: () => void
  onLinked: (updated: WriteSession) => void
}

/** Pick an existing song for a write. Errors are shown in the modal, never swallowed. */
export function LinkSongModal({ visible, write, onClose, onLinked }: Props) {
  const insets = useSafeAreaInsets()
  const [songs, setSongs] = useState<SongRow[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)

  useEffect(() => {
    if (!visible || !write) return
    setQuery(''); setError(null); setSavingId(null)
    let cancelled = false
    setLoading(true)
    withAuthRetry(() =>
      supabase.from('songs')
        .select('id, title, date_written, cowriters(name)')
        .eq('artist_id', write.artist_id)
        .order('date_written', { ascending: false })
    ).then(({ data, error: e }) => {
      if (cancelled) return
      if (e) setError(`Could not load songs: ${e.message}`)
      setSongs((data ?? []) as SongRow[])
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [visible, write?.id])

  const q = query.trim().toLowerCase()
  const filtered = q
    ? songs.filter((s) => s.title.toLowerCase().includes(q) || s.cowriters?.some((c) => c.name?.toLowerCase().includes(q)))
    : songs

  const pick = async (songId: string) => {
    if (!write) return
    setSavingId(songId); setError(null)
    try {
      const updated = await linkWriteToSong(write.id, songId)
      onLinked(updated)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setSavingId(null)
    }
  }

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, Spacing.md) }]}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Link to a song</Text>
              {write && (
                <Text style={styles.sub} numberOfLines={1}>{formatEventDate(write.event_date)} · {writeTitle(write)}</Text>
              )}
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Ionicons name="close" size={22} color={Colors.textSecondary} />
            </TouchableOpacity>
          </View>
          <View style={styles.search}>
            <Ionicons name="search" size={16} color={Colors.textMuted} />
            <TextInput
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder="Search songs or writers"
              placeholderTextColor={Colors.textMuted}
              autoCorrect={false}
            />
          </View>
          {error && <Text style={styles.error}>{error}</Text>}
          {loading ? (
            <ActivityIndicator color={Colors.primary} style={{ marginVertical: Spacing.lg }} />
          ) : (
            <FlatList
              data={filtered}
              keyExtractor={(s) => s.id}
              keyboardShouldPersistTaps="handled"
              style={{ flexGrow: 0 }}
              ListEmptyComponent={<Text style={styles.empty}>No songs found.</Text>}
              renderItem={({ item }) => (
                <TouchableOpacity style={styles.row} onPress={() => pick(item.id)} disabled={!!savingId}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowTitle} numberOfLines={1}>{item.title}</Text>
                    <Text style={styles.rowSub} numberOfLines={1}>
                      {item.date_written ? formatEventDate(item.date_written) : ''}
                      {item.cowriters?.length ? ` · ${item.cowriters.map((c) => c.name).filter(Boolean).join(', ')}` : ''}
                    </Text>
                  </View>
                  {savingId === item.id
                    ? <ActivityIndicator size="small" color={Colors.primary} />
                    : <Ionicons name="link-outline" size={18} color={Colors.primary} />}
                </TouchableOpacity>
              )}
            />
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: '#000a', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: Colors.surface, borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg,
    paddingHorizontal: Spacing.md, paddingTop: Spacing.md, maxHeight: '85%',
    width: '100%', maxWidth: 640, alignSelf: 'center',
  },
  header: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: Spacing.sm },
  title: { color: Colors.textPrimary, fontSize: Fonts.sizes.lg, fontWeight: '700' },
  sub: { color: Colors.textSecondary, fontSize: Fonts.sizes.sm, marginTop: 2 },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    backgroundColor: Colors.surfaceElevated, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border,
    paddingHorizontal: Spacing.sm, marginBottom: Spacing.sm,
  },
  searchInput: { flex: 1, color: Colors.textPrimary, fontSize: Fonts.sizes.md, paddingVertical: 10 },
  error: { color: Colors.error, fontSize: Fonts.sizes.sm, marginBottom: Spacing.sm },
  empty: { color: Colors.textMuted, textAlign: 'center', marginVertical: Spacing.lg },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: Colors.border,
  },
  rowTitle: { color: Colors.textPrimary, fontSize: Fonts.sizes.md, fontWeight: '600' },
  rowSub: { color: Colors.textMuted, fontSize: Fonts.sizes.xs, marginTop: 2 },
})
