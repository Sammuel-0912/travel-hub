export interface Env {
  DB: D1Database
  ASSETS: Fetcher
  GEMINI_API_KEY?: string
  GEMINI_MODEL_TEXT?: string
  GEMINI_MODEL_VISION?: string
  /** 空字串停用備援 */
  GEMINI_MODEL_TEXT_FALLBACK?: string
  GEMINI_MODEL_VISION_FALLBACK?: string
  /** minimal / low / medium / high；空字串用模型預設 */
  GEMINI_THINKING_LEVEL?: string
  /** 例：myteam.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN?: string
  /** Access 應用程式的 Application Audience (AUD) Tag */
  ACCESS_AUD?: string
  /** 只給本機 wrangler dev 使用 */
  ALLOW_UNAUTHENTICATED?: string
  MAX_UPLOAD_MB?: string
}

export interface Settings {
  modelText: string
  modelVision: string
  fallbackText: string | null
  fallbackVision: string | null
  thinkingLevel: string | null
  maxUploadBytes: number
}

export function settingsFrom(env: Partial<Env>): Settings {
  return {
    modelText: env.GEMINI_MODEL_TEXT || 'gemini-3.5-flash-lite',
    modelVision: env.GEMINI_MODEL_VISION || 'gemini-3.5-flash',
    fallbackText: (env.GEMINI_MODEL_TEXT_FALLBACK ?? 'gemini-3.1-flash-lite') || null,
    fallbackVision: (env.GEMINI_MODEL_VISION_FALLBACK ?? 'gemini-3.5-flash-lite') || null,
    thinkingLevel: (env.GEMINI_THINKING_LEVEL ?? 'low') || null,
    maxUploadBytes: Number(env.MAX_UPLOAD_MB || 15) * 1024 * 1024,
  }
}
