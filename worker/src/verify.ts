// 預約代號防幻覺：確認 LLM 萃取的代號真的逐字出現在原文裡。

// 代號常被空白、連字號、中黑點切開（例：ABC-123、ＡＢＣ　１２３）
const SEPARATORS = /[\s\-‐‑–—_/・.]+/gu

/** NFKC 會把全形英數轉成半形，日本的確認信很常見 */
export const normalizeCode = (value: string) => value.normalize('NFKC').replace(SEPARATORS, '').toUpperCase()

export function codeInText(code: string | null | undefined, text: string | null | undefined): boolean {
  if (!code || !text) return false
  const needle = normalizeCode(code)
  return needle.length >= 3 && normalizeCode(text).includes(needle)
}
