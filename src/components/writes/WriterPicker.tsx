import React, { useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ActivityIndicator } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Spacing, Fonts, Radius } from '../../utils/constants'
import { searchWriters, type WriterRecord } from '../../lib/writerMatch'

interface Props {
  initialQuery?: string
  placeholder?: string
  onPick: (w: WriterRecord) => void
  /** Offer "Add <query> as a new writer" (created on save). */
  onAddNew?: (name: string) => void
  onCancel?: () => void
  excludeIds?: string[]
}

/** Inline writer search (debounced). Uses writerMatch so the storage can be swapped. */
export function WriterPicker({ initialQuery = '', placeholder = 'Search writers', onPick, onAddNew, onCancel, excludeIds = [] }: Props) {
  const [q, setQ] = useState(initialQuery)
  const [results, setResults] = useState<WriterRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    const term = q.trim()
    if (term.length < 2) { setResults([]); return }
    const id = ++seq.current
    setLoading(true)
    const t = setTimeout(() => {
      searchWriters(term)
        .then((r) => { if (id === seq.current) { setResults(r.filter((w) => !excludeIds.includes(w.id))); setError(null) } })
        .catch((e) => { if (id === seq.current) setError(e.message) })
        .finally(() => { if (id === seq.current) setLoading(false) })
    }, 250)
    return () => clearTimeout(t)
  }, [q])

  return (
    <View style={styles.box}>
      <View style={styles.inputRow}>
        <Ionicons name="search" size={15} color={Colors.textMuted} />
        <TextInput
          style={styles.input}
          value={q}
          onChangeText={setQ}
          placeholder={placeholder}
          placeholderTextColor={Colors.textMuted}
          autoCorrect={false}
          autoFocus
        />
        {loading && <ActivityIndicator size="small" color={Colors.primary} />}
        {onCancel && (
          <TouchableOpacity onPress={onCancel} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name="close" size={18} color={Colors.textMuted} />
          </TouchableOpacity>
        )}
      </View>
      {error && <Text style={styles.error}>{error}</Text>}
      {results.map((w) => (
        <TouchableOpacity key={w.id} style={styles.result} onPress={() => onPick(w)}>
          <Text style={styles.name} numberOfLines={1}>{w.name}</Text>
          <Text style={styles.meta} numberOfLines={1}>{[w.pro, w.publisher_name].filter(Boolean).join(' · ') || 'No publishing info yet'}</Text>
        </TouchableOpacity>
      ))}
      {onAddNew && q.trim().length >= 2 && !results.some((r) => r.name.toLowerCase() === q.trim().toLowerCase()) && (
        <TouchableOpacity style={styles.result} onPress={() => onAddNew(q.trim())}>
          <Text style={[styles.name, { color: Colors.primaryLight }]} numberOfLines={1}>+ Add "{q.trim()}" as a new writer</Text>
        </TouchableOpacity>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  box: { backgroundColor: Colors.background, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, marginTop: Spacing.sm },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.sm },
  input: { flex: 1, color: Colors.textPrimary, fontSize: Fonts.sizes.md, paddingVertical: 10 },
  error: { color: Colors.error, fontSize: Fonts.sizes.xs, paddingHorizontal: Spacing.sm, paddingBottom: Spacing.xs },
  result: { paddingHorizontal: Spacing.md, paddingVertical: 10, borderTopWidth: 1, borderTopColor: Colors.border },
  name: { color: Colors.textPrimary, fontSize: Fonts.sizes.sm, fontWeight: '600' },
  meta: { color: Colors.textMuted, fontSize: Fonts.sizes.xs, marginTop: 2 },
})
