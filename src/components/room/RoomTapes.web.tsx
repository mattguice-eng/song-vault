import React, { useEffect, useRef, useState } from 'react'
import { createClient } from '@supabase/supabase-js'
import { roomCall, type RoomTape } from '../../lib/room'

const MAX_BYTES = 50 * 1024 * 1024
// Storage-only client: uploads go to one-time signed URLs minted by the room function for this room.
const storage = createClient(process.env.EXPO_PUBLIC_SUPABASE_URL!, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'sv-room-storage-anon' },
}).storage

const EXT_MIME: Record<string, string> = {
  m4a: 'audio/mp4', mp4: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', aac: 'audio/aac', webm: 'audio/webm',
  ogg: 'audio/ogg', flac: 'audio/flac', caf: 'audio/x-caf', '3gp': 'audio/3gpp',
}
function mimeOf(file: File): string {
  const base = (file.type || '').split(';')[0].toLowerCase()
  if (base.startsWith('audio/')) return base
  if (base === 'video/mp4' || base === 'video/webm') return base
  return EXT_MIME[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? ''
}
const fmtDur = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '')
const fmtSize = (b: number | null) => (b ? `${(b / 1048576).toFixed(1)} MB` : '')

interface Props {
  memberToken: string
  meName: string
  tapes: RoomTape[]
  onTapes: (t: RoomTape[]) => void
  canDeleteAny: boolean
}

export default function RoomTapes({ memberToken, meName, tapes, onTapes, canDeleteAny }: Props) {
  const [kind, setKind] = useState<'work_tape' | 'demo'>('work_tape')
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [recording, setRecording] = useState(false)
  const [secs, setSecs] = useState(0)
  const recRef = useRef<{ rec: MediaRecorder; stream: MediaStream; chunks: Blob[]; start: number } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  // Poll so tapes uploaded by others show up (signed URLs also get refreshed before they expire).
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden || recRef.current) return
      roomCall<{ tapes: RoomTape[] }>('tapes', { member_token: memberToken }).then((r) => onTapes(r.tapes)).catch(() => {})
    }, 8000)
    return () => clearInterval(t)
  }, [memberToken])

  useEffect(() => {
    if (!recording) return
    const t = setInterval(() => setSecs(Math.round((Date.now() - (recRef.current?.start ?? Date.now())) / 1000)), 250)
    return () => clearInterval(t)
  }, [recording])

  // Stop the mic if the room view goes away mid-recording.
  useEffect(() => () => recRef.current?.stream.getTracks().forEach((t) => t.stop()), [])

  async function upload(blob: Blob, mime: string, fileName: string, duration: number | null) {
    setErr(null)
    if (blob.size > MAX_BYTES) { setErr('That file is over 50 MB.'); return }
    if (!blob.size) { setErr('That file is empty.'); return }
    setBusy('Uploading…')
    try {
      const { path, token } = await roomCall<{ path: string; token: string }>('tape_upload_url', { member_token: memberToken, mime_type: mime })
      const { error } = await storage.from('room-tapes').uploadToSignedUrl(path, token, blob, { contentType: mime })
      if (error) throw new Error(error.message)
      const r = await roomCall<{ tapes: RoomTape[] }>('tape_commit', { member_token: memberToken, path, kind, file_name: fileName, mime_type: mime, duration_seconds: duration })
      onTapes(r.tapes)
    } catch (e: any) {
      setErr(e?.message ?? 'Upload failed. Try again.')
    } finally {
      setBusy(null)
    }
  }

  async function startRecording() {
    setErr(null)
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setErr('Recording is not supported in this browser. Upload a file instead.'); return }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
      const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported(t)) ?? ''
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      const chunks: Blob[] = []
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
      rec.onstop = () => {
        const cur = recRef.current
        stream.getTracks().forEach((t) => t.stop())
        recRef.current = null
        setRecording(false)
        const type = (rec.mimeType || mime || 'audio/webm').split(';')[0]
        const dur = cur ? (Date.now() - cur.start) / 1000 : null
        const stamp = new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        void upload(new Blob(chunks, { type }), type, `${kind === 'demo' ? 'Demo' : 'Work tape'} — ${meName} — ${stamp}`, dur)
      }
      recRef.current = { rec, stream, chunks, start: Date.now() }
      rec.start(1000)
      setSecs(0)
      setRecording(true)
    } catch (e: any) {
      setErr(e?.name === 'NotAllowedError' ? 'Microphone permission was denied.' : 'Could not start the microphone.')
    }
  }
  const stopRecording = () => recRef.current?.rec.state === 'recording' && recRef.current.rec.stop()

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const mime = mimeOf(file)
    if (!mime) { setErr('Please choose an audio file (m4a, mp3, wav, aac, webm, ogg, flac).'); return }
    // Upload the raw File (not a data URL) so the bytes go straight to storage.
    await upload(file, mime, file.name.replace(/\.[^.]+$/, '').slice(0, 100) || 'Upload', null)
  }

  async function remove(id: string) {
    if (!window.confirm('Remove this recording from the room?')) return
    try {
      const r = await roomCall<{ tapes: RoomTape[] }>('tape_delete', { member_token: memberToken, tape_id: id })
      onTapes(r.tapes)
    } catch (e: any) { setErr(e?.message ?? 'Could not remove it') }
  }

  return (
    <div className="svr-body">
      <div className="svr-row" style={{ marginBottom: 10 }}>
        <div className="svr-seg" role="group" aria-label="Type">
          <button type="button" className={kind === 'work_tape' ? 'on' : ''} onClick={() => setKind('work_tape')}>Work tape</button>
          <button type="button" className={kind === 'demo' ? 'on' : ''} onClick={() => setKind('demo')}>Demo</button>
        </div>
        {recording ? (
          <button type="button" className="svr-btn danger" onClick={stopRecording}><span className="svr-rec" /> Stop {fmtDur(secs) || '0:00'}</button>
        ) : (
          <button type="button" className="svr-btn" disabled={!!busy} onClick={startRecording}>● Record</button>
        )}
        <button type="button" className="svr-btn sec" disabled={!!busy || recording} onClick={() => fileRef.current?.click()}>Upload file</button>
        <input ref={fileRef} type="file" accept="audio/*,.m4a,.mp3,.wav,.aac,.caf,.flac,.ogg,.webm" style={{ display: 'none' }} data-testid="tape-file" onChange={onFile} />
      </div>
      {busy && <div className="svr-muted">{busy}</div>}
      {err && <div className="svr-err" role="alert">{err}</div>}
      {tapes.length === 0 && !busy && <div className="svr-muted">No recordings yet. Record a work tape or upload a demo — anyone with the room link can add one.</div>}
      {tapes.map((t) => (
        <div className="svr-tape" key={t.id} data-testid="tape">
          <div className="svr-meta">
            <span className={`svr-badge${t.kind === 'demo' ? ' demo' : ''}`}>{t.kind === 'demo' ? 'Demo' : 'Work tape'}</span>
            <strong style={{ color: 'inherit' }}>{t.file_name}</strong>
          </div>
          {t.url ? <audio controls preload="none" src={t.url} /> : <div className="svr-muted">Preparing…</div>}
          <div className="svr-meta">
            <span>{t.uploaded_by}</span>
            {t.duration_seconds ? <span>{fmtDur(t.duration_seconds)}</span> : null}
            {t.size_bytes ? <span>{fmtSize(t.size_bytes)}</span> : null}
            <span>{new Date(t.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
            {(canDeleteAny || t.uploaded_by === meName) && <button type="button" className="svr-btn sec sm" onClick={() => remove(t.id)}>Remove</button>}
          </div>
        </div>
      ))}
    </div>
  )
}
