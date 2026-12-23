// CUSCUS Report Center - Cloudflare Worker + D1
const enc = new TextEncoder();
const MAX_PROOF = 1_500_000; // batas baris D1 adalah 2 MB
const TOKEN_DAYS = 30;

class Fail extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const need = (cond, msg, status = 400) => { if (!cond) throw new Fail(status, msg); };

// ---- validasi ----
const text = (v, label, max = 200, required = true) => {
  const s = String(v ?? '').trim();
  need(s || !required, `${label} wajib diisi.`);
  need(s.length <= max, `${label} terlalu panjang.`);
  return s;
};
// Untuk teks yang ditampilkan langsung di HTML
const safe = (v, label, max, required) => {
  const s = text(v, label, max, required);
  need(!/[<>"'`\\]/.test(s), `${label} tidak boleh memakai tanda < > " ' \` \\`);
  return s;
};
const ident = v => { const s = String(v ?? ''); need(/^[\w.-]{1,120}$/.test(s), 'ID tidak valid.'); return s; };
const date = v => { const s = String(v ?? ''); need(s === '' || /^\d{4}-\d{2}-\d{2}$/.test(s), 'Tanggal tidak valid.'); return s; };
const time = v => { const s = String(v ?? ''); need(s === '' || /^\d{2}:\d{2}$/.test(s), 'Jam tidak valid.'); return s; };
const link = v => {
  let u;
  try { u = new URL(String(v ?? '').trim()); } catch { throw new Fail(400, 'Link tidak valid.'); }
  need(u.protocol === 'https:' || u.protocol === 'http:', 'Link harus diawali http atau https.');
  need(u.href.length <= 1000, 'Link terlalu panjang.');
  return u.href.replace(/'/g, '%27');
};
const stamp = v => { const d = new Date(v || Date.now()); return isNaN(d) ? new Date().toISOString() : d.toISOString(); };
const newCode = () => [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, '0')).join('');

// ---- token ----
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function sign(env, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function makeToken(env, data) {
  const body = btoa(JSON.stringify({ ...data, exp: Date.now() + TOKEN_DAYS * 864e5 }));
  return body + '.' + await sign(env, body);
}
async function auth(req, env) {
  const [body, sig] = (req.headers.get('Authorization') || '').replace(/^Bearer /, '').split('.');
  need(body && sig && same(sig, await sign(env, body)), 'Silakan login.', 401);
  const u = JSON.parse(atob(body));
  need(u.exp > Date.now(), 'Sesi habis, silakan login lagi.', 401);
  if (u.role === 'creator') {
    const c = await env.DB.prepare('SELECT session_ver, is_active FROM creators WHERE id=?').bind(u.id).first();
    need(c && c.is_active && c.session_ver === u.ver, 'Silakan login ulang.', 401);
  }
  return u;
}
const adminOnly = u => need(u.role === 'admin', 'Khusus admin.', 403);
async function ownPackage(env, u, id) {
  const p = await env.DB.prepare('SELECT * FROM packages WHERE id=?').bind(ident(id)).first();
  need(p && (u.role === 'admin' || p.creator_id === u.id), 'Paket tidak ditemukan.', 404);
  return p;
}

// ---- handler ----
async function login(req, env) {
  const { username, password } = await req.json();
  const name = String(username ?? '').trim().replace(/^@/, '');
  const pass = String(password ?? '').trim();
  if (!name || name.toLowerCase() === 'admin') {
    need(same(await sign(env, 'pw:' + pass), await sign(env, 'pw:' + env.ADMIN_PASSWORD)), 'Password admin salah.', 401);
    return json({ role: 'admin', token: await makeToken(env, { role: 'admin' }) });
  }
  const c = await env.DB.prepare('SELECT * FROM creators WHERE username=? AND is_active=1').bind(name).first();
  need(c && same(c.code, pass.toLowerCase()), 'Username atau kode salah.', 401);
  return json({ role: 'creator', token: await makeToken(env, { role: 'creator', id: c.id, ver: c.session_ver }) });
}

async function getData(env, u) {
  const admin = u.role === 'admin';
  const q = (sql) => { const s = env.DB.prepare(sql); return admin ? s : s.bind(u.id); };
  const [creators, coop, packages, sessions, reports] = await env.DB.batch([
    q(`SELECT id, username, is_active${admin ? ', code' : ''} FROM creators ${admin ? '' : 'WHERE id=?'} ORDER BY created_at, username`),
    q(`SELECT * FROM cooperation ${admin ? '' : 'WHERE creator_id=?'}`),
    q(`SELECT * FROM packages ${admin ? '' : 'WHERE creator_id=?'} ORDER BY created_at`),
    q(`SELECT s.* FROM sessions s ${admin ? '' : 'JOIN packages p ON p.id=s.package_id WHERE p.creator_id=?'} ORDER BY s.package_id, s.seq`),
    q(`SELECT r.*, (pr.report_id IS NOT NULL) AS has_proof, p.creator_id FROM reports r
       JOIN packages p ON p.id=r.package_id LEFT JOIN proofs pr ON pr.report_id=r.id ${admin ? '' : 'WHERE p.creator_id=?'}`)
  ]);
  // Tag <img> tidak bisa mengirim header, jadi link gambar diberi tanda tangan sementara
  const exp = Math.ceil(Date.now() / 36e5 + 6) * 36e5;
  const rows = await Promise.all(reports.results.map(async r => ({
    ...r,
    proof: r.has_proof ? `/api/proof/${r.id}?exp=${exp}&sig=${await sign(env, `proof:${r.id}:${exp}`)}` : ''
  })));
  return json({
    role: u.role, me: u.id || null,
    creators: creators.results, cooperation: coop.results, packages: packages.results,
    sessions: sessions.results, reports: rows
  });
}

async function addCreator(req, env) {
  const b = await req.json();
  const username = safe(String(b.username ?? '').trim().replace(/^@/, ''), 'Username', 60);
  need(username.toLowerCase() !== 'admin', 'Username "admin" tidak bisa dipakai.');
  const id = crypto.randomUUID();
  const r = await env.DB.prepare('INSERT OR IGNORE INTO creators (id, username, code) VALUES (?,?,?)').bind(id, username, newCode()).run();
  need(r.meta.changes, 'Username sudah ada.', 409);
  return json({ id });
}

async function saveCooperation(req, env, creatorId) {
  const b = await req.json();
  const pics = (Array.isArray(b.pics) ? b.pics : []).slice(0, 20).map(x => text(x, 'PIC', 80));
  await env.DB.prepare(`INSERT INTO cooperation (creator_id, start_date, end_date, products, sow, pics) VALUES (?,?,?,?,?,?)
    ON CONFLICT(creator_id) DO UPDATE SET start_date=excluded.start_date, end_date=excluded.end_date,
    products=excluded.products, sow=excluded.sow, pics=excluded.pics`)
    .bind(ident(creatorId), date(b.start), date(b.end), text(b.products, 'Produk', 500, false), text(b.sow, 'SOW', 2000, false), JSON.stringify(pics)).run();
  return json({ ok: true });
}

async function addPackage(req, env) {
  const b = await req.json();
  const id = ident(b.id), creatorId = ident(b.creatorId);
  const kind = b.kind === 'video' ? 'video' : 'live';
  const name = safe(b.name, 'Nama paket', 120);
  const insert = env.DB.prepare(`INSERT OR IGNORE INTO packages
    (id, creator_id, kind, name, live_type, start_date, end_date, duration_minutes, video_count, platforms)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  if (kind === 'video') {
    const count = Math.trunc(Number(b.videoCount));
    need(count >= 1 && count <= 100, 'Jumlah video 1 sampai 100.');
    const platforms = (Array.isArray(b.platforms) ? b.platforms : []).slice(0, 10).map(p => safe(p, 'Platform', 30));
    need(platforms.length, 'Pilih minimal satu platform.');
    await insert.bind(id, creatorId, kind, name, null, date(b.start), date(b.end), null, count, JSON.stringify(platforms)).run();
  } else {
    const list = Array.isArray(b.sessions) ? b.sessions : [];
    need(list.length >= 1 && list.length <= 100, 'Jumlah sesi 1 sampai 100.');
    const rows = list.map((s, i) => ({ id: ident(s.id), seq: i + 1, date: date(s.date), time: time(s.time) }));
    need(rows.every(s => s.date && s.time), 'Lengkapi tanggal dan jam semua sesi.');
    const duration = Math.min(1440, Math.max(1, Math.trunc(Number(b.durationMinutes)) || 60));
    await env.DB.batch([
      insert.bind(id, creatorId, kind, name, safe(b.type || 'Mix', 'Jenis live', 30), date(b.start), date(b.end), duration, null, '[]'),
      env.DB.prepare(`INSERT OR IGNORE INTO sessions (id, package_id, seq, session_date, start_time)
        SELECT json_extract(value,'$.id'), ?1, json_extract(value,'$.seq'), json_extract(value,'$.date'), json_extract(value,'$.time')
        FROM json_each(?2)`).bind(id, JSON.stringify(rows))
    ]);
  }
  return json({ id });
}

const UPSERT_TAIL = `url=excluded.url, actual_start=excluded.actual_start, actual_end=excluded.actual_end,
  notes=excluded.notes, submitted_at=excluded.submitted_at`;

async function liveReport(req, env, u) {
  const form = await req.formData();
  const sessionId = ident(form.get('sessionId'));
  const s = await env.DB.prepare('SELECT package_id FROM sessions WHERE id=?').bind(sessionId).first();
  need(s, 'Sesi tidak ditemukan.', 404);
  const p = await ownPackage(env, u, s.package_id);
  const file = form.get('proof');
  const hasFile = file && typeof file !== 'string' && file.size > 0;
  need(hasFile || u.role === 'admin', 'Screenshot wajib diisi.');
  let bytes;
  if (hasFile) {
    need(file.size <= MAX_PROOF, 'Gambar masih terlalu besar.');
    need(['image/jpeg', 'image/png', 'image/webp'].includes(file.type), 'Format gambar harus JPG, PNG, atau WEBP.');
    bytes = await file.arrayBuffer();
  }
  const old = await env.DB.prepare('SELECT id FROM reports WHERE session_id=?').bind(sessionId).first();
  const id = old?.id || crypto.randomUUID();
  const submitted = u.role === 'admin' ? stamp(form.get('submittedAt')) : new Date().toISOString();
  const ops = [env.DB.prepare(`INSERT INTO reports (id, package_id, session_id, platform, url, actual_start, actual_end, notes, submitted_at)
    VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET ${UPSERT_TAIL}`)
    .bind(id, p.id, sessionId, p.live_type, link(form.get('url')), time(form.get('start')), time(form.get('end')), text(form.get('notes'), 'Catatan', 2000, false), submitted)];
  if (bytes) ops.push(env.DB.prepare('INSERT OR REPLACE INTO proofs (report_id, mime, data) VALUES (?,?,?)').bind(id, file.type, bytes));
  await env.DB.batch(ops);
  return json({ id });
}

async function videoReport(req, env, u) {
  const b = await req.json();
  const p = await ownPackage(env, u, b.packageId);
  const no = Math.trunc(Number(b.videoNo));
  need(p.kind === 'video' && no >= 1 && no <= p.video_count && JSON.parse(p.platforms).includes(b.platform), 'Tugas video tidak ditemukan.', 404);
  const submitted = u.role === 'admin' ? stamp(b.submittedAt) : new Date().toISOString();
  await env.DB.prepare(`INSERT INTO reports (id, package_id, video_no, platform, url, submitted_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(package_id, video_no, platform) DO UPDATE SET url=excluded.url, submitted_at=excluded.submitted_at`)
    .bind(crypto.randomUUID(), p.id, no, b.platform, link(b.url), submitted).run();
  return json({ ok: true });
}

async function proof(env, url, id) {
  const exp = Number(url.searchParams.get('exp'));
  const sig = url.searchParams.get('sig') || '';
  need(exp > Date.now() && same(sig, await sign(env, `proof:${id}:${exp}`)), 'Link gambar sudah kedaluwarsa.', 403);
  const row = await env.DB.prepare('SELECT mime, data FROM proofs WHERE report_id=?').bind(id).first();
  need(row, 'Gambar tidak ditemukan.', 404);
  return new Response(new Uint8Array(row.data), {
    headers: { 'Content-Type': row.mime, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' }
  });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      need(env.ADMIN_PASSWORD && env.SESSION_SECRET, 'ADMIN_PASSWORD / SESSION_SECRET belum diisi di Cloudflare.', 500);
      const [a, b, c] = url.pathname.slice(5).split('/');
      const m = req.method;
      if (a === 'login' && m === 'POST') return await login(req, env);
      if (a === 'proof' && m === 'GET') return await proof(env, url, ident(b));
      const u = await auth(req, env);
      if (a === 'data' && m === 'GET') return await getData(env, u);
      if (a === 'reports' && b === 'live' && m === 'POST') return await liveReport(req, env, u);
      if (a === 'reports' && b === 'video' && m === 'POST') return await videoReport(req, env, u);
      adminOnly(u);
      if (a === 'creators' && !b && m === 'POST') return await addCreator(req, env);
      if (a === 'creators' && c === 'code' && m === 'POST') {
        await env.DB.prepare('UPDATE creators SET code=?, session_ver=session_ver+1 WHERE id=?').bind(newCode(), ident(b)).run();
        return json({ ok: true });
      }
      if (a === 'cooperation' && m === 'PUT') return await saveCooperation(req, env, b);
      if (a === 'packages' && !b && m === 'POST') return await addPackage(req, env);
      if (a === 'packages' && b && m === 'DELETE') {
        await env.DB.prepare('DELETE FROM packages WHERE id=?').bind(ident(b)).run();
        return json({ ok: true });
      }
      throw new Fail(404, 'Tidak ditemukan.');
    } catch (e) {
      if (e instanceof Fail) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Terjadi kesalahan di server.' }, 500);
    }
  }
};
