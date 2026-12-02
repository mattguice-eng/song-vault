import React, { useCallback, useEffect, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput, ActivityIndicator } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { DateInput } from '../../src/components/DateInput'
import { todayLocal } from '../../src/utils/date'

// Public page (no login). Everything is scoped to the one-time token in the URL; the writer must confirm a
// code emailed to them before anything is shown or saved. Standalone theme like the listen page.
const C = {
  bg: '#0B0E1A', surface: '#131729', elevated: '#1A1F35', border: '#252B45', primary: '#8B5CF6',
  text: '#F1F5F9', text2: '#94A3B8', muted: '#64748B', error: '#EF4444', success: '#10B981',
}
const PROS = ['ASCAP', 'BMI', 'SESAC', 'GMR', 'SOCAN', 'PRS', 'other']
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL!
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!

async function api(body: Record<string, unknown>): Promise<{ status: number; data: any }> {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/writer-info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
      body: JSON.stringify(body),
    })
    return { status: res.status, data: await res.json().catch(() => ({})) }
  } catch {
    return { status: 0, data: { error: 'network' } }
  }
}

type Step = 'loading' | 'invalid' | 'expired' | 'completed' | 'intro' | 'code' | 'form' | 'done' | 'busy'
const ERR: Record<string, string> = {
  rate_limited: 'Too many tries. Please wait a bit and try again.',
  too_soon: 'Please wait a few seconds before asking for another code.',
  email_not_configured: "We can't send codes right now. Please tell the person who sent you the link.",
  email_failed: "We couldn't send the email. Please try again in a minute.",
  bad_email: 'That email address does not look right.',
  wrong_code: 'That code is not right.',
  no_code: 'That code expired. Ask for a new one.',
  too_many_attempts: 'Too many wrong tries. Ask for a new code.',
  network: 'No connection. Please try again.',
}

export default function WriterInfoPage() {
  const { token } = useLocalSearchParams<{ token: string }>()
  const [step, setStep] = useState<Step>('loading')
  const [info, setInfo] = useState<any>(null)
  const [destIndex, setDestIndex] = useState(0)
  const [freeEmail, setFreeEmail] = useState('')
  const [code, setCode] = useState('')
  const [session, setSession] = useState('')
  const [maskedTo, setMaskedTo] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState<any>(null)
  const [fv, setFv] = useState({ display_name: '', legal_name: '', phone: '', email2: '', pro: '', ipi_number: '', pro_member_no: '', admin_name: '', publisher: '', share: '', mode: 'forward', effective_from: todayLocal() })
  const [doneInfo, setDoneInfo] = useState<any>(null)

  // reset everything when the token changes (route is reused on web)
  useEffect(() => {
    setStep('loading'); setInfo(null); setDestIndex(0); setFreeEmail(''); setCode(''); setSession(''); setError(''); setForm(null); setDoneInfo(null)
    if (!token) { setStep('invalid'); return }
    let cancelled = false
    api({ action: 'status', token }).then(({ data }) => {
      if (cancelled) return
      if (data.status === 'ok') { setInfo(data); setStep('intro') }
      else if (data.status === 'expired') setStep('expired')
      else if (data.status === 'completed') setStep('completed')
      else setStep('invalid')
    })
    return () => { cancelled = true }
  }, [token])

  const sendCode = useCallback(async () => {
    setBusy(true); setError('')
    const { data } = await api({ action: 'send_code', token, destination_index: destIndex, email: freeEmail })
    setBusy(false)
    if (data.ok) { setMaskedTo(data.masked ?? ''); setCode(''); setStep('code') }
    else setError(ERR[data.error] ?? 'Something went wrong. Please try again.')
  }, [token, destIndex, freeEmail])

  const verify = async () => {
    setBusy(true); setError('')
    const { data } = await api({ action: 'verify_code', token, code: code.trim() })
    if (!data.ok) {
      setBusy(false)
      setError(data.error === 'wrong_code' && data.attempts_left != null ? `That code is not right. ${data.attempts_left} tries left.` : ERR[data.error] ?? 'Something went wrong.')
      return
    }
    setSession(data.session)
    const f = await api({ action: 'form', token, session: data.session })
    setBusy(false)
    if (!f.data.ok) { setError('Your session expired. Please start again.'); setStep('intro'); return }
    const cur = f.data.current
    setForm(f.data)
    setFv({
      display_name: f.data.display_name ?? '', legal_name: f.data.legal_name ?? '', phone: f.data.phone ?? '', email2: '',
      pro: cur?.pro ?? '', ipi_number: cur?.ipi_number ?? '', pro_member_no: cur?.pro_member_no ?? '', admin_name: cur?.admin_name ?? '',
      publisher: cur?.publishers?.[0]?.name ?? '', share: cur?.publishers?.[0]?.share_pct != null ? String(cur.publishers[0].share_pct) : '',
      // nothing confirmed yet: what's on file is a guess, so default to correcting it
      mode: cur && !f.data.has_confirmed ? 'correct' : 'forward', effective_from: f.data.today ?? todayLocal(),
    })
    setStep('form')
  }

  const submit = async () => {
    setBusy(true); setError('')
    const { data } = await api({
      action: 'submit', token, session,
      form: {
        display_name: fv.display_name, legal_name: fv.legal_name, phone: fv.phone, email: fv.email2, pro: fv.pro, ipi_number: fv.ipi_number,
        pro_member_no: fv.pro_member_no, admin_name: fv.admin_name, mode: fv.mode, effective_from: fv.effective_from,
        publishers: fv.publisher.trim() ? [{ name: fv.publisher.trim(), share_pct: fv.share.trim() ? Number(fv.share) : null }] : [],
      },
    })
    setBusy(false)
    if (data.ok) { setDoneInfo(data); setStep('done'); return }
    if (data.error === 'session') { setError('Your session expired. Please start again.'); setStep('intro'); return }
    setError(data.message ?? ({ bad_date: 'Check the date.', bad_phone: 'Check the phone number.', bad_email: 'Check the email address.', too_long: 'One of the fields is too long.' } as any)[data.error] ?? 'Something went wrong. Please try again.')
  }

  const Msg = ({ title, body }: { title: string; body: string }) => (
    <View style={s.card}><Text style={s.h1}>{title}</Text><Text style={s.p}>{body}</Text></View>
  )

  return (
    <SafeAreaView style={s.container}>
      <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled">
        <Text style={s.brand}>SongVault</Text>
        {step === 'loading' && <ActivityIndicator color={C.primary} style={{ marginTop: 40 }} />}
        {step === 'invalid' && <Msg title="This link isn't valid" body="It may have been replaced by a newer one. Ask the person who sent it for a new link." />}
        {step === 'expired' && <Msg title="This link has expired" body="Ask the person who sent it for a new link." />}
        {step === 'completed' && <Msg title="Already confirmed" body="This link was already used. Thanks! If something needs to change, ask for a new link." />}

        {step === 'intro' && info && (
          <View style={s.card}>
            <Text style={s.h1}>Hi {info.first_name || 'there'} 👋</Text>
            <Text style={s.p}>
              {info.requester_name ? `${info.requester_name} is` : 'Someone is'} asking you to confirm your songwriter info (PRO, IPI, publisher) so credits and splits are right.
              It takes a minute and you don't need an account.
            </Text>
            {info.destinations.length > 0 ? (
              <>
                <Text style={s.label}>We'll email a 6-digit code to</Text>
                {info.destinations.map((d: any) => (
                  <TouchableOpacity key={d.index} style={[s.option, destIndex === d.index && s.optionOn]} onPress={() => setDestIndex(d.index)}>
                    <Text style={s.optionText}>{d.masked}</Text>
                  </TouchableOpacity>
                ))}
              </>
            ) : (
              <>
                <Text style={s.label}>Your email (we'll send a 6-digit code)</Text>
                <TextInput style={s.input} value={freeEmail} onChangeText={setFreeEmail} placeholder="you@example.com" placeholderTextColor={C.muted}
                  keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
              </>
            )}
            {error !== '' && <Text style={s.error}>{error}</Text>}
            <TouchableOpacity style={s.btn} onPress={sendCode} disabled={busy}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.btnText}>Send my code</Text>}
            </TouchableOpacity>
          </View>
        )}

        {step === 'code' && (
          <View style={s.card}>
            <Text style={s.h1}>Enter your code</Text>
            <Text style={s.p}>We sent a 6-digit code to {maskedTo}. It's good for 10 minutes.</Text>
            <TextInput style={[s.input, { letterSpacing: 8, fontSize: 24, textAlign: 'center' }]} value={code} onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad" maxLength={6} placeholder="······" placeholderTextColor={C.muted} autoFocus />
            {error !== '' && <Text style={s.error}>{error}</Text>}
            <TouchableOpacity style={[s.btn, code.length !== 6 && { opacity: 0.5 }]} onPress={verify} disabled={busy || code.length !== 6}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.btnText}>Continue</Text>}
            </TouchableOpacity>
            <TouchableOpacity onPress={() => { setError(''); setStep('intro') }}><Text style={s.link}>Send a new code</Text></TouchableOpacity>
          </View>
        )}

        {step === 'form' && form && (
          <View style={s.card}>
            <Text style={s.h1}>Your info</Text>
            <Text style={s.p}>Check what we have and fix anything that's off. Email: {form.email} (confirmed).</Text>
            <Field label="Name" value={fv.display_name} onChange={(v) => setFv({ ...fv, display_name: v })} />
            <Field label="Legal name" value={fv.legal_name} onChange={(v) => setFv({ ...fv, legal_name: v })} />
            <Field label="Phone" value={fv.phone} onChange={(v) => setFv({ ...fv, phone: v })} keyboardType="phone-pad" />
            <Field label="Another email (optional)" value={fv.email2} onChange={(v) => setFv({ ...fv, email2: v })} keyboardType="email-address" />
            <Text style={s.label}>PRO</Text>
            <View style={s.chips}>
              {PROS.map((p) => (
                <TouchableOpacity key={p} style={[s.chip, fv.pro === p && s.chipOn]} onPress={() => setFv({ ...fv, pro: fv.pro === p ? '' : p })}>
                  <Text style={[s.chipText, fv.pro === p && { color: '#fff' }]}>{p}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Field label="IPI number" value={fv.ipi_number} onChange={(v) => setFv({ ...fv, ipi_number: v })} keyboardType="numeric" />
            <Field label="PRO member number (optional)" value={fv.pro_member_no} onChange={(v) => setFv({ ...fv, pro_member_no: v })} />
            <Field label="Publisher" value={fv.publisher} onChange={(v) => setFv({ ...fv, publisher: v })} />
            {fv.publisher.trim() !== '' && <Field label="Publisher share % (optional)" value={fv.share} onChange={(v) => setFv({ ...fv, share: v })} keyboardType="decimal-pad" />}
            <Field label="Admin (optional)" value={fv.admin_name} onChange={(v) => setFv({ ...fv, admin_name: v })} />

            {form.current && (
              <>
                <Text style={s.label}>How should this be used?</Text>
                <TouchableOpacity style={[s.option, fv.mode === 'correct' && s.optionOn]} onPress={() => setFv({ ...fv, mode: 'correct' })}>
                  <Text style={s.optionText}>This is what's right. Fix what's on file.</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[s.option, fv.mode === 'forward' && s.optionOn]} onPress={() => setFv({ ...fv, mode: 'forward' })}>
                  <Text style={s.optionText}>My info changed. Use it from a date on.</Text>
                </TouchableOpacity>
                {fv.mode === 'forward' && <DateInput label="Applies to songs written from" value={fv.effective_from} onChange={(v) => setFv({ ...fv, effective_from: v })} />}
              </>
            )}
            {error !== '' && <Text style={s.error}>{error}</Text>}
            <TouchableOpacity style={s.btn} onPress={submit} disabled={busy}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.btnText}>Confirm my info</Text>}
            </TouchableOpacity>
          </View>
        )}

        {step === 'done' && (
          <View style={s.card}>
            <Text style={s.h1}>Thanks! You're confirmed ✅</Text>
            <Text style={s.p}>Your info is saved and marked as verified by you.</Text>
            {doneInfo?.can_claim && (
              <>
                <Text style={s.p}>Want to keep it up to date yourself and see the songs you're on? Create a free account with the same email.</Text>
                <TouchableOpacity style={s.btn} onPress={() => router.push({ pathname: '/(auth)/register', params: { email: doneInfo.verified_email, name: fv.display_name, role: 'writer' } } as any)}>
                  <Text style={s.btnText}>Create an account (optional)</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  )
}

function Field({ label, value, onChange, keyboardType }: { label: string; value: string; onChange: (v: string) => void; keyboardType?: any }) {
  return (
    <View style={{ marginBottom: 12 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput style={s.input} value={value} onChangeText={onChange} placeholderTextColor={C.muted} keyboardType={keyboardType} autoCapitalize={keyboardType ? 'none' : 'words'} />
    </View>
  )
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.bg },
  scroll: { padding: 20, paddingBottom: 60, maxWidth: 520, width: '100%', alignSelf: 'center' },
  brand: { color: C.primary, fontWeight: '800', fontSize: 18, marginBottom: 16, textAlign: 'center' },
  card: { backgroundColor: C.surface, borderRadius: 20, padding: 20, borderWidth: 1, borderColor: C.border },
  h1: { color: C.text, fontSize: 22, fontWeight: '800', marginBottom: 8 },
  p: { color: C.text2, fontSize: 14, lineHeight: 21, marginBottom: 16 },
  label: { color: C.text2, fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6, marginTop: 4 },
  input: { backgroundColor: C.elevated, borderColor: C.border, borderWidth: 1, borderRadius: 12, color: C.text, fontSize: 16, paddingHorizontal: 14, paddingVertical: 12 },
  btn: { backgroundColor: C.primary, borderRadius: 12, paddingVertical: 14, alignItems: 'center', marginTop: 16 },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 16 },
  link: { color: C.primary, textAlign: 'center', marginTop: 14, fontWeight: '600' },
  error: { color: C.error, marginTop: 10, fontSize: 14 },
  option: { backgroundColor: C.elevated, borderColor: C.border, borderWidth: 1, borderRadius: 12, padding: 14, marginBottom: 8 },
  optionOn: { borderColor: C.primary, backgroundColor: `${C.primary}20` },
  optionText: { color: C.text, fontSize: 15 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, backgroundColor: C.elevated, borderWidth: 1, borderColor: C.border },
  chipOn: { backgroundColor: C.primary, borderColor: C.primary },
  chipText: { color: C.text2, fontWeight: '600', fontSize: 13 },
})
