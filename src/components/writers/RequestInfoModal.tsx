import React, { useEffect, useState } from 'react'
import { Modal, View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Input } from '../Input'
import { Button } from '../Button'
import { createInfoRequest, shareInfoRequest } from '../../lib/writers'
import { Colors, Spacing, Fonts, Radius } from '../../utils/constants'

interface Props {
  visible: boolean
  contact: { id: string; name: string; email: string | null; phone: string | null } | null
  onClose: () => void
  onSent: (message: string) => void
}

/**
 * "Request info": makes a personal one-time link and opens the phone's share sheet with a prefilled text
 * (sent from the user's own phone, no SMS service). The writer verifies by emailed code, so an email helps;
 * if none is on file the writer can type one on the page.
 */
export function RequestInfoModal({ visible, contact, onClose, onSent }: Props) {
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // reset whenever a different writer opens the sheet
  useEffect(() => {
    setEmail(contact?.email ?? ''); setPhone(contact?.phone ?? ''); setError(''); setBusy(false)
  }, [contact?.id, visible])

  if (!contact) return null

  const send = async () => {
    setBusy(true); setError('')
    try {
      const req = await createInfoRequest(contact.id, email, phone)
      const result = await shareInfoRequest(req)
      if (result === 'dismissed') { setBusy(false); return }
      onSent(result === 'copied' ? 'Message copied. Paste it into a text to send it.' : 'Request ready. Once they confirm, a checkmark appears.')
      onClose()
    } catch (e: any) {
      setError(e?.message ?? 'Could not create the link')
    }
    setBusy(false)
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.modal}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
          <View style={styles.header}>
            <Text style={styles.title}>Request info</Text>
            <TouchableOpacity onPress={onClose}><Ionicons name="close" size={24} color={Colors.textPrimary} /></TouchableOpacity>
          </View>
          <Text style={styles.body}>
            Send {contact.name} a private link. They confirm their PRO, IPI and publisher on a short page, with no account needed.
            Your text app opens with the message ready to send.
          </Text>
          <Input label="Their email (for the confirmation code)" value={email} onChangeText={setEmail}
            placeholder="writer@example.com" keyboardType="email-address" autoCapitalize="none"
            hint="Optional. If we have none, they can type one on the page." />
          <Input label="Their phone (optional)" value={phone} onChangeText={setPhone} placeholder="+1 (555) 000-0000" keyboardType="phone-pad" />
          {error !== '' && <Text style={styles.error}>{error}</Text>}
          <Button title="Create link and share" onPress={send} loading={busy} />
          <Text style={styles.fine}>The link works for 14 days and can be used once.</Text>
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
  error: { color: Colors.error, fontSize: Fonts.sizes.sm, marginBottom: Spacing.sm },
  fine: { color: Colors.textMuted, fontSize: Fonts.sizes.xs, textAlign: 'center', marginTop: Spacing.md },
})
