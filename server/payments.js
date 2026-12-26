import crypto from 'node:crypto';
import { config } from './config.js';
import { deliveryRequest, readOrder, storeOrder } from './delivery.js';
import { createYapeOrder, findMercadoPagoOrder, getMercadoPagoOrder, MercadoPagoError } from './mercadopago.js';
import { isAdminUser } from './models/db.js';
import { buildLinks, deliverPaidOrder, publicOrder } from './orders.js';
import { findRemoteUser } from './supabase.js';
import { HttpError } from './util.js';

const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// Tope más alto que Yape permite configurar por operación.
const YAPE_MAX_AMOUNT = 2000;
// Mercado Pago rechaza S/ 1.00 con invalid_transaction_amount.
const YAPE_MIN_AMOUNT = 2;
// Si Mercado Pago no conoce el intento pasado este plazo, se permite otro cobro.
const LOST_ATTEMPT_MS = 10 * 60 * 1000;

const REJECTION_MESSAGES = {
  insufficient_amount: 'Yape rechazó el pago por saldo o límite diario. Revisa tu app y genera un código nuevo.',
  amount_limit_exceeded: 'El monto supera tu límite de Yape. Puedes ampliarlo en la app o pagar con el QR.',
  required_call_for_authorize: 'Tu banco no autorizó el pago. Comunícate con ellos o paga con el QR.',
  max_attempts_exceeded: 'Superaste los intentos permitidos por Yape. Espera un momento o paga con el QR.',
  bad_filled_card_data: 'El celular o el código no son correctos. Genera un código nuevo en Yape e intenta de nuevo.',
  high_risk: 'Mercado Pago rechazó el pago por seguridad. No repitas el intento: usa otro Yape o paga con el QR.',
  invalid_card_token: 'El código venció o ya se usó. Genera uno nuevo en Yape e intenta de nuevo.',
};
const DEFAULT_REJECTION = 'Yape no aprobó el pago. Genera un código nuevo e intenta otra vez, o paga con el QR.';

export function mercadoPagoOffer(user, order) {
  const { mode, publicKey } = config.mercadoPago;
  const allowed = mode === 'on' || (mode === 'admin' && isAdminUser(user));
  if (!allowed || order.status !== 'pending' || order.total < YAPE_MIN_AMOUNT || order.total > YAPE_MAX_AMOUNT) return null;
  return { publicKey };
}

const mapAttempt = (row) => ({
  id: row.id,
  orderId: row.order_id,
  mpOrderId: row.mp_order_id,
  amount: Number(row.amount),
  status: row.status,
  createdAt: row.created_at,
});

async function findAttempt(query) {
  const rows = await deliveryRequest('/rest/v1/payment_attempts', { query: { ...query, select: '*', limit: '1' } });
  return rows?.[0] ? mapAttempt(rows[0]) : null;
}

const openAttempt = (orderId) => findAttempt({ order_id: `eq.${orderId}`, status: 'eq.processing' });

function updateAttempt(id, body) {
  return deliveryRequest('/rest/v1/payment_attempts', { method: 'PATCH', query: { id: `eq.${id}` }, body });
}

function classify(mpOrder) {
  const payment = mpOrder.transactions?.payments?.[0] || {};
  const states = [mpOrder.status, payment.status];
  const detail = payment.status_detail || mpOrder.status_detail || null;
  if (states.includes('refunded') || states.includes('charged_back')) return { status: 'refunded', payment, detail };
  if (mpOrder.status === 'processed' && (!payment.status || payment.status === 'processed')) return { status: 'approved', payment, detail };
  if (['failed', 'canceled', 'cancelled', 'expired'].includes(mpOrder.status)) return { status: 'rejected', payment, detail };
  return { status: 'processing', payment, detail };
}

async function markPaid(attempt, operationCode) {
  // El aviso y la respuesta directa pueden llegar a la vez: solo uno entrega.
  for (let tries = 0; tries < 3; tries += 1) {
    const order = await readOrder(attempt.orderId);
    if (!order) throw new Error(`El pedido ${attempt.orderId} no existe.`);
    if (order.status === 'paid' || order.status === 'refunded') {
      if (order.operationCode !== operationCode) {
        console.error(`[mercadopago] Pedido ${order.code} ya estaba ${order.status}. Revisa y reembolsa el cobro ${operationCode}.`);
      }
      return;
    }
    const user = await findRemoteUser('id', order.userId);
    if (!user) throw new Error(`No existe el comprador del pedido ${order.code}.`);
    order.operationCode = operationCode;
    try {
      await deliverPaidOrder(user, order);
      return;
    } catch (error) {
      if (error.status !== 409) throw error;
    }
  }
  throw new Error(`No se pudo registrar el pago del pedido ${attempt.orderId}.`);
}

async function markRefunded(attempt, operationCode) {
  const order = await readOrder(attempt.orderId);
  if (order?.status !== 'paid' || order.operationCode !== operationCode) return;
  order.status = 'refunded';
  await storeOrder(order, 'paid');
}

async function settle(attempt, mpOrder) {
  const result = classify(mpOrder);
  const operationCode = String(result.payment.id || mpOrder.id);
  const sameCharge = mpOrder.external_reference === attempt.id
    && Number(mpOrder.total_amount) === attempt.amount
    && (!mpOrder.currency || mpOrder.currency === 'PEN');
  if (!sameCharge) {
    console.error(`[mercadopago] La order ${mpOrder.id} no coincide con el intento ${attempt.id}; no se entrega.`);
    return { status: 'processing', detail: 'mismatch' };
  }
  if (result.status === 'approved') await markPaid(attempt, operationCode);
  if (result.status === 'refunded') await markRefunded(attempt, operationCode);
  // Al final: si algo falló antes, el intento sigue abierto y se vuelve a revisar.
  await updateAttempt(attempt.id, { mp_order_id: mpOrder.id, status: result.status, status_detail: result.detail });
  return result;
}

async function reconcile(attempt) {
  try {
    const mpOrder = attempt.mpOrderId
      ? await getMercadoPagoOrder(attempt.mpOrderId)
      : await findMercadoPagoOrder(attempt.id, attempt.createdAt);
    if (mpOrder) return await settle(attempt, mpOrder);
    if (Date.now() - new Date(attempt.createdAt).getTime() > LOST_ATTEMPT_MS) {
      await updateAttempt(attempt.id, { status: 'rejected', status_detail: 'not_found' });
      return { status: 'rejected', detail: 'not_found' };
    }
  } catch (error) {
    console.error('[mercadopago] No se pudo revisar el cobro:', error.message);
  }
  return { status: 'processing' };
}

async function ownedOrder(user, orderId) {
  const order = UUID_RE.test(orderId) ? await readOrder(orderId) : null;
  if (!order || order.userId !== user.id) throw new HttpError(404, 'No encontramos este pedido.', 'ORDER_NOT_FOUND');
  return order;
}

function outcome(order, attemptStatus) {
  const paid = order.status === 'paid';
  return {
    order: publicOrder(order),
    links: paid ? buildLinks(order) : [],
    processing: !paid && attemptStatus === 'processing',
  };
}

export async function yapePaymentStatus(user, orderId) {
  let order = await ownedOrder(user, orderId);
  const attempt = await openAttempt(order.id);
  if (!attempt) return outcome(order, null);
  const result = await reconcile(attempt);
  order = await ownedOrder(user, orderId);
  return outcome(order, result.status);
}

export async function payWithYape(user, orderId, { token, phone, deviceId } = {}) {
  let order = await ownedOrder(user, orderId);
  if (order.status === 'paid') return outcome(order, null);

  const previous = await openAttempt(order.id);
  if (previous) {
    const result = await reconcile(previous);
    order = await ownedOrder(user, orderId);
    if (order.status === 'paid' || result.status === 'processing') return outcome(order, result.status);
  }

  if (!mercadoPagoOffer(user, order)) {
    throw new HttpError(409, 'Este pedido no se puede pagar con código de Yape.', 'YAPE_UNAVAILABLE');
  }
  if (order.expiresAt < Date.now()) {
    throw new HttpError(409, 'El tiempo para pagar terminó. Genera un pedido nuevo; no se hizo ningún cobro.', 'ORDER_EXPIRED');
  }
  if (typeof phone !== 'string' || !/^\d{9}$/.test(phone)) {
    throw new HttpError(400, 'Escribe los 9 dígitos de tu celular de Yape.', 'INVALID_PHONE');
  }
  if (typeof token !== 'string' || !/^[\w-]{8,128}$/.test(token)) {
    throw new HttpError(400, 'No pudimos leer tu código de Yape. Genera uno nuevo.', 'INVALID_TOKEN');
  }

  const attempt = { id: crypto.randomUUID(), orderId: order.id, amount: order.total, createdAt: new Date().toISOString() };
  try {
    await deliveryRequest('/rest/v1/payment_attempts', {
      method: 'POST',
      body: { id: attempt.id, order_id: order.id, amount: order.total, status: 'processing', created_at: attempt.createdAt },
    });
  } catch (error) {
    if (error.status === 409) return outcome(order, 'processing');
    throw error;
  }

  // Otro cobro pudo terminar entre la primera lectura y el registro del intento.
  order = await ownedOrder(user, orderId);
  if (order.status !== 'pending') {
    await updateAttempt(attempt.id, { status: 'rejected', status_detail: 'order_changed' });
    return outcome(order, null);
  }

  let result;
  try {
    const mpOrder = await createYapeOrder({
      attemptId: attempt.id,
      amount: order.total,
      token,
      phone,
      buyer: user,
      items: order.items,
      // Opcional: un bloqueador de anuncios puede impedir que exista.
      deviceId: typeof deviceId === 'string' && /^[\w.-]{8,512}$/.test(deviceId) ? deviceId : undefined,
    });
    result = await settle(attempt, mpOrder);
  } catch (error) {
    if (error instanceof MercadoPagoError && !error.uncertain) {
      console.error('[mercadopago] Cobro no procesado:', error.message);
      await updateAttempt(attempt.id, { status: 'rejected', status_detail: `http_${error.status}` });
      throw new HttpError(502, 'No pudimos procesar el pago. No se hizo ningún cobro; intenta de nuevo o paga con el QR.', 'YAPE_FAILED');
    }
    console.error('[mercadopago] Cobro por confirmar:', error.message);
    result = { status: 'processing' };
  }

  if (result.status === 'rejected') {
    throw new HttpError(402, REJECTION_MESSAGES[result.detail] || DEFAULT_REJECTION, 'YAPE_REJECTED');
  }
  return outcome(await ownedOrder(user, orderId), result.status);
}

export async function handleMercadoPagoNotice(mpOrderId) {
  let mpOrder;
  try {
    mpOrder = await getMercadoPagoOrder(mpOrderId);
  } catch (error) {
    // El simulador del panel envía identificadores que no existen.
    if (error.status === 404 || error.status === 400) return;
    throw error;
  }
  if (!UUID_RE.test(mpOrder.external_reference || '')) return;
  const attempt = await findAttempt({ id: `eq.${mpOrder.external_reference}` });
  if (attempt) await settle(attempt, mpOrder);
}
