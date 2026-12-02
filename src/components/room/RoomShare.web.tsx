import React, { useState } from 'react'
import { roomCall, roomUrl } from '../../lib/room'

interface Props {
  memberToken: string
  title: string
  inviteToken: string
  expiresAt: string
  onInviteToken: (t: string) => void
  onClosed: () => void
  onDismiss: () => void
}

/** Share link, new link (revokes the old one for people who haven't joined), and close room. Members only. */
export default function RoomShare({ memberToken, title, inviteToken, expiresAt, onInviteToken, onClosed, onDismiss }: Props) {
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const url = roomUrl(inviteToken)
  const msg = `Join our write "${title}" on SongVault — no account needed, just type your name: ${url}`

  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1800) } catch { window.prompt('Copy this link', url) }
  }
  const share = async () => {
    const nav: any = navigator
    if (nav.share) { try { await nav.share({ title: `SongVault: ${title}`, text: msg, url }) } catch { /* cancelled */ } } else await copy()
  }
  const newLink = async () => {
    if (!window.confirm('Make a new link? The old link will stop working for anyone who has not opened it yet. People already in the room stay in.')) return
    setBusy(true); setErr(null)
    try { const r = await roomCall<{ invite_token: string }>('member_new_link', { member_token: memberToken }); onInviteToken(r.invite_token) } catch (e: any) { setErr(e?.message ?? 'Failed') }
    setBusy(false)
  }
  const close = async () => {
    if (!window.confirm('Close this room for everyone? Nobody (including you) can open it until you reopen it from the write.')) return
    setBusy(true); setErr(null)
    try { await roomCall('member_close', { member_token: memberToken }); onClosed() } catch (e: any) { setErr(e?.message ?? 'Failed') }
    setBusy(false)
  }

  return (
    <div className="svr-modal-bg" onClick={onDismiss} role="dialog" aria-modal="true" aria-label="Share room">
      <div className="svr-panel" onClick={(e) => e.stopPropagation()}>
        <h1>Invite to this write</h1>
        <div className="svr-muted">Anyone with this link can join with just a name, edit the lyrics and splits, and add recordings. It expires {new Date(expiresAt).toLocaleDateString()}.</div>
        <input readOnly value={url} aria-label="Room link" onFocus={(e) => e.currentTarget.select()} />
        <div className="svr-row">
          <button type="button" className="svr-btn" onClick={copy}>{copied ? 'Copied ✓' : 'Copy link'}</button>
          <button type="button" className="svr-btn sec" onClick={share}>Share…</button>
          <a className="svr-btn sec" style={{ textDecoration: 'none' }} href={`sms:?&body=${encodeURIComponent(msg)}`}>Text</a>
          <a className="svr-btn sec" style={{ textDecoration: 'none' }} href={`mailto:?subject=${encodeURIComponent(`Join our write: ${title}`)}&body=${encodeURIComponent(msg)}`}>Email</a>
        </div>
        <div className="svr-muted">Anyone with the link can also upload a demo here, so a producer can send one without an account.</div>
        {err && <div className="svr-err">{err}</div>}
        <div className="svr-row" style={{ justifyContent: 'space-between', borderTop: '1px solid #252B45', paddingTop: 12 }}>
          <button type="button" className="svr-btn sec sm" disabled={busy} onClick={newLink}>Get a new link</button>
          <button type="button" className="svr-btn danger sm" disabled={busy} onClick={close}>Close room</button>
        </div>
        <button type="button" className="svr-btn sec" onClick={onDismiss}>Done</button>
      </div>
    </div>
  )
}
