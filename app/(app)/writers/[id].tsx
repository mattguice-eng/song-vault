import React, { useEffect, useState, useCallback } from 'react'
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { SafeAreaView } from 'react-native-safe-area-context'
import { supabase, withAuthRetry } from '../../../src/lib/supabase'
import { useAuthStore } from '../../../src/store/authStore'
import { Input } from '../../../src/components/Input'
import { Button } from '../../../src/components/Button'
import { Publisher } from '../../../src/types/database'
import { Colors, Spacing, Fonts, Radius } from '../../../src/utils/constants'
import { VerifiedBadge } from '../../../src/components/VerifiedBadge'
import { RequestInfoModal } from '../../../src/components/writers/RequestInfoModal'
import { AffiliationModal } from '../../../src/components/writers/AffiliationModal'
import {
  WriterProfile, PendingCreditUpdate, Affiliation, fetchWriterProfile, fetchPendingCreditUpdates,
  applyCreditUpdates, dismissCreditUpdates, revokeInfoRequest,
} from '../../../src/lib/writers'

interface Songwriter {
  id: string; name: string; legal_name: string | null; email: string | null
  phone: string | null; ipi_number: string | null; pro: string | null
  publisher_id: string | null; publisher_name: string | null
  publisher?: Publisher; notes: string | null
  user_id: string | null
}

export default function WriterDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { profile } = useAuthStore()
  const [writer, setWriter] = useState<Songwriter | null>(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [publishers, setPublishers] = useState<Publisher[]>([])
  const [form, setForm] = useState<any>({})
  const [successMsg, setSuccessMsg] = useState('')
  const [songCount, setSongCount] = useState(0)
  const [wp, setWp] = useState<WriterProfile | null>(null)
  const [pending, setPending] = useState<PendingCreditUpdate[]>([])
  const [requestVisible, setRequestVisible] = useState(false)
  const [affMode, setAffMode] = useState<'forward' | 'correct' | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [busyUpdates, setBusyUpdates] = useState(false)

  // Manager: link account
  const isManager = profile?.role === 'manager'
  const [linkEmail, setLinkEmail] = useState('')
  const [linkingAccount, setLinkingAccount] = useState(false)
  const [linkError, setLinkError] = useState('')
  const [showLinkForm, setShowLinkForm] = useState(false)

  const fetchWriter = useCallback(async () => {
    const [writerRes, pubRes, countRes] = await Promise.all([
      withAuthRetry(() => supabase.from('songwriters').select('*, publisher:publishers(id, name)').eq('id', id).single()),
      withAuthRetry(() => supabase.from('publishers').select('*').order('name')),
      withAuthRetry(() => supabase.from('cowriters').select('id', { count: 'exact' }).eq('songwriter_id', id)),
    ])
    if (writerRes.data) {
      setWriter(writerRes.data as Songwriter)
      setForm({ ...writerRes.data, publisher_id: writerRes.data.publisher_id ?? '', pro: writerRes.data.pro ?? '' })
    }
    if (pubRes.data) setPublishers(pubRes.data as Publisher[])
    setSongCount(countRes.count ?? 0)
    try {
      const [prof, upd] = await Promise.all([fetchWriterProfile(id as string), fetchPendingCreditUpdates(id as string)])
      setWp(prof); setPending(upd)
    } catch { /* publishing section just stays hidden */ }
    setLoading(false)
  }, [id])

  // Reset per-writer state when the id changes (screen is reused on web)
  useEffect(() => {
    setWriter(null)
    setForm({})
    setEditing(false)
    setLoading(true)
    setSuccessMsg('')
    setSongCount(0)
    setShowLinkForm(false)
    setLinkEmail('')
    setLinkError('')
    setWp(null)
    setPending([])
    setRequestVisible(false)
    setAffMode(null)
    setShowHistory(false)
  }, [id])

  useEffect(() => { fetchWriter() }, [fetchWriter])

  const handleLinkAccount = async () => {
    if (!linkEmail.trim() || !/\S+@\S+\.\S+/.test(linkEmail)) {
      setLinkError('Enter a valid email address')
      return
    }
    setLinkingAccount(true)
    setLinkError('')
    // Find profile by email
    const { data: profileData, error: profileErr } = await supabase
      .from('profiles')
      .select('id, full_name, role')
      .eq('email', linkEmail.trim().toLowerCase())
      .single()
    if (profileErr || !profileData) {
      setLinkError('No Song Vault account found with that email.')
      setLinkingAccount(false)
      return
    }
    // Link the profile to this songwriter entry
    const { error: updateErr } = await supabase
      .from('songwriters')
      .update({ user_id: profileData.id })
      .eq('id', id)
    setLinkingAccount(false)
    if (updateErr) {
      setLinkError(updateErr.message)
    } else {
      setShowLinkForm(false)
      setLinkEmail('')
      setSuccessMsg(`Linked to ${profileData.full_name}'s account!`)
      setTimeout(() => setSuccessMsg(''), 3000)
      fetchWriter()
    }
  }

  const handleUnlinkAccount = async () => {
    const { error } = await supabase
      .from('songwriters')
      .update({ user_id: null })
      .eq('id', id)
    if (!error) {
      setSuccessMsg('Account unlinked.')
      setTimeout(() => setSuccessMsg(''), 2000)
      fetchWriter()
    }
  }

  const handleSave = async () => {
    setSaving(true)
    const { error } = await withAuthRetry(() => supabase.from('songwriters').update({
      name: form.name.trim(),
      legal_name: form.legal_name?.trim() || null,
      email: form.email?.trim() || null,
      phone: form.phone?.trim() || null,
      notes: form.notes?.trim() || null,
    }).eq('id', id))
    setSaving(false)
    if (!error) {
      setEditing(false)
      setSuccessMsg('Saved!')
      setTimeout(() => setSuccessMsg(''), 2000)
      fetchWriter()
    }
  }

  if (loading) return <SafeAreaView style={styles.container}><ActivityIndicator color={Colors.primary} style={{ marginTop: Spacing.xxl }} /></SafeAreaView>
  if (!writer) return <SafeAreaView style={styles.container}><Text style={{ color: Colors.textPrimary, padding: Spacing.lg }}>Writer not found.</Text></SafeAreaView>

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={styles.scroll}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()}>
            <Ionicons name="arrow-back" size={24} color={Colors.textPrimary} />
          </TouchableOpacity>
          <TouchableOpacity onPress={() => editing ? handleSave() : setEditing(true)} style={styles.editBtn}>
            {saving ? <ActivityIndicator size="small" color={Colors.primary} /> :
              <Text style={styles.editBtnText}>{editing ? 'Save' : 'Edit'}</Text>}
          </TouchableOpacity>
        </View>

        {/* Hero */}
        <View style={styles.hero}>
          <View style={styles.avatar}>
            <Text style={styles.avatarLetter}>{writer.name.charAt(0).toUpperCase()}</Text>
          </View>
          <Text style={styles.name}>{writer.name}</Text>
          {writer.legal_name && <Text style={styles.legalName}>{writer.legal_name}</Text>}
          <View style={styles.statsRow}>
            <View style={styles.statCard}>
              <Text style={styles.statNumber}>{songCount}</Text>
              <Text style={styles.statLabel}>Songs in system</Text>
            </View>
            {(wp?.current?.pro ?? writer.pro) && (
              <View style={styles.statCard}>
                <Text style={styles.statNumber}>{wp?.current?.pro ?? writer.pro}</Text>
                <Text style={styles.statLabel}>PRO</Text>
              </View>
            )}
          </View>
        </View>

        {successMsg !== '' && (
          <View style={styles.successBanner}>
            <Ionicons name="checkmark-circle" size={16} color={Colors.success} />
            <Text style={styles.successText}>{successMsg}</Text>
          </View>
        )}

        {/* Manager: link/unlink account */}
        {isManager && (
          <View style={styles.accountSection}>
            {writer.user_id ? (
              <View style={styles.linkedAccountRow}>
                <Ionicons name="person-circle" size={18} color={Colors.success} />
                <Text style={styles.linkedAccountText}>Song Vault account linked</Text>
                <TouchableOpacity onPress={handleUnlinkAccount} style={styles.unlinkBtn}>
                  <Text style={styles.unlinkBtnText}>Unlink</Text>
                </TouchableOpacity>
              </View>
            ) : showLinkForm ? (
              <View style={styles.linkForm}>
                <Text style={styles.linkFormTitle}>Link a Song Vault Account</Text>
                <Text style={styles.linkFormHint}>
                  Enter the email of the writer's Song Vault account. They'll be able to see all songs they're credited on.
                </Text>
                <Input
                  label="Account Email"
                  value={linkEmail}
                  onChangeText={setLinkEmail}
                  placeholder="writer@example.com"
                  keyboardType="email-address"
                  autoCapitalize="none"
                />
                {linkError !== '' && (
                  <Text style={styles.linkError}>{linkError}</Text>
                )}
                <View style={styles.linkFormButtons}>
                  <TouchableOpacity
                    style={styles.linkCancelBtn}
                    onPress={() => { setShowLinkForm(false); setLinkEmail(''); setLinkError('') }}
                  >
                    <Text style={styles.linkCancelText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.linkConfirmBtn}
                    onPress={handleLinkAccount}
                    disabled={linkingAccount}
                  >
                    {linkingAccount
                      ? <ActivityIndicator size="small" color="#fff" />
                      : <Text style={styles.linkConfirmText}>Link Account</Text>
                    }
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <TouchableOpacity
                style={styles.linkAccountBtn}
                onPress={() => setShowLinkForm(true)}
              >
                <Ionicons name="person-add-outline" size={16} color={Colors.primary} />
                <Text style={styles.linkAccountText}>Link Song Vault account</Text>
              </TouchableOpacity>
            )}
          </View>
        )}


        {/* Publishing info: effective-dated, verified by the writer */}
        {wp && (
          <View style={styles.pubCard}>
            <View style={styles.pubHeader}>
              <Text style={styles.pubTitle}>Publishing info</Text>
              <VerifiedBadge verified={!!wp.current?.verified} hasInfo={!!wp.current} />
            </View>
            {wp.current ? (
              <View style={{ gap: 6 }}>
                {wp.current.pro && <Text style={styles.pubLine}>PRO: <Text style={styles.pubVal}>{wp.current.pro}</Text></Text>}
                {(wp.current.ipi_number ?? wp.ipis[0]?.value) && <Text style={styles.pubLine}>IPI: <Text style={styles.pubVal}>{wp.current.ipi_number ?? wp.ipis[0]?.value}</Text></Text>}
                {wp.current.publishers.map((p, i) => (
                  <Text key={i} style={styles.pubLine}>Publisher: <Text style={styles.pubVal}>{p.name}{p.share_pct != null ? ` (${p.share_pct}%)` : ''}</Text></Text>
                ))}
                {wp.current.admin_name && <Text style={styles.pubLine}>Admin: <Text style={styles.pubVal}>{wp.current.admin_name}</Text></Text>}
                <Text style={styles.pubHint}>
                  {wp.current.effective_from.startsWith('1900') ? 'Applies to all songs until changed' : `In effect since ${wp.current.effective_from}`}
                  {wp.current.verified && wp.current.confirmed_at ? ` · confirmed ${wp.current.confirmed_at.slice(0, 10)}` : ' · not yet confirmed by the writer'}
                </Text>
              </View>
            ) : (
              <Text style={styles.pubHint}>No publishing info yet. Ask the writer to confirm theirs, or add it yourself.</Text>
            )}

            <View style={styles.pubButtons}>
              <TouchableOpacity style={styles.primaryBtn} onPress={() => setRequestVisible(true)}>
                <Ionicons name="paper-plane-outline" size={16} color="#fff" />
                <Text style={styles.primaryBtnText}>Request info</Text>
              </TouchableOpacity>
              {wp.can_edit && !wp.current?.verified && (
                <>
                  <TouchableOpacity style={styles.outlineBtn} onPress={() => setAffMode('forward')}>
                    <Text style={styles.outlineBtnText}>Change from a date</Text>
                  </TouchableOpacity>
                  {wp.current && (
                    <TouchableOpacity style={styles.outlineBtn} onPress={() => setAffMode('correct')}>
                      <Text style={styles.outlineBtnText}>Fix a mistake</Text>
                    </TouchableOpacity>
                  )}
                </>
              )}
            </View>
            {wp.current?.verified && <Text style={styles.pubHint}>Confirmed by the writer. To change it, send a new Request info.</Text>}

            {wp.latest_request && (
              <View style={styles.requestRow}>
                <Ionicons name={wp.latest_request.status === 'completed' ? 'checkmark-circle' : 'time-outline'} size={16}
                  color={wp.latest_request.status === 'completed' ? Colors.success : Colors.textMuted} />
                <Text style={styles.requestText}>
                  {wp.latest_request.status === 'completed' ? `Writer confirmed on ${(wp.latest_request.completed_at ?? '').slice(0, 10)}`
                    : wp.latest_request.status === 'pending' ? `Link sent ${wp.latest_request.created_at.slice(0, 10)}, waiting for the writer`
                    : wp.latest_request.status === 'expired' ? 'Last link expired. Send a new one.' : 'Last link was cancelled.'}
                </Text>
                {wp.latest_request.status === 'pending' && (
                  <TouchableOpacity onPress={async () => { await revokeInfoRequest(wp.latest_request!.id); fetchWriter() }}>
                    <Text style={styles.unlinkBtnText}>Cancel</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {wp.history.length > 1 && (
              <TouchableOpacity onPress={() => setShowHistory(!showHistory)} style={{ marginTop: Spacing.sm }}>
                <Text style={styles.linkAccountText}>{showHistory ? 'Hide history' : `History (${wp.history.length} versions)`}</Text>
              </TouchableOpacity>
            )}
            {showHistory && wp.history.map((h: Affiliation) => (
              <View key={h.id} style={styles.historyRow}>
                <Text style={styles.pubLine}>
                  {h.effective_from.startsWith('1900') ? 'Start' : h.effective_from} → {h.effective_to ?? 'now'}
                </Text>
                <Text style={styles.pubVal}>{[h.pro, h.publishers[0]?.name].filter(Boolean).join(' · ') || 'No info'}</Text>
                <VerifiedBadge verified={h.verified} compact />
              </View>
            ))}
          </View>
        )}

        {pending.length > 0 && (
          <View style={styles.pendingCard}>
            <Text style={styles.pubTitle}>{pending.length} song{pending.length === 1 ? '' : 's'} use info that was just corrected</Text>
            <Text style={styles.pubHint}>Songs keep their own copy until you approve. Update them to match?</Text>
            {pending.map((u) => (
              <View key={u.update_id} style={styles.historyRow}>
                <Text style={styles.pubVal} numberOfLines={1}>{u.title}</Text>
                <Text style={styles.pubHint}>
                  {[u.current.pro, u.current.publisher].filter(Boolean).join(' · ') || 'blank'} → {[u.proposed.pro, u.proposed.publisher].filter(Boolean).join(' · ') || 'blank'}
                </Text>
              </View>
            ))}
            <View style={styles.pubButtons}>
              <TouchableOpacity style={styles.primaryBtn} disabled={busyUpdates} onPress={async () => {
                setBusyUpdates(true)
                try { await applyCreditUpdates(pending.map((u) => u.update_id)); setSuccessMsg('Songs updated.'); setTimeout(() => setSuccessMsg(''), 2500) } catch {}
                setBusyUpdates(false); fetchWriter()
              }}>
                <Text style={styles.primaryBtnText}>{busyUpdates ? 'Updating...' : 'Update these songs'}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.outlineBtn} disabled={busyUpdates} onPress={async () => {
                setBusyUpdates(true)
                try { await dismissCreditUpdates(pending.map((u) => u.update_id)) } catch {}
                setBusyUpdates(false); fetchWriter()
              }}>
                <Text style={styles.outlineBtnText}>Keep as is</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {editing ? (
          <View style={styles.editForm}>
            <Input label="Name *" value={form.name} onChangeText={(v) => setForm({ ...form, name: v })} autoCapitalize="words" />
            <Input label="Legal Name" value={form.legal_name ?? ''} onChangeText={(v) => setForm({ ...form, legal_name: v })} autoCapitalize="words" />
            <Input label="Email" value={form.email ?? ''} onChangeText={(v) => setForm({ ...form, email: v })} keyboardType="email-address" />
            <Input label="Phone" value={form.phone ?? ''} onChangeText={(v) => setForm({ ...form, phone: v })} keyboardType="phone-pad" />
            <Input label="Notes" value={form.notes ?? ''} onChangeText={(v) => setForm({ ...form, notes: v })} multiline numberOfLines={3} />
            <Button title="Save Changes" onPress={handleSave} loading={saving} />
            <Button title="Cancel" onPress={() => setEditing(false)} variant="ghost" />
          </View>
        ) : (
          <View style={styles.infoGrid}>
            {[
              { label: 'Email', value: writer.email, icon: 'mail-outline' },
              { label: 'Phone', value: writer.phone, icon: 'call-outline' },
              { label: 'Notes', value: writer.notes, icon: 'document-text-outline' },
            ].map(({ label, value, icon }) => value ? (
              <View key={label} style={styles.infoRow}>
                <Ionicons name={icon as any} size={16} color={Colors.textMuted} style={{ marginTop: 2 }} />
                <View style={styles.infoContent}>
                  <Text style={styles.infoLabel}>{label}</Text>
                  <Text style={styles.infoValue}>{value}</Text>
                </View>
              </View>
            ) : null)}
          </View>
        )}
      </ScrollView>

      <RequestInfoModal
        visible={requestVisible}
        contact={{ id: writer.id, name: writer.name, email: writer.email, phone: writer.phone }}
        onClose={() => setRequestVisible(false)}
        onSent={(m) => { setSuccessMsg(m); setTimeout(() => setSuccessMsg(''), 4000); fetchWriter() }}
      />
      {wp && affMode && (
        <AffiliationModal
          visible
          mode={affMode}
          writerId={wp.writer.id}
          base={wp.current}
          onClose={() => setAffMode(null)}
          onSaved={(m) => { setSuccessMsg(m); setTimeout(() => setSuccessMsg(''), 4000); fetchWriter() }}
        />
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  pubCard: { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, gap: Spacing.sm },
  pendingCard: { backgroundColor: `${Colors.warning}10`, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.md, borderWidth: 1, borderColor: `${Colors.warning}40`, gap: Spacing.sm },
  pubHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.sm, flexWrap: 'wrap' },
  pubTitle: { fontSize: Fonts.sizes.md, fontWeight: '700', color: Colors.textPrimary },
  pubLine: { fontSize: Fonts.sizes.sm, color: Colors.textMuted },
  pubVal: { fontSize: Fonts.sizes.sm, color: Colors.textPrimary, fontWeight: '600' },
  pubHint: { fontSize: Fonts.sizes.xs, color: Colors.textMuted, lineHeight: 16 },
  pubButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.xs },
  primaryBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: Colors.primary, paddingHorizontal: Spacing.md, paddingVertical: 10, borderRadius: Radius.md },
  primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: Fonts.sizes.sm },
  outlineBtn: { paddingHorizontal: Spacing.md, paddingVertical: 10, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.primary },
  outlineBtnText: { color: Colors.primary, fontWeight: '700', fontSize: Fonts.sizes.sm },
  requestRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  requestText: { flex: 1, fontSize: Fonts.sizes.xs, color: Colors.textSecondary },
  historyRow: { borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: Spacing.xs, gap: 2 },
  container: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: Spacing.lg, paddingBottom: Spacing.xxl },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.lg },
  editBtn: { paddingHorizontal: Spacing.md, paddingVertical: Spacing.xs, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.primary },
  editBtnText: { color: Colors.primary, fontWeight: '700', fontSize: Fonts.sizes.sm },
  hero: { alignItems: 'center', marginBottom: Spacing.xl },
  avatar: { width: 80, height: 80, borderRadius: 40, backgroundColor: `${Colors.primary}20`, borderWidth: 2, borderColor: `${Colors.primary}50`, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.md },
  avatarLetter: { fontSize: 36, fontWeight: '800', color: Colors.primary },
  name: { fontSize: Fonts.sizes.xxl, fontWeight: '800', color: Colors.textPrimary },
  legalName: { fontSize: Fonts.sizes.sm, color: Colors.textMuted, marginTop: 4 },
  statsRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.lg },
  statCard: { flex: 1, backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.md, alignItems: 'center', borderWidth: 1, borderColor: Colors.border, minWidth: 100 },
  statNumber: { fontSize: Fonts.sizes.xl, fontWeight: '800', color: Colors.primary },
  statLabel: { fontSize: Fonts.sizes.xs, color: Colors.textMuted, marginTop: 2 },
  successBanner: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, backgroundColor: `${Colors.success}15`, borderWidth: 1, borderColor: `${Colors.success}40`, borderRadius: Radius.md, padding: Spacing.sm, marginBottom: Spacing.md },
  successText: { color: Colors.success, fontSize: Fonts.sizes.sm, fontWeight: '600' },
  infoGrid: { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.border, gap: Spacing.md },
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.md },
  infoContent: { flex: 1 },
  infoLabel: { fontSize: Fonts.sizes.xs, color: Colors.textMuted, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 },
  infoValue: { fontSize: Fonts.sizes.md, color: Colors.textPrimary },
  editForm: { gap: 0 },
  fieldLabel: { fontSize: Fonts.sizes.xs, fontWeight: '600', color: Colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: Spacing.sm },
  proSelector: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.md },
  proChip: { paddingHorizontal: Spacing.sm, paddingVertical: 6, borderRadius: Radius.full, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border },
  proChipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  proChipText: { fontSize: Fonts.sizes.xs, color: Colors.textMuted, fontWeight: '600' },
  proChipTextActive: { color: '#fff' },
  publisherPicker: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.md },
  publisherChip: { paddingHorizontal: Spacing.sm, paddingVertical: 6, borderRadius: Radius.full, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border },
  publisherChipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  publisherChipText: { fontSize: Fonts.sizes.xs, color: Colors.textMuted, fontWeight: '600' },
  publisherChipTextActive: { color: '#fff' },

  // Account linking
  accountSection: {
    backgroundColor: Colors.surface, borderRadius: Radius.lg,
    padding: Spacing.md, marginBottom: Spacing.md,
    borderWidth: 1, borderColor: Colors.border,
  },
  linkedAccountRow: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
  },
  linkedAccountText: {
    flex: 1, fontSize: Fonts.sizes.sm, color: Colors.success, fontWeight: '600',
  },
  unlinkBtn: { paddingHorizontal: Spacing.sm, paddingVertical: 4 },
  unlinkBtnText: { fontSize: Fonts.sizes.xs, color: Colors.textMuted, fontWeight: '600' },
  linkAccountBtn: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
  },
  linkAccountText: {
    fontSize: Fonts.sizes.sm, color: Colors.primary, fontWeight: '600',
  },
  linkForm: { gap: Spacing.xs },
  linkFormTitle: { fontSize: Fonts.sizes.md, fontWeight: '700', color: Colors.textPrimary, marginBottom: 2 },
  linkFormHint: { fontSize: Fonts.sizes.xs, color: Colors.textMuted, lineHeight: 18, marginBottom: Spacing.sm },
  linkError: { color: Colors.error, fontSize: Fonts.sizes.xs },
  linkFormButtons: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.sm },
  linkCancelBtn: {
    flex: 1, padding: Spacing.sm, borderRadius: Radius.md,
    backgroundColor: Colors.surfaceElevated, borderWidth: 1, borderColor: Colors.border,
    alignItems: 'center',
  },
  linkCancelText: { color: Colors.textSecondary, fontWeight: '600', fontSize: Fonts.sizes.sm },
  linkConfirmBtn: {
    flex: 1, padding: Spacing.sm, borderRadius: Radius.md,
    backgroundColor: Colors.primary, alignItems: 'center',
  },
  linkConfirmText: { color: '#fff', fontWeight: '700', fontSize: Fonts.sizes.sm },
})
