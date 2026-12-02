import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'expo-router'
import { RoomApiError, openRoom, roomCall, roomOrMemberHex, type RoomSession } from '../../lib/room'
import { connectRoomSync, type RoomSyncConnection, type SyncStatus } from '../../lib/room/sync'
import { attachPersistence } from '../../lib/room/persist'
import { supabase } from '../../lib/supabase'
import RoomEditor from './RoomEditor.web'
import RoomSplits from './RoomSplits.web'
import RoomTapes from './RoomTapes.web'
import RoomShare from './RoomShare.web'
import { ROOM_CSS } from './roomStyles'

type Phase =
  | { k: 'loading' }
  | { k: 'join'; error?: string }
  | { k: 'blocked'; title: string; message: string }
  | { k: 'ready'; session: RoomSession; memberToken: string }

const unhex = (h: string) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
const lsGet = (k: string) => { try { return window.localStorage.getItem(k) } catch { return null } }
const lsSet = (k: string, v: string) => { try { window.localStorage.setItem(k, v) } catch { /* private mode */ } }
const lsDel = (k: string) => { try { window.localStorage.removeItem(k) } catch { /* ignore */ } }

function blockedFrom(e: unknown): Phase {
  const err = e as RoomApiError
  if (err?.code === 'closed') return { k: 'blocked', title: 'This room is closed', message: 'The owner closed this room. Ask them to reopen it or send a new link.' }
  if (err?.code === 'expired') return { k: 'blocked', title: 'This link has expired', message: 'Ask the owner for a fresh link.' }
  if (err?.code === 'invalid') return { k: 'blocked', title: 'This link is not valid', message: 'Check that you copied the whole link, or ask for a new one.' }
  return { k: 'blocked', title: 'Could not open the room', message: (err?.message ?? 'Something went wrong.') + ' Check your connection and reload.' }
}

export default function RoomScreen({ token }: { token: string }) {
  const embed = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('embed') === '1'
  const [phase, setPhase] = useState<Phase>({ k: 'loading' })

  const loadSession = useCallback(async (memberToken: string) => {
    const session = await roomCall<RoomSession>('session', { member_token: memberToken })
    setPhase({ k: 'ready', session, memberToken })
  }, [])

  useEffect(() => {
    let cancelled = false
    setPhase({ k: 'loading' })
    ;(async () => {
      try {
        if (token.startsWith('m.')) { await loadSession(token); return }
        const hex = roomOrMemberHex(token)
        if (!token.startsWith('i.') || !hex) { setPhase(blockedFrom(new RoomApiError('invalid', 404, 'invalid'))); return }
        const lsKey = `sv-room-member:${hex}`
        const stored = lsGet(lsKey)
        if (stored) {
          try { await loadSession(stored); return } catch (e) {
            if ((e as RoomApiError).code === 'closed' || (e as RoomApiError).code === 'expired') throw e
            lsDel(lsKey)
          }
        }
        // Signed-in SongVault users with access to this artist go straight in under their own name.
        const { data: s } = await supabase.auth.getSession()
        if (s.session) {
          try { const h = await openRoom(unhex(hex)); await loadSession(h.member_token); return } catch (e) {
            if ((e as RoomApiError).code === 'closed' || (e as RoomApiError).code === 'expired') throw e
          }
        }
        if (!cancelled) setPhase({ k: 'join' })
      } catch (e) {
        if (!cancelled) setPhase(blockedFrom(e))
      }
    })()
    return () => { cancelled = true }
  }, [token])

  const join = async (name: string) => {
    try {
      const r = await roomCall<{ member_token: string }>('join', { invite_token: token, name })
      const hex = roomOrMemberHex(token)
      if (hex) lsSet(`sv-room-member:${hex}`, r.member_token)
      lsSet('sv-room-name', name)
      await loadSession(r.member_token)
    } catch (e) {
      const err = e as RoomApiError
      if (err.code === 'closed' || err.code === 'expired' || err.code === 'invalid') setPhase(blockedFrom(e))
      else setPhase({ k: 'join', error: err.message })
    }
  }

  return (
    <div className="svr">
      <style>{ROOM_CSS}</style>
      {phase.k === 'loading' && <div className="svr-center"><div className="svr-muted">Opening room…</div></div>}
      {phase.k === 'join' && <JoinForm onJoin={join} error={phase.error} />}
      {phase.k === 'blocked' && <div className="svr-center"><div className="svr-panel"><h1>{phase.title}</h1><div className="svr-muted">{phase.message}</div></div></div>}
      {phase.k === 'ready' && <RoomView key={phase.memberToken} session={phase.session} memberToken={phase.memberToken} embed={embed} onBlocked={(m) => setPhase(m)} />}
    </div>
  )
}

function JoinForm({ onJoin, error }: { onJoin: (name: string) => Promise<void>; error?: string }) {
  const [name, setName] = useState(() => lsGet('sv-room-name') ?? '')
  const [busy, setBusy] = useState(false)
  return (
    <div className="svr-center">
      <form className="svr-panel" onSubmit={async (e) => { e.preventDefault(); if (!name.trim()) return; setBusy(true); await onJoin(name.trim()); setBusy(false) }}>
        <div className="svr-brand">SongVault</div>
        <h1>Join this write</h1>
        <div className="svr-muted">You're invited to a shared writing room. No account needed — just tell everyone who you are.</div>
        <input autoFocus aria-label="Your name" placeholder="Your name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        {error && <div className="svr-err" role="alert">{error}</div>}
        <button className="svr-btn" type="submit" disabled={busy || !name.trim()}>{busy ? 'Joining…' : 'Join room'}</button>
      </form>
    </div>
  )
}

function RoomView({ session, memberToken, embed, onBlocked }: { session: RoomSession; memberToken: string; embed: boolean; onBlocked: (p: Phase) => void }) {
  const router = useRouter()
  const [conn, setConn] = useState<RoomSyncConnection | null>(null)
  const [status, setStatus] = useState<SyncStatus>('connecting')
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved')
  const [tapes, setTapes] = useState(session.tapes)
  const [me, setMe] = useState(session.me)
  const [invite, setInvite] = useState(session.invite_token)
  const [sharing, setSharing] = useState(false)
  const [peers, setPeers] = useState<{ id: string; name: string; color: string }[]>([])
  const [editName, setEditName] = useState(false)
  const user = useMemo(() => ({ name: me.name, color: me.color }), [me.name, me.color])
  const userRef = useRef(user)
  userRef.current = user

  useEffect(() => {
    let alive = true
    let c: RoomSyncConnection | null = null
    let persist: ReturnType<typeof attachPersistence> | null = null
    let unStatus: (() => void) | null = null
    ;(async () => {
      try {
        c = await connectRoomSync({ session, memberToken })
        if (!alive) { c.destroy(); return }
        c.awareness.setLocalStateField('user', { ...userRef.current, memberId: session.me.id })
        persist = attachPersistence(c, memberToken, setSaveState)
        setStatus(c.getStatus())
        unStatus = c.onStatus(setStatus)
        setConn(c)
      } catch (e) {
        console.warn('[room] sync failed', e)
        if (alive) setStatus('offline')
      }
    })()
    return () => { alive = false; unStatus?.(); persist?.destroy(); c?.destroy() }
  }, [session, memberToken])

  // Presence list from awareness.
  useEffect(() => {
    if (!conn) return
    const update = () => {
      const seen = new Map<string, { id: string; name: string; color: string }>()
      conn.awareness.getStates().forEach((st: any) => {
        const u = st?.user
        if (u?.name) seen.set(u.memberId ?? u.name, { id: u.memberId ?? u.name, name: u.name, color: u.color })
      })
      setPeers([...seen.values()])
    }
    update()
    conn.awareness.on('change', update)
    return () => conn.awareness.off('change', update)
  }, [conn])

  useEffect(() => {
    conn?.awareness.setLocalStateField('user', { ...user, memberId: session.me.id })
  }, [conn, user.name, user.color])

  // Heartbeat + detect "room closed" while open.
  useEffect(() => {
    const t = setInterval(() => {
      roomCall('touch', { member_token: memberToken }).catch((e: RoomApiError) => {
        if (e.code === 'closed' || e.code === 'expired') onBlocked(blockedFrom(e))
      })
    }, 30000)
    return () => clearInterval(t)
  }, [memberToken])

  const rename = async (name: string) => {
    setEditName(false)
    const n = name.trim()
    if (!n || n === me.name) return
    try { await roomCall('rename', { member_token: memberToken, name: n }); setMe({ ...me, name: n }) } catch { /* keep old name */ }
  }

  return (
    <>
      <div className="svr-top">
        {!embed && (session.can_manage ? (
          <button type="button" className="svr-btn sec sm" onClick={() => (router.canGoBack() ? router.back() : router.replace('/'))}>← Back</button>
        ) : <span className="svr-brand">SongVault</span>)}
        <div className="svr-title" title={session.room.title}>{session.room.title}</div>
        <div className="svr-pres" aria-label="Who's here" data-testid="presence">
          {peers.map((p) => (
            <span className="svr-chip" key={p.id} data-testid="peer"><span className="svr-dot" style={{ background: p.color }} />{p.name}{p.id === session.me.id ? ' (you)' : ''}</span>
          ))}
        </div>
        <span className="svr-muted" data-testid="sync-status" title={`Sync: ${conn?.provider ?? '…'}`}>
          {status === 'connected' ? (saveState === 'saving' ? 'Saving…' : saveState === 'error' ? 'Save failed, retrying' : 'Live · saved') : status === 'connecting' ? 'Connecting…' : 'Offline — edits will sync'}
        </span>
        {editName ? (
          <input autoFocus style={{ width: 140 }} defaultValue={me.name} maxLength={60} aria-label="Your name" onBlur={(e) => rename(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
        ) : (
          <button type="button" className="svr-btn sec sm" onClick={() => setEditName(true)} title="Change your display name">{me.name} ✎</button>
        )}
        {session.can_manage && invite && <button type="button" className="svr-btn sm" onClick={() => setSharing(true)}>Share</button>}
      </div>
      <div className="svr-main">
        <div>
          <div className="svr-card">
            <h3>Lyrics &amp; notes</h3>
            {conn ? <RoomEditor conn={conn} user={user} /> : <div className="svr-body svr-muted">Connecting…</div>}
          </div>
        </div>
        <div>
          <div className="svr-card">
            <h3>Splits</h3>
            {conn ? <RoomSplits conn={conn} /> : <div className="svr-body svr-muted">Connecting…</div>}
          </div>
          <div className="svr-card">
            <h3>Work tapes &amp; demos</h3>
            <RoomTapes memberToken={memberToken} meName={me.name} tapes={tapes} onTapes={setTapes} canDeleteAny={session.can_manage} />
          </div>
        </div>
      </div>
      {sharing && invite && (
        <RoomShare
          memberToken={memberToken} title={session.room.title} inviteToken={invite} expiresAt={session.room.expires_at}
          onInviteToken={setInvite} onDismiss={() => setSharing(false)}
          onClosed={() => { setSharing(false); onBlocked({ k: 'blocked', title: 'Room closed', message: 'This room is closed. Reopen it from the write to let people back in.' }) }}
        />
      )}
    </>
  )
}
