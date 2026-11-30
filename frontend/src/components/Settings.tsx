import { useState } from 'react'
import { api, getToken, setToken } from '../api'
import type { Trip } from '../types'

const ZONES = ['Asia/Tokyo', 'Asia/Seoul', 'Asia/Taipei', 'Asia/Hong_Kong', 'Asia/Bangkok', 'Asia/Singapore', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles']

interface Props {
  trips: Trip[]
  tripId: number | null
  setTripId: (id: number | null) => void
  syncedAt: string | null
  sync: () => Promise<void>
}

export function Settings({ trips, tripId, setTripId, syncedAt, sync }: Props) {
  const [name, setName] = useState('')
  const [tz, setTz] = useState('Asia/Tokyo')
  const [token, setTokenState] = useState(getToken)
  const [msg, setMsg] = useState<string | null>(null)

  const create = async () => {
    try {
      const trip = await api.createTrip(name.trim(), tz)
      setName('')
      setTripId(trip.id)
      await sync()
      setMsg(`已建立「${trip.name}」`)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="page settings">
      <section>
        <h3>目前旅程</h3>
        {trips.length ? (
          <select value={tripId ?? ''} onChange={(e) => setTripId(Number(e.target.value))}>
            {trips.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}（{t.timezone}）
              </option>
            ))}
          </select>
        ) : (
          <p className="hint">還沒有旅程，先在下方建立一個。</p>
        )}
      </section>

      <section>
        <h3>新增旅程</h3>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：2026 冬 關西" />
        <input value={tz} onChange={(e) => setTz(e.target.value)} list="zones" placeholder="時區" />
        <datalist id="zones">{ZONES.map((z) => <option key={z} value={z} />)}</datalist>
        <button className="primary" disabled={!name.trim()} onClick={create}>建立</button>
      </section>

      <section>
        <h3>存取 Token</h3>
        <p className="hint">伺服器有設定 APP_TOKEN 時才需要填。</p>
        <input value={token} onChange={(e) => setTokenState(e.target.value)} type="password" autoComplete="off" />
        <button
          onClick={async () => {
            setToken(token.trim())
            await sync()
            setMsg('Token 已儲存')
          }}
        >
          儲存並同步
        </button>
      </section>

      <section>
        <h3>離線資料</h3>
        <p className="hint">上次同步：{syncedAt ? new Date(syncedAt).toLocaleString() : '從未'}</p>
        <button onClick={sync}>立即同步</button>
      </section>

      {msg && <p className="status">{msg}</p>}
    </div>
  )
}
