import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Servidor real contra Supabase y Mercado Pago simulados; no usa red externa ni dinero.
const SECRET = 'clave-webhook';
const OUTCOMES = {
  111111111: ['processed', 'accredited'],
  111111113: ['failed', 'insufficient_amount'],
  111111114: ['failed', 'high_risk'],
  111111117: ['failed', 'bad_filled_card_data'],
};
const listen = async (server) => {
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${server.address().port}`;
};
const readJson = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
};
const person = (email, role = 'customer') => {
  const salt = crypto.randomBytes(16).toString('hex');
  return { id: crypto.randomUUID(), email, name: 'Ana', last_name: 'Prueba', provider: 'email', role, password_hash: `${salt}:${crypto.scryptSync('secreta1', salt, 64).toString('hex')}`, created_at: new Date().toISOString() };
};

async function startStore(t, { mode = 'on', webhookSecret = SECRET } = {}) {
  const db = {
    users: [person('ana@example.test'), person('beto@example.test'), person('jefa@example.test', 'admin')],
    products: [{ id: 'p1', name: 'P1', category: 'C', price: 9.9, file_name: 'x.pdf', cover_path: null, is_active: true, sales: 0 }],
    orders: [],
    payment_attempts: [],
    store_settings: [{ id: 1, store_name: 'CuseSoft', support_email: 's@example.test', yape_name: 'Y', yape_phone: '9', yape_qr_image: '', featured_ids: [], whatsapp_phone: '', whatsapp_message: '' }],
  };
  const supabase = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readJson(req);
    const name = url.pathname.split('/').pop();
    if (url.pathname.startsWith('/storage/')) return res.end('{}');
    const table = db[name];
    let rows = table.filter((row) => [...url.searchParams].every(([key, value]) => !value.startsWith('eq.') || String(row[key]) === value.slice(3)));
    if (req.method === 'PATCH') rows.forEach((row) => Object.assign(row, body));
    if (req.method === 'POST') {
      if (name === 'payment_attempts' && table.some((row) => row.order_id === body.order_id && row.status === 'processing')) {
        res.statusCode = 409;
        return res.end('{}');
      }
      table.push(body);
      rows = [body];
    }
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify(rows));
  });

  const mp = { orders: new Map(), keys: new Map(), requests: [], behavior: null };
  const mercadoPago = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readJson(req);
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.method === 'POST') {
      const key = req.headers['x-idempotency-key'];
      mp.requests.push({ body, key, auth: req.headers.authorization, device: req.headers['x-meli-session-id'] });
      let order = mp.orders.get(mp.keys.get(key));
      if (!order && mp.behavior !== 'lost') {
        const [status, detail] = OUTCOMES[body.payer.phone.number];
        order = { id: `ORD${crypto.randomUUID().slice(0, 8).toUpperCase()}`, status, status_detail: detail, external_reference: body.external_reference, total_amount: body.total_amount, currency: 'PEN', transactions: { payments: [{ id: `PAY${crypto.randomUUID().slice(0, 8).toUpperCase()}`, status, status_detail: detail }] } };
        mp.orders.set(order.id, order);
        mp.keys.set(key, order.id);
      }
      if (['timeout', 'lost'].includes(mp.behavior)) return send(500, {});
      if (mp.behavior === 'slow') await new Promise((resolve) => setTimeout(resolve, 300));
      if (mp.behavior === 'unauthorized') return send(401, { errors: [{ code: 'unauthorized' }] });
      return order.status === 'failed' ? send(402, { errors: [{ code: 'failed' }], data: order }) : send(201, order);
    }
    if (url.pathname === '/v1/orders') return send(200, { data: [...mp.orders.values()].filter((item) => item.external_reference === url.searchParams.get('external_reference')) });
    const order = mp.orders.get(url.pathname.split('/').pop());
    return order ? send(200, order) : send(404, {});
  });

  const supabaseUrl = await listen(supabase);
  const mpUrl = await listen(mercadoPago);
  const probe = net.createServer();
  const base = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/index.js', import.meta.url))], {
    env: { ...process.env, PORT: new URL(base).port, HOST: '127.0.0.1', APP_URL: base, NODE_ENV: 'production', SESSION_SECRET: 'x'.repeat(40), SUPABASE_URL: supabaseUrl, SUPABASE_SECRET_KEY: 'sb_secret_test', ADMIN_USER: '', ADMIN_PASSWORD: '', ADMIN_TOKEN: '', RESEND_API_KEY: '', GOOGLE_CLIENT_ID: '', MERCADOPAGO_MODE: mode, MERCADOPAGO_PUBLIC_KEY: 'APP_USR-publica', MERCADOPAGO_ACCESS_TOKEN: 'APP_USR-secreta', MERCADOPAGO_WEBHOOK_SECRET: webhookSecret, MERCADOPAGO_API_URL: mpUrl },
    stdio: 'ignore',
  });
  t.after(() => {
    child.kill();
    for (const server of [supabase, mercadoPago]) { server.closeAllConnections(); server.close(); }
  });

  const call = async (path, { method, body, headers = {} } = {}) => {
    const response = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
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
  const login = async (email) => ({ cookie: (await call('/api/auth/login', { body: { email, password: 'secreta1' } })).headers.get('set-cookie').split(';')[0] });
  const newOrder = async (headers) => (await call('/api/orders', { headers, body: { items: ['p1'], expectedTotal: 9.9 } })).data;
  const pay = (headers, id, phone = '111111111', extra = {}) => call(`/api/orders/${id}/yape`, { headers, body: { token: crypto.randomUUID(), phone, ...extra } });
  const notify = (id, { secret = SECRET, type = 'order' } = {}) => {
    const ts = String(Date.now());
    const v1 = crypto.createHmac('sha256', secret).update(`id:${id.toLowerCase()};request-id:req-1;ts:${ts};`).digest('hex');
    return call(`/api/webhooks/mercadopago?data.id=${id}&type=${type}`, { headers: { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': 'req-1' }, body: { type, data: { id } } });
  };
  return { db, mp, call, login, newOrder, pay, notify };
}

test('Yape: aprobado entrega al instante y cobra el total del pedido', async (t) => {
  const { db, mp, call, login, newOrder, pay } = await startStore(t);
  const ana = await login('ana@example.test');
  const created = await newOrder(ana);
  assert.deepEqual(created.mercadoPago, { publicKey: 'APP_USR-publica' });
  const paid = await pay(ana, created.order.id, '111111111', { amount: 1, total: 1 });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.order.status, 'paid');
  assert.equal(paid.data.links.length, 1);
  assert.equal(mp.requests[0].body.total_amount, '9.90');
  assert.equal(mp.requests[0].auth, 'Bearer APP_USR-secreta');
  assert.equal(db.payment_attempts[0].status, 'approved');
  assert.equal(db.products[0].sales, 1);

  assert.equal((await pay(ana, created.order.id)).data.order.status, 'paid');
  assert.equal(mp.requests.length, 1);
  const publicConfig = await call('/api/config');
  assert.equal(publicConfig.data.yapeCodeEnabled, true);
  assert.doesNotMatch(JSON.stringify(publicConfig.data), /APP_USR-secreta/);
  assert.match(publicConfig.headers.get('content-security-policy'), /script-src [^;]*sdk\.mercadopago\.com/);
});

test('Yape: envía los datos que usa el control de seguridad de Mercado Pago', async (t) => {
  const { mp, call, login, newOrder, pay } = await startStore(t);
  const ana = await login('ana@example.test');
  const deviceId = `armor.${'a1'.repeat(60)}.${'b2'.repeat(30)}`;
  const first = await newOrder(ana);
  await pay(ana, first.order.id, '111111113', { deviceId });
  assert.equal(mp.requests[0].device, deviceId);
  assert.deepEqual(mp.requests[0].body.payer, { email: 'ana@example.test', first_name: 'Ana', last_name: 'Prueba', phone: { area_code: '51', number: '111111113' } });
  assert.deepEqual(mp.requests[0].body.items, [{ title: 'P1', unit_price: '9.90', quantity: 1 }]);
  // Sin identificador, o con uno alterado, el pago sigue sin esa cabecera.
  assert.equal((await pay(ana, first.order.id, '111111111', { deviceId: 'malo\r\nX-Otro: 1' })).data.order.status, 'paid');
  assert.equal(mp.requests[1].device, undefined);

  const pages = await Promise.all([call('/'), call('/')]);
  const nonces = pages.map((page) => page.headers.get('content-security-policy').match(/'nonce-([^']+)'/)[1]);
  assert.notEqual(nonces[0], nonces[1]);
  assert.match(pages[0].headers.get('cache-control'), /private/);
  assert.ok(pages[0].data.includes(`<meta name="mp-nonce" content="${nonces[0]}">`));
});

test('Yape: rechazo claro y reintento con otro código', async (t) => {
  const { db, login, newOrder, pay } = await startStore(t);
  const ana = await login('ana@example.test');
  const { order } = await newOrder(ana);
  const rejected = await pay(ana, order.id, '111111113');
  assert.equal(rejected.status, 402);
  assert.match(rejected.data.error, /saldo/);
  assert.equal(db.orders[0].status, 'pending');
  assert.equal((await pay(ana, order.id)).data.order.status, 'paid');
  assert.deepEqual(db.payment_attempts.map((item) => item.status), ['rejected', 'approved']);
});

test('Yape: doble clic hace un solo cobro', async (t) => {
  const { db, mp, login, newOrder, pay } = await startStore(t);
  const ana = await login('ana@example.test');
  const { order } = await newOrder(ana);
  mp.behavior = 'slow';
  await Promise.all([pay(ana, order.id), pay(ana, order.id), pay(ana, order.id)]);
  assert.equal(mp.orders.size, 1);
  assert.equal(db.orders[0].status, 'paid');
  assert.equal(db.products[0].sales, 1);
});

test('Yape: si se corta la respuesta, no se cobra otra vez y se recupera', async (t) => {
  const { db, mp, call, login, newOrder, pay } = await startStore(t);
  const ana = await login('ana@example.test');
  const { order } = await newOrder(ana);
  mp.behavior = 'timeout';
  const pending = await pay(ana, order.id);
  assert.equal(pending.data.processing, true);
  assert.equal(mp.requests.length, 2);
  assert.equal(mp.requests[0].key, mp.requests[1].key);
  assert.equal(mp.orders.size, 1);
  assert.equal(db.orders[0].status, 'pending');
  mp.behavior = null;
  const recovered = await call(`/api/orders/${order.id}/yape`, { headers: ana });
  assert.equal(recovered.data.order.status, 'paid');
  assert.equal(recovered.data.links.length, 1);
});

test('Yape: un intento que nunca llegó se libera después de 10 minutos', async (t) => {
  const { db, mp, login, newOrder, pay } = await startStore(t);
  const ana = await login('ana@example.test');
  const { order } = await newOrder(ana);
  mp.behavior = 'lost';
  assert.equal((await pay(ana, order.id)).data.processing, true);
  mp.behavior = null;
  assert.equal((await pay(ana, order.id)).data.processing, true);
  db.payment_attempts[0].created_at = new Date(Date.now() - 11 * 60000).toISOString();
  assert.equal((await pay(ana, order.id)).data.order.status, 'paid');
  assert.equal(mp.orders.size, 1);
});

test('avisos: solo con firma válida, sin repetir la entrega, y el reembolso bloquea', async (t) => {
  const { db, mp, call, login, newOrder, pay, notify } = await startStore(t);
  const ana = await login('ana@example.test');
  const { order } = await newOrder(ana);
  mp.behavior = 'timeout';
  await pay(ana, order.id);
  const [mpOrder] = mp.orders.values();
  assert.equal((await notify(mpOrder.id, { secret: 'falsa' })).status, 401);
  assert.equal((await call(`/api/webhooks/mercadopago?data.id=${mpOrder.id}`, { body: { type: 'order' } })).status, 401);
  assert.equal(db.orders[0].status, 'pending');
  await Promise.all([notify(mpOrder.id), notify(mpOrder.id)]);
  assert.equal((await notify(mpOrder.id)).status, 200);
  assert.equal(db.orders[0].status, 'paid');
  assert.equal(db.products[0].sales, 1);
  assert.equal((await notify('ORDNOEXISTE')).status, 200);

  const { links } = (await call(`/api/orders/${order.id}`, { headers: ana })).data;
  mpOrder.status = 'refunded';
  await notify(mpOrder.id);
  assert.equal(db.orders[0].status, 'refunded');
  assert.equal((await fetch(links[0].downloadUrl)).status, 403);
});

test('avisos: un monto distinto no entrega el pedido', async (t) => {
  const { db, mp, login, newOrder, pay, notify } = await startStore(t);
  const ana = await login('ana@example.test');
  const { order } = await newOrder(ana);
  mp.behavior = 'timeout';
  await pay(ana, order.id);
  const [mpOrder] = mp.orders.values();
  mpOrder.total_amount = '1.00';
  await notify(mpOrder.id);
  assert.equal(db.orders[0].status, 'pending');
});

test('Yape: pedidos ajenos, vencidos o datos inválidos no llegan a Mercado Pago', async (t) => {
  const { db, mp, login, newOrder, pay } = await startStore(t);
  const ana = await login('ana@example.test');
  const { order } = await newOrder(ana);
  assert.equal((await pay({}, order.id)).status, 401);
  assert.equal((await pay(await login('beto@example.test'), order.id)).status, 404);
  assert.equal((await pay(ana, order.id, '12345')).status, 400);
  assert.equal((await pay(ana, order.id, '111111111', { token: '' })).status, 400);
  db.orders[0].expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await pay(ana, order.id)).data.code, 'ORDER_EXPIRED');
  assert.equal(mp.requests.length, 0);
});

test('Yape: credenciales inválidas liberan el pedido y avisan que no hubo cobro', async (t) => {
  const { db, mp, login, newOrder, pay } = await startStore(t);
  const ana = await login('ana@example.test');
  const { order } = await newOrder(ana);
  mp.behavior = 'unauthorized';
  const failed = await pay(ana, order.id);
  assert.equal(failed.status, 502);
  assert.equal(failed.data.code, 'YAPE_FAILED');
  assert.equal(db.payment_attempts[0].status, 'rejected');
});

test('modos: oculto en off, solo administradores en admin y sin clave de avisos', async (t) => {
  const off = await startStore(t, { mode: 'off' });
  const ana = await off.login('ana@example.test');
  const created = await off.newOrder(ana);
  assert.equal(created.mercadoPago, null);
  assert.equal((await off.pay(ana, created.order.id)).status, 409);
  assert.doesNotMatch((await off.call('/api/config')).headers.get('content-security-policy'), /mercadopago/);

  for (const options of [{ mode: 'admin' }, { mode: 'on', webhookSecret: '' }]) {
    const store = await startStore(t, options);
    assert.equal((await store.newOrder(await store.login('ana@example.test'))).mercadoPago, null);
    assert((await store.newOrder(await store.login('jefa@example.test'))).mercadoPago);
    assert.equal((await store.call('/api/config')).data.yapeCodeEnabled, false);
  }
});

test('Yape: el rechazo por seguridad se explica y S/ 1.00 solo ofrece el QR', async (t) => {
  const { db, login, newOrder, pay } = await startStore(t);
  const ana = await login('ana@example.test');
  const { order } = await newOrder(ana);
  assert.match((await pay(ana, order.id, '111111114')).data.error, /seguridad/);
  db.orders[0].total = 1;
  assert.equal((await pay(ana, order.id)).data.code, 'YAPE_UNAVAILABLE');
});
