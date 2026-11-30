import { useState } from 'react'
import { Ask } from './components/Ask'
import { Ingest } from './components/Ingest'
import { Menu } from './components/Menu'
import { Settings } from './components/Settings'
import { Timeline } from './components/Timeline'
import { useTripData } from './useTripData'

const TABS = [
  { id: 'timeline', label: '行程', icon: '🗓️' },
  { id: 'ask', label: '問', icon: '💬' },
  { id: 'menu', label: '菜單', icon: '🍱' },
  { id: 'ingest', label: '匯入', icon: '📥' },
  { id: 'settings', label: '設定', icon: '⚙️' },
] as const
type Tab = (typeof TABS)[number]['id']

export default function App() {
  const data = useTripData()
  const { trip, events, syncing, syncError, syncedAt, sync } = data
  // 一律從「行程」開始：旅程資料是非同步從快取讀出的，第一次 render 時還拿不到
  const [tab, setTab] = useState<Tab>('timeline')

  const status = syncing
    ? '同步中…'
    : syncError
      ? `離線${syncedAt ? ` · ${new Date(syncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`
      : '已同步'

  const needsTrip = (
    <div className="empty">
      <p>{syncing ? '載入中…' : '還沒有旅程。'}</p>
      {!syncing && (
        <button className="primary" onClick={() => setTab('settings')}>
          建立旅程
        </button>
      )}
    </div>
  )

  return (
    <div className="app">
      <header className="header">
        <h1>{trip?.name ?? 'Travel Hub'}</h1>
        <button className={`sync ${syncError ? 'sync-offline' : ''}`} onClick={sync} title={syncError ?? ''}>
          {status}
        </button>
      </header>

      <main className="content">
        {tab === 'timeline' && (trip ? <Timeline trip={trip} events={events} onChanged={sync} /> : needsTrip)}
        {tab === 'ask' && (trip ? <Ask trip={trip} /> : needsTrip)}
        {tab === 'menu' && <Menu />}
        {tab === 'ingest' && (trip ? <Ingest trip={trip} onIngested={sync} /> : needsTrip)}
        {tab === 'settings' && <Settings {...data} />}
      </main>

      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
            <span>{t.icon}</span>
            {t.label}
          </button>
        ))}
      </nav>
    </div>
  )
}
