// Spotify lookups (Client Credentials flow) go through the `spotify` Supabase Edge
// Function, which holds SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET server-side.
//
// TEMPORARY fallback: if the edge function isn't configured yet (its secrets aren't set)
// and the build still has the legacy EXPO_PUBLIC_SPOTIFY_* vars, call Spotify directly.
// Remove the fallback (and the EXPO_PUBLIC_SPOTIFY_CLIENT_SECRET env var in Vercel)
// once the function secrets are set and the Spotify secret has been rotated.
import { supabase } from './supabase'

const LEGACY_CLIENT_ID = process.env.EXPO_PUBLIC_SPOTIFY_CLIENT_ID
const LEGACY_CLIENT_SECRET = process.env.EXPO_PUBLIC_SPOTIFY_CLIENT_SECRET
const hasLegacyCredentials = !!(LEGACY_CLIENT_ID && LEGACY_CLIENT_SECRET)

let cachedToken: { token: string; expiresAt: number } | null = null

async function getLegacyAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt) {
    return cachedToken.token
  }

  const credentials = btoa(`${LEGACY_CLIENT_ID}:${LEGACY_CLIENT_SECRET}`)
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  })

  if (!response.ok) throw new Error('Failed to get Spotify token')

  const data = await response.json()
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in - 60) * 1000,
  }
  return cachedToken.token
}

type SpotifyRequest =
  | { action: 'search_tracks'; query: string }
  | { action: 'track'; id: string }
  | { action: 'artist'; id: string }

/** Returns { status, data } from Spotify via the edge function (or the legacy direct path). */
async function spotifyRequest(req: SpotifyRequest): Promise<{ status: number; data: any }> {
  const { data, error } = await supabase.functions.invoke('spotify', { body: req })
  if (!error) return { status: 200, data }

  const status: number = (error as any)?.context?.status ?? 0
  // 404 etc. from Spotify itself: report it. 503 = function not configured; other
  // failures (function missing, network): fall back to the legacy path if available.
  if (status && status !== 503 && status < 500) return { status, data: null }
  if (!hasLegacyCredentials) return { status: status || 503, data: null }

  const token = await getLegacyAccessToken()
  const url =
    req.action === 'search_tracks'
      ? `https://api.spotify.com/v1/search?q=${encodeURIComponent(req.query)}&type=track&limit=6`
      : `https://api.spotify.com/v1/${req.action === 'track' ? 'tracks' : 'artists'}/${req.id}`
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  return { status: response.status, data: response.ok ? await response.json() : null }
}

// Extract artist ID from a Spotify URL
// Handles: https://open.spotify.com/artist/1234abc or spotify:artist:1234abc
export function extractSpotifyArtistId(input: string): string | null {
  const urlMatch = input.match(/artist\/([a-zA-Z0-9]+)/)
  if (urlMatch) return urlMatch[1]
  const uriMatch = input.match(/spotify:artist:([a-zA-Z0-9]+)/)
  if (uriMatch) return uriMatch[1]
  // Plain ID
  if (/^[a-zA-Z0-9]{22}$/.test(input.trim())) return input.trim()
  return null
}

export interface SpotifyArtistResult {
  name: string
  imageUrl: string | null
  spotifyUrl: string
  followers: number
  genres: string[]
}

export interface SpotifyTrackResult {
  id: string
  name: string
  artists: string
  albumArt: string | null
  previewUrl: string | null
  spotifyUrl: string
  releaseDate: string
}

export async function searchSpotifyTracks(query: string): Promise<SpotifyTrackResult[]> {
  let res: { status: number; data: any }
  try {
    res = await spotifyRequest({ action: 'search_tracks', query })
  } catch {
    return []
  }
  if (res.status !== 200 || !res.data) return []
  const data = res.data
  return (data.tracks?.items ?? []).map((t: any) => ({
    id: t.id,
    name: t.name,
    artists: t.artists.map((a: any) => a.name).join(', '),
    albumArt: t.album?.images?.[1]?.url ?? t.album?.images?.[0]?.url ?? null,
    previewUrl: t.preview_url ?? null,
    spotifyUrl: t.external_urls?.spotify ?? '',
    releaseDate: t.album?.release_date ?? '',
  }))
}

export async function getSpotifyTrack(trackId: string): Promise<SpotifyTrackResult | null> {
  try {
    const res = await spotifyRequest({ action: 'track', id: trackId })
    if (res.status !== 200 || !res.data) return null
    const t = res.data
    return {
      id: t.id,
      name: t.name,
      artists: t.artists.map((a: any) => a.name).join(', '),
      albumArt: t.album?.images?.[1]?.url ?? t.album?.images?.[0]?.url ?? null,
      previewUrl: t.preview_url ?? null,
      spotifyUrl: t.external_urls?.spotify ?? '',
      releaseDate: t.album?.release_date ?? '',
    }
  } catch {
    return null
  }
}

export async function fetchSpotifyArtist(spotifyUrlOrId: string): Promise<SpotifyArtistResult> {
  const artistId = extractSpotifyArtistId(spotifyUrlOrId)
  if (!artistId) throw new Error('Could not find a valid Spotify artist ID in that URL.')

  const res = await spotifyRequest({ action: 'artist', id: artistId })
  if (res.status !== 200 || !res.data) {
    if (res.status === 404 || res.status === 400) throw new Error('Artist not found on Spotify.')
    if (res.status === 503) throw new Error('Spotify lookup is not set up on the server yet.')
    throw new Error('Failed to fetch artist from Spotify.')
  }

  const data = res.data
  const imageUrl = data.images?.[0]?.url ?? null

  return {
    name: data.name,
    imageUrl,
    spotifyUrl: data.external_urls?.spotify ?? spotifyUrlOrId,
    followers: data.followers?.total ?? 0,
    genres: data.genres ?? [],
  }
}
