import { config } from './config.js';
import { escapeHtml } from './util.js';

const brand = config.storeName;

function layout({ preheader, heading, body }) {
  return `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(brand)}</title></head>
<body style="margin:0;padding:0;background-color:#edf5f2;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e2a3a;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#edf5f2;padding:32px 14px;">
  <tr><td align="center">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background-color:#ffffff;border-radius:20px;overflow:hidden;box-shadow:0 18px 50px rgba(23,35,52,0.12);">
      <tr>
        <td bgcolor="#172334" style="padding:26px 32px;color:#ffffff;font-size:20px;font-weight:800;letter-spacing:-0.3px;">
          ${brand === 'CuseSoft' ? 'Cuse<span style="color:#12b47c;">Soft</span>' : escapeHtml(brand)} <span style="font-weight:400;opacity:0.75;">Store</span>
        </td>
      </tr>
      <tr><td style="padding:36px 32px 12px 32px;">
        <h1 style="margin:0 0 14px 0;font-size:26px;line-height:1.25;letter-spacing:-0.5px;color:#1e2a3a;">${heading}</h1>
        ${body}
      </td></tr>
      <tr><td style="padding:24px 32px 32px 32px;">
        <hr style="border:none;border-top:1px solid #dbe8e3;margin:0 0 18px 0;">
        <p style="margin:0;font-size:12px;line-height:1.6;color:#5f7080;">
          ${escapeHtml(brand)} · Productos digitales con entrega por correo.<br>
          ¿Necesitas ayuda? Escríbenos a <a href="mailto:${escapeHtml(config.supportEmail)}" style="color:#08744f;text-decoration:none;">${escapeHtml(config.supportEmail)}</a>
        </p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

export function otpEmail({ code, purpose }) {
  const isSignup = purpose === 'signup';
  const isReset = purpose === 'reset';
  const isSetup = purpose === 'password';
  const heading = isSetup ? 'Crea tu contraseña de CuseSoft' : isReset ? 'Restablece tu contraseña' : isSignup ? 'Confirma tu correo' : 'Tu código de acceso';
  const intro = isSetup ? 'Confirma este código para agregar una contraseña a tu cuenta. Podrás seguir usando Google.' : isReset ? 'Usa este código para cambiar tu contraseña. Si no lo solicitaste, ignora este mensaje.' : isSignup
    ? 'Estás a un paso de crear tu cuenta en la tienda. Usa este código para verificar tu correo electrónico.'
    : 'Usa este código para iniciar sesión en tu cuenta.';
  const html = layout({
    preheader: `Tu código de verificación es ${code}`,
    heading,
    body: `
      <p style="margin:0 0 24px 0;font-size:15px;line-height:1.7;color:#4d5c6d;">${intro}</p>
      <div style="margin:0 0 24px 0;padding:22px 16px;background-color:#eaf6f1;border:1px dashed #7fcdb0;border-radius:14px;text-align:center;">
        <div style="font-family:Consolas,'Courier New',monospace;font-size:38px;line-height:1;letter-spacing:12px;font-weight:800;color:#1e2a3a;padding-left:12px;">${code}</div>
      </div>
      <p style="margin:0 0 8px 0;font-size:14px;line-height:1.7;color:#4d5c6d;">El código vence en <strong>${Math.round(config.otp.ttlMs / 60000)} minutos</strong> y solo puede usarse una vez.</p>
      <p style="margin:0;font-size:13px;line-height:1.7;color:#5f7080;">Si no solicitaste este código, ignora este correo. Nadie podrá acceder a tu cuenta sin él.</p>`,
  });
  return {
    subject: isSetup ? `Crea tu contraseña · ${brand}` : isReset ? `Recupera tu contraseña · ${brand}` : isSignup ? `Verifica tu correo · ${brand}` : `Tu código de acceso · ${brand}`,
    html,
    text: `${heading}\n\nTu código es: ${code}\nVence en ${Math.round(config.otp.ttlMs / 60000)} minutos.\n\n${brand}`,
  };
}

export function purchaseEmail({ user, order, links }) {
  const firstName = escapeHtml(user.name || 'hola');
  const rows = links
    .map(
      (link) => `
      <tr>
        <td style="padding:18px 0;border-bottom:1px solid #dbe8e3;">
          <div style="font-size:15px;font-weight:700;color:#1e2a3a;margin-bottom:4px;">${escapeHtml(link.name)}</div>
          <div style="font-size:12px;color:#5f7080;margin-bottom:14px;">${escapeHtml(link.fileLabel || 'Archivo digital')} · Pedido ${escapeHtml(order.code)}</div>
          <a href="${escapeHtml(link.downloadUrl)}" style="display:inline-block;background-color:#12b47c;color:#0f1a28;font-size:13px;font-weight:700;text-decoration:none;padding:11px 18px;border-radius:9px;margin:0 8px 8px 0;">Descargar producto</a>
          ${link.tutorialUrl ? `<a href="${escapeHtml(link.tutorialUrl)}" style="display:inline-block;background-color:#eaf6f1;color:#08744f;font-size:13px;font-weight:700;text-decoration:none;padding:11px 18px;border-radius:9px;border:1px solid #c3e2d6;">Ver video de instrucciones</a>` : ''}
        </td>
      </tr>`,
    )
    .join('');

  const html = layout({
    preheader: `Tu compra ${order.code} está lista. Descarga tus productos.`,
    heading: `¡Gracias por tu compra, ${firstName}!`,
    body: `
      <p style="margin:0 0 20px 0;font-size:15px;line-height:1.7;color:#4d5c6d;">
        Confirmamos tu pago de <strong>S/ ${order.total.toFixed(2)}</strong> (operación ${escapeHtml(order.operationCode || '')}). Tus productos ya están disponibles:
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px 0;">${rows}</table>
      <div style="background-color:#eaf6f1;border-radius:14px;padding:16px 18px;margin:0 0 20px 0;">
        <p style="margin:0;font-size:13px;line-height:1.7;color:#4d5c6d;">
          Los enlaces de descarga son personales y vencen en <strong>7 días</strong>. También puedes volver a descargarlos desde <strong>Mis compras</strong> en la tienda.
        </p>
      </div>
      <p style="margin:0;font-size:13px;line-height:1.7;color:#5f7080;">
        Guarda este correo. Si tienes problemas con la descarga, responde a este mensaje y te ayudamos.
      </p>`,
  });

  return {
    subject: `Tu compra ${order.code} está lista · ${brand}`,
    html,
    text: `¡Gracias por tu compra, ${user.name}!\n\nPedido ${order.code} · S/ ${order.total.toFixed(2)}\n\nDescargas:\n${links
      .map((link) => `- ${link.name}: ${link.downloadUrl}${link.tutorialUrl ? `\n  Instrucciones: ${link.tutorialUrl}` : ''}`)
      .join('\n')}\n\nLos enlaces vencen en 7 días.\n\n${brand}`,
  };
}
