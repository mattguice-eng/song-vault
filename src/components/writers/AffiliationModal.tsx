import React, { useEffect, useState } from 'react'
import { Modal, View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Input } from '../Input'
import { Button } from '../Button'
import { DateInput } from '../DateInput'
import { Affiliation, AffiliationInput, setAffiliationFrom, correctAffiliation } from '../../lib/writers'
import { todayLocal } from '../../utils/date'
import { Colors, Spacing, Fonts, Radius, PRO_OPTIONS } from '../../utils/constants'

interface Props {
  visible: boolean
  mode: 'forward' | 'correct'
  writerId: string
  /** version being edited (correct) or the current version used as a starting point (forward) */
  base: Affiliation | null
  onClose: () => void
  onSaved: (message: string, pendingCreditUpdates: number) => void
}

const fromAff = (a: Affiliation | null): AffiliationInput => ({
  pro: a?.pro ?? '', ipi: a?.ipi_number ?? '', adminName: a?.admin_name ?? '',
  publisherName: a?.publishers?.[0]?.name ?? '', sharePct: a?.publishers?.[0]?.share_pct != null ? String(a.publishers[0].share_pct) : '',
  proMemberNo: a?.pro_member_no ?? '',
})

/**
 * Two deliberately separate actions:
 *  - forward: "From this date forward" — adds a new dated version; nothing before it and no existing song changes.
 *  - correct: "Fix a past error" — edits the version itself; affected songs are only updated after you approve.
 */
export function AffiliationModal({ visible, mode, writerId, base, onClose, onSaved }: Props) {
  const [f, setF] = useState<AffiliationInput>(fromAff(base))
  const [date, setDate] = useState(todayLocal())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setF(fromAff(base)); setDate(todayLocal()); setError(''); setBusy(false)
  }, [visible, mode, base?.id, writerId])

  const save = async () => {
    setBusy(true); setError('')
    try {
      if (mode === 'forward') {
        await setAffiliationFrom(writerId, date, f)
        onSaved(`Saved. This applies to songs written from ${date} on.`, 0)
      } else {
        const res = await correctAffiliation(base!.id, f)
        onSaved('Fixed.', res.pending_credit_updates)
      }
      onClose()
    } catch (e: any) {
      setError(e?.message ?? 'Could not save')
    }
    setBusy(false)
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.modal}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
          <View style={styles.header}>
            <Text style={styles.title}>{mode === 'forward' ? 'Change from a date' : 'Fix a past error'}</Text>
            <TouchableOpacity onPress={onClose}><Ionicons name="close" size={24} color={Colors.textPrimary} /></TouchableOpacity>
          </View>
          <Text style={styles.body}>
            {mode === 'forward'
              ? 'Their publishing info changed. Songs written from this date on use the new info. Older songs keep what they have.'
              : 'The info we have was simply wrong. This corrects that version. Songs already using it are listed so you can approve updating them.'}
          </Text>
          {mode === 'forward' && <DateInput label="Applies to songs written from" value={date} onChange={setDate} />}

          <Text style={styles.label}>PRO</Text>
          <View style={styles.chips}>
            {PRO_OPTIONS.map((p) => (
              <TouchableOpacity key={p} style={[styles.chip, f.pro === p && styles.chipActive]} onPress={() => setF({ ...f, pro: f.pro === p ? '' : p })}>
                <Text style={[styles.chipText, f.pro === p && styles.chipTextActive]}>{p}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Input label="IPI number" value={f.ipi} onChangeText={(v) => setF({ ...f, ipi: v })} keyboardType="numeric" placeholder="9 to 11 digits" />
          <Input label="Publisher" value={f.publisherName} onChangeText={(v) => setF({ ...f, publisherName: v })} autoCapitalize="words" placeholder="Publisher name" />
          {f.publisherName.trim() !== '' && (
            <Input label="Publisher share %" value={f.sharePct} onChangeText={(v) => setF({ ...f, sharePct: v })} keyboardType="decimal-pad" placeholder="optional" />
          )}
          <Input label="Admin" value={f.adminName} onChangeText={(v) => setF({ ...f, adminName: v })} autoCapitalize="words" placeholder="optional" />
          {error !== '' && <Text style={styles.error}>{error}</Text>}
          <Button title={mode === 'forward' ? 'Save from this date' : 'Save correction'} onPress={save} loading={busy} />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  modal: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: Spacing.lg, paddingBottom: Spacing.xxl },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.md },
  title: { fontSize: Fonts.sizes.xl, fontWeight: '800', color: Colors.textPrimary },
  body: { color: Colors.textSecondary, fontSize: Fonts.sizes.sm, lineHeight: 20, marginBottom: Spacing.lg },
  label: { fontSize: Fonts.sizes.xs, fontWeight: '600', color: Colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: Spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.md },
  chip: { paddingHorizontal: Spacing.sm, paddingVertical: 6, borderRadius: Radius.full, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border },
  chipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  chipText: { fontSize: Fonts.sizes.xs, color: Colors.textMuted, fontWeight: '600' },
  chipTextActive: { color: '#fff' },
  error: { color: Colors.error, fontSize: Fonts.sizes.sm, marginBottom: Spacing.sm },
})
