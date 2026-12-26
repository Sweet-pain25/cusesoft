import { tutorialMarkup } from './tutorial.js';
import { api } from './api.js';
import { openAuth } from './auth.js';
import { cartItems, cartTotal, formatMoney, removeFromCart, setCatalog, state } from './state.js';
import { $, closeModal, esc, icons, openModal, toast } from './ui.js';

const view = {
  step: 'summary',
  order: null,
  qr: null,
  mercadoPago: null,
  useQr: false,
  links: [],
  emailSent: null,
  emailError: null,
  expired: false,
  busy: false,
  error: '',
  timer: null,
  poll: null,
};

let sdkPromise = null;

function loadMercadoPago() {
  sdkPromise ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://sdk.mercadopago.com/js/v2';
    script.onload = resolve;
    script.onerror = () => {
      sdkPromise = null;
      script.remove();
      reject(new Error('No pudimos conectar con Mercado Pago. Revisa tu conexión o paga con el QR.'));
    };
    document.head.append(script);
  });
  return sdkPromise;
}

let mpClient = null;

// Se crea al mostrar el formulario: el control antifraude necesita unos segundos antes del pago.
async function mercadoPagoClient(publicKey) {
  await loadMercadoPago();
  const nonce = document.querySelector('meta[name="mp-nonce"]')?.content;
  mpClient ||= new window.MercadoPago(publicKey, { locale: 'es-PE', ...(nonce ? { deviceProfileCspNonce: nonce } : {}) });
  return mpClient;
}

function removeOrderedItems(order) {
  // Solo lo comprado: el carrito puede tener otros productos.
  for (const item of order?.items || []) removeFromCart(item.productId);
}

function stopTimer() {
  if (view.timer) {
    window.clearInterval(view.timer);
    view.timer = null;
  }
  if (view.poll) {
    window.clearTimeout(view.poll);
    view.poll = null;
  }
}

function resetView() {
  stopTimer();
  view.step = 'summary';
  view.order = null;
  view.qr = null;
  view.mercadoPago = null;
  view.useQr = false;
  view.links = [];
  view.emailSent = null;
  view.emailError = null;
  view.expired = false;
  view.busy = false;
  view.error = '';
}

function formatClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function stepper(active) {
  const steps = [
    [1, 'Resumen'],
    [2, 'Pago'],
    [3, 'Confirmación'],
  ];
  return `<div class="checkout-steps" aria-label="Progreso de la compra">${steps
    .map(
      ([number, label], index) => `
      <div class="checkout-step ${number < active ? 'is-done' : ''} ${number === active ? 'is-active' : ''}">
        <span class="num">${number < active ? icons.check : number}</span>
        <span>${label}</span>
      </div>
      ${index < steps.length - 1 ? '<span class="checkout-sep" aria-hidden="true"></span>' : ''}`,
    )
    .join('')}</div>`;
}

function orderSummary(items, total) {
  return `
    <div class="checkout-summary">
      <div class="checkout-summary-head"><span>Tu pedido</span><span>${items.length} ${items.length === 1 ? 'producto' : 'productos'}</span></div>
      <div class="checkout-items">
        ${items
          .map(
            (item) => `<div class="checkout-item"><span>${esc(item.name)}</span><strong>${formatMoney(item.price)}</strong></div>`,
          )
          .join('')}
      </div>
      <div class="checkout-total"><span>Total a yapear</span><strong>${formatMoney(total)}</strong></div>
    </div>`;
}

function summaryView() {
  const items = cartItems();
  const total = cartTotal();
  return `
    <div class="modal-head">
      <span class="eyebrow">Checkout</span>
      <h2 id="checkoutModalTitle">Revisa tu pedido</h2>
      <p>Pagarás con Yape. Al continuar verás los datos de pago y el monto exacto.</p>
    </div>
    ${stepper(1)}
    <div class="checkout-grid">
      <div class="checkout-side">
        ${orderSummary(items, total)}
        <div class="detail-note">${icons.shield}<span>Tu compra queda vinculada a tu cuenta <strong>${esc(state.user?.email || '')}</strong>. Los enlaces también se envían a ese correo.</span></div>
        ${view.error ? `<div class="form-error" role="alert">${esc(view.error)}</div>` : ''}
      </div>
      <div class="checkout-side">
        <div class="pay-instructions">
          <h3>Qué pasará al continuar</h3>
          <ol>
            ${state.config?.yapeCodeEnabled
              ? `<li>Creamos tu pedido.</li>
            <li>Escribes tu celular y el código de aprobación de Yape.</li>
            <li>Al aprobarse el pago, habilitamos tus descargas. También puedes pagar con el QR.</li>`
              : `<li>Creamos tu pedido y te mostramos los datos de Yape.</li>
            <li>Yapeas el monto exacto y guardas tu número de operación.</li>
            <li>Ingresas el código de operación y adjuntas tu comprobante. Habilitamos las descargas al aprobar el pago.</li>`}
          </ol>
        </div>
        <button class="btn btn-primary btn-block btn-lg" type="button" id="startPaymentBtn">
          Continuar al pago ${icons.arrow}
        </button>
        <p class="form-note">Pago directo a ${esc(state.config?.yape?.name || 'CuseSoft')} · Sin comisiones extra</p>
      </div>
    </div>`;
}

function payView() {
  const order = view.order;
  const qr = view.qr;
  const hasQr = !qr.generated;
  const expired = view.expired || order.expiresAt < Date.now();
  return `
    <div class="modal-head">
      <span class="eyebrow">Paso 2 de 3</span>
      <h2 id="checkoutModalTitle">Paga con Yape</h2>
      <p>${hasQr ? 'Escanea el QR desde la app de Yape' : 'Yapea al número indicado'} y paga el monto exacto. Luego ingresa el número de operación.</p>
    </div>
    ${stepper(2)}
    <div class="checkout-grid">
      <div class="qr-card">
        ${hasQr ? `<div class="qr-frame"><img src="${esc(qr.image)}" alt="QR de Yape de ${esc(qr.merchant.name)}"></div>` : ''}
        <div class="qr-amount"><span>Monto a pagar</span>${formatMoney(order.total)}</div>
        <div class="qr-owner">Yapea a <strong>${esc(qr.merchant.name)}</strong></div>
        <div class="qr-phone">${icons.user}<span>${esc(qr.merchant.phone)}</span></div>
        <div class="qr-owner" style="margin-top:10px;">Pedido <span class="order-chip">${esc(order.code)}</span></div>
      </div>
      <div class="checkout-side">
        ${orderSummary(order.items, order.total)}
        <div class="pay-instructions">
          <h3>Cómo completar el pago</h3>
          <ol>
            <li>${hasQr ? 'Abre Yape, toca el ícono de escanear y apunta al QR.' : `Abre Yape y busca el número ${esc(qr.merchant.phone)}.`}</li>
            <li><span>Escribe el monto de <strong>${formatMoney(order.total)}</strong> y confirma el pago.</span></li>
            <li>Copia el número de operación del comprobante y vuelve aquí.</li>
          </ol>
        </div>
        <div class="pay-meta">
          <span class="timer" id="payTimer">${expired ? 'Expirado' : formatClock(order.expiresAt - Date.now())}</span>
          <span class="order-chip">${esc(order.code)}</span>
        </div>
        <div class="form-error" id="payExpired" role="alert" ${expired ? '' : 'hidden'}>El tiempo para pagar terminó. Si ya pagaste, envía tu comprobante; si no, genera un pedido nuevo.</div>
        <div class="form-error" id="payError" role="alert" ${view.error ? '' : 'hidden'}>${esc(view.error)}</div>
        <div class="checkout-actions">
          <button class="btn btn-primary btn-block" type="button" id="goConfirmBtn">
            Ya pagué, ingresar código
          </button>
          <button class="btn btn-ghost btn-block" type="button" id="newQrBtn">Generar un pedido nuevo</button>
        </div>
        ${view.mercadoPago ? '<button class="link-btn" type="button" data-use-code style="align-self:center;">Pagar con código de Yape</button>' : ''}
        <p class="form-note">No compartas tu código de operación con nadie.</p>
      </div>
    </div>`;
}

function yapeView() {
  const order = view.order;
  const expired = view.expired || order.expiresAt < Date.now();
  return `
    <div class="modal-head">
      <span class="eyebrow">Paso 2 de 3</span>
      <h2 id="checkoutModalTitle">Paga con Yape</h2>
      <p>Escribe tu celular y el código de aprobación de tu app. Tus descargas se habilitan al aprobarse el pago.</p>
    </div>
    ${stepper(2)}
    <div class="checkout-grid">
      <div class="checkout-side">
        ${orderSummary(order.items, order.total)}
        <div class="pay-instructions">
          <h3>Dónde está tu código</h3>
          <ol>
            <li>Abre Yape en tu celular.</li>
            <li><span>Entra al menú y toca <strong>Código de aprobación</strong>.</span></li>
            <li>Copia los 6 dígitos. Duran pocos minutos.</li>
          </ol>
        </div>
        <div class="pay-meta">
          <span class="timer" id="payTimer">${expired ? 'Expirado' : formatClock(order.expiresAt - Date.now())}</span>
          <span class="order-chip">${esc(order.code)}</span>
        </div>
      </div>
      <div class="checkout-side">
        <form class="form" id="yapeForm" novalidate>
          <div class="field">
            <label for="yapePhone">Celular afiliado a Yape</label>
            <input class="input" id="yapePhone" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="11" placeholder="Ej. 987 654 321" aria-describedby="payError" required>
          </div>
          <div class="field">
            <label for="yapeOtp">Código de aprobación</label>
            <input class="input" id="yapeOtp" type="text" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="6 dígitos" aria-describedby="payError" required>
          </div>
          <div class="form-error" id="payExpired" role="alert" ${expired ? '' : 'hidden'}>El tiempo para pagar terminó. Genera un pedido nuevo.</div>
          <div class="form-error" id="payError" role="alert" ${view.error ? '' : 'hidden'}>${esc(view.error)}</div>
          ${expired
            ? '<button class="btn btn-primary btn-block btn-lg" type="button" id="newQrBtn">Generar un pedido nuevo</button>'
            : `<button class="btn btn-primary btn-block btn-lg" type="submit" id="yapePayBtn">Pagar ${formatMoney(order.total)}</button>`}
          <p class="form-note">Pago procesado por Mercado Pago. No guardamos tu código.</p>
        </form>
        ${view.qr ? '<button class="link-btn" type="button" data-use-qr style="align-self:center;">Prefiero pagar con QR y comprobante</button>' : ''}
      </div>
    </div>`;
}

function processingView() {
  return `
    <div class="success-wrap" role="status">
      <span class="success-ico" aria-hidden="true">${icons.clock}</span>
      <h2 id="checkoutModalTitle">Estamos confirmando tu pago</h2>
      <p>Mercado Pago todavía no responde. No vuelvas a pagar: cuando se confirme, verás tus descargas aquí y en Mis compras.</p>
      <div class="success-order">Pedido <strong>${esc(view.order.code)}</strong> · ${formatMoney(view.order.total)}</div>
      <div class="success-actions" style="margin-top:20px;">
        <button class="btn btn-primary" type="button" id="goAccountBtn">Ir a mis compras</button>
      </div>
    </div>`;
}

function confirmView() {
  const order = view.order;
  return `
    <div class="modal-head">
      <span class="eyebrow">Paso 3 de 3</span>
      <h2 id="checkoutModalTitle">Confirma tu pago</h2>
      <p>Ingresa el número de operación que aparece en tu comprobante de Yape. Lo usamos para validar la compra.</p>
    </div>
    ${stepper(3)}
    <div class="checkout-grid">
      <div class="checkout-side">
        ${orderSummary(order.items, order.total)}
        <div class="detail-note">${icons.lock}<span>Por seguridad, cada número de operación se acepta una sola vez y queda asociado a tu pedido <strong>${esc(order.code)}</strong>.</span></div>
        <div class="pay-meta">
          <span class="timer" id="confirmTimer">${order.expiresAt > Date.now() ? formatClock(order.expiresAt - Date.now()) : 'Pago fuera de plazo'}</span>
          <span class="order-chip">${esc(order.code)}</span>
        </div>
      </div>
      <div class="checkout-side">
        <form class="form" id="confirmForm" novalidate>
          <div class="code-box">
            <h3>Número de operación</h3>
            <p>Aparece en el comprobante de Yape, junto al monto que pagaste.</p>
            <label class="field" for="operationCode" style="position:absolute;left:-9999px;">Número de operación</label>
            <input class="input" id="operationCode" name="operationCode" type="text" inputmode="text" autocomplete="off" spellcheck="false" maxlength="20" placeholder="Ej. 123456789" required>
            <p class="code-help">Puedes escribirlo con o sin espacios. Entre 6 y 20 letras o dígitos.</p>
          </div>
          <label class="field" for="paymentReceipt">Comprobante de Yape</label>
          <input class="input receipt-input" id="paymentReceipt" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" aria-describedby="receiptHelp">
          <p class="form-note" id="receiptHelp">JPG, PNG, WebP o PDF · Hasta 5 MB.<br>Tu comprobante es privado. Lo revisaremos antes de habilitar las descargas.</p>
          <div class="form-error" id="payError" role="alert" ${view.error ? '' : 'hidden'}>${esc(view.error)}</div>
          <button class="btn btn-primary btn-block btn-lg" type="submit" id="confirmPayBtn">Enviar pago para revisión</button>
        </form>
        ${view.qr ? '<button class="link-btn" type="button" data-back-pay style="align-self:center;">← Volver a los datos de pago</button>' : ''}
      </div>
    </div>`;
}

function successView() {
  const order = view.order;
  return `
    <div class="success-wrap">
      <span class="success-ico" aria-hidden="true">${icons.check}</span>
      <h2 id="checkoutModalTitle">¡Pago confirmado!</h2>
      <p>Tu compra se registró correctamente. Los enlaces de descarga y el video de instrucciones ya están disponibles.</p>
      <div class="success-order">Pedido <strong>${esc(order.code)}</strong> · ${formatMoney(order.total)}</div>

      ${
        view.links.length
          ? `<div class="download-list">
              ${view.links
                .map(
                  (link) => `
                <div class="download-item">
                  <div>
                    <strong>${esc(link.name)}</strong>
                    <span>${esc(link.fileLabel)} · Enlace válido por 7 días</span>
                  </div>
                  <div class="download-actions">
                    <a class="btn btn-primary" href="${esc(link.downloadUrl)}">${icons.download} Descargar</a>
                    ${tutorialMarkup(link.tutorialUrl, link.name)}
                  </div>
                </div>`,
                )
                .join('')}
            </div>`
          : ''
      }

      ${
        view.emailError
          ? `<div class="form-error" role="alert">${esc(view.emailError)}</div>`
          : `<p class="small muted">También enviamos los dos enlaces a <strong>${esc(state.user?.email || 'tu correo')}</strong>.</p>`
      }

      <div class="success-actions" style="margin-top:20px;">
        <button class="btn btn-primary" type="button" id="goAccountBtn">Ir a mis compras</button>
        <button class="btn btn-ghost" type="button" id="continueShoppingBtn">Seguir comprando</button>
      </div>
      <p class="success-note">Guarda tu número de operación: ${esc(order.operationCode || '—')}. Los enlaces de descarga son personales e intransferibles.</p>
    </div>`;
}

function verifyingView() {
  return `
    <div class="success-wrap">
      <span class="success-ico" style="background:rgba(96,165,250,.12);border-color:rgba(96,165,250,.3);color:#93c5fd;box-shadow:0 0 50px rgba(96,165,250,.16);" aria-hidden="true">${icons.clock}</span>
      <h2 id="checkoutModalTitle">Pago en verificación</h2>
      <p>Registramos tu número de operación. Un administrador revisará el pago y, cuando se confirme, recibirás los enlaces por correo.</p>
      <div class="success-order">Pedido <strong>${esc(view.order.code)}</strong> · ${formatMoney(view.order.total)}</div>
      <div class="success-actions" style="margin-top:20px;">
        <button class="btn btn-primary" type="button" id="goAccountBtn">Ir a mis compras</button>
        <button class="btn btn-ghost" type="button" id="continueShoppingBtn">Seguir explorando</button>
      </div>
    </div>`;
}

function expiredView() {
  return `
    <div class="success-wrap">
      <span class="success-ico" style="background:rgba(251,191,36,.1);border-color:rgba(251,191,36,.3);color:#fcd34d;box-shadow:none;" aria-hidden="true">${icons.clock}</span>
      <h2 id="checkoutModalTitle">Este pedido expiró</h2>
      <p>El plazo para este pedido terminó. Si ya pagaste, escríbenos a ${esc(state.config?.supportEmail || 'soporte')} con tu comprobante; si no, genera un pedido nuevo.</p>
      <div class="success-actions" style="margin-top:20px;">
        <button class="btn btn-primary" type="button" id="continueShoppingBtn">Volver al catálogo</button>
        <button class="btn btn-ghost" type="button" id="goAccountBtn">Ir a mis compras</button>
      </div>
    </div>`;
}

function errorView() {
  return `
    <div class="success-wrap">
      <span class="success-ico" style="background:rgba(251,113,133,.1);border-color:rgba(251,113,133,.3);color:#fda4af;box-shadow:none;" aria-hidden="true">${icons.info}</span>
      <h2 id="checkoutModalTitle">No pudimos cargar el pedido</h2>
      <p>${esc(view.error || 'Intenta de nuevo en unos segundos.')}</p>
      <div class="success-actions" style="margin-top:20px;">
        <button class="btn btn-primary" type="button" id="continueShoppingBtn">Volver al catálogo</button>
      </div>
    </div>`;
}

function render() {
  const body = $('#checkoutModalBody');
  if (!body) return;
  stopTimer();

  body.innerHTML = (() => {
    switch (view.step) {
      case 'loading':
        return `<div class="modal-head"><span class="eyebrow">Checkout</span><h2 id="checkoutModalTitle">Cargando pedido...</h2></div><div class="skeleton skeleton-line w-60"></div><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line w-40"></div>`;
      case 'pay':
        return view.mercadoPago && !view.useQr ? yapeView() : payView();
      case 'processing':
        return processingView();
      case 'confirm':
        return confirmView();
      case 'success':
        return successView();
      case 'verifying':
        return verifyingView();
      case 'expired':
        return expiredView();
      case 'error':
        return errorView();
      default:
        return summaryView();
    }
  })();

  if (view.step === 'pay') {
    startTimer();
    // Si falla, se vuelve a intentar al presionar Pagar.
    if ($('#yapePayBtn')) mercadoPagoClient(view.mercadoPago.publicKey).catch(() => {});
  }
  if (view.step === 'processing') pollPayment();
  if (view.step === 'confirm') {
    window.requestAnimationFrame(() => {
      const input = $('#operationCode');
      input?.focus({ preventScroll: true });
    });
  }
}

function startTimer() {
  stopTimer();
  const order = view.order;
  if (!order) return;

  const tick = () => {
    const left = order.expiresAt - Date.now();
    const timer = $('#payTimer') || $('#confirmTimer');
    if (timer) timer.textContent = left > 0 ? formatClock(left) : 'Expirado';
    if (left <= 0) {
      stopTimer();
      view.expired = true;
      const banner = $('#payExpired');
      if (banner) banner.hidden = false;
    }
  };

  tick();
  view.timer = window.setInterval(tick, 1000);
}

function setBusy(element, busy, text) {
  if (!element) return;
  if (busy) {
    element.dataset.label = element.innerHTML;
    element.disabled = true;
    element.textContent = text;
  } else {
    element.disabled = false;
    if (element.dataset.label) {
      element.innerHTML = element.dataset.label;
      delete element.dataset.label;
    }
  }
}

function showInlineError(message) {
  view.error = message;
  const box = $('#payError');
  if (box) {
    box.hidden = false;
    box.textContent = message;
    box.scrollIntoView({ block: 'nearest' });
  }
}

function showPayError(message) {
  showInlineError(message);
  toast(message, 'error');
}

async function startPayment() {
  if (view.busy) return;
  if (!state.user) {
    closeModal('checkoutModal');
    openAuth({ intent: 'checkout' });
    return;
  }
  if (!state.cart.length) {
    toast('Tu carrito está vacío.', 'info');
    return;
  }

  view.busy = true;
  view.error = '';
  const button = $('#startPaymentBtn') || $('#newQrBtn');
  setBusy(button, true, 'Creando pedido...');

  try {
    const data = await api.createOrder(state.cart, cartTotal());
    view.order = data.order;
    view.qr = data.qr;
    view.mercadoPago = data.mercadoPago || null;
    view.useQr = false;
    view.links = [];
    view.expired = false;
    view.step = 'pay';
    render();
    toast(view.mercadoPago ? 'Pedido creado. Ten a la mano tu app de Yape.' : 'Pedido creado. Ya puedes yapear.', 'success', 'Pago listo');
  } catch (error) {
    if (error.status === 401) {
      closeModal('checkoutModal');
      openAuth({ intent: 'checkout' });
      return;
    }
    if (error.code === 'PRICE_CHANGED' || error.code === 'PRODUCT_UNAVAILABLE') {
      const catalog = await api.products().catch(() => null);
      if (catalog) setCatalog(catalog);
      view.step = 'summary';
    }
    view.error = error.message;
    if (view.step === 'pay') {
      showPayError(error.message);
    } else {
      render();
      toast(error.message, 'error');
    }
  } finally {
    view.busy = false;
    setBusy(button, false, '');
  }
}

function applyYapeResult(result) {
  view.order = result.order || view.order;
  if (view.order.status === 'paid') {
    view.links = result.links || [];
    view.step = 'success';
    view.error = '';
    removeOrderedItems(view.order);
    render();
    toast('Pago aprobado. Tus enlaces están listos.', 'success', 'Compra completada');
    return;
  }
  if (result.processing) {
    view.step = 'processing';
    render();
    return;
  }
  // El pedido cambió o el cobro no se aprobó: se vuelve a la pantalla que corresponde.
  view.error = 'El pago no se aprobó. Genera un código nuevo e intenta de nuevo.';
  if (view.order.status === 'verifying') view.step = 'verifying';
  else view.step = view.order.status === 'pending' ? 'pay' : 'expired';
  render();
}

function pollPayment(attempt = 0) {
  const orderId = view.order.id;
  if (attempt >= 20) return;
  view.poll = window.setTimeout(async () => {
    const result = await api.yapeStatus(orderId).catch(() => null);
    if (view.step !== 'processing' || view.order?.id !== orderId || !view.poll) return;
    if (result && !result.processing) applyYapeResult(result);
    else pollPayment(attempt + 1);
  }, attempt < 5 ? 3000 : 10000);
}

async function payWithCode() {
  if (view.busy) return;
  const phoneInput = $('#yapePhone');
  const otpInput = $('#yapeOtp');
  const phone = phoneInput.value.replace(/\D/g, '');
  const otp = otpInput.value.replace(/\D/g, '');
  phoneInput.setAttribute('aria-invalid', String(phone.length !== 9));
  otpInput.setAttribute('aria-invalid', String(otp.length !== 6));
  if (phone.length !== 9) {
    showInlineError('Escribe los 9 dígitos de tu celular de Yape.');
    phoneInput.focus();
    return;
  }
  if (otp.length !== 6) {
    showInlineError('Escribe los 6 dígitos del código de aprobación.');
    otpInput.focus();
    return;
  }

  const orderId = view.order.id;
  const button = $('#yapePayBtn');
  view.busy = true;
  view.error = '';
  $('#payError').hidden = true;
  setBusy(button, true, 'Procesando pago...');
  let sent = false;

  try {
    const mp = await mercadoPagoClient(view.mercadoPago.publicKey);
    let token;
    try {
      token = (await mp.yape({ otp, phoneNumber: phone }).create())?.id;
    } catch {
      token = null;
    }
    if (!token) throw new Error('Yape no reconoció el celular o el código. Genera un código nuevo e intenta de nuevo.');
    sent = true;
    const result = await api.payWithYape(orderId, { token, phone, deviceId: window.MP_DEVICE_SESSION_ID });
    if (view.order?.id === orderId) applyYapeResult(result);
  } catch (error) {
    if (view.order?.id !== orderId) return;
    if (error.status === 401) {
      closeModal('checkoutModal');
      openAuth({ intent: 'checkout' });
    } else if (sent && (error.code === 'NETWORK' || error.status === 500 || error.status === 503 || error.status === 504 || (error.status === 502 && !error.code))) {
      // Se cortó la conexión después de enviar el cobro: puede haberse aprobado.
      view.step = 'processing';
      render();
    } else if (error.code === 'ORDER_EXPIRED') {
      view.expired = true;
      view.error = error.message;
      render();
    } else {
      showInlineError(error.message);
      setBusy(button, false, '');
      otpInput.value = '';
      otpInput.focus();
    }
  } finally {
    view.busy = false;
  }
}

async function confirmPayment() {
  if (view.busy) return;
  const input = $('#operationCode');
  const code = String(input?.value || '').trim();

  if (!/^[A-Za-z0-9\s-]{6,24}$/.test(code)) {
    showPayError('Ingresa un número de operación válido (6 a 20 letras o dígitos).');
    input?.focus();
    return;
  }

  view.busy = true;
  view.error = '';
  const button = $('#confirmPayBtn');
  setBusy(button, true, 'Verificando pago...');

  try {
    const receipt = $('#paymentReceipt')?.files?.[0];
    if (receipt) {
      if (receipt.size > 5 * 1024 * 1024) throw new Error('El comprobante supera 5 MB.');
      await api.uploadReceipt(view.order.id, receipt);
      view.order.hasReceipt = true;
    }
    if (!view.order.hasReceipt) throw new Error('Adjunta el comprobante de Yape para enviar el pago a revisión.');
    const result = await api.confirmOrder(view.order.id, code);
    view.order = result.order || view.order;

    if (result.pendingApproval) {
      view.step = 'verifying';
      removeOrderedItems(view.order);
      render();
      return;
    }

    view.links = result.links || [];
    view.emailSent = result.emailSent;
    view.emailError = result.emailError || null;
    view.step = 'success';
    stopTimer();
    removeOrderedItems(view.order);
    render();

    if (result.alreadyPaid) {
      toast('Este pedido ya estaba confirmado.', 'info');
    } else {
      toast('Pago confirmado. Tus enlaces están listos.', 'success', 'Compra completada');
    }
  } catch (error) {
    if (error.status === 401) {
      closeModal('checkoutModal');
      openAuth({ intent: 'checkout' });
      return;
    }
    if (error.code === 'ORDER_EXPIRED') {
      view.step = 'expired';
      view.error = error.message;
      render();
      toast(error.message, 'error');
      return;
    }
    showPayError(error.message);
    setBusy(button, false, '');
  } finally {
    view.busy = false;
  }
}

function handleClick(event) {
  if (event.target.closest('#startPaymentBtn')) {
    startPayment();
    return;
  }
  if (event.target.closest('#goConfirmBtn')) {
    view.step = 'confirm';
    view.error = '';
    render();
    return;
  }
  if (event.target.closest('[data-back-pay]')) {
    view.step = 'pay';
    view.error = '';
    render();
    return;
  }
  if (event.target.closest('[data-use-qr], [data-use-code]')) {
    view.useQr = Boolean(event.target.closest('[data-use-qr]'));
    view.error = '';
    render();
    return;
  }
  if (event.target.closest('#newQrBtn')) {
    startPayment();
    return;
  }
  if (event.target.closest('#goAccountBtn')) {
    closeModal('checkoutModal');
    document.dispatchEvent(new CustomEvent('cs:open-account'));
    return;
  }
  if (event.target.closest('#continueShoppingBtn')) {
    closeModal('checkoutModal');
    document.querySelector('#catalogo')?.scrollIntoView({ behavior: 'smooth' });
  }
}

function handleSubmit(event) {
  if (event.target.id === 'confirmForm') {
    event.preventDefault();
    confirmPayment();
  }
  if (event.target.id === 'yapeForm') {
    event.preventDefault();
    payWithCode();
  }
}

export function openCheckout() {
  if (!state.user) {
    openAuth({ intent: 'checkout' });
    return;
  }
  if (!state.cart.length) {
    toast('Tu carrito está vacío. Agrega un producto para pagar.', 'info');
    return;
  }
  resetView();
  openModal('checkoutModal');
  render();
}

export async function openCheckoutWithOrder(orderId) {
  if (!state.user) {
    openAuth({ intent: 'checkout' });
    return;
  }
  resetView();
  view.step = 'loading';
  openModal('checkoutModal');
  render();

  try {
    const data = await api.getOrder(orderId);
    view.order = data.order;
    view.qr = data.qr || null;
    view.mercadoPago = data.mercadoPago || null;
    view.links = data.links || [];
    view.expired = data.order.expiresAt < Date.now();

    if (data.order.status === 'paid') view.step = 'success';
    else if (data.order.status === 'verifying') view.step = 'verifying';
    else if (data.order.status === 'expired') view.step = data.order.acceptsReceipt ? 'confirm' : 'expired';
    else view.step = 'pay';

    render();
  } catch (error) {
    if (error.status === 401) {
      closeModal('checkoutModal');
      openAuth({ intent: 'checkout' });
      return;
    }
    view.step = 'error';
    view.error = error.message;
    render();
  }
}

export function initCheckout() {
  document.addEventListener('cs:auth', (event) => {
    if (event.detail?.intent === 'checkout') {
      window.setTimeout(() => openCheckout(), 60);
    }
  });

  document.addEventListener('cs:modal:closed', (event) => {
    if (event.detail?.id === 'checkoutModal') stopTimer();
  });

  const body = $('#checkoutModalBody');
  if (!body) return;
  body.addEventListener('click', handleClick);
  body.addEventListener('submit', handleSubmit);
}
