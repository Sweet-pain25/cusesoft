import { Router } from 'express';
import { validWebhookSignature } from '../mercadopago.js';
import { handleMercadoPagoNotice, payWithYape, yapePaymentStatus } from '../payments.js';
import { createRateLimiter, HttpError } from '../util.js';

export default function createPaymentRoutes({ requireAuth }) {
  const router = Router();
  const payLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 10, key: (req) => req.user.id });
  const statusLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 120, key: (req) => req.user.id });

  router.post('/api/orders/:id/yape', requireAuth, payLimiter, async (req, res) => {
    res.json(await payWithYape(req.user, req.params.id, req.body || {}));
  });

  router.get('/api/orders/:id/yape', requireAuth, statusLimiter, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await yapePaymentStatus(req.user, req.params.id));
  });

  router.post('/api/webhooks/mercadopago', async (req, res) => {
    const dataId = String(req.query['data.id'] || '');
    const valid = validWebhookSignature({
      signature: req.get('x-signature'),
      requestId: req.get('x-request-id'),
      dataId,
    });
    if (!valid) throw new HttpError(401, 'Firma no válida.', 'BAD_SIGNATURE');
    if (dataId && req.body?.type === 'order') await handleMercadoPagoNotice(dataId);
    res.json({ ok: true });
  });

  return router;
}
