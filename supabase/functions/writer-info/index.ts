// Supabase Edge Function — public "writer info" link endpoint (NO login). Deploy with verify_jwt=false.
//
// Security model: every action is scoped to ONE unguessable, expiring, single-purpose token (sha256-hashed in the DB).
// The writer must prove control of an email with a one-time code before anything is revealed or saved.
// Rate limits (per request and per IP hash), attempt limits, code expiry and token single-use are enforced in the
// SECURITY DEFINER SQL functions wi_* (callable only by service_role). This function only relays + sends the code email.
//
// Email delivery is behind an adapter:
//   RESEND_API_KEY            -> sends through Resend  (WRITER_INFO_FROM, e.g. "SongVault <verify@yourdomain.com>")
//   WRITER_INFO_DEV_CODES=1   -> DEV ONLY: no email, the code is written to the function logs
//   neither set               -> send_code answers 503 email_not_configured (nothing is revealed)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') ?? ''
const FROM = Deno.env.get('WRITER_INFO_FROM') ?? 'SongVault <onboarding@resend.dev>'
const DEV_CODES = Deno.env.get('WRITER_INFO_DEV_CODES') === '1'
const PEPPER = Deno.env.get('WRITER_INFO_PEPPER') ?? SERVICE_KEY

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

// ── email adapter ──
async function sendCodeEmail(to: string, code: string, writerName: string, requesterName: string | null): Promise<'sent' | 'dev' | 'not_configured' | 'failed'> {
  if (RESEND_API_KEY) {
    const who = requesterName ? `${esc(requesterName)} asked you to confirm your songwriter info on SongVault.` : 'You were asked to confirm your songwriter info on SongVault.'
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: FROM,
        to: [to],
        subject: `Your SongVault code: ${code}`,
        html: `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:420px">
          <p>Hi ${esc(writerName.split(' ')[0] || 'there')},</p><p>${who}</p>
          <p style="font-size:32px;letter-spacing:6px;font-weight:700">${code}</p>
          <p style="color:#666">This code expires in 10 minutes. If you didn't expect this, you can ignore this email.</p></div>`,
        text: `Your SongVault code is ${code}. It expires in 10 minutes.`,
      }),
    })
    return res.ok ? 'sent' : 'failed'
  }
  if (DEV_CODES) {
    console.log(`[writer-info DEV] code for ${to}: ${code}`)
    return 'dev'
  }
  return 'not_configured'
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  try {
    const raw = await req.text()
    if (raw.length > 20_000) return json({ error: 'too_large' }, 413)
    const body = JSON.parse(raw || '{}')
    const token = typeof body.token === 'string' ? body.token.slice(0, 100) : ''
    const action = body.action
    if (!token) return json({ error: 'invalid' }, 400)

    const ip = (req.headers.get('x-forwarded-for') ?? req.headers.get('cf-connecting-ip') ?? 'unknown').split(',')[0].trim()
    const ipHash = await sha256Hex(`${ip}|${PEPPER}`)
    const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
    const rpc = async (fn: string, args: Record<string, unknown>) => {
      const { data, error } = await admin.rpc(fn, args)
      if (error) { console.error(`[writer-info] ${fn}:`, error.message); throw new Error('server') }
      return data
    }

    if (action === 'status') return json(await rpc('wi_status', { p_token: token, p_ip_hash: ipHash }))

    if (action === 'send_code') {
      const r: any = await rpc('wi_send_code', {
        p_token: token,
        p_dest_index: Number.isInteger(body.destination_index) ? body.destination_index : 0,
        p_free_email: typeof body.email === 'string' ? body.email.slice(0, 200) : null,
        p_ip_hash: ipHash,
      })
      if (!r?.ok) return json({ ok: false, error: r?.error ?? 'invalid' }, r?.error === 'rate_limited' || r?.error === 'too_soon' ? 429 : 400)
      const sent = await sendCodeEmail(r.destination, r.code, r.writer_name ?? '', r.requester_name ?? null)
      if (sent === 'not_configured') return json({ ok: false, error: 'email_not_configured' }, 503)
      if (sent === 'failed') return json({ ok: false, error: 'email_failed' }, 502)
      return json({ ok: true, masked: r.masked })   // never returns the code
    }

    if (action === 'verify_code') {
      const r: any = await rpc('wi_verify_code', { p_token: token, p_code: String(body.code ?? '').slice(0, 12), p_ip_hash: ipHash })
      return json(r, r?.ok ? 200 : r?.error === 'rate_limited' ? 429 : 400)
    }

    const session = typeof body.session === 'string' ? body.session.slice(0, 100) : ''
    if (action === 'form') {
      const r: any = await rpc('wi_get_form', { p_token: token, p_session: session })
      return json(r, r?.ok ? 200 : 401)
    }
    if (action === 'submit') {
      const r: any = await rpc('wi_submit', { p_token: token, p_session: session, p_form: body.form ?? {} })
      return json(r, r?.ok ? 200 : r?.error === 'session' ? 401 : 400)
    }
    return json({ error: 'invalid' }, 400)
  } catch (e) {
    console.error('[writer-info] error', (e as Error).message)
    return json({ error: 'server' }, 500)
  }
})
