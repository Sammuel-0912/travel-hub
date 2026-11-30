import { useRef, useState } from 'react'
import { api } from '../api'
import { compressImage, formatBytes } from '../image'
import type { MenuItem } from '../types'

type Status = 'idle' | 'compressing' | 'analyzing' | 'done'

export function Menu() {
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState<string | null>(null)
  const [status, setStatus] = useState<Status>('idle')
  const [info, setInfo] = useState('')
  const [rules, setRules] = useState<string[]>([])
  const [items, setItems] = useState<MenuItem[]>([])
  const [suggestion, setSuggestion] = useState('')
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    setRules([])
    setItems([])
    setSuggestion('')
    setError(null)
    setStatus('compressing')
    const blob = await compressImage(file)
    if (preview) URL.revokeObjectURL(preview)
    setPreview(URL.createObjectURL(blob))
    setInfo(`${formatBytes(file.size)} → ${formatBytes(blob.size)}`)
    setStatus('analyzing')
    try {
      for await (const line of api.menu(blob, note)) {
        if (line.type === 'rule') setRules((r) => [...r, line.text])
        else if (line.type === 'item') setItems((r) => [...r, line])
        else if (line.type === 'suggestion') setSuggestion(line.text)
        else if (line.type === 'error') setError(line.message)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setStatus('done')
      if (input.current) input.current.value = ''
    }
  }

  // 依出現順序分組
  const groups = new Map<string, MenuItem[]>()
  for (const it of items) {
    if (!groups.has(it.category)) groups.set(it.category, [])
    groups.get(it.category)!.push(it)
  }

  return (
    <div className="page">
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="需求：3人、不吃生食、想喝在地酒…（選填）" />
      <label className="camera">
        📷 拍菜單 / 選照片
        <input ref={input} type="file" accept="image/*" capture="environment" hidden onChange={(e) => handleFile(e.target.files?.[0])} />
      </label>

      {preview && <img className="menu-preview" src={preview} alt="菜單" />}
      {status !== 'idle' && (
        <p className="status">
          {status === 'compressing' ? '壓縮中…' : status === 'analyzing' ? `解析中…（已上傳 ${info}）` : `完成 · ${info}`}
        </p>
      )}
      {error && <p className="error">{error}</p>}

      {rules.length > 0 && (
        <div className="rules">
          <h3>⚠ 點餐規則</h3>
          <ul>{rules.map((r, i) => <li key={i}>{r}</li>)}</ul>
        </div>
      )}

      {[...groups].map(([cat, list]) => (
        <section key={cat} className="menu-group">
          <h3>{cat}</h3>
          {list.map((it, i) => (
            <div key={i} className="menu-item">
              <div className="menu-item-head">
                <span className="menu-name">
                  {it.is_recommended && '⭐ '}
                  {it.translated_name}
                </span>
                {it.price && (
                  <span className="menu-price">
                    {it.price}
                    {it.tax && <small> {it.tax}</small>}
                  </span>
                )}
              </div>
              <div className="menu-orig">{it.original_name}</div>
              {it.description && <p className="menu-desc">{it.description}</p>}
              {it.dietary.length > 0 && (
                <div className="tags">{it.dietary.map((d) => <span key={d} className="tag">{d}</span>)}</div>
              )}
            </div>
          ))}
        </section>
      ))}

      {suggestion && (
        <div className="suggestion">
          <h3>💡 點餐建議</h3>
          <p>{suggestion}</p>
        </div>
      )}
    </div>
  )
}
