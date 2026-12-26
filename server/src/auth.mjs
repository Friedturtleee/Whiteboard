const ALLOWED_ORIGIN_SEPARATOR = /\s*,\s*/;
/** 25 characters of Crockford's Base32: 125 random bits from the browser (js/network/CloudIdentity.js). */
const SYNC_CODE = /^[0-9A-HJKMNP-TV-Z]{25}$/;

export function getAllowedOrigins(env) {
  const raw = typeof env?.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS.trim() : '';
  return new Set(raw ? raw.split(ALLOWED_ORIGIN_SEPARATOR).filter(Boolean) : []);
}

export function hex(bytes) {
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Who sent this request, or null. There are no accounts: whoever knows a sync code owns the boards saved with it.
 * The code itself is never stored. No secret goes into the hash, so replacing the server's secret loses nobody's boards.
 */
export async function getUserId(request) {
  const code = (request.headers.get('Authorization') || '').match(/^Bearer\s+(\S+)$/i)?.[1] || '';
  if (!SYNC_CODE.test(code)) return null;
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`whiteboard-user:${code}`)));
}

export function isAllowedOrigin(origin, env) {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin) return false;
  } catch {
    return false;
  }
  return getAllowedOrigins(env).has(origin);
}

export function getRoomId(pathname) {
  const match = pathname.match(/^\/([a-f0-9]{32})$/i);
  return match?.[1]?.toLowerCase() ?? null;
}
