/** Datos de la operación que necesita el correo de envío. */
export type ShipmentEmailDetails = {
  customerName: string;
  carrier: string;
  trackingNumber: string;
  statusLabel: string;
  trackingUrl: string | null;
};

/** Datos del correo de un despacho local: no lleva guía ni rastreo, solo el aviso. */
export type LocalDispatchEmailDetails = {
  customerName: string;
};

const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function customerNameOf(details: { customerName: string }): string {
  return escapeHtml(details.customerName.trim() || 'cliente');
}

/**
 * La imagen del encabezado se pasa como `cid:` en el correo real o como ruta relativa en la vista
 * previa de desarrollo. Compartida por los dos correos de envío.
 */
function headerRow(headerSrc: string | null): string {
  return headerSrc
    ? `<tr>
              <td style="padding:0 24px;">
                <img src="${escapeHtml(headerSrc)}" alt="Sevale Envíos" width="552" style="display:block;width:100%;max-width:552px;height:auto;border:0;" />
              </td>
            </tr>`
    : '';
}

function footerRows(year: number): string {
  return `<tr>
              <td style="padding:32px 40px 0;">
                <div style="border-top:1px solid #e5e7eb;line-height:0;font-size:0;">&nbsp;</div>
              </td>
            </tr>
            <tr>
              <td style="padding:18px 24px 0;" align="center">
                <p style="margin:0;font-family:${FONT};font-size:11px;line-height:1.3;color:#9ca3af;">Brand Investments Sevale S.A.S</p>
                <p style="margin:0;font-family:${FONT};font-size:11px;line-height:1.3;color:#9ca3af;">© ${year} Brand Investments Sevale S.A.S - Derechos Reservados</p>
                <p style="margin:0;font-family:${FONT};font-size:11px;line-height:1.3;color:#9ca3af;">Ha recibido este correo electrónico porque se registró en nuestras Tiendas Virtuales</p>
              </td>
            </tr>`;
}

function emailDocument(headerSrc: string | null, subject: string, bodyRows: string): string {
  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${subject}</title>
  </head>
  <body style="margin:0;padding:0;background:#ffffff;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
      <tr>
        <td align="center" style="padding:20px 16px 32px;">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;">
            ${headerRow(headerSrc)}
            ${bodyRows}
            ${footerRows(new Date().getFullYear())}
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

/**
 * Correo que recibe el cliente cuando logística pulsa «Notificar» en el panel de Envíos:
 * transportadora, número de guía, el botón al rastreo y el pie de la empresa.
 */
export function buildShipmentEmail(
  details: ShipmentEmailDetails,
  headerSrc: string | null,
): { subject: string; html: string; text: string } {
  const customerName = customerNameOf(details);
  const carrier = escapeHtml(details.carrier);
  const trackingNumber = escapeHtml(details.trackingNumber);
  const statusLabel = escapeHtml(details.statusLabel);
  const trackingUrl = details.trackingUrl ? escapeHtml(details.trackingUrl) : null;
  const year = new Date().getFullYear();

  const buttonHtml = trackingUrl
    ? `<tr>
              <td style="padding:28px 24px 0;" align="center">
                <a href="${trackingUrl}" style="display:inline-block;background:#111111;color:#ffffff;font-family:${FONT};font-size:14px;font-weight:700;text-decoration:none;padding:18px 44px;">Rastrear Mi Pedido</a>
              </td>
            </tr>`
    : '';

  const bodyRows = `<tr>
              <td style="padding:30px 24px 0;" align="center">
                <h1 style="margin:0 0 14px;font-family:${FONT};font-size:20px;line-height:1.3;font-weight:700;color:#1a1a1a;">Información de envío de tu pedido</h1>
                <p style="margin:0 auto;max-width:440px;font-family:${FONT};font-size:14px;line-height:1.6;color:#4b5563;">Hola, ${customerName}. Ya registramos el envío de tu pedido. Estos son los datos:</p>
              </td>
            </tr>
            <tr>
              <td style="padding:26px 24px 0;" align="center">
                <p style="margin:0 0 4px;font-family:${FONT};font-size:14px;line-height:1.5;font-weight:700;color:#1f2937;">Transportadora</p>
                <p style="margin:0 0 22px;font-family:${FONT};font-size:14px;line-height:1.5;color:#6b7280;">${carrier}</p>
                <p style="margin:0 0 4px;font-family:${FONT};font-size:14px;line-height:1.5;font-weight:700;color:#1f2937;">Número de Guía</p>
                <p style="margin:0 0 22px;font-family:${FONT};font-size:14px;line-height:1.5;color:#6b7280;">${trackingNumber}</p>
                <p style="margin:0 0 4px;font-family:${FONT};font-size:14px;line-height:1.5;font-weight:700;color:#1f2937;">Estado</p>
                <p style="margin:0;font-family:${FONT};font-size:14px;line-height:1.5;color:#6b7280;">${statusLabel}</p>
              </td>
            </tr>
            ${buttonHtml}`;

  const html = emailDocument(headerSrc, 'Información de envío de tu pedido', bodyRows);

  const text = [
    'Información de envío de tu pedido',
    '',
    `Hola, ${customerName}. Ya registramos el envío de tu pedido. Estos son los datos:`,
    '',
    'Transportadora',
    carrier,
    '',
    'Número de Guía',
    trackingNumber,
    '',
    'Estado',
    statusLabel,
    ...(trackingUrl ? ['', `Rastrear Mi Pedido: ${trackingUrl}`] : []),
    '',
    'Brand Investments Sevale S.A.S',
    `© ${year} Brand Investments Sevale S.A.S - Derechos Reservados`,
    'Ha recibido este correo electrónico porque se registró en nuestras Tiendas Virtuales',
  ].join('\n');

  return { subject: 'Información de envío de tu pedido', html, text };
}

/**
 * Correo del despacho local: avisa que el pedido lo entregará un distribuidor local. No muestra
 * transportadora, número de guía, estado ni botón de rastreo.
 */
export function buildLocalDispatchEmail(
  details: LocalDispatchEmailDetails,
  headerSrc: string | null,
): { subject: string; html: string; text: string } {
  const customerName = customerNameOf(details);
  const year = new Date().getFullYear();
  const subject = 'Información de envío de tu pedido';
  const message = 'Tu despacho se enviará con uno de nuestros distribuidores locales.';

  const bodyRows = `<tr>
              <td style="padding:30px 24px 0;" align="center">
                <h1 style="margin:0 0 14px;font-family:${FONT};font-size:20px;line-height:1.3;font-weight:700;color:#1a1a1a;">Información de envío de tu pedido</h1>
                <p style="margin:0 auto;max-width:440px;font-family:${FONT};font-size:14px;line-height:1.6;color:#4b5563;">Hola, ${customerName}. ${message}</p>
              </td>
            </tr>`;

  const html = emailDocument(headerSrc, subject, bodyRows);

  const text = [
    subject,
    '',
    `Hola, ${customerName}. ${message}`,
    '',
    'Brand Investments Sevale S.A.S',
    `© ${year} Brand Investments Sevale S.A.S - Derechos Reservados`,
    'Ha recibido este correo electrónico porque se registró en nuestras Tiendas Virtuales',
  ].join('\n');

  return { subject, html, text };
}
