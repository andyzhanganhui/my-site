// 试用版用的本地数据库：sql.js（浏览器里的 SQLite），对外提供和 Cloudflare D1 一样的接口。
// 数据只存在这台设备的浏览器里（IndexedDB），不上传任何地方。
// 只在 config.js 的 MODE='local' 时加载；正式版（Cloudflare）不会用到。

const IDB_NAME = 'english-daily';
const IDB_STORE = 'db';
const IDB_KEY = 'main';

function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(IDB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(IDB_STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbGet() {
  const d = await idb();
  return new Promise((resolve, reject) => {
    const r = d.transaction(IDB_STORE).objectStore(IDB_STORE).get(IDB_KEY);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => reject(r.error);
  });
}
async function idbPut(bytes) {
  const d = await idb();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(bytes, IDB_KEY);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('无法加载 ' + src));
    document.head.appendChild(s);
  });
}

// base：sql.js、schema.sql、seed.sql 所在位置（相对当前页面）
export async function makeLocalD1({ vendor = 'vendor/', schema = '../worker/schema.sql', seed = '../worker/seed.sql' } = {}) {
  if (!window.initSqlJs) await loadScript(vendor + 'sql-wasm.js');
  const SQL = await window.initSqlJs({ locateFile: f => vendor + f });
  const saved = await idbGet();
  let db;
  if (saved) {
    db = new SQL.Database(saved);
  } else {
    db = new SQL.Database();
    const [s1, s2] = await Promise.all([schema, seed].map(u => fetch(u).then(r => {
      if (!r.ok) throw new Error('无法加载 ' + u);
      return r.text();
    })));
    db.exec(s1);
    db.exec(s2);
    await idbPut(db.export());
  }
  db.exec('PRAGMA foreign_keys = ON');

  // 每次写入后保存；连续写入合并成一次
  let saving = null;
  const persist = () => {
    if (!saving) saving = Promise.resolve().then(async () => { saving = null; await idbPut(db.export()); });
    return saving;
  };

  const exec = (sql, params) => {
    const st = db.prepare(sql);
    try {
      st.bind(params.map(v => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v)));
      const rows = [];
      while (st.step()) rows.push(st.getAsObject());
      return rows;
    } finally {
      st.free();
    }
  };
  const isWrite = sql => !/^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql);
  const meta = () => ({
    changes: db.getRowsModified(),
    last_row_id: exec('SELECT last_insert_rowid() AS id', [])[0].id,
  });

  const stmt = (sql, params = []) => ({
    sql, params,
    bind: (...a) => stmt(sql, a),
    async first(col) {
      const row = exec(sql, params)[0] ?? null;
      if (isWrite(sql)) await persist();
      return col && row ? row[col] : row;
    },
    async all() {
      const results = exec(sql, params);
      const m = meta();
      if (isWrite(sql)) await persist();
      return { results, success: true, meta: m };
    },
    async run() {
      const results = exec(sql, params);
      const m = meta();
      if (isWrite(sql)) await persist();
      return { results, success: true, meta: m };
    },
  });

  return {
    prepare: sql => stmt(sql),
    async batch(list) {
      // D1 的 batch 是一个事务：要么全成，要么全不成
      db.exec('BEGIN');
      const out = [];
      try {
        for (const s of list) { out.push({ results: exec(s.sql, s.params), success: true, meta: meta() }); }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      await persist();
      return out;
    },
    exportBytes: () => db.export(),
    async importBytes(bytes) {
      db.close();
      db = new SQL.Database(bytes);
      db.exec('PRAGMA foreign_keys = ON');
      await idbPut(db.export());
    },
  };
}
