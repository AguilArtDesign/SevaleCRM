import type {
  CreateOrderCommentInput,
  CreateOrderOperationInput,
  UpdateOrderOperationInput,
  UpdateShipmentInput,
} from '@sevale/validation';
import type { CustomerRecord } from '../customers/api';
import type { ProductRecord, ProductStore } from '../inventory/api';
import { apiUrl } from '../config/api-url';

export type OrderStatus = 'PENDING' | 'COMPLETED' | 'CANCELLED';
export type OrderSource = 'CRM' | 'WOOCOMMERCE';
export type OrderSyncStatus = 'PENDING' | 'SYNCING' | 'SYNCED' | 'ERROR';

export type OrderListRecord = {
  id: number;
  operationId: number;
  operationCode: string;
  source: OrderSource;
  status: OrderStatus;
  currency: 'COP' | 'USD';
  store: ProductStore;
  wooOrderId: string | null;
  wooStatus: string | null;
  /** Fecha de creación del pedido en WooCommerce; la del CRM mientras no exista en la tienda. */
  wooCreatedAt: string | null;
  syncStatus: OrderSyncStatus;
  lastSyncAt: string | null;
  lastSyncErrorCode: string | null;
  lastSyncErrorMessage: string | null;
  subtotal: string;
  discountTotal: string;
  shippingTotal: string;
  total: string;
  createdAt: string;
  updatedAt: string;
  /**
   * Cuándo el comercial reabrió un pedido que la tienda tenía cancelado. La fila muestra «Reabierto»
   * en vez del estado de la tienda, que seguirá en cancelado hasta que allá lo muevan.
   */
  reopenedAt: string | null;
  /** Si el pedido entra en la ventana de reapertura; el backend aplica la misma regla. */
  reopenAllowed: boolean;
  /**
   * Si la operación puede cerrarse desde el CRM. Lo decide el backend: una operación del CRM
   * siempre, una de la tienda solo si la reabrieron o si la tienda la dejó esperando gestión.
   */
  completionAllowed: boolean;
  /** Si el envío ya tiene guía y transportadora; entonces Pedidos ofrece verlo en solo lectura. */
  shipmentReady: boolean;
  /** Qué ofrece la acción de la fila: crear la cotización, actualizarla o abrir la que ya existe. */
  quotationAction: 'CREATE' | 'UPDATE' | 'VIEW';
  /**
   * La cotización ya creada en Siigo, para mostrarla en su columna. `name` es el identificador que
   * ve el cliente (`C-1-844`) y `url` el enlace público del documento.
   */
  quotation: { number: string | null; name: string; url: string | null } | null;
  /**
   * Si el pedido admite que se le cree o actualice la cotización. Lo decide el backend porque ahí
   * vive la regla del corte de los pedidos completados.
   */
  quotationAllowed: boolean;
  customer: Pick<
    CustomerRecord,
    'id' | 'displayName' | 'personType' | 'documentType' | 'documentNumber' | 'email'
  >;
};

export type OrderItemRecord = {
  id: number;
  productId: number | null;
  skuSnapshot: string;
  nameSnapshot: string;
  storeSnapshot: ProductStore;
  quantity: number;
  originalPrice: string | null;
  unitPrice: string;
  priceModified: boolean;
  subtotal: string;
  discountTotal: string;
  total: string;
  product: Pick<ProductRecord, 'id' | 'sku' | 'productName' | 'store' | 'imageUrl'> | null;
};

export type OrderCustomerRecord = Omit<CustomerRecord, 'integrations' | 'location'>;

export type OrderDetailRecord = {
  id: number;
  operationCode: string;
  source: OrderSource;
  status: OrderStatus;
  /** Marca de reapertura: el pedido se está trabajando otra vez desde el CRM. */
  reopenedAt: string | null;
  currency: 'COP' | 'USD';
  subtotal: string;
  discountTotal: string;
  shippingTotal: string;
  total: string;
  createdAt: string;
  updatedAt: string;
  customer: OrderCustomerRecord;
  createdBy: { id: string; name: string; email: string } | null;
  /** Quién modificó la operación por última vez; nulo mientras nadie la haya modificado. */
  updatedBy: { id: string; name: string; email: string } | null;
  /** Cuándo fue esa modificación, no la última escritura del sistema. */
  updatedByAt: string | null;
  paymentMethod: string | null;
  paymentMethodTitle: string | null;
  /** Nota del comprador: viaja a WooCommerce como `customer_note`. */
  customerNote: string | null;
  shippingMethod: string | null;
  shippingMethodTitle: string | null;
  couponId: number | null;
  couponCode: string | null;
  couponType: string | null;
  couponAmount: string | null;
  billingFirstName: string | null;
  billingLastName: string | null;
  billingCompany: string | null;
  billingAddress1: string | null;
  billingAddress2: string | null;
  billingCity: string | null;
  billingState: string | null;
  billingPostcode: string | null;
  billingCountry: string | null;
  billingEmail: string | null;
  billingPhone: string | null;
  shippingFirstName: string | null;
  shippingLastName: string | null;
  shippingCompany: string | null;
  shippingAddress1: string | null;
  shippingAddress2: string | null;
  shippingCity: string | null;
  shippingState: string | null;
  shippingPostcode: string | null;
  shippingCountry: string | null;
  shippingPhone: string | null;
  shipment: {
    id: number;
    carrier: string | null;
    trackingNumber: string | null;
    status: string | null;
    createdAt: string;
    updatedAt: string;
    events: Array<{
      id: number;
      status: string | null;
      note: string | null;
      createdAt: string;
      createdBy: { id: string; name: string; email: string } | null;
    }>;
    storeSyncs: Array<{
      id: number;
      store: ProductStore;
      syncStatus: OrderSyncStatus;
      lastSyncAt: string | null;
      lastSyncErrorCode: string | null;
      lastSyncErrorMessage: string | null;
    }>;
  } | null;
  siigoQuotation: {
    id: number;
    externalId: string | null;
    number: string | null;
    name: string | null;
    url: string | null;
    sellerId: string | null;
    status: string | null;
    syncedAt: string | null;
    exchangeRate: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: string;
    updatedAt: string;
  } | null;
  orders: Array<{
    id: number;
    store: ProductStore;
    wooOrderId: string | null;
    wooStatus: string | null;
    /** Fecha de creación en WooCommerce; el backend la incluye y aún no estaba declarada aquí. */
    wooCreatedAt: string | null;
    syncStatus: OrderSyncStatus;
    lastSyncAt: string | null;
    lastSyncErrorCode: string | null;
    lastSyncErrorMessage: string | null;
    subtotal: string;
    discountTotal: string;
    shippingTotal: string;
    total: string;
    items: OrderItemRecord[];
    coupons: Array<{ id: number; code: string; discountTotal: string }>;
  }>;
};

export type SiigoQuotationPreviewRecord = {
  operationCode: string;
  currency: 'COP' | 'USD';
  /** De dónde salió la operación: un pedido de la tienda no tiene comercial del CRM. */
  source: OrderSource;
  customer: {
    id: number;
    displayName: string;
    documentType: string;
    documentTypeLabel: string;
    documentNumber: string;
  };
  seller: { id: number | null; name: string; email: string };
  /** Quién disparó la última cotización y cuándo; nulo si nunca se intentó. */
  lastSync: { name: string | null; at: string } | null;
  documentId: number;
  costCenter: number;
  tax: { id: number; label: string };
  exchangeRate: { required: boolean; value: number | null; validFrom: string | null };
  items: Array<{
    kind: 'PRODUCT' | 'SHIPPING';
    code: string;
    description: string;
    quantity: number;
    grossPrice: number;
    price: number;
    /** Descuento en porcentaje, como lo aplica Siigo por producto. */
    discount: number;
    store: ProductStore | null;
  }>;
  issues: Array<{ code: string; message: string }>;
  /**
   * La cotización existe en Siigo y no está al día con el pedido: cambió después de cotizarse o su
   * último intento de actualización falló. Se reenvía como actualización sobre el mismo documento.
   */
  quotationOutdated: boolean;
  quotation: {
    status: string | null;
    number: string | null;
    name: string | null;
    url: string | null;
    syncedAt: string | null;
    errorCode: string | null;
    errorMessage: string | null;
  } | null;
};

export type OrderListResponse = {
  data: OrderListRecord[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};

export type OrderListInput = {
  search: string;
  status: OrderStatus | '';
  source: OrderSource | '';
  store: ProductStore | '';
  page: number;
  pageSize: number;
  sort: 'operationCode' | 'status' | 'source' | 'total' | 'createdAt';
  order: 'asc' | 'desc';
};

export type CustomerOrdersResponse = {
  data: CustomerOrderRecord[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  summary: {
    totalOrders: number;
    completedTotals: Array<{ currency: 'COP' | 'USD'; total: string }>;
  };
};

/** Un pedido de tienda del cliente, con lo necesario para pintar la fila y su detalle. */
export type CustomerOrderRecord = {
  id: number;
  store: ProductStore;
  wooOrderId: string | null;
  wooStatus: string | null;
  syncStatus: OrderSyncStatus;
  lastSyncAt: string | null;
  lastSyncErrorCode: string | null;
  lastSyncErrorMessage: string | null;
  subtotal: string;
  discountTotal: string;
  shippingTotal: string;
  total: string;
  operationId: number;
  operationCode: string;
  source: OrderSource;
  status: OrderStatus;
  currency: 'COP' | 'USD';
  /** Fecha de creación del pedido en WooCommerce; la del CRM mientras no exista en la tienda. */
  wooCreatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  paymentMethod: string | null;
  paymentMethodTitle: string | null;
  createdBy: { id: string; name: string; email: string } | null;
  billing: {
    firstName: string | null;
    lastName: string | null;
    company: string | null;
    address1: string | null;
    address2: string | null;
    city: string | null;
    state: string | null;
    postcode: string | null;
    country: string | null;
    email: string | null;
    phone: string | null;
  };
  shipping: {
    method: string | null;
    methodTitle: string | null;
    firstName: string | null;
    lastName: string | null;
    address1: string | null;
    address2: string | null;
    city: string | null;
    state: string | null;
    postcode: string | null;
    country: string | null;
    phone: string | null;
  };
  items: OrderItemRecord[];
  coupons: Array<{ id: number; code: string; discountTotal: string }>;
};

/** Cada campo que cambió en una edición, con el valor guardado antes y después. */
export type OrderEventChange = { field: string; from: unknown; to: unknown };

export type OrderEventRecord = {
  id: number;
  operationId: number | null;
  action: 'CREATED' | 'UPDATED' | 'COMPLETED' | 'SYNCED' | 'QUOTED' | 'DELETED';
  /** `BACKFILL` marca las filas reconstruidas; hoy no se escriben, pero el panel las tolera. */
  origin: 'LIVE' | 'BACKFILL';
  actor: { id: string; name: string; email: string } | null;
  operationCode: string;
  customerName: string | null;
  changes: OrderEventChange[];
  /** `SERATUS` y `PALI` en las sincronizaciones, `SIIGO` en la cotización. */
  provider: 'SERATUS' | 'PALI' | 'SIIGO' | null;
  outcome: 'SYNCED' | 'ERROR' | null;
  message: string | null;
  createdAt: string;
};

export type OrderActivityResponse = {
  data: OrderEventRecord[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};

/** Una novedad escrita sobre una operación; se comparte entre sus pedidos de tienda. */
export type OrderCommentRecord = {
  id: number;
  operationId: number;
  comment: string;
  /** null cuando el autor fue eliminado; el historial se conserva. */
  author: { id: string; name: string; email: string } | null;
  createdAt: string;
  updatedAt: string;
};

export type OrderCommentsResponse = {
  data: OrderCommentRecord[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};

/** Persona a la que se puede mencionar en un comentario. */
export type MentionableUserRecord = {
  id: string;
  name: string;
  role: 'ADMIN' | 'SUPERVISOR' | 'COMMERCIAL' | 'LOGISTICS';
};

type ApiErrorBody = { message?: string; error?: { message?: string } };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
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
    throw new Error(body.error?.message || body.message || 'No pudimos completar la solicitud.');
  }
  return response.json() as Promise<T>;
}

export const ordersApi = {
  list: (input: OrderListInput) => {
    const query = new URLSearchParams({
      search: input.search,
      page: String(input.page),
      pageSize: String(input.pageSize),
      sort: input.sort,
      order: input.order,
    });
    if (input.status) query.set('status', input.status);
    if (input.source) query.set('source', input.source);
    if (input.store) query.set('store', input.store);
    return request<OrderListResponse>(`/api/orders?${query}`);
  },
  customerOrders: (customerId: number, page = 1, pageSize = 10) => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    return request<CustomerOrdersResponse>(`/api/orders/customer/${customerId}?${query}`);
  },
  detail: (id: number) => request<OrderDetailRecord>(`/api/orders/${id}`),
  activity: (id: number, page = 1, pageSize = 50) =>
    request<OrderActivityResponse>(
      `/api/orders/${id}/activity?${new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      })}`,
    ),
  comments: (operationId: number, page = 1, pageSize = 50) =>
    request<OrderCommentsResponse>(
      `/api/orders/${operationId}/comments?${new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      })}`,
    ),
  mentionableUsers: () => request<MentionableUserRecord[]>('/api/orders/mentionable-users'),
  addComment: (operationId: number, input: CreateOrderCommentInput) =>
    request<OrderCommentRecord>(`/api/orders/${operationId}/comments`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteComment: (operationId: number, commentId: number) =>
    request<{ success: true; id: number }>(`/api/orders/${operationId}/comments/${commentId}`, {
      method: 'DELETE',
    }),
  clearComments: (operationId: number) =>
    request<{ success: true; removed: number }>(`/api/orders/${operationId}/comments`, {
      method: 'DELETE',
    }),
  create: (input: CreateOrderOperationInput) =>
    request<OrderDetailRecord>('/api/orders', { method: 'POST', body: JSON.stringify(input) }),
  update: (id: number, input: UpdateOrderOperationInput) =>
    request<OrderDetailRecord>(`/api/orders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  delete: (id: number) => request<OrderDetailRecord>(`/api/orders/${id}`, { method: 'DELETE' }),
  reopen: (id: number) =>
    request<OrderDetailRecord>(`/api/orders/${id}/reopen`, { method: 'POST' }),
  /** Reabre una operación completada del CRM para corregirla. Solo la administración lo tiene. */
  reopenCompleted: (id: number) =>
    request<OrderDetailRecord>(`/api/orders/${id}/reopen-completed`, { method: 'POST' }),
  complete: (id: number) =>
    request<OrderDetailRecord>(`/api/orders/${id}/complete`, { method: 'POST' }),
  retrySync: (id: number) =>
    request<OrderDetailRecord>(`/api/orders/${id}/sync`, { method: 'POST' }),
  retryOrderSync: (id: number) =>
    request<OrderDetailRecord>(`/api/orders/rows/${id}/sync`, { method: 'POST' }),
  updateShipment: (id: number, input: UpdateShipmentInput) =>
    request<OrderDetailRecord>(`/api/orders/${id}/shipment`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  retryShipmentSync: (id: number) =>
    request<OrderDetailRecord>(`/api/orders/${id}/shipment/sync`, { method: 'POST' }),
  notifyShipment: (id: number) =>
    request<{ success: true; notifiedAt: string }>(`/api/orders/${id}/shipment/notify`, {
      method: 'POST',
    }),
  createSiigoQuotation: (id: number) =>
    request<OrderDetailRecord>(`/api/orders/${id}/siigo-quotation`, { method: 'POST' }),
  siigoQuotationPreview: (id: number) =>
    request<SiigoQuotationPreviewRecord>(`/api/orders/${id}/siigo-quotation`),
};
