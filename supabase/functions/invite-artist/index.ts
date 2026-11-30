// Supabase Edge Function — Invite an artist to join Song Vault
// Deploy with: npx supabase functions deploy invite-artist

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const APP_URL = Deno.env.get('APP_URL') ?? 'https://y-beta-lyart-64.vercel.app'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// ─── Caller authorization ──────────────────────────────────────────────────
// This function runs with the service role and is deployed with verify_jwt=false,
// so it must check the caller itself: a signed-in user who has access to the artist.
// (Previously anyone holding the public anon key could act on any artist_id.)
async function authorizeArtistCaller(
  req: Request,
  admin: any,
  artistId: string | undefined,
  allowedTeamRoles: string[] | 'any',
): Promise<Response | null> {
  const deny = (status: number, error: string) =>
    new Response(JSON.stringify({ error }), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!jwt) return deny(401, 'Not signed in')
  const { data: userData, error: userErr } = await admin.auth.getUser(jwt)
  const userId = userData?.user?.id
  if (userErr || !userId) return deny(401, 'Not signed in')
  if (!artistId) return deny(400, 'artist_id is required')

  const { data: artist } = await admin
    .from('artists').select('id, manager_id, user_id').eq('id', artistId).maybeSingle()
  if (!artist) return deny(404, 'Artist not found')
  if (artist.manager_id === userId || artist.user_id === userId) return null

  const { data: member } = await admin
    .from('artist_team_members').select('role')
    .eq('artist_id', artistId).eq('user_id', userId).maybeSingle()
  if (member && (allowedTeamRoles === 'any' || allowedTeamRoles.includes(member.role))) return null
  return deny(403, 'Not allowed for this artist')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const { artist_id, email, artist_name, manager_name } = await req.json()

    console.log('[invite-artist] received request:', { artist_id, email })

    if (!artist_id || !email) {
      return new Response(
        JSON.stringify({ error: 'artist_id and email are required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    console.log('[invite-artist] creating admin client...')
    console.log('[invite-artist] SUPABASE_URL:', SUPABASE_URL ? 'set' : 'MISSING')
    console.log('[invite-artist] SERVICE_KEY:', SUPABASE_SERVICE_KEY ? 'set' : 'MISSING')
    const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
    const denied = await authorizeArtistCaller(req, supabaseAdmin, artist_id, ['manager', 'admin'])
    if (denied) return denied

    // Check if a user with this email already exists via profiles table
    console.log('[invite-artist] checking profiles table...')
    const { data: existingProfile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .eq('email', email.toLowerCase())
      .maybeSingle()
    console.log('[invite-artist] profile check result:', { existingProfile, profileError })

    if (existingProfile) {
      await supabaseAdmin
        .from('artists')
        .update({
          user_id: existingProfile.id,
          invite_email: email.toLowerCase(),
          invite_sent_at: new Date().toISOString(),
        })
        .eq('id', artist_id)

      return new Response(
        JSON.stringify({ success: true, existing: true }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Send Supabase invite
    const { data: inviteData, error: inviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(
      email.toLowerCase(),
      {
        data: {
          role: 'artist',
          artist_id,
          full_name: artist_name ?? '',
        },
        redirectTo: `${APP_URL}/callback`,
      }
    )

    console.log('[invite-artist] invite result:', { inviteData, inviteError })

    if (inviteError) {
      return new Response(
        JSON.stringify({ error: inviteError.message }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    await supabaseAdmin
      .from('artists')
      .update({
        invite_email: email.toLowerCase(),
        invite_sent_at: new Date().toISOString(),
      })
      .eq('id', artist_id)

    return new Response(
      JSON.stringify({ success: true, existing: false }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  } catch (err: any) {
    console.error('[invite-artist] error:', err)
    return new Response(
      JSON.stringify({ error: err.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
