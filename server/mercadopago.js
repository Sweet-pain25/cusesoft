import crypto from 'node:crypto';
import { config } from './config.js';

export class MercadoPagoError extends Error {
  // uncertain: no sabemos si Mercado Pago llegó a procesar el cobro.
  constructor(message, { status = 0, uncertain = false } = {}) {
    super(message);
    this.status = status;
    this.uncertain = uncertain;
  }
}

async function mpRequest(path, { method = 'GET', body, idempotencyKey, deviceId } = {}) {
  let response;
  let data;
  try {
    response = await fetch(config.mercadoPago.apiUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${config.mercadoPago.accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
        // Identifica el equipo del comprador para el control de seguridad de Mercado Pago.
        ...(deviceId ? { 'X-Meli-Session-Id': deviceId } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(config.mercadoPago.timeoutMs),
    });
    data = await response.json();
  } catch {
    throw new MercadoPagoError('Mercado Pago no respondió.', { status: response?.status, uncertain: true });
  }
  if (response.ok) return data;
  // Un pago rechazado puede llegar como error HTTP con la order dentro de "data".
  if (data?.data?.id && data.data.status) return data.data;
  const codes = (data?.errors || []).map((item) => item.code).filter(Boolean).join(', ');
  throw new MercadoPagoError(`Mercado Pago respondió ${response.status}${codes ? `: ${codes}` : ''}`, {
    status: response.status,
    uncertain: response.status >= 500 || response.status === 409,
  });
}

export async function createYapeOrder({ attemptId, amount, token, phone, buyer, items, deviceId }) {
  const total = amount.toFixed(2);
  const request = () => mpRequest('/v1/orders', {
    method: 'POST',
    idempotencyKey: attemptId,
    deviceId,
    body: {
      type: 'online',
      processing_mode: 'automatic',
      external_reference: attemptId,
      total_amount: total,
      payer: {
        email: buyer.email,
        ...(buyer.name ? { first_name: buyer.name } : {}),
        ...(buyer.lastName ? { last_name: buyer.lastName } : {}),
        phone: { area_code: '51', number: phone },
      },
      items: items.map((item) => ({ title: item.name, unit_price: item.price.toFixed(2), quantity: 1 })),
      transactions: { payments: [{ amount: total, payment_method: { id: 'yape', type: 'debit_card', token } }] },
    },
  });
  try {
    return await request();
  } catch (error) {
    if (!error.uncertain) throw error;
    // Misma clave de idempotencia: repetir la solicitud no genera otro cobro.
    return request();
  }
}

export function getMercadoPagoOrder(id) {
  return mpRequest(`/v1/orders/${encodeURIComponent(id)}`);
}

export async function findMercadoPagoOrder(attemptId, createdAt) {
  const begin = new Date(new Date(createdAt).getTime() - 60 * 60 * 1000).toISOString();
  const end = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const query = new URLSearchParams({ begin_date: begin, end_date: end, external_reference: attemptId });
  const result = await mpRequest(`/v1/orders?${query}`);
  return (result.data || []).find((item) => item.external_reference === attemptId) || null;
}

export function validWebhookSignature({ signature, requestId, dataId }) {
  const secret = config.mercadoPago.webhookSecret;
  if (!secret || typeof signature !== 'string') return false;
  const parts = Object.fromEntries(signature.split(',').map((part) => part.trim().split('=')));
  if (!/^\d+$/.test(parts.ts || '') || !/^[a-f0-9]{64}$/i.test(parts.v1 || '')) return false;
  const received = Buffer.from(parts.v1, 'hex');
  // La documentación pide el id en minúsculas y el SDK oficial lo usa tal como llega.
  return [dataId, dataId.toLowerCase()].some((id) => {
    const manifest = [id ? `id:${id};` : '', requestId ? `request-id:${requestId};` : '', `ts:${parts.ts};`].join('');
    return crypto.timingSafeEqual(crypto.createHmac('sha256', secret).update(manifest).digest(), received);
  });
}
