import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { Env } from './env'

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

/**
 * 驗證 Cloudflare Access 附上的 JWT（Cf-Access-Jwt-Assertion）。
 * Access 擋在前面是主要防線；這裡再驗一次，避免 Access 設定失誤或被繞過時資料外洩。
 * 沒有設定 ACCESS_TEAM_DOMAIN / ACCESS_AUD 時一律拒絕（fail closed）。
 */
export async function isAuthorized(req: Request, env: Env): Promise<boolean> {
  if (env.ALLOW_UNAUTHENTICATED === '1') return true
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return false
  const token = req.headers.get('Cf-Access-Jwt-Assertion')
  if (!token) return false

  const issuer = `https://${env.ACCESS_TEAM_DOMAIN.replace(/^https?:\/\//, '').replace(/\/$/, '')}`
  let jwks = jwksCache.get(issuer)
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))
    jwksCache.set(issuer, jwks)
  }
  try {
    await jwtVerify(token, jwks, { issuer, audience: env.ACCESS_AUD })
    return true
  } catch {
    return false
  }
}
