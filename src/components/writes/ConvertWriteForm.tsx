import React, { useEffect, useMemo, useState } from 'react'
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ActivityIndicator } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase, withAuthRetry } from '../../lib/supabase'
import { Colors, Spacing, Fonts, Radius } from '../../utils/constants'
import { Input } from '../Input'
import { DateInput } from '../DateInput'
import { Button } from '../Button'
import type { Artist, WriteSession } from '../../types/database'
import {
  buildParticipants, participantsToCredits, blankParticipant, saveEmailGroup,
  type Participant, type WriterRecord,
} from '../../lib/writerMatch'
import { convertWriteToSong, evenSplits, validateConvert, type CreditInput } from '../../lib/writeToSong'
import { WriterPicker } from './WriterPicker'

interface Props {
  write: WriteSession
  artist: Artist
  onDone: (songId: string) => void
  onCancel?: () => void
}

const CONF_LABEL: Record<string, { text: string; color: string }> = {
  artist: { text: 'Artist', color: Colors.primaryLight },
  email: { text: 'Matched by email', color: Colors.success },
  name: { text: 'Matched by name', color: Colors.success },
  partial: { text: 'Pick a match', color: Colors.warning },
  none: { text: 'New writer', color: Colors.info },
  group: { text: 'Group email', color: Colors.primaryLight },
}

export function ConvertWriteForm({ write, artist, onDone, onCancel }: Props) {
  const [title, setTitle] = useState('')
  const [dateWritten, setDateWritten] = useState(write.event_date)
  const [notes, setNotes] = useState(write.location ? `📍 ${write.location}` : '')
  const [participants, setParticipants] = useState<Participant[]>([])
  const [loadingPeople, setLoadingPeople] = useState(true)
  const [pickerFor, setPickerFor] = useState<string | null>(null) // participant key, or `group:<key>`
  const [rememberGroup, setRememberGroup] = useState<Record<string, boolean>>({})
  const [splits, setSplits] = useState<Record<string, string>>({})
  const [splitsEdited, setSplitsEdited] = useState(false)
  const [deal, setDeal] = useState<{ id: string; publisher: { id: string | null; name: string | null } } | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Reset and rebuild whenever the write changes.
  useEffect(() => {
    let cancelled = false
    setTitle(''); setDateWritten(write.event_date); setNotes(write.location ? `📍 ${write.location}` : '')
    setParticipants([]); setSplits({}); setSplitsEdited(false); setError(null); setPickerFor(null); setLoadingPeople(true)
    ;(async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession()
        const [people, dealRes] = await Promise.all([
          buildParticipants(write, artist, { currentUserEmail: session?.user?.email }),
          withAuthRetry(() =>
            supabase.from('publishing_deals')
              .select('id, publisher:publishers(id, name)')
              .eq('artist_id', artist.id).eq('is_active', true)
              .order('start_date', { ascending: false }).limit(1)
          ),
        ])
        if (cancelled) return
        setParticipants(people)
        const d: any = dealRes.data?.[0]
        setDeal(d ? { id: d.id, publisher: { id: d.publisher?.id ?? null, name: d.publisher?.name ?? null } } : null)
      } catch (e: any) {
        if (!cancelled) setError(`Could not match the people on this write: ${e.message}`)
      } finally {
        if (!cancelled) setLoadingPeople(false)
      }
    })()
    return () => { cancelled = true }
  }, [write.id, artist.id])

  const credits = useMemo(() => participantsToCredits(participants), [participants])
  const creditKeys = credits.map((c) => c.key).join('|')

  // Even split by default; once the user edits a split, keep their numbers.
  useEffect(() => {
    if (splitsEdited) {
      setSplits((prev) => Object.fromEntries(credits.map((c) => [c.key, prev[c.key] ?? ''])))
    } else {
      const even = evenSplits(credits.length)
      setSplits(Object.fromEntries(credits.map((c, i) => [c.key, String(even[i])])))
    }
  }, [creditKeys])

  const update = (key: string, fields: Partial<Participant>) =>
    setParticipants((prev) => prev.map((p) => (p.key === key ? { ...p, ...fields } : p)))

  const pickWriter = (p: Participant, w: WriterRecord) => {
    update(p.key, { writer: w, confidence: p.source === 'artist' ? 'artist' : 'name', candidates: [] })
    setPickerFor(null)
  }

  const total = credits.reduce((s, c) => s + (parseFloat(splits[c.key] ?? '') || 0), 0)
  const totalOk = Math.abs(total - 100) < 0.01

  const save = async () => {
    setError(null)
    const unpicked = participants.find((p) => p.include && p.isGroup && p.groupMembers.length === 0)
    if (unpicked) { setError(`Add the people behind ${unpicked.email ?? unpicked.label}, or turn the group off.`); return }
    const input: CreditInput[] = credits.map((c) => ({
      ...c,
      split: parseFloat(splits[c.key] ?? '') || 0,
      publisherOverride: c.participantKey === 'artist' && deal?.publisher?.name ? deal.publisher : null,
    }))
    const problem = validateConvert({ title, dateWritten, credits: input })
    if (problem) { setError(problem); return }
    setSaving(true)
    try {
      // Remember group emails first (non-fatal if it fails).
      for (const p of participants) {
        if (p.include && p.isGroup && p.email && rememberGroup[p.key] !== false && p.groupMembers.length > 0) {
          await saveEmailGroup(artist.id, p.email, p.groupMembers.map((m) => m.id), p.label).catch((e) => console.warn(e))
        }
      }
      const { songId } = await convertWriteToSong({
        writeId: write.id, artistId: artist.id, dealId: deal?.id ?? null,
        title, dateWritten, notes, credits: input,
      })
      onDone(songId)
    } catch (e: any) {
      setError(e.message)
      if (e.songId) onDone(e.songId)
    } finally {
      setSaving(false)
    }
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.h2}>Turn this write into a song</Text>
      <Input label="Song title" value={title} onChangeText={setTitle} placeholder="Title" autoCapitalize="words" />
      <DateInput label="Date written" value={dateWritten} onChange={setDateWritten} hint="Decides which publishing info applies" />
      <Input label="Notes" value={notes} onChangeText={setNotes} placeholder="Optional" multiline />

      <View style={styles.sectionHead}>
        <Text style={styles.h3}>Who was in the room</Text>
        <Text style={styles.hint}>From the invite and the event title. Fix anything that's off.</Text>
      </View>

      {loadingPeople ? (
        <ActivityIndicator color={Colors.primary} style={{ marginVertical: Spacing.md }} />
      ) : participants.map((p) => {
        const conf = CONF_LABEL[p.isGroup ? 'group' : p.confidence] ?? CONF_LABEL.none
        return (
          <View key={p.key} style={[styles.person, !p.include && styles.personOff]}>
            <View style={styles.personTop}>
              {p.source !== 'artist' ? (
                <TouchableOpacity onPress={() => update(p.key, { include: !p.include })} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                  <Ionicons name={p.include ? 'checkbox' : 'square-outline'} size={20} color={p.include ? Colors.primary : Colors.textMuted} />
                </TouchableOpacity>
              ) : (
                <Ionicons name="star" size={18} color={Colors.primaryLight} />
              )}
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.personName} numberOfLines={1}>
                  {p.isGroup ? (p.label || p.email) : (p.writer?.name ?? p.label) || 'New person'}
                </Text>
                {!!p.email && <Text style={styles.personMeta} numberOfLines={1}>{p.email}</Text>}
                {!p.isGroup && p.writer && p.writer.name !== p.label && !!p.label && (
                  <Text style={styles.personMeta} numberOfLines={1}>On invite as "{p.label}"</Text>
                )}
              </View>
              <View style={[styles.chip, { borderColor: conf.color }]}>
                <Text style={[styles.chipText, { color: conf.color }]}>{conf.text}</Text>
              </View>
            </View>

            {p.include && !p.isGroup && (
              <>
                {p.confidence === 'partial' && !p.writer && p.candidates.length > 0 && (
                  <View style={styles.candidates}>
                    <Text style={styles.hint}>Is this one of these?</Text>
                    <View style={styles.chipRow}>
                      {p.candidates.map((c) => (
                        <TouchableOpacity key={c.id} style={styles.candidate} onPress={() => pickWriter(p, c)}>
                          <Text style={styles.candidateText} numberOfLines={1}>{c.name}</Text>
                        </TouchableOpacity>
                      ))}
                      <TouchableOpacity style={styles.candidate} onPress={() => update(p.key, { confidence: 'none', candidates: [] })}>
                        <Text style={[styles.candidateText, { color: Colors.textSecondary }]}>None, add as new</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}
                {!p.writer && p.confidence !== 'partial' && (
                  <TextInput
                    style={styles.nameInput}
                    value={p.label}
                    onChangeText={(t) => update(p.key, { label: t })}
                    placeholder="Writer's name"
                    placeholderTextColor={Colors.textMuted}
                  />
                )}
                <View style={styles.linkRow}>
                  <TouchableOpacity onPress={() => setPickerFor(pickerFor === p.key ? null : p.key)}>
                    <Text style={styles.link}>{p.writer ? 'Change writer' : 'Find existing writer'}</Text>
                  </TouchableOpacity>
                  {p.writer && p.source !== 'artist' && (
                    <TouchableOpacity onPress={() => update(p.key, { writer: null, confidence: 'none' })}>
                      <Text style={styles.link}>Not them</Text>
                    </TouchableOpacity>
                  )}
                  {p.source === 'attendee' && p.email && (
                    <TouchableOpacity onPress={() => update(p.key, { isGroup: true, groupMembers: p.writer ? [p.writer] : [], writer: null })}>
                      <Text style={styles.link}>This email is a group</Text>
                    </TouchableOpacity>
                  )}
                  {(p.source === 'manual' || p.source === 'title') && (
                    <TouchableOpacity onPress={() => setParticipants((prev) => prev.filter((x) => x.key !== p.key))}>
                      <Text style={[styles.link, { color: Colors.error }]}>Remove</Text>
                    </TouchableOpacity>
                  )}
                </View>
                {pickerFor === p.key && (
                  <WriterPicker
                    initialQuery={p.writer ? '' : p.label}
                    onPick={(w) => pickWriter(p, w)}
                    onAddNew={(name) => { update(p.key, { writer: null, confidence: 'none', candidates: [], label: name }); setPickerFor(null) }}
                    onCancel={() => setPickerFor(null)}
                  />
                )}
              </>
            )}

            {p.include && p.isGroup && (
              <View style={{ marginTop: Spacing.sm }}>
                <Text style={styles.hint}>Who does this email stand for?</Text>
                <View style={styles.chipRow}>
                  {p.groupMembers.map((m) => (
                    <View key={m.id} style={styles.member}>
                      <Text style={styles.candidateText} numberOfLines={1}>{m.name}</Text>
                      <TouchableOpacity onPress={() => update(p.key, { groupMembers: p.groupMembers.filter((x) => x.id !== m.id) })} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                        <Ionicons name="close" size={14} color={Colors.textMuted} />
                      </TouchableOpacity>
                    </View>
                  ))}
                  <TouchableOpacity style={styles.candidate} onPress={() => setPickerFor(`group:${p.key}`)}>
                    <Text style={[styles.candidateText, { color: Colors.primaryLight }]}>+ Add person</Text>
                  </TouchableOpacity>
                </View>
                {pickerFor === `group:${p.key}` && (
                  <WriterPicker
                    excludeIds={p.groupMembers.map((m) => m.id)}
                    onPick={(w) => { update(p.key, { groupMembers: [...p.groupMembers, w] }); setPickerFor(null) }}
                    onCancel={() => setPickerFor(null)}
                  />
                )}
                <View style={styles.linkRow}>
                  <TouchableOpacity onPress={() => setRememberGroup((r) => ({ ...r, [p.key]: r[p.key] === false }))} style={styles.inline}>
                    <Ionicons name={rememberGroup[p.key] !== false ? 'checkbox' : 'square-outline'} size={16} color={Colors.primary} />
                    <Text style={styles.hintInline}>Remember for next time</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => update(p.key, { isGroup: false, groupMembers: [], confidence: 'none' })}>
                    <Text style={styles.link}>Not a group</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        )
      })}

      {!loadingPeople && (
        <TouchableOpacity style={styles.addBtn} onPress={() => { const np = blankParticipant(); setParticipants((prev) => [...prev, np]); setPickerFor(np.key) }}>
          <Ionicons name="person-add-outline" size={16} color={Colors.primaryLight} />
          <Text style={styles.addText}>Add a person</Text>
        </TouchableOpacity>
      )}

      {credits.length > 0 && (
        <>
          <View style={[styles.sectionHead, styles.splitHead]}>
            <Text style={styles.h3}>Splits</Text>
            <TouchableOpacity onPress={() => { setSplitsEdited(false); const even = evenSplits(credits.length); setSplits(Object.fromEntries(credits.map((c, i) => [c.key, String(even[i])]))) }}>
              <Text style={styles.link}>Split evenly</Text>
            </TouchableOpacity>
          </View>
          {credits.map((c) => (
            <View key={c.key} style={styles.splitRow}>
              <Text style={styles.splitName} numberOfLines={1}>{c.name || 'New person'}</Text>
              <TextInput
                style={styles.splitInput}
                value={splits[c.key] ?? ''}
                onChangeText={(t) => { setSplitsEdited(true); setSplits((s) => ({ ...s, [c.key]: t.replace(/[^0-9.]/g, '') })) }}
                keyboardType="decimal-pad"
                placeholder="0"
                placeholderTextColor={Colors.textMuted}
              />
              <Text style={styles.pct}>%</Text>
            </View>
          ))}
          <Text style={[styles.total, { color: totalOk ? Colors.success : Colors.warning }]}>Total {total.toFixed(2)}%</Text>
        </>
      )}

      {error && <Text style={styles.error}>{error}</Text>}
      <Button title="Create song" onPress={save} loading={saving} disabled={saving || loadingPeople} fullWidth />
      {onCancel && <Button title="Cancel" variant="ghost" onPress={onCancel} disabled={saving} fullWidth style={{ marginTop: Spacing.sm }} />}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { backgroundColor: Colors.surface, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginTop: Spacing.md },
  h2: { color: Colors.textPrimary, fontSize: Fonts.sizes.lg, fontWeight: '700', marginBottom: Spacing.md },
  h3: { color: Colors.textPrimary, fontSize: Fonts.sizes.md, fontWeight: '700' },
  sectionHead: { marginTop: Spacing.sm, marginBottom: Spacing.sm },
  splitHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: Spacing.md },
  hint: { color: Colors.textMuted, fontSize: Fonts.sizes.xs, marginTop: 2 },
  hintInline: { color: Colors.textSecondary, fontSize: Fonts.sizes.xs },
  person: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, padding: Spacing.sm, marginBottom: Spacing.sm, backgroundColor: Colors.surfaceElevated },
  personOff: { opacity: 0.55 },
  personTop: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  personName: { color: Colors.textPrimary, fontSize: Fonts.sizes.md, fontWeight: '600' },
  personMeta: { color: Colors.textMuted, fontSize: Fonts.sizes.xs, marginTop: 1 },
  chip: { borderWidth: 1, borderRadius: Radius.full, paddingHorizontal: 8, paddingVertical: 2, flexShrink: 0 },
  chipText: { fontSize: 10, fontWeight: '700' },
  candidates: { marginTop: Spacing.sm },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  candidate: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 6, maxWidth: '100%' },
  candidateText: { color: Colors.textPrimary, fontSize: Fonts.sizes.xs, fontWeight: '600' },
  member: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: Colors.primaryGlow },
  nameInput: { marginTop: Spacing.sm, color: Colors.textPrimary, fontSize: Fonts.sizes.md, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: Spacing.sm, paddingVertical: 8, backgroundColor: Colors.background },
  linkRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: Spacing.md, rowGap: 6, marginTop: Spacing.sm },
  link: { color: Colors.primaryLight, fontSize: Fonts.sizes.xs, fontWeight: '600', paddingVertical: 4 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  addBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: 8 },
  addText: { color: Colors.primaryLight, fontSize: Fonts.sizes.sm, fontWeight: '600' },
  splitRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: Colors.border },
  splitName: { flex: 1, color: Colors.textPrimary, fontSize: Fonts.sizes.sm },
  splitInput: { width: 76, textAlign: 'right', color: Colors.textPrimary, fontSize: Fonts.sizes.md, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: 8, paddingVertical: 6, backgroundColor: Colors.background },
  pct: { color: Colors.textSecondary, fontSize: Fonts.sizes.sm },
  total: { textAlign: 'right', fontSize: Fonts.sizes.sm, fontWeight: '700', marginTop: Spacing.sm, marginBottom: Spacing.md },
  error: { color: Colors.error, fontSize: Fonts.sizes.sm, marginBottom: Spacing.sm },
})
