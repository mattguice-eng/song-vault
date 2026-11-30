// Supabase Edge Function — Spotify proxy (Client Credentials flow)
//
// Keeps the Spotify client secret server-side. The app used to ship
// EXPO_PUBLIC_SPOTIFY_CLIENT_SECRET in the browser bundle.
//
// Required function secrets (Dashboard → Edge Functions → Secrets, or
// `supabase secrets set SPOTIFY_CLIENT_ID=... SPOTIFY_CLIENT_SECRET=...`):
//   SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET
//
// Body: { action: 'search_tracks', query } | { action: 'track', id } | { action: 'artist', id }
// Returns the raw Spotify JSON for that endpoint. Caller must be a signed-in user.
//
// Deployed with verify_jwt=false so CORS preflight works from the web app;
// the user's JWT is verified in code below instead.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const SPOTIFY_CLIENT_ID = Deno.env.get('SPOTIFY_CLIENT_ID') ?? ''
const SPOTIFY_CLIENT_SECRET = Deno.env.get('SPOTIFY_CLIENT_SECRET') ?? ''

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

let cachedToken: { token: string; expiresAt: number } | null = null

async function getSpotifyToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt) return cachedToken.token
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  })
  if (!res.ok) throw new Error(`Spotify token request failed (${res.status})`)
  const data = await res.json()
  cachedToken = { token: data.access_token, expiresAt: Date.now() + (data.expires_in - 60) * 1000 }
  return cachedToken.token
}

const ID_RE = /^[A-Za-z0-9]{1,64}$/

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  // Require a signed-in user
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!jwt) return json({ error: 'Not signed in' }, 401)
  const { data: userData, error: userErr } = await supabaseAdmin.auth.getUser(jwt)
  if (userErr || !userData?.user) return json({ error: 'Not signed in' }, 401)

  if (!SPOTIFY_CLIENT_ID || !SPOTIFY_CLIENT_SECRET) {
    return json({ error: 'Spotify is not configured on the server' }, 503)
  }

  try {
    const body = await req.json()
    const action = body?.action
    let url: string
    if (action === 'search_tracks') {
      const query = String(body.query ?? '').slice(0, 200)
      if (!query.trim()) return json({ tracks: { items: [] } })
      url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=track&limit=6`
    } else if (action === 'track' || action === 'artist') {
      const id = String(body.id ?? '')
      if (!ID_RE.test(id)) return json({ error: 'Invalid id' }, 400)
      url = `https://api.spotify.com/v1/${action === 'track' ? 'tracks' : 'artists'}/${id}`
    } else {
      return json({ error: 'Unknown action' }, 400)
    }

    const token = await getSpotifyToken()
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    const data = await res.json().catch(() => ({}))
    return json(data, res.status)
  } catch (err: any) {
    console.error('[spotify] error:', err?.message)
    return json({ error: 'Spotify request failed' }, 502)
  }
})
