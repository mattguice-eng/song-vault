/**
 * Convert a calendar write into a song: create the song, its co-writer credits (with a
 * frozen copy of each writer's PRO / IPI / publisher), and link the write to it.
 */
import { supabase, withAuthRetry } from './supabase'
import { ensureWriter, type CreditDraft, type WriterRecord } from './writerMatch'
import { linkWriteToSong } from './writes'

export interface CreditInput extends CreditDraft {
  split: number
  /** For the artist slot: publisher from the active deal overrides the writer record. */
  publisherOverride?: { id: string | null; name: string | null } | null
}

export interface ConvertInput {
  writeId: string
  artistId: string
  dealId: string | null
  title: string
  dateWritten: string
  notes: string | null
  credits: CreditInput[]
}

export function evenSplits(n: number): number[] {
  if (n <= 0) return []
  const base = Math.floor((100 / n) * 100) / 100
  const first = parseFloat((100 - base * (n - 1)).toFixed(2))
  return Array.from({ length: n }, (_, i) => (i === 0 ? first : base))
}

export function validateConvert(input: Pick<ConvertInput, 'title' | 'dateWritten' | 'credits'>): string | null {
  if (!input.title.trim()) return 'Give the song a title.'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dateWritten)) return 'Pick the date written.'
  if (input.credits.length === 0) return 'Add at least one writer.'
  for (const c of input.credits) {
    if (!c.name.trim()) return 'Every writer needs a name.'
    if (!(c.split > 0 && c.split <= 100)) return `Enter a split for ${c.name || 'each writer'}.`
  }
  const total = input.credits.reduce((s, c) => s + c.split, 0)
  if (Math.abs(total - 100) > 0.01) return `Splits add up to ${total.toFixed(2)}%. They need to total 100%.`
  return null
}

export async function convertWriteToSong(input: ConvertInput): Promise<{ songId: string }> {
  const problem = validateConvert(input)
  if (problem) throw new Error(problem)

  // Resolve writers first, so a failure here doesn't leave a half-made song.
  const resolved: { c: CreditInput; w: WriterRecord }[] = []
  for (const c of input.credits) {
    const w = c.writer ?? await ensureWriter({ name: c.name, email: c.email })
    resolved.push({ c, w })
  }

  const { data: song, error: songErr } = await withAuthRetry(() =>
    supabase.from('songs')
      .insert({
        artist_id: input.artistId,
        publishing_deal_id: input.dealId,
        title: input.title.trim(),
        date_written: input.dateWritten,
        notes: input.notes?.trim() || null,
        status: 'logged',
        total_splits: 0,
      })
      .select('id')
      .single()
  )
  if (songErr || !song) {
    throw new Error(`Could not create the song: ${songErr?.message ?? 'unknown error'}. Only the artist or their manager can add songs.`)
  }

  const { error: cwErr } = await withAuthRetry(() =>
    supabase.from('cowriters').insert(resolved.map(({ c, w }) => ({
      song_id: song.id,
      songwriter_id: w.id,
      name: w.name || c.name.trim(),
      publisher_id: c.publisherOverride?.id ?? w.publisher_id ?? null,
      publisher_name: c.publisherOverride?.name ?? w.publisher_name ?? null,
      split_percentage: c.split,
      pro: w.pro ?? null,
      ipi_number: w.ipi_number ?? null,
    })))
  )
  if (cwErr) {
    // Roll back the empty song so a retry doesn't create a duplicate.
    await withAuthRetry(() => supabase.from('songs').delete().eq('id', song.id))
    throw new Error(`Could not save the co-writers: ${cwErr.message}`)
  }

  try {
    await linkWriteToSong(input.writeId, song.id)
  } catch (e: any) {
    // The song exists; tell the user the link step failed rather than hiding it.
    throw Object.assign(new Error(`Song created, but marking the write done failed: ${e.message}`), { songId: song.id })
  }
  return { songId: song.id }
}
