import type { PointsDocumentType, PointsInvoiceListQuery } from '@sevale/validation';
import type { PointsErrorDiagnosis } from '@sevale/shared';
import { apiUrl } from '../config/api-url';

export type PointsInvoiceStatus =
  'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'UNVERIFIED' | 'REVOKING' | 'REVOKED';

/** La redención tiene su propio ciclo: nace esperando la factura que documenta la venta. */
export type PointsRedemptionStatus =
  'PROCESSING' | 'PENDING_INVOICE' | 'COMPLETED' | 'FAILED' | 'UNVERIFIED' | 'REVOKING' | 'REVOKED';

export type PointsRedemptionRecord = {
  id: number;
  kind: 'REDEMPTION';
  /** `MIXED` es el pago mixto; comparte fila, estados y acciones con la redención. */
  type: 'REDEMPTION' | 'MIXED';
  documentNumber: string;
  documentType: string;
  customerName: string | null;
  pointsRequested: number;
  pointsRedeemed: number | null;
  /** Puntos acreditados por la parte pagada en dinero. Solo lo trae un pago mixto. */
  pointsEarned: number | null;
  pointsBalance: number | null;
  amountCop: string;
  /** Total de la venta y parte pagada con dinero. Solo lo trae un pago mixto. */
  saleTotalCop: string | null;
  cashAmountCop: string | null;
  approbationNumber: string | null;
  validationMethod: string | null;
  status: PointsRedemptionStatus;
  errorCode: string | null;
  errorMessage: string | null;
  /** Traducción del error para el administrador. Nula para el resto de roles. */
  diagnosis: PointsErrorDiagnosis | null;
  invoice: { name: string; date: string | null; total: string | null } | null;
  completedAt: string | null;
  createdBy: { id: string; name: string; email: string } | null;
  createdAt: string;
  /** Anulación de la redención. Nula mientras nadie la haya intentado. */
  revocationStatus: 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'UNVERIFIED' | null;
  revocationErrorCode: string | null;
  revocationErrorMessage: string | null;
  /** Traducción del error de anulación para el administrador. */
  revocationDiagnosis: PointsErrorDiagnosis | null;
  revokedAt: string | null;
  /** Identificador exacto que viajó al proveedor. Solo lo recibe el administrador. */
  transactionIdentifier: {
    terminalId: string;
    transactionId: string;
    cashierId: string;
    locationCode: string;
    transactionDate: string;
    nut: string;
  } | null;
  /** Conciliación manual de un resultado ambiguo. Solo la recibe el administrador. */
  reconciliation: {
    outcome: 'APPLIED' | 'NOT_APPLIED';
    note: string | null;
    reconciledAt: string | null;
    reconciledBy: { id: string; name: string } | null;
  } | null;
};

/** Fila del panel: una acumulación con su factura, o una redención sin factura todavía. */
export type PointsPanelRow = (PointsInvoiceRecord & { kind: 'ACCRUAL' }) | PointsRedemptionRecord;

/** Línea de la factura, con el producto del inventario cuando su SKU coincide. */
export type PointsInvoiceItemRecord = {
  code: string;
  description: string;
  quantity: number;
  price: number;
  /** Importe de la línea, no el unitario. */
  total: number;
  /** Nulo cuando el SKU no está importado: la línea se muestra igual, con la descripción de Siigo. */
  product: {
    sku: string;
    productName: string;
    imageUrl: string | null;
    store: 'SERATUS' | 'PALI';
  } | null;
};

export type PointsInvoiceRecord = {
  id: number;
  source: 'SIIGO' | 'UAT_SEED';
  siigoInvoiceId: string | null;
  name: string;
  invoiceDate: string;
  sellerId: number | null;
  sellerName: string | null;
  customerIdentification: string;
  customerDocumentType: string | null;
  total: string;
  itemCount: number;
  points: number;
  status: PointsInvoiceStatus;
  completedAt: string | null;
  createdBy: { id: string; name: string; email: string } | null;
  createdAt: string;
  /** Solo lo trae el detalle; el listado no consulta Siigo. Nulo = no se pudo consultar. */
  items?: PointsInvoiceItemRecord[] | null;
  accrual: {
    id: number;
    status: 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'UNVERIFIED';
    pointsRequested: number;
    pointsEarned: number | null;
    pointsBalance: number | null;
    approbationNumber: string | null;
    balanceValueInMoney: string | null;
    balanceCheckedAt: string | null;
    documentNumber: string;
    documentType: string;
    errorCode: string | null;
    errorMessage: string | null;
    /** Traducción del error para el administrador. Nula para el resto de roles. */
    diagnosis: PointsErrorDiagnosis | null;
    /** Anulación de la acumulación. Nulo mientras nadie la haya intentado. */
    revocationStatus: 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'UNVERIFIED' | null;
    revocationErrorCode: string | null;
    revocationErrorMessage: string | null;
    revocationDiagnosis: PointsErrorDiagnosis | null;
    revokedAt: string | null;
    revokedBy: { id: string; name: string } | null;
    completedAt: string | null;
    createdAt: string;
    user: { id: string; name: string };
  } | null;
};

export type PointsInvoiceListResponse = {
  data: PointsPanelRow[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};

export type PointsInvoicePreview = {
  invoice: {
    id: string;
    name: string;
    date: string;
    sellerId: number;
    total: string;
    customerIdentification: string;
    itemCount: number;
    points: number;
  };
  /** Ya registrada en el panel: se abre su fila en lugar de duplicarla. */
  existingId: number | null;
};

export type PointsBalanceRecord = {
  name: string | null;
  pointsAmount: number;
  pointsValueInMoney: number;
  allowAccrual: boolean;
  allowRedemption: boolean;
};

export type PointsLookupResult = { found: true; balance: PointsBalanceRecord } | { found: false };

export type PointsAccrualResponse = {
  invoice: PointsInvoiceRecord;
  pointsEarned: number;
  pointsBalance: number;
  balanceValueInMoney: number | null;
};

export type PointsPrefixOption = {
  prefix: string;
  sellerId: number | null;
  userName: string;
  /** Identifica al comercial en el CRM: el seller se comparte y no distingue a dos personas. */
  userId: string;
};

type ApiErrorBody = { message?: string; error?: { code?: string; message?: string } };

/** Error del API con el código de negocio, para que el modal pueda reaccionar a casos concretos. */
export class PointsApiError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'PointsApiError';
  }
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
    throw new PointsApiError(
      body.error?.message || body.message || 'No pudimos completar la solicitud.',
      body.error?.code ?? null,
    );
  }
  return response.json() as Promise<T>;
}

export const pointsColombiaApi = {
  list: (input: PointsInvoiceListQuery) => {
    const query = new URLSearchParams({
      search: input.search,
      status: input.status ?? 'all',
      page: String(input.page),
      pageSize: String(input.pageSize),
    });
    if (input.ownerId) query.set('ownerId', input.ownerId);
    if (input.dateFrom) query.set('dateFrom', input.dateFrom.toISOString());
    if (input.dateTo) query.set('dateTo', input.dateTo.toISOString());
    return apiRequest<PointsInvoiceListResponse>(`/api/points-colombia/invoices?${query}`);
  },
  prefixes: () => apiRequest<PointsPrefixOption[]>('/api/points-colombia/invoices/prefixes'),
  /** Ayudas de certificación habilitadas en el servidor; en producción `uatEnabled` es false. */
  config: () => apiRequest<{ uatEnabled: boolean }>('/api/points-colombia/config'),
  detail: (id: number) => apiRequest<PointsInvoiceRecord>(`/api/points-colombia/invoices/${id}`),
  search: (number: string, ownerId?: string) =>
    apiRequest<PointsInvoicePreview>('/api/points-colombia/invoices/search', {
      method: 'POST',
      body: JSON.stringify(ownerId ? { number, ownerId } : { number }),
    }),
  register: (number: string, ownerId?: string) =>
    apiRequest<PointsInvoiceRecord>('/api/points-colombia/invoices', {
      method: 'POST',
      body: JSON.stringify(ownerId ? { number, ownerId } : { number }),
    }),
  lookupAccount: (documentNumber: string, documentType: PointsDocumentType) =>
    apiRequest<PointsLookupResult>('/api/points-colombia/accounts/lookup', {
      method: 'POST',
      body: JSON.stringify({ documentNumber, documentType }),
    }),
  accrue: (id: number, documentNumber: string, documentType: PointsDocumentType) =>
    apiRequest<PointsAccrualResponse>(`/api/points-colombia/invoices/${id}/accrue`, {
      method: 'POST',
      body: JSON.stringify({ documentNumber, documentType }),
    }),
  /** Anula los puntos ya acreditados. No necesita datos del navegador: todo sale del intento. */
  revoke: (id: number) =>
    apiRequest<PointsInvoiceRecord>(`/api/points-colombia/invoices/${id}/revoke`, {
      method: 'POST',
    }),
  /**
   * Quita la factura del panel. Solo se permite si nunca se operó en Puntos Colombia.
   */
  remove: (id: number) =>
    apiRequest<{ success: true; name: string }>(`/api/points-colombia/invoices/${id}`, {
      method: 'DELETE',
    }),
  /** Alta manual de una factura de prueba, para no depender del seed. */
  createUat: (input: {
    name: string;
    invoiceDate: string;
    customerIdentification: string;
    documentType: PointsDocumentType;
    total: string;
  }) =>
    apiRequest<PointsInvoiceRecord>('/api/points-colombia/invoices/uat', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  // --- Redención ---------------------------------------------------------------------------------
  /** Primer paso del modal: el cliente existe y cuántos puntos tiene. */
  redemptionLookup: (documentNumber: string, documentType: PointsDocumentType) =>
    apiRequest<PointsLookupResult>('/api/points-colombia/redemptions/lookup', {
      method: 'POST',
      body: JSON.stringify({ documentNumber, documentType }),
    }),
  /** Pide el código al cliente. La respuesta nunca trae el código. */
  redemptionChallenge: (documentNumber: string, documentType: PointsDocumentType) =>
    apiRequest<{ validationMethod: string; suggestedMessage: string | null }>(
      '/api/points-colombia/redemptions/challenge',
      { method: 'POST', body: JSON.stringify({ documentNumber, documentType }) },
    ),
  redeem: (input: {
    documentNumber: string;
    documentType: PointsDocumentType;
    points: number;
    pin: string;
  }) =>
    apiRequest<PointsRedemptionRecord>('/api/points-colombia/redemptions', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /**
   * Pago mixto: una sola transacción que redime y acumula. El backend calcula la parte en dinero y
   * la estimación de acumulación desde el total de la venta.
   */
  redeemMixed: (input: {
    documentNumber: string;
    documentType: PointsDocumentType;
    points: number;
    pin: string;
    saleTotal: string;
  }) =>
    apiRequest<PointsRedemptionRecord>('/api/points-colombia/redemptions/mixed', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /** Asocia la factura de Siigo que documenta la venta y cierra la redención. */
  attachRedemptionInvoice: (id: number, number: string, ownerId?: string) =>
    apiRequest<PointsRedemptionRecord>(`/api/points-colombia/redemptions/${id}/invoice`, {
      method: 'POST',
      body: JSON.stringify(ownerId ? { number, ownerId } : { number }),
    }),
  /** Anula la redención: los puntos vuelven a la cuenta del cliente. */
  revokeRedemption: (id: number) =>
    apiRequest<PointsRedemptionRecord>(`/api/points-colombia/redemptions/${id}/revoke`, {
      method: 'POST',
    }),
  /**
   * Resuelve una redención «Por verificar» después de validarla con Puntos Colombia. No llama al
   * proveedor: registra si los puntos se aplicaron y la referencia de la validación.
   */
  reconcileRedemption: (
    id: number,
    input: { outcome: 'APPLIED' | 'NOT_APPLIED'; note: string; approbationNumber?: string },
  ) =>
    apiRequest<PointsRedemptionRecord>(`/api/points-colombia/redemptions/${id}/reconcile`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /** Quita la redención del panel. No habla con el proveedor: borra el registro local. */
  removeRedemption: (id: number) =>
    apiRequest<{ success: true }>(`/api/points-colombia/redemptions/${id}`, { method: 'DELETE' }),
};
