// 身份识别：生产环境只认 Cloudflare Access 签发的 JWT；开发模式才认 X-Dev-Email。

let certCache = { at: 0, keys: [] };

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

function b64urlToJson(s) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));
}

async function getKeys(teamDomain, nowMs) {
  if (nowMs - certCache.at < 3600 * 1000 && certCache.keys.length) return certCache.keys;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error('certs_fetch_failed');
  const body = await res.json();
  certCache = { at: nowMs, keys: body.keys || [] };
  return certCache.keys;
}

export async function verifyAccessJwt(token, env, nowMs = Date.now()) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const header = b64urlToJson(h);
  const payload = b64urlToJson(p);
  if (header.alg !== 'RS256') return null;
  const keys = await getKeys(env.ACCESS_TEAM_DOMAIN, nowMs);
  const jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) return null;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
  if (!payload.exp || payload.exp * 1000 < nowMs) return null;
  return payload;
}

function cookie(request, name) {
  const c = request.headers.get('Cookie') || '';
  const m = c.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}

export async function identify(request, env) {
  let email = null;
  if (env.DEV_MODE === '1') {
    email = request.headers.get('X-Dev-Email');
  } else {
    if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null;   // 没配好 Access 就一律拒绝
    const token = request.headers.get('Cf-Access-Jwt-Assertion') || cookie(request, 'CF_Authorization');
    if (!token) return null;
    try {
      const payload = await verifyAccessJwt(token, env);
      email = payload && payload.email;
    } catch {
      return null;
    }
  }
  if (!email) return null;
  email = email.trim().toLowerCase();
  // 第二道防线：只放行名单内的邮箱（Access 策略之外再校验一次）
  if (env.ALLOWED_EMAILS) {
    const allowed = env.ALLOWED_EMAILS.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    if (!allowed.includes(email)) return null;
  }
  return email;
}
