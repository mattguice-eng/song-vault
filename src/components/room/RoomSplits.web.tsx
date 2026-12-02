import React, { useEffect, useState } from 'react'
import * as Y from 'yjs'
import { PRO_OPTIONS } from '../../utils/constants'
import type { RoomSyncConnection } from '../../lib/room/sync'

type Row = { id: string; name: string; pct: string; pro: string; ipi: string }

function readRows(arr: Y.Array<Y.Map<any>>): Row[] {
  return arr.toArray().map((m) => ({
    id: String(m.get('id') ?? ''), name: String(m.get('name') ?? ''), pct: String(m.get('pct') ?? ''),
    pro: String(m.get('pro') ?? ''), ipi: String(m.get('ipi') ?? ''),
  }))
}

/**
 * Fixed splits grid (writer, %, PRO, IPI) stored in the same Yjs document (array "splits"),
 * so it is real-time like the lyrics. Each cell is last-writer-wins.
 */
export default function RoomSplits({ conn }: { conn: RoomSyncConnection }) {
  const arr = conn.doc.getArray<Y.Map<any>>('splits')
  const [rows, setRows] = useState<Row[]>(() => readRows(arr))

  useEffect(() => {
    const sync = () => setRows(readRows(arr))
    sync()
    arr.observeDeep(sync)
    return () => arr.unobserveDeep(sync)
  }, [conn])

  const setCell = (id: string, key: keyof Row, value: string) => {
    const m = arr.toArray().find((x) => x.get('id') === id)
    if (m) m.set(key, value)
  }
  const addRow = () => {
    const m = new Y.Map<any>()
    m.set('id', crypto.randomUUID()); m.set('name', ''); m.set('pct', ''); m.set('pro', ''); m.set('ipi', '')
    arr.push([m])
  }
  const removeRow = (id: string) => {
    const idx = arr.toArray().findIndex((x) => x.get('id') === id)
    if (idx >= 0) arr.delete(idx, 1)
  }
  const evenSplit = () => {
    const n = arr.length
    if (!n) return
    const even = Math.floor((100 / n) * 100) / 100
    conn.doc.transact(() => {
      arr.toArray().forEach((m, i) => m.set('pct', String(i === 0 ? Math.round((100 - even * (n - 1)) * 100) / 100 : even)))
    })
  }

  const total = rows.reduce((t, r) => t + (parseFloat(r.pct) || 0), 0)
  const rounded = Math.round(total * 100) / 100
  const ok = Math.abs(rounded - 100) < 0.005

  return (
    <div>
      <div className="svr-body" style={{ paddingBottom: 4, overflowX: 'auto' }}>
        <table>
          <thead>
            <tr><th>Writer</th><th style={{ width: 62 }}>%</th><th style={{ width: 84 }}>PRO</th><th style={{ width: 96 }}>IPI</th><th style={{ width: 28 }} /></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><input aria-label="Writer name" value={r.name} placeholder="Writer name" onChange={(e) => setCell(r.id, 'name', e.target.value)} /></td>
                <td><input aria-label="Percent" inputMode="decimal" value={r.pct} placeholder="0" onChange={(e) => setCell(r.id, 'pct', e.target.value.replace(/[^0-9.]/g, '').slice(0, 6))} /></td>
                <td>
                  <select aria-label="PRO" value={r.pro} onChange={(e) => setCell(r.id, 'pro', e.target.value)}>
                    <option value="">—</option>
                    {PRO_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                </td>
                <td><input aria-label="IPI" inputMode="numeric" value={r.ipi} placeholder="optional" onChange={(e) => setCell(r.id, 'ipi', e.target.value.replace(/[^0-9]/g, '').slice(0, 11))} /></td>
                <td><button type="button" className="svr-tool" title="Remove writer" aria-label="Remove writer" onClick={() => removeRow(r.id)}>×</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="svr-row" style={{ marginTop: 8 }}>
          <button type="button" className="svr-btn sec sm" onClick={addRow}>+ Add writer</button>
          <button type="button" className="svr-btn sec sm" onClick={evenSplit}>Split evenly</button>
        </div>
      </div>
      <div className="svr-total">
        <span className="svr-muted">Total</span>
        <span className={ok ? 'svr-ok' : 'svr-warn'}>
          {rounded}% {ok ? '✓' : rounded < 100 ? `— ${Math.round((100 - rounded) * 100) / 100}% unassigned` : `— ${Math.round((rounded - 100) * 100) / 100}% over`}
        </span>
      </div>
    </div>
  )
}
