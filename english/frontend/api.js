// 前端调用后端的唯一入口。
// 生产：同源 /api/...（Cloudflare Access 的 Cookie 自动带上）。
// 本地开发（127.0.0.1 且 ?dev=1）：在浏览器里直接运行同一份 Worker 代码，数据库是 dev_server.py 提供的 SQLite。
import { API_BASE, MODE } from './config.js';

const params = new URLSearchParams(location.search);
const isLocal = ['127.0.0.1', 'localhost'].includes(location.hostname);
export const DEV = isLocal && params.get('dev') === '1';
// 试用版：不登录，只有这一台设备上的一位家长
export const LOCAL = MODE === 'local';
const devEmail = LOCAL ? 'local@trial' : (params.get('as') || 'parent@example.test');

let devWorker = null;
async function devFetch(path, init) {
  if (!devWorker) {
    const { default: worker } = await import('../worker/src/index.js');
    const DB = LOCAL
      ? await (await import('./localdb.js')).makeLocalD1()
      : (await import('../dev/d1shim.js')).makeD1(params.get('db') || 'dev');
    devWorker = { worker, env: { DB, DEV_MODE: '1' } };
  }
  const headers = new Headers(init.headers || {});
  headers.set('X-Dev-Email', devEmail);
  const req = new Request('http://dev.local/api' + path, { ...init, headers });
  return devWorker.worker.fetch(req, devWorker.env);
}

export class ApiError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

export async function api(path, { method = 'GET', body } = {}) {
  const init = { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined };
  const res = (DEV || LOCAL) ? await devFetch(path, init) : await fetch(API_BASE + '/api' + path, { ...init, credentials: 'include' });
  let data = null;
  try { data = await res.json(); } catch { /* Access 登录页会返回 HTML */ }
  if (!res.ok || !data) throw new ApiError(res.status, (data && data.error) || 'network');
  return data;
}
