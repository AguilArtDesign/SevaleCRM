import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { hasGlobalScope } from '@sevale/permissions';
import {
  amountForRedemptionPoints,
  pointsForAccrualAmount,
  pointsRedemptionMinimum,
} from '@sevale/shared';
import type {
  PointsAccountLookupInput,
  PointsMixedRedemptionInput,
  PointsRedemptionInput,
  PointsRedemptionInvoiceInput,
  PointsRedemptionReconcileInput,
} from '@sevale/validation';
import {
  IntegrationAuthenticationException,
  IntegrationRequestRejectedException,
  IntegrationResourceMissingException,
} from '../integrations/integration-http.js';
import {
  PointsAccountNotFoundError,
  PointsCancellationRejectedError,
  PointsRedemptionRejectedError,
  PuntosColombiaService,
  puntoColombiaDate,
  type PointsBalance,
  type PointsRedemptionChallenge,
  type TransactionIdentifier,
} from '../integrations/puntos-colombia/puntos-colombia.service.js';
import { puntosColombiaConfig } from '../integrations/puntos-colombia/puntos-colombia-config.js';
import { IntegrationLogsService } from '../integration-logs/integration-logs.service.js';
import { SiigoService } from '../integrations/siigo/siigo.service.js';
import { PointsRedemptionsRepository } from './points-redemptions.repository.js';
import { PointsInvoicesService, type SessionUser } from './points-invoices.service.js';
import { serializeRedemption } from './points-redemption-view.js';
import { PointsLocationService } from './points-location.service.js';

function businessError(
  type:
    | typeof BadRequestException
    | typeof ConflictException
    | typeof ForbiddenException
    | typeof NotFoundException,
  code: string,
  message: string,
) {
  return new type({ success: false, error: { code, message } });
}

/**
 * Un error ambiguo deja la redención abierta; uno definitivo permite reintentar. Es la misma
 * distinción que en la acumulación: un rechazo `4xx` no quemó nada, pero un timeout o un `5xx` pudo
 * haber descontado los puntos, y reintentar a ciegas se los quitaría dos veces al cliente.
 */
function isAmbiguous(error: unknown): boolean {
  if (error instanceof IntegrationRequestRejectedException) return false;
  if (error instanceof IntegrationResourceMissingException) return false;
  return (
    error instanceof IntegrationAuthenticationException ||
    (typeof error === 'object' &&
      error !== null &&
      'getStatus' in error &&
      typeof (error as { getStatus: () => number }).getStatus === 'function' &&
      (error as { getStatus: () => number }).getStatus() >= 500)
  );
}

/**
 * Código que dejó el proveedor, para la fila. Es el que permite el diagnóstico y el que sirve para
 * buscar el caso en su documentación; el código interno (`POINTS_*`) se reserva para responder al
 * panel, que es quien decide qué hacer con el estado.
 */
function providerCodeOf(error: unknown): string | null {
  if (error instanceof PointsRedemptionRejectedError) return error.resultCode;
  if (error instanceof PointsCancellationRejectedError) return error.resultCode;
  if (error instanceof IntegrationRequestRejectedException) return error.providerCode;
  return null;
}

/**
 * Puntos Colombia documenta el código de verificación inválido como 401
 * (`UNAUTHORIZED_VERIFICATION_CODE_NOT_VALID`). Es un rechazo definitivo del cliente, no un fallo
 * ambiguo de la transacción: el comercial tiene que corregir el código y reintentar.
 */
const invalidOtpProviderCode = 'UNAUTHORIZED_VERIFICATION_CODE_NOT_VALID';

function isInvalidOtp(error: unknown): boolean {
  return providerCodeOf(error) === invalidOtpProviderCode;
}

/**
 * Motivo tal como lo dio el proveedor, para guardarlo en la fila. El panel no lo muestra al
 * comercial —ahí va un texto corto— pero sí es lo que alimenta el diagnóstico del administrador.
 */
function safeMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length <= 300) return error.message;
  return fallback;
}

function serializeBalance(balance: PointsBalance) {
  return {
    name: balance.name,
    pointsAmount: balance.pointsAmount,
    pointsValueInMoney: balance.pointsValueInMoney,
    allowAccrual: balance.allowAccrual,
    allowRedemption: balance.allowRedemption,
  };
}

/**
 * Redención de puntos. Es el camino inverso a la acumulación: primero se quitan los puntos de la
 * cuenta del cliente y la factura de Siigo se asocia después, cuando el comercial la emite en el
 * punto de venta con el medio de pago de Puntos Colombia.
 */
@Injectable()
export class PointsRedemptionsService {
  private readonly logger = new Logger(PointsRedemptionsService.name);

  constructor(
    private readonly redemptions: PointsRedemptionsRepository,
    private readonly puntos: PuntosColombiaService,
    private readonly siigo: SiigoService,
    private readonly invoices: PointsInvoicesService,
    private readonly logs: IntegrationLogsService,
    private readonly location: PointsLocationService,
  ) {}

  private terminalId(): string {
    return puntosColombiaConfig().terminalId;
  }

  private cashierId(): string {
    return puntosColombiaConfig().cashierId;
  }

  /**
   * Primer paso del modal: consulta la cuenta y devuelve el saldo, para que el comercial sepa de una
   * vez cuántos puntos tiene el cliente antes de acordar la redención.
   */
  async lookup(input: PointsAccountLookupInput, user: SessionUser) {
    const locationCode = await this.location.requireLocationCode(user.id);
    try {
      const balance = await this.puntos.lookupAccount(
        input.documentNumber,
        input.documentType,
        locationCode,
      );
      return { found: true as const, balance: serializeBalance(balance) };
    } catch (error) {
      if (error instanceof PointsAccountNotFoundError) return { found: false as const };
      throw error;
    }
  }

  /**
   * Pide el código de un solo uso. No crea ninguna fila: la redención todavía no existe y el cliente
   * puede no autorizarla. El código que el proveedor devuelve en la respuesta se descarta: el cliente
   * lo recibe en su celular o su correo, y guardarlo dejaría la autorización sin valor.
   *
   * Se comprueba el punto de venta aunque la solicitud no lo lleve en el cuerpo: el mismo usuario
   * tendrá que redimir después, y avisarle aquí evita que el cliente gaste un código para nada.
   */
  async requestChallenge(
    input: PointsAccountLookupInput,
    user: SessionUser,
  ): Promise<PointsRedemptionChallenge> {
    await this.location.requireLocationCode(user.id);
    return this.puntos
      .requestRedemptionChallenge(input.documentNumber, input.documentType)
      .catch((error) => {
        if (error instanceof PointsAccountNotFoundError) {
          throw businessError(
            BadRequestException,
            'POINTS_ACCOUNT_NOT_FOUND',
            'El cliente no está registrado en Puntos Colombia.',
          );
        }
        throw error;
      });
  }

  /**
   * Quema los puntos. La cuenta se revalida antes de enviar: el saldo que vio el comercial en
   * pantalla pudo cambiar, y es el proveedor el que decide si alcanza.
   */
  async redeem(input: PointsRedemptionInput, user: SessionUser) {
    const locationCode = await this.location.requireLocationCode(user.id);
    const balance = await this.puntos
      .lookupAccount(input.documentNumber, input.documentType, locationCode)
      .catch((error) => {
        if (error instanceof PointsAccountNotFoundError) {
          throw businessError(
            BadRequestException,
            'POINTS_ACCOUNT_NOT_FOUND',
            'El cliente no está registrado en Puntos Colombia.',
          );
        }
        throw error;
      });
    if (!balance.allowRedemption) {
      throw businessError(
        BadRequestException,
        'POINTS_REDEMPTION_NOT_ENABLED',
        'La cuenta no permite redimir puntos.',
      );
    }
    if (balance.pointsAmount < input.points) {
      throw businessError(
        BadRequestException,
        'POINTS_INSUFFICIENT_BALANCE',
        'Saldo insuficiente para redimir.',
      );
    }
    // El mínimo lo impone el proveedor: avisar antes evita pedir el código para nada.
    if (input.points < pointsRedemptionMinimum) {
      throw businessError(
        BadRequestException,
        'POINTS_REDEMPTION_BELOW_MINIMUM',
        `El mínimo para redimir son ${pointsRedemptionMinimum} puntos.`,
      );
    }

    // El identificador se arma y se guarda antes del envío: si la respuesta se pierde, es lo que
    // permite conciliar con el proveedor sin inventar otro.
    const now = new Date();
    const stamp = puntoColombiaDate(now).replace(/[-:T]/g, '');
    const transactionIdentifier: TransactionIdentifier = {
      terminalId: this.terminalId(),
      transactionId: stamp,
      cashierId: this.cashierId(),
      locationCode,
      transactionDate: puntoColombiaDate(now),
      nut: stamp,
    };

    const attempt = await this.redemptions.create({
      documentNumber: input.documentNumber,
      documentType: input.documentType,
      customerName: balance.name,
      pointsRequested: input.points,
      amountCop: new Prisma.Decimal(amountForRedemptionPoints(input.points)),
      validationMethod: 'OTP',
      transactionIdentifier,
      createdByUserId: user.id,
    });

    /** Igual que en el pago mixto: si el proveedor ya aplicó, un fallo posterior no borra la fila. */
    let providerSucceeded = false;
    try {
      const result = await this.puntos.redeemPoints({
        documentNumber: input.documentNumber,
        documentType: input.documentType,
        pin: input.pin,
        points: input.points,
        transactionIdentifier,
      });
      providerSucceeded = true;
      const applied = await this.redemptions.markApplied(attempt.id, result);
      return serializeRedemption(applied, { diagnosis: user.role === 'ADMIN' });
    } catch (error) {
      if (providerSucceeded) throw error;
      // Un rechazo definitivo no quemó puntos ni dejó nada que conciliar: se retira la fila. El
      // detalle del proveedor queda en el log de integraciones.
      if (error instanceof PointsAccountNotFoundError) {
        await this.discardRedemptionAttempt(attempt.id);
        throw businessError(
          BadRequestException,
          'POINTS_ACCOUNT_NOT_FOUND',
          'El cliente no está registrado en Puntos Colombia.',
        );
      }
      // Un OTP inválido es definitivo y el comercio puede reintentarlo con un código nuevo.
      if (isInvalidOtp(error)) {
        await this.discardRedemptionAttempt(attempt.id);
        throw businessError(
          BadRequestException,
          'POINTS_OTP_INVALID',
          'El código OTP no es válido. Revísalo o solicita uno nuevo.',
        );
      }
      if (isAmbiguous(error)) {
        // Ambiguo sí conserva la fila: es la única prueba de lo que pudo haber pasado con los puntos.
        this.logger.warn(`Redención ${attempt.id} quedó por verificar.`);
        await this.redemptions.markUnverified(
          attempt.id,
          'POINTS_REDEMPTION_UNVERIFIED',
          safeMessage(error, 'No se pudo confirmar la redención.'),
        );
        throw new BadGatewayException({
          success: false,
          error: {
            code: 'POINTS_REDEMPTION_UNVERIFIED',
            message: 'No se pudo confirmar la redención.',
          },
        });
      }
      await this.discardRedemptionAttempt(attempt.id);
      throw businessError(BadRequestException, 'POINTS_REDEMPTION_REJECTED', 'No se pudo redimir.');
    }
  }

  /**
   * Pago mixto: redimir y acumular en una sola transacción del proveedor. Se guarda como una fila de
   * `points_redemptions` con `type: MIXED`, así que reutiliza la tabla, los estados, la asociación de
   * factura y la revocación de la redención sin crear una tercera operación en el panel.
   *
   * El navegador manda el total de la venta y los puntos que se redimen; la parte en dinero y su
   * estimación de acumulación se calculan aquí, y la cuenta se revalida antes de enviar.
   */
  async redeemMixed(input: PointsMixedRedemptionInput, user: SessionUser) {
    const locationCode = await this.location.requireLocationCode(user.id);
    const balance = await this.puntos
      .lookupAccount(input.documentNumber, input.documentType, locationCode)
      .catch((error) => {
        if (error instanceof PointsAccountNotFoundError) {
          throw businessError(
            BadRequestException,
            'POINTS_ACCOUNT_NOT_FOUND',
            'El cliente no está registrado en Puntos Colombia.',
          );
        }
        throw error;
      });
    // Las dos habilitaciones se exigen juntas: un pago mixto hace las dos operaciones a la vez.
    if (!balance.allowRedemption) {
      throw businessError(
        BadRequestException,
        'POINTS_REDEMPTION_NOT_ENABLED',
        'La cuenta no permite redimir puntos.',
      );
    }
    if (!balance.allowAccrual) {
      throw businessError(
        BadRequestException,
        'POINTS_ACCRUAL_NOT_ENABLED',
        'La cuenta no permite acumular puntos.',
      );
    }
    if (balance.pointsAmount < input.points) {
      throw businessError(
        BadRequestException,
        'POINTS_INSUFFICIENT_BALANCE',
        'Saldo insuficiente para redimir.',
      );
    }
    if (input.points < pointsRedemptionMinimum) {
      throw businessError(
        BadRequestException,
        'POINTS_REDEMPTION_BELOW_MINIMUM',
        `El mínimo para redimir son ${pointsRedemptionMinimum} puntos.`,
      );
    }

    // El total es el de la venta completa; la parte con puntos se recalcula desde los puntos y el
    // resto tiene que existir como pago en dinero.
    const saleTotal = new Prisma.Decimal(input.saleTotal);
    const redeemedAmount = new Prisma.Decimal(amountForRedemptionPoints(input.points));
    const cashAmount = saleTotal.minus(redeemedAmount);
    if (redeemedAmount.lte(0) || cashAmount.lte(0)) {
      throw businessError(
        BadRequestException,
        'POINTS_MIXED_INVALID_SPLIT',
        'El valor pagado con puntos debe ser menor que el total de la venta.',
      );
    }
    const pointsAccumulated = pointsForAccrualAmount(cashAmount.toNumber());

    // Igual que en la redención: el identificador se guarda antes del envío para poder conciliar.
    const now = new Date();
    const stamp = puntoColombiaDate(now).replace(/[-:T]/g, '');
    const transactionIdentifier: TransactionIdentifier = {
      terminalId: this.terminalId(),
      transactionId: stamp,
      cashierId: this.cashierId(),
      locationCode,
      transactionDate: puntoColombiaDate(now),
      nut: stamp,
    };

    const creation = await this.redemptions.createMixed({
      type: 'MIXED',
      documentNumber: input.documentNumber,
      documentType: input.documentType,
      customerName: balance.name,
      pointsRequested: input.points,
      amountCop: redeemedAmount,
      saleTotalCop: saleTotal,
      cashAmountCop: cashAmount,
      validationMethod: 'OTP',
      transactionIdentifier,
      createdByUserId: user.id,
    });
    // Primero el bloqueo: no se abre una segunda transacción para el mismo documento.
    if (creation.outcome === 'IN_PROGRESS') {
      throw businessError(
        ConflictException,
        'POINTS_MIXED_IN_PROGRESS',
        'El pago mixto está en curso.',
      );
    }
    if (creation.outcome === 'UNVERIFIED') {
      throw businessError(
        ConflictException,
        'POINTS_MIXED_UNVERIFIED',
        'El pago mixto anterior quedó por verificar.',
      );
    }
    const attempt = creation.redemption;

    /**
     * Distingue un fallo del proveedor de uno posterior. Si el proveedor ya confirmó la operación,
     * un error al guardar el resultado no puede borrar la fila: los puntos ya se movieron y el
     * intento es la única prueba local de lo que pasó.
     */
    let providerSucceeded = false;
    try {
      const result = await this.puntos.processPurchaseAndRedemption({
        documentNumber: input.documentNumber,
        documentType: input.documentType,
        pin: input.pin,
        pointsRedeemed: input.points,
        pointsAccumulated,
        redeemedAmountCop: redeemedAmount.toNumber(),
        cashAmountCop: cashAmount.toNumber(),
        transactionIdentifier,
      });
      providerSucceeded = true;
      const applied = await this.redemptions.markApplied(attempt.id, result);
      return serializeRedemption(applied, { diagnosis: user.role === 'ADMIN' });
    } catch (error) {
      if (providerSucceeded) throw error;
      // Un rechazo definitivo no movió puntos ni dejó nada que conciliar: se retira la fila. El
      // proveedor y su respuesta quedan registrados en el log de integraciones.
      if (error instanceof PointsAccountNotFoundError) {
        await this.discardMixedAttempt(attempt.id);
        throw businessError(
          BadRequestException,
          'POINTS_ACCOUNT_NOT_FOUND',
          'El cliente no está registrado en Puntos Colombia.',
        );
      }
      // Mismo caso que la redención: el proveedor rechazó el código, no la transacción.
      if (isInvalidOtp(error)) {
        await this.discardMixedAttempt(attempt.id);
        throw businessError(
          BadRequestException,
          'POINTS_OTP_INVALID',
          'El código OTP no es válido. Revísalo o solicita uno nuevo.',
        );
      }
      if (isAmbiguous(error)) {
        // Ambiguo sí conserva la fila: es la única prueba de lo que pudo haber pasado con los puntos.
        this.logger.warn(`Pago mixto ${attempt.id} quedó por verificar.`);
        await this.redemptions.markUnverified(
          attempt.id,
          'POINTS_MIXED_UNVERIFIED',
          safeMessage(error, 'No se pudo confirmar el pago mixto.'),
        );
        throw new BadGatewayException({
          success: false,
          error: {
            code: 'POINTS_MIXED_UNVERIFIED',
            message: 'No se pudo confirmar el pago mixto.',
          },
        });
      }
      await this.discardMixedAttempt(attempt.id);
      throw businessError(
        BadRequestException,
        'POINTS_MIXED_REJECTED',
        'No se pudo procesar el pago mixto.',
      );
    }
  }

  /**
   * Retira una redención rechazada de forma definitiva. El detalle del proveedor ya quedó en el log
   * de integraciones; la fila solo añadiría ruido a la tabla porque no hay nada que conciliar.
   */
  private async discardRedemptionAttempt(id: number) {
    try {
      await this.redemptions.discardRedemption(id);
    } catch {
      this.logger.warn(`No se pudo retirar la redención ${id} del panel.`);
    }
  }

  /**
   * Retira el intento mixto de un rechazo definitivo. El detalle del proveedor ya quedó en el log de
   * integraciones; la fila solo añadiría ruido a la tabla porque no hay nada que conciliar.
   */
  private async discardMixedAttempt(id: number) {
    try {
      await this.redemptions.discardMixed(id);
    } catch {
      // Un fallo al limpiar no debe ocultar el rechazo original. Si la fila queda, el bloqueo de
      // operaciones abiertas la delata y se puede resolver a mano.
      this.logger.warn(`No se pudo retirar el intento mixto ${id} del panel.`);
    }
  }

  /**
   * Asocia la factura de Siigo que documenta la venta. Es el paso que cierra la redención: hasta que
   * exista, los puntos del cliente están gastados sin un documento que los respalde.
   */
  async attachInvoice(id: number, input: PointsRedemptionInvoiceInput, user: SessionUser) {
    const redemption = await this.redemptions.find(id);
    if (!redemption) {
      throw businessError(
        NotFoundException,
        'POINTS_REDEMPTION_NOT_FOUND',
        'La redención no existe en el panel.',
      );
    }
    if (redemption.status !== 'PENDING_INVOICE') {
      throw businessError(
        ConflictException,
        'POINTS_REDEMPTION_NOT_PENDING',
        'Esta redención ya tiene factura.',
      );
    }

    const { prefix, sellerId } = await this.invoices.resolveInvoicePrefix(user, input.ownerId);
    const name = `${prefix}${input.number}`;
    const invoice = await this.siigo.findInvoiceByName(name);
    if (!invoice) {
      throw businessError(
        NotFoundException,
        'POINTS_INVOICE_NOT_FOUND',
        `No encontramos la factura ${name} en Siigo.`,
      );
    }
    // La redención pertenece al comercial que la hizo, no al seller de Siigo: varios comparten seller
    // desde que el negocio cerró cuentas, y ahí el único que distingue es el usuario del CRM. Los
    // roles con alcance global (ADMIN y SUPERVISOR) operan en nombre de cualquiera.
    if (!hasGlobalScope(user.role) && redemption.createdByUserId !== user.id) {
      throw businessError(
        ForbiddenException,
        'POINTS_REDEMPTION_NOT_OWNED',
        'La redención pertenece a otro comercial.',
      );
    }
    if (!hasGlobalScope(user.role) && sellerId !== invoice.sellerId) {
      throw businessError(
        ForbiddenException,
        'POINTS_INVOICE_NOT_OWNED',
        'La factura es de otro seller en Siigo.',
      );
    }

    /**
     * El pago mixto añade dos comprobaciones que la redención normal no tiene: la factura tiene que
     * cuadrar con el total que se procesó y no puede documentar otro movimiento. La API de Siigo que
     * se consulta aquí no expone el desglose de medios de pago, así que solo se valida el total.
     */
    if (redemption.type === 'MIXED') {
      const invoiceTotal = new Prisma.Decimal(invoice.total.toFixed(2));
      if (redemption.saleTotalCop === null || !invoiceTotal.equals(redemption.saleTotalCop)) {
        throw businessError(
          ConflictException,
          'POINTS_MIXED_TOTAL_MISMATCH',
          `El total de la factura no coincide con el del pago mixto (${redemption.saleTotalCop?.toFixed(2) ?? '—'}).`,
        );
      }
      if (await this.redemptions.invoiceNameTaken(invoice.name, redemption.id)) {
        throw businessError(
          ConflictException,
          'POINTS_INVOICE_ALREADY_ASSOCIATED',
          'La factura ya está asociada a otro movimiento del panel.',
        );
      }
      if (await this.invoices.isInvoiceRegistered(invoice.name)) {
        throw businessError(
          ConflictException,
          'POINTS_INVOICE_ALREADY_REGISTERED',
          'La factura ya está registrada en el panel para acumular.',
        );
      }
    }

    const updated = await this.redemptions.attachInvoice(id, {
      siigoInvoiceId: invoice.id,
      invoiceName: invoice.name,
      invoiceDate: new Date(`${invoice.date}T00:00:00.000Z`),
      invoiceTotal: new Prisma.Decimal(invoice.total.toFixed(2)),
    });
    return serializeRedemption(updated, { diagnosis: user.role === 'ADMIN' });
  }

  /**
   * Anula una redención: los puntos vuelven a la cuenta del cliente. Usa el mismo endpoint de
   * anulación que la acumulación, con la misma forma de cuerpo pero el identificador de la redención
   * como original.
   *
   * Se permite tanto antes como después de asociar la factura, porque el caso típico es justo ese:
   * la venta se facturó mal y hay que devolver los puntos. La factura se conserva en la fila como
   * dato histórico —existe en Siigo— y la redención queda en `REVOKED`.
   */
  async revoke(id: number, user: SessionUser) {
    const redemption = await this.redemptions.find(id);
    if (!redemption) {
      throw businessError(
        NotFoundException,
        'POINTS_REDEMPTION_NOT_FOUND',
        'La redención no existe en el panel.',
      );
    }

    // El identificador original se reutiliza tal cual: es el que el proveedor reconoce. El de la
    // anulación es nuevo, solo se distingue del original por la fecha y lleva el punto de venta de
    // quien la ejecuta.
    const locationCode = await this.location.requireLocationCode(user.id);
    const original = redemption.transactionIdentifier as unknown as TransactionIdentifier;
    const now = new Date();
    const stamp = puntoColombiaDate(now).replace(/[-:T]/g, '');
    const cancellation: TransactionIdentifier = {
      terminalId: this.terminalId(),
      transactionId: stamp,
      cashierId: this.cashierId(),
      locationCode,
      transactionDate: puntoColombiaDate(now),
      nut: stamp,
    };

    const claim = await this.redemptions.claimRevocation(id, user.id, { ...cancellation });
    if (claim.outcome === 'NOT_FOUND') {
      throw businessError(
        NotFoundException,
        'POINTS_REDEMPTION_NOT_FOUND',
        'La redención no existe en el panel.',
      );
    }
    if (claim.outcome === 'NOT_REDEEMED') {
      throw businessError(
        ConflictException,
        'POINTS_REDEMPTION_NOT_REDEEMED',
        'La redención no llegó a aplicarse.',
      );
    }
    if (claim.outcome === 'ALREADY_REVOKED') {
      throw businessError(
        ConflictException,
        'POINTS_REDEMPTION_ALREADY_REVOKED',
        'Esta redención ya fue revocada.',
      );
    }
    if (claim.outcome === 'IN_PROGRESS') {
      throw businessError(
        ConflictException,
        'POINTS_REVOCATION_IN_PROGRESS',
        'La revocación está en curso.',
      );
    }
    if (claim.outcome === 'UNVERIFIED') {
      throw businessError(
        ConflictException,
        'POINTS_REVOCATION_UNVERIFIED',
        'La revocación anterior quedó por verificar.',
      );
    }

    const points = redemption.pointsRedeemed ?? redemption.pointsRequested;
    try {
      await this.puntos.cancelTransaction(original, cancellation);
      await this.redemptions.markRevoked(id);
      await this.logs.record({
        integration: 'PUNTOS_COLOMBIA',
        operation: 'redemption.cancel',
        outcome: 'SUCCESS',
        code: 'POINTS_REDEMPTION_REVOKED',
        message: `Redención ${id}: se revocaron ${points} puntos del documento ${redemption.documentNumber}.`,
        responseBody: { original, cancellation },
        referenceType: 'POINTS_REDEMPTION',
        referenceId: id,
        userId: user.id,
      });
      return this.detail(id, user);
    } catch (error) {
      // Un rechazo del proveedor es definitivo: reintentar con los mismos datos daría lo mismo. Un
      // 404 de la anulación también lo es: la operación original no existe en el proveedor.
      const rejected =
        error instanceof PointsCancellationRejectedError ||
        error instanceof IntegrationResourceMissingException;
      const unverified =
        !rejected && !(error instanceof IntegrationAuthenticationException) && isAmbiguous(error);
      const code = rejected
        ? 'POINTS_REVOCATION_REJECTED'
        : unverified
          ? 'POINTS_REVOCATION_UNVERIFIED'
          : 'POINTS_REVOCATION_FAILED';
      const storedMessage = safeMessage(error, 'No se pudo anular los puntos.');
      const clientMessage = unverified
        ? 'No se pudo confirmar la anulación.'
        : 'No se pudo anular los puntos.';
      await this.redemptions.markRevocationFailed(
        id,
        claim.previousStatus,
        providerCodeOf(error) ?? code,
        storedMessage,
        unverified,
      );
      this.logger.warn(`Revocación de la redención ${id} falló (${code}).`);
      throw new BadGatewayException({
        success: false,
        error: { code, message: clientMessage },
      });
    }
  }

  /**
   * Resuelve a mano una redención «Por verificar». No llama a Puntos Colombia: el administrador ya
   * validó por fuera si los puntos se aplicaron, y aquí solo se registra el resultado con su
   * referencia. Es la única salida de ese estado, que de otro modo no permite facturar, reintentar
   * ni eliminar la fila.
   */
  async reconcile(id: number, input: PointsRedemptionReconcileInput, user: SessionUser) {
    const redemption = await this.redemptions.find(id);
    if (!redemption) {
      throw businessError(
        NotFoundException,
        'POINTS_REDEMPTION_NOT_FOUND',
        'La redención no existe en el panel.',
      );
    }
    if (redemption.status !== 'UNVERIFIED') {
      throw businessError(
        ConflictException,
        'POINTS_REDEMPTION_NOT_UNVERIFIED',
        'Solo se puede conciliar una redención que quedó por verificar.',
      );
    }

    const updated = await this.redemptions.reconcile(id, {
      outcome: input.outcome,
      note: input.note,
      approbationNumber: input.outcome === 'APPLIED' ? (input.approbationNumber ?? null) : null,
      userId: user.id,
    });
    if (!updated) {
      throw businessError(
        ConflictException,
        'POINTS_REDEMPTION_ALREADY_RECONCILED',
        'La redención ya fue resuelta por otra persona.',
      );
    }

    await this.logs.record({
      integration: 'PUNTOS_COLOMBIA',
      operation: 'redemption.reconcile',
      outcome: 'SUCCESS',
      code:
        input.outcome === 'APPLIED'
          ? 'POINTS_REDEMPTION_RECONCILED_APPLIED'
          : 'POINTS_REDEMPTION_RECONCILED_NOT_APPLIED',
      message:
        input.outcome === 'APPLIED'
          ? `Redención ${id} conciliada como aplicada: queda por facturar.`
          : `Redención ${id} conciliada como no aplicada: queda fallida.`,
      responseBody: {
        outcome: input.outcome,
        approbationNumber: input.approbationNumber ?? null,
        note: input.note,
      },
      referenceType: 'POINTS_REDEMPTION',
      referenceId: id,
      userId: user.id,
    });
    this.logger.log(`Redención ${id} conciliada como ${input.outcome} por ${user.id}.`);
    return serializeRedemption(updated, { diagnosis: user.role === 'ADMIN' });
  }

  /**
   * Quita la redención del panel. Existe para las operaciones de prueba: una redención ya resuelta no
   * ofrece ninguna acción, así que sin esto se queda en la tabla para siempre.
   *
   * No se llama al proveedor: la redención ya está resuelta y lo que se borra es el registro local.
   * Lo que queda por conciliar —un intento en curso o una anulación sin confirmar— no se borra.
   */
  async remove(id: number, user: SessionUser) {
    const redemption = await this.redemptions.find(id);
    if (!redemption) {
      throw businessError(
        NotFoundException,
        'POINTS_REDEMPTION_NOT_FOUND',
        'La redención no existe en el panel.',
      );
    }
    // Igual que al asociar la factura: la redención es del comercial que la hizo, no del seller.
    // Los roles con alcance global (ADMIN y SUPERVISOR) operan en nombre de cualquiera.
    if (!hasGlobalScope(user.role) && redemption.createdByUserId !== user.id) {
      throw businessError(
        ForbiddenException,
        'POINTS_REDEMPTION_NOT_OWNED',
        'La redención pertenece a otro comercial.',
      );
    }

    const result = await this.redemptions.remove(id);
    if (result.outcome === 'NOT_FOUND') {
      throw businessError(
        NotFoundException,
        'POINTS_REDEMPTION_NOT_FOUND',
        'La redención no existe en el panel.',
      );
    }
    if (result.outcome === 'NOT_DELETABLE') {
      throw businessError(
        ConflictException,
        'POINTS_REDEMPTION_NOT_DELETABLE',
        'Esta redención todavía tiene una operación por confirmar.',
      );
    }
    this.logger.log(
      `Redención ${id} del documento ${result.documentNumber} eliminada del panel por ${user.id}.`,
    );
    return { success: true as const };
  }

  /** La redención tal como la ve el panel, para responder a sus propias acciones. */
  private async detail(id: number, user: SessionUser) {
    const redemption = await this.redemptions.find(id);
    if (!redemption) {
      throw businessError(
        NotFoundException,
        'POINTS_REDEMPTION_NOT_FOUND',
        'La redención no existe en el panel.',
      );
    }
    return serializeRedemption(redemption, { diagnosis: user.role === 'ADMIN' });
  }
}
