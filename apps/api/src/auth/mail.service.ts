import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer, { type Transporter } from 'nodemailer';
import {
  buildLocalDispatchEmail,
  buildShipmentEmail,
  type LocalDispatchEmailDetails,
  type ShipmentEmailDetails,
} from './shipment-email.js';

const DEVELOPMENT_OTP_PATH = fileURLToPath(
  new URL('../../../../.tmp/latest-otp.txt', import.meta.url),
);
const DEVELOPMENT_EMAIL_PATH = fileURLToPath(
  new URL('../../../../.tmp/latest-shipment-email.html', import.meta.url),
);
const DEVELOPMENT_EMAIL_HEADER_PATH = fileURLToPath(
  new URL('../../../../.tmp/latest-shipment-email-header.png', import.meta.url),
);
// Banner incluido en la API: nest build lo copia de src/assets a dist/assets.
const SHIPMENT_EMAIL_HEADER_PATH = fileURLToPath(
  new URL('../assets/MailEnvios.png', import.meta.url),
);

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter: Transporter | null;
  private readonly from: string | null;

  constructor() {
    const host = process.env.SMTP_HOST;
    const port = Number(process.env.SMTP_PORT);
    const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
    const user = process.env.SMTP_USER;
    const password = process.env.SMTP_PASSWORD;
    this.from = process.env.SMTP_FROM || null;

    this.transporter =
      host && Number.isInteger(port) && port > 0 && user && password && this.from
        ? nodemailer.createTransport({
            host,
            port,
            secure,
            requireTLS: !secure && process.env.NODE_ENV === 'production',
            auth: { user, pass: password },
            connectionTimeout: 10_000,
            greetingTimeout: 10_000,
            socketTimeout: 15_000,
            tls: { minVersion: 'TLSv1.2' },
            disableFileAccess: true,
            disableUrlAccess: true,
          })
        : null;
  }

  async sendSignInCode(email: string, otp: string): Promise<void> {
    if (!this.transporter || !this.from) {
      if (process.env.NODE_ENV !== 'production') {
        await mkdir(dirname(DEVELOPMENT_OTP_PATH), { recursive: true });
        await writeFile(
          DEVELOPMENT_OTP_PATH,
          [
            'SEVALE CRM - OTP DE DESARROLLO',
            `Código: ${otp}`,
            `Correo: ${email}`,
            `Generado: ${new Date().toLocaleString('es-CO')}`,
            'Expira en 5 minutos. Cada reenvío invalida el código anterior.',
            '',
          ].join('\n'),
          { encoding: 'utf8', mode: 0o600 },
        );
        this.logger.warn('[SOLO DESARROLLO] Código OTP guardado en .tmp/latest-otp.txt');
        return;
      }
      throw new ServiceUnavailableException('El servicio de correo no está configurado.');
    }

    await this.transporter.sendMail({
      from: this.from,
      to: email,
      subject: 'Tu código de acceso a SevaleCRM',
      text: `Tu código de acceso es ${otp}. Expira en 5 minutos.`,
      html: `<p>Tu código de acceso a SevaleCRM es:</p><p style="font-size:24px;font-weight:700;letter-spacing:6px">${otp}</p><p>Expira en 5 minutos y solo puede utilizarse una vez.</p>`,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  /**
   * Avisa al cliente que su pedido ya tiene guía. En desarrollo, sin SMTP, guarda la vista previa en
   * `.tmp/latest-shipment-email.html`; en producción, adjunta el encabezado como imagen incrustada
   * (`cid:`) para que se vea en el cliente de correo.
   */
  sendShipmentDetails(to: string, details: ShipmentEmailDetails): Promise<void> {
    return this.deliverShipmentEmail(to, (headerSrc) => buildShipmentEmail(details, headerSrc));
  }

  /**
   * Avisa al cliente que su pedido lo entregará un distribuidor local. Usa el mismo encabezado y
   * pie del correo de envío, pero sin guía, estado ni botón de rastreo.
   */
  sendLocalDispatchDetails(to: string, details: LocalDispatchEmailDetails): Promise<void> {
    return this.deliverShipmentEmail(to, (headerSrc) =>
      buildLocalDispatchEmail(details, headerSrc),
    );
  }

  private async deliverShipmentEmail(
    to: string,
    build: (headerSrc: string | null) => { subject: string; html: string; text: string },
  ): Promise<void> {
    const header = await this.readShipmentHeader();

    if (!this.transporter || !this.from) {
      if (process.env.NODE_ENV !== 'production') {
        await mkdir(dirname(DEVELOPMENT_EMAIL_PATH), { recursive: true });
        if (header) await writeFile(DEVELOPMENT_EMAIL_HEADER_PATH, header);
        const preview = build(header ? 'latest-shipment-email-header.png' : null);
        await writeFile(DEVELOPMENT_EMAIL_PATH, preview.html, {
          encoding: 'utf8',
          mode: 0o600,
        });
        this.logger.warn(
          '[SOLO DESARROLLO] Correo de envío guardado en .tmp/latest-shipment-email.html',
        );
        return;
      }
      throw new ServiceUnavailableException('El servicio de correo no está configurado.');
    }

    const email = build(header ? 'cid:shipment-email-header' : null);
    await this.transporter.sendMail({
      from: this.from,
      to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      attachments: header
        ? [{ filename: 'MailEnvios.png', content: header, cid: 'shipment-email-header' }]
        : [],
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  private async readShipmentHeader(): Promise<Buffer | null> {
    try {
      return await readFile(SHIPMENT_EMAIL_HEADER_PATH);
    } catch (error) {
      this.logger.warn(
        `No se pudo leer la imagen de encabezado del correo de envío (${SHIPMENT_EMAIL_HEADER_PATH}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }
}
