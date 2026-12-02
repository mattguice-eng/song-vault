import { Platform, Share } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { supabase, withAuthRetry } from './supabase'

// ─── Types ───
export interface AffiliationPublisher { publisher_id: string | null; name: string | null; share_pct: number | null }
export interface Affiliation {
  id: string
  effective_from: string
  effective_to: string | null
  pro: string | null
  ipi_number: string | null
  pro_member_no?: string | null
  admin_name: string | null
  /** true only when the WRITER confirmed this version (link + code, or their own account) */
  verified: boolean
  confirmed_at: string | null
  source: string
  publishers: AffiliationPublisher[]
}
export interface WriterProfile {
  writer: { id: string; display_name: string; legal_name: string | null; verification: string; is_member: boolean }
  contact_id: string
  current: Affiliation | null
  history: Affiliation[]
  emails: { value: string; verified: boolean }[]
  ipis: { value: string; verified: boolean }[]
  latest_request: { id: string; created_at: string; expires_at: string; completed_at: string | null; status: 'pending' | 'completed' | 'expired' | 'revoked' } | null
  pending_credit_updates: number
  can_edit: boolean
}
export interface WriterSearchHit {
  writer_id: string
  display_name: string
  email: string | null
  email_verified: boolean
  ipi: string | null
  pro: string | null
  admin_name: string | null
  publishers: { name: string | null; share_pct: number | null }[]
  verified: boolean
  is_member: boolean
  contact_id: string | null
  in_my_account: boolean
}
export interface PendingCreditUpdate {
  update_id: string; cowriter_id: string; song_id: string; title: string; date_written: string
  current: { pro: string | null; ipi_number: string | null; publisher: string | null }
  proposed: { pro: string | null; ipi_number: string | null; publisher: string | null }
}
export interface AffiliationInput {
  pro: string; ipi: string; adminName: string; publisherName: string; sharePct: string; proMemberNo?: string
}

const APP_URL = (process.env.EXPO_PUBLIC_APP_URL ?? 'https://y-beta-lyart-64.vercel.app').replace(/\/$/, '')
export const infoLink = (token: string) => `${APP_URL}/writer/${token}`

const unwrap = <T,>(res: { data: any; error: any }): T => {
  if (res.error) throw new Error(res.error.message ?? 'Something went wrong')
  return res.data as T
}
const publishersJson = (i: AffiliationInput) =>
  i.publisherName.trim()
    ? [{ name: i.publisherName.trim(), share_pct: i.sharePct.trim() ? Number(i.sharePct) : null }]
    : []

// ─── RPC wrappers (all wrapped in withAuthRetry) ───
export async function fetchWriterProfile(contactId: string): Promise<WriterProfile | null> {
  return unwrap<WriterProfile | null>(await withAuthRetry(() => supabase.rpc('writer_profile', { p_contact_id: contactId })))
}

export async function searchWriters(query: string): Promise<WriterSearchHit[]> {
  return unwrap<WriterSearchHit[]>(await withAuthRetry(() => supabase.rpc('search_writers', { p_query: query }))) ?? []
}

/** Links an existing writer into the caller's own account (no duplicate created). Returns the contact id to open. */
export async function addWriterToAccount(writerId: string): Promise<string> {
  return unwrap<string>(await withAuthRetry(() => supabase.rpc('add_writer_to_account', { p_writer_id: writerId })))
}

/** "From this date forward": new dated version. Existing songs keep their snapshot. */
export async function setAffiliationFrom(writerId: string, effectiveFrom: string, i: AffiliationInput) {
  return unwrap<Affiliation>(await withAuthRetry(() => supabase.rpc('writer_set_affiliation_from', {
    p_writer_id: writerId, p_effective_from: effectiveFrom, p_pro: i.pro || null, p_ipi: i.ipi || null,
    p_pro_member_no: i.proMemberNo || null, p_admin_name: i.adminName || null, p_publishers: publishersJson(i),
  })))
}

/** "Fix a past error": edits the version itself; songs are only updated after approval (see pending credit updates). */
export async function correctAffiliation(affiliationId: string, i: AffiliationInput) {
  return unwrap<{ affiliation: Affiliation; pending_credit_updates: number }>(await withAuthRetry(() => supabase.rpc('writer_correct_affiliation', {
    p_affiliation_id: affiliationId, p_pro: i.pro || null, p_ipi: i.ipi || null,
    p_pro_member_no: i.proMemberNo || null, p_admin_name: i.adminName || null, p_publishers: publishersJson(i),
  })))
}

export async function fetchPendingCreditUpdates(contactId: string): Promise<PendingCreditUpdate[]> {
  return unwrap<PendingCreditUpdate[]>(await withAuthRetry(() => supabase.rpc('writer_pending_credit_updates', { p_contact_id: contactId }))) ?? []
}
export async function applyCreditUpdates(ids: string[]): Promise<number> {
  return unwrap<number>(await withAuthRetry(() => supabase.rpc('writer_apply_credit_updates', { p_update_ids: ids })))
}
export async function dismissCreditUpdates(ids: string[]): Promise<number> {
  return unwrap<number>(await withAuthRetry(() => supabase.rpc('writer_dismiss_credit_updates', { p_update_ids: ids })))
}

/** Best-effort: after sign-in, claim the writer record whose verified email matches this confirmed account email. */
export async function claimWriterRecords(): Promise<void> {
  try { await withAuthRetry(() => supabase.rpc('claim_writer_records')) } catch { /* optional */ }
}

// ─── Request info ───
export interface InfoRequest { request_id: string; token: string; expires_at: string; writer_name: string; requester_name: string | null; has_channel: boolean }

export async function createInfoRequest(contactId: string, email: string, phone: string): Promise<InfoRequest> {
  return unwrap<InfoRequest>(await withAuthRetry(() => supabase.rpc('create_writer_info_request', {
    p_contact_id: contactId, p_email: email.trim() || null, p_phone: phone.trim() || null,
  })))
}
export async function revokeInfoRequest(requestId: string): Promise<void> {
  await withAuthRetry(() => supabase.rpc('revoke_writer_info_request', { p_request_id: requestId }))
}

export function infoRequestMessage(req: InfoRequest): string {
  const first = (req.writer_name || '').split(' ')[0]
  const me = req.requester_name ? ` It's ${req.requester_name.split(' ')[0]}.` : ''
  return `Hey${first ? ' ' + first : ''}!${me} Can you confirm your songwriter info (PRO, IPI, publisher) for SongVault? Takes a minute, no login needed: ${infoLink(req.token)}`
}

/**
 * Opens the native share sheet with the prefilled text + link (sent from the user's own phone; no SMS service).
 * On web without the Share API, copies the message to the clipboard instead. Returns what happened.
 */
export async function shareInfoRequest(req: InfoRequest): Promise<'shared' | 'copied' | 'dismissed'> {
  const message = infoRequestMessage(req)
  if (Platform.OS === 'web') {
    const nav: any = typeof navigator !== 'undefined' ? navigator : null
    if (nav?.share) {
      try { await nav.share({ text: message }); return 'shared' } catch { return 'dismissed' }
    }
    await Clipboard.setStringAsync(message)
    return 'copied'
  }
  const res = await Share.share({ message })
  return res.action === Share.dismissedAction ? 'dismissed' : 'shared'
}
