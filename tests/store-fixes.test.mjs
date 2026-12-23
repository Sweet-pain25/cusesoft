import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Arranca el servidor real contra un Supabase simulado; no usa red externa.
const uuid = () => crypto.randomUUID();
const hash = (password) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
};
const now = () => new Date().toISOString();
const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const user = (email, extra = {}) => ({ id: uuid(), email, name: email[0].toUpperCase(), last_name: 'Prueba', provider: 'email', password_hash: hash('secreta1'), role: 'customer', created_at: now(), ...extra });
const order = (owner, extra = {}) => ({ id: uuid(), code: `CS-${uuid().slice(0, 6)}`, user_id: owner.id, total: 10, status: 'pending', qr_payload: '', operation_code: null, receipt_path: null, created_at: ago(40), expires_at: ago(10), paid_at: null, items_snapshot: [{ productId: 'p1', name: 'P1', price: 10 }], ...extra });

async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => probe.once('listening', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startStore(t, { settings = {} } = {}) {
  const ana = user('ana@example.test');
  const beto = user('beto@example.test');
  const db = {
    users: [ana, beto],
    products: [{ id: 'p1', name: 'P1', category: 'C', price: 10, file_name: 'x.pdf', cover_path: null, is_active: true, sales: 0 }],
    orders: [order(ana, { status: 'paid', paid_at: now(), operation_code: 'ANA123' }), order(beto, { status: 'paid', paid_at: now(), operation_code: 'BETO12', total: 20 })],
    store_settings: [{ id: 1, store_name: 'CuseSoft', support_email: 's@example.test', yape_name: 'Y', yape_phone: '9', yape_qr_image: '', featured_ids: [], whatsapp_phone: '', whatsapp_message: '', ...settings }],
  };
  const uploads = [];
  const supabase = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, 'http://x');
    res.setHeader('content-type', 'application/json');
    if (url.pathname.startsWith('/storage/')) {
      uploads.push(url.pathname);
      return res.end(JSON.stringify({ url: '/object/upload/sign/x?token=t' }));
    }
    const table = db[url.pathname.split('/').pop()];
    let rows = table.filter((row) => [...url.searchParams].every(([key, value]) => !value.startsWith('eq.') || String(row[key]) === value.slice(3)));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    if (req.method === 'PATCH') rows.forEach((row) => Object.assign(row, body));
    if (req.method === 'POST') {
      const existing = table.find((row) => row.id === body.id);
      if (existing) Object.assign(existing, body); else table.push(body);
      rows = [existing || body];
    }
    return res.end(JSON.stringify(rows));
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => supabase.once('listening', resolve));

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/index.js', import.meta.url))], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_URL: base, NODE_ENV: 'production', SESSION_SECRET: 'x'.repeat(40), SUPABASE_URL: `http://127.0.0.1:${supabase.address().port}`, SUPABASE_SECRET_KEY: 'sb_secret_test', ADMIN_USER: 'jefe', ADMIN_PASSWORD: 'clave-de-prueba', ADMIN_TOKEN: '', RESEND_API_KEY: '', GOOGLE_CLIENT_ID: '' },
    stdio: 'ignore',
  });
  t.after(async () => {
    child.kill();
    supabase.closeAllConnections();
    await new Promise((resolve) => supabase.close(resolve));
  });

  const call = async (path, { method, body, headers = {}, raw } = {}) => {
    const response = await fetch(base + path, {
      method: method || (body || raw ? 'POST' : 'GET'),
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: raw || (body ? JSON.stringify(body) : undefined),
    });
    const text = await response.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* HTML */ }
    return { status: response.status, data, headers: response.headers };
  };
  for (let attempt = 0; ; attempt += 1) {
    try { await call('/api/health'); break; } catch (error) {
      if (attempt > 100) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const login = async (email) => {
    const response = await call('/api/auth/login', { body: { email, password: 'secreta1' } });
    assert.equal(response.status, 200);
    return { cookie: response.headers.get('set-cookie').split(';')[0] };
  };
  const adminLogin = async () => {
    const response = await call('/api/admin/login', { body: { username: 'jefe', password: 'clave-de-prueba' } });
    assert.equal(response.status, 200);
    return { 'x-admin-token': response.data.token };
  };
  return { db, uploads, call, login, adminLogin, ana, beto };
}

test('panel: WhatsApp, QR y subida de archivos funcionan solo con la clave de administrador', async (t) => {
  const { db, uploads, call, adminLogin } = await startStore(t);
  const admin = await adminLogin();
  assert.equal((await call('/api/admin/settings', { method: 'PATCH', headers: admin, body: { whatsappPhone: '51 987 654 321' } })).status, 200);
  assert.equal(db.store_settings[0].whatsapp_phone, '51987654321');
  assert.equal((await call('/api/config')).data.whatsapp.phone, '51987654321');

  assert.equal((await call('/api/admin/upload/file/authorize', { headers: admin, body: { fileName: 'a.zip', size: 100 } })).status, 200);

  const png = Buffer.from('89504e470d0a1a0a0000000000000000', 'hex');
  const qr = await call('/api/admin/upload/yape-qr', { headers: { ...admin, 'content-type': 'image/png' }, raw: png });
  assert.equal(qr.status, 201);
  assert.match(qr.data.path, /\/storage\/v1\/object\/public\/product-covers\/yape-qr\/.+\.png$/);
  assert(uploads.some((path) => path.includes('/yape-qr/')));
  assert.equal((await call('/api/admin/upload/yape-qr', { headers: { ...admin, 'content-type': 'image/svg+xml' }, raw: Buffer.from('<svg onload="x"></svg>') })).status, 400);
});

test('configuración: sin la migración de WhatsApp, lo demás se sigue guardando', async (t) => {
  const { db, call, adminLogin } = await startStore(t);
  delete db.store_settings[0].whatsapp_phone;
  delete db.store_settings[0].whatsapp_message;
  const admin = await adminLogin();
  assert.equal((await call('/api/admin/settings', { method: 'PATCH', headers: admin, body: { storeName: 'Nueva' } })).status, 200);
  assert.equal(db.store_settings[0].store_name, 'Nueva');
  assert.equal((await call('/api/admin/settings', { method: 'PATCH', headers: admin, body: { whatsappPhone: '51987654321' } })).status, 503);
});

test('el límite del acceso de administrador no depende del correo enviado', async (t) => {
  const { call } = await startStore(t);
  const statuses = [];
  for (let i = 0; i < 14; i += 1) statuses.push((await call('/api/admin/login', { body: { username: 'jefe', password: 'mala', email: `z${i}@example.test` } })).status);
  assert.deepEqual(statuses.slice(0, 12), Array(12).fill(401));
  assert.deepEqual(statuses.slice(12), [429, 429]);
});

test('precios: nunca se cobra un total distinto al mostrado', async (t) => {
  const { db, call, login } = await startStore(t);
  const ana = await login('ana@example.test');
  assert.equal((await call('/api/products')).data.products[0].price, 10);
  db.products[0].price = 99;
  const before = db.orders.length;
  const changed = await call('/api/orders', { headers: ana, body: { items: ['p1'], expectedTotal: 10 } });
  assert.equal(changed.status, 409);
  assert.equal(changed.data.code, 'PRICE_CHANGED');
  assert.equal(db.orders.length, before);
  assert.equal((await call('/api/products')).data.products[0].price, 99);
  assert.equal((await call('/api/orders', { headers: ana, body: { items: ['p1'], expectedTotal: 99 } })).data.order.total, 99);
});

test('panel: totales y compradores correctos con varias instancias', async (t) => {
  const { db, call, login, adminLogin } = await startStore(t);
  const admin = await adminLogin();
  await call('/api/orders', { headers: await login('ana@example.test') });
  const spent = Object.fromEntries((await call('/api/admin/users', { headers: admin })).data.users.map((item) => [item.email, item.totalSpent]));
  assert.deepEqual(spent, { 'ana@example.test': 10, 'beto@example.test': 20 });

  const carla = user('carla@example.test');
  db.users.push(carla);
  db.orders.push(order(carla, { code: 'CS-CARLA', status: 'verifying' }));
  const { orders } = (await call('/api/admin/orders', { headers: admin })).data;
  assert.equal(orders.find((item) => item.code === 'CS-CARLA').user.email, 'carla@example.test');
});

test('pagos tardíos: 24 horas para el comprobante, sin reabrir pedidos rechazados', async (t) => {
  const { db, call, login, adminLogin, ana } = await startStore(t);
  const late = order(ana, { status: 'expired', receipt_path: 'r.png' });
  const tooLate = order(ana, { status: 'expired', receipt_path: 'r.png', expires_at: ago(25 * 60) });
  const rejected = order(ana, { status: 'expired', receipt_path: 'r.png', operation_code: 'MALO12' });
  db.orders.push(late, tooLate, rejected);
  const session = await login('ana@example.test');
  const confirm = (item, operationCode) => call(`/api/orders/${item.id}/confirm`, { headers: session, body: { operationCode } });
  assert.equal((await call(`/api/orders/${late.id}`, { headers: session })).data.order.acceptsReceipt, true);
  assert.equal((await confirm(late, 'TARDE123')).data.pendingApproval, true);
  assert.equal(late.status, 'verifying');
  assert.equal((await confirm(tooLate, 'TARDE456')).status, 409);
  assert.equal((await confirm(rejected, 'TARDE789')).status, 409);

  const approved = await call(`/api/admin/orders/${tooLate.id}/approve`, { headers: await adminLogin(), body: {} });
  assert.equal(approved.status, 200);
  assert.equal(tooLate.status, 'paid');
});

test('páginas: Google Tag Manager permitido y sin scripts en línea', async (t) => {
  const { call } = await startStore(t);
  for (const path of ['/', '/admin', '/producto/p1']) {
    const page = await call(path);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /script-src [^;]*https:\/\/www\.googletagmanager\.com/);
    assert.match(page.data, /src="\/js\/analytics\.js"/);
    assert.doesNotMatch(page.data, /<script>/);
  }
  assert.equal((await call('/js/analytics.js')).status, 200);
});
