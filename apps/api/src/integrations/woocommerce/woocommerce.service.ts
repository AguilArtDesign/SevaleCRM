import { Injectable } from '@nestjs/common';
import { parseBogotaDateTime, resolveShipmentTracking } from '@sevale/shared';
import type { Store } from '../../generated/prisma/client.js';
import {
  integrationDelete,
  integrationGet,
  integrationPost,
  integrationPut,
  integrationUrl,
  invalidIntegrationResponse,
} from '../integration-http.js';
import {
  wooCommerceAuthorizationHeaders,
  wooCommerceConfiguration,
} from './woocommerce-configuration.js';

type UnknownRecord = Record<string, unknown>;

export type WooCommerceProduct = {
  store: Store;
  parentId: string | null;
  variationId: string;
  sku: string;
  priceCop: number | null;
  priceUsd: number | null;
  /** Monedas añadidas después. Nulas si la tienda todavía no las publica. */
  priceMxn: number | null;
  priceEur: number | null;
  stock: number | null;
  productName: string;
  imageUrl: string | null;
  dataWarnings: string[];
};

export type WooCommerceProductUpdate = {
  store: Store;
  parentId: string | null;
  productId: string;
  priceCop: number;
  priceUsd: number;
  priceMxn: number | null;
  priceEur: number | null;
  stock: number;
};

export type WooCommerceBatchProductUpdate = Omit<WooCommerceProductUpdate, 'store' | 'parentId'>;

export type WooCommerceBatchUpdateResult = {
  productId: string;
  success: boolean;
  error: string | null;
};

export type WooCommerceOrderCreatePayload = {
  customer_id: number;
  currency: string;
  // El CRM solo envía operaciones que el comercial ya marcó como completadas, es decir, con el pago
  // acordado: el pedido viaja siempre como «completed».
  status: string;
  payment_method?: string;
  payment_method_title?: string;
  /** Nota del comprador; WooCommerce la muestra en el pedido y en los correos. */
  customer_note?: string;
  set_paid: true;
  billing: Record<string, string>;
  shipping: Record<string, string>;
  line_items: Array<{
    product_id: number;
    variation_id?: number;
    quantity: number;
    subtotal: string;
    total: string;
  }>;
  shipping_lines?: Array<{ method_id: string; method_title: string; total: string }>;
  // El descuento del cupón viaja dentro del total de cada línea, por lo que no se envían `coupon_lines`.
  meta_data: Array<{ key: string; value: string }>;
};

export type WooCommerceOrderReference = {
  id: string;
  status: string;
  dateCreated: Date | null;
  dateModified: Date | null;
};

/**
 * Línea del pedido tal como la tiene la tienda. El `id` es el de WooCommerce, que no se guarda en el
 * CRM: al actualizar un pedido hay que leerlo antes para poder emparejar cada producto con su línea.
 */
export type WooCommerceOrderLine = {
  id: number;
  productId: number | null;
  variationId: number | null;
  quantity: number;
};

/**
 * Línea de envío de la tienda. También lleva `id` por la misma razón que los productos: reenviarla
 * sin él crea un envío nuevo en vez de reemplazar el que ya estaba cobrando.
 */
export type WooCommerceShippingLine = {
  id: number;
  methodId: string | null;
  methodTitle: string | null;
  total: string | null;
};

/** Pedido leído de la tienda, con lo justo para actualizarlo sin inventar líneas. */
export type WooCommerceOrderSnapshot = {
  id: string;
  status: string;
  lines: WooCommerceOrderLine[];
  shippingLines: WooCommerceShippingLine[];
};

/**
 * Cuerpo del `PUT orders/{id}`. Las líneas —de producto y de envío— viajan con su `id` cuando ya
 * existen en la tienda: sin él, WooCommerce agrega una línea nueva en vez de reemplazar la anterior,
 * y el pedido acabaría cobrando dos envíos.
 */
export type WooCommerceOrderUpdatePayload = {
  status: string;
  payment_method?: string;
  payment_method_title?: string;
  customer_note?: string;
  set_paid?: true;
  billing: Record<string, string>;
  shipping: Record<string, string>;
  /**
   * Líneas del pedido. Las de producto llevan `id` cuando ya existen en la tienda y `product_id`
   * cuando son nuevas; las que solo llevan `id` y `quantity: 0` se borran.
   */
  line_items: Array<
    | {
        id?: number;
        product_id?: number;
        variation_id?: number;
        quantity: number;
        subtotal: string;
        total: string;
      }
    | { id: number; quantity: 0 }
  >;
  shipping_lines?: Array<{
    // Presente cuando el envío ya existe en la tienda: reemplaza su importe en vez de duplicarlo.
    id?: number;
    method_id: string;
    method_title: string;
    total: string;
  }>;
  meta_data: Array<{ key: string; value: string }>;
};

export type WooCommerceShipmentUpdate = {
  carrier: string;
  trackingNumber: string;
  status: string;
};

export type WooCommerceCouponPayload = {
  code: string;
  description: string;
  discount_type: string;
  amount: string;
  date_expires: string;
  individual_use: boolean;
  exclude_sale_items: boolean;
  // Sin límite se envía 0, no cadena vacía ni null: WordPress rechaza la cadena vacía en campos
  // de tipo entero y el controlador ignora un null, de modo que 0 es el único valor que borra la
  // restricción. Es además lo que almacena el propio panel de WooCommerce al dejar el campo vacío
  // (WC_Coupon::set_usage_limit aplica absint) y su validación lo interpreta como "sin límite".
  usage_limit: number;
  usage_limit_per_user: number;
};

export type WooCommerceCouponReference = {
  id: string;
};

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function identifier(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return value;
  return null;
}

function date(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return parseBogotaDateTime(value);
}

function orderMetadata(value: unknown, key: string): string | null {
  if (!isRecord(value) || !Array.isArray(value.meta_data)) return null;
  for (const item of value.meta_data) {
    if (!isRecord(item) || item.key !== key) continue;
    if (typeof item.value === 'string' || typeof item.value === 'number') {
      return String(item.value).trim() || null;
    }
  }
  return null;
}

function normalizeOrder(value: unknown): WooCommerceOrderReference | null {
  if (!isRecord(value)) return null;
  const id = identifier(value.id);
  const status = typeof value.status === 'string' ? value.status.trim() : '';
  if (!id || !status) return null;
  return {
    id,
    status,
    dateCreated: date(value.date_created),
    dateModified: date(value.date_modified),
  };
}

function orderLine(value: unknown): WooCommerceOrderLine | null {
  if (!isRecord(value)) return null;
  const lineId = finiteNumber(value.id);
  const quantity = finiteNumber(value.quantity);
  if (lineId === null || !Number.isSafeInteger(lineId) || quantity === null) return null;
  return {
    id: lineId,
    productId: finiteNumber(value.product_id),
    // `variation_id` llega como 0 cuando el producto es simple, y 0 no es una variación.
    variationId: finiteNumber(value.variation_id) || null,
    quantity,
  };
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number') return String(value);
  return null;
}

function normalizeShippingLines(value: unknown): WooCommerceShippingLine[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry): WooCommerceShippingLine | null => {
      if (!isRecord(entry)) return null;
      const lineId = finiteNumber(entry.id);
      if (lineId === null || !Number.isSafeInteger(lineId)) return null;
      return {
        id: lineId,
        methodId: text(entry.method_id),
        methodTitle: text(entry.method_title),
        total: text(entry.total),
      };
    })
    .filter((line): line is WooCommerceShippingLine => line !== null);
}

function normalizeOrderSnapshot(value: unknown): WooCommerceOrderSnapshot | null {
  if (!isRecord(value)) return null;
  const id = identifier(value.id);
  const status = typeof value.status === 'string' ? value.status.trim() : '';
  if (!id || !status) return null;
  const rawLines = Array.isArray(value.line_items) ? value.line_items : [];
  const lines = rawLines
    .map(orderLine)
    .filter((line): line is WooCommerceOrderLine => line !== null);
  return {
    id,
    status,
    lines,
    shippingLines: normalizeShippingLines(value.shipping_lines),
  };
}

const YAY_CURRENCY_PRICE_META_KEY = 'yay_currency_custom_fixed_prices';

/** YayCurrency pide cada moneda como objeto y los precios como texto, sin venta. */
function yayCurrencyPrice(value: number) {
  const price = String(value);
  return { regular_price: price, sale_price: '', price };
}

/** Mismo criterio de omisión: USD siempre, MXN/EUR solo si tienen dato. */
function yayCurrencyPriceValue(update: WooCommerceBatchProductUpdate) {
  return {
    USD: yayCurrencyPrice(update.priceUsd),
    ...(update.priceMxn === null ? {} : { MXN: yayCurrencyPrice(update.priceMxn) }),
    ...(update.priceEur === null ? {} : { EUR: yayCurrencyPrice(update.priceEur) }),
  };
}

/** Las monedas adicionales viajan en la única meta que entiende YayCurrency. */
function priceMetaData(update: WooCommerceBatchProductUpdate) {
  return [{ key: YAY_CURRENCY_PRICE_META_KEY, value: yayCurrencyPriceValue(update) }];
}

function updateBody(update: WooCommerceBatchProductUpdate) {
  return {
    regular_price: String(update.priceCop),
    stock_quantity: update.stock,
    manage_stock: true,
    meta_data: priceMetaData(update),
  };
}

type StoreCurrencyPrices = {
  priceUsd: number | null;
  priceMxn: number | null;
  priceEur: number | null;
  invalid: boolean;
};

/**
 * YayCurrency guarda un objeto por moneda. El precio publicado es `regular_price`; `price` es el
 * efectivo (con descuento aplicado) y solo se usa cuando la entrada no trae precio habitual.
 */
function currencyPrice(entry: unknown): number | null {
  if (!isRecord(entry)) return null;
  return finiteNumber(entry.regular_price) ?? finiteNumber(entry.price);
}

/**
 * La tienda publica las tres monedas en la meta de YayCurrency. USD conserva la advertencia de
 * siempre; MXN y EUR ausentes son un nulo normal, porque la tienda puede no haberlos publicado.
 * El valor llega como objeto desde REST, pero se admite también el JSON serializado.
 */
function yayCurrencyPrices(metaData: unknown): StoreCurrencyPrices {
  const empty: StoreCurrencyPrices = {
    priceUsd: null,
    priceMxn: null,
    priceEur: null,
    invalid: false,
  };
  if (!Array.isArray(metaData)) return empty;
  const entry = metaData.filter(isRecord).find((item) => item.key === YAY_CURRENCY_PRICE_META_KEY);
  if (!entry || entry.value === null || entry.value === '') return empty;
  let value: unknown = entry.value;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return { ...empty, invalid: true };
    }
  }
  if (!isRecord(value)) return { ...empty, invalid: true };
  const priceUsd = currencyPrice(value.USD);
  return {
    priceUsd,
    priceMxn: currencyPrice(value.MXN),
    priceEur: currencyPrice(value.EUR),
    invalid: priceUsd === null,
  };
}

function imageUrl(product: UnknownRecord): string | null {
  if (isRecord(product.image) && typeof product.image.src === 'string') {
    return product.image.src;
  }
  if (Array.isArray(product.images)) {
    const firstImage = product.images.find(isRecord);
    if (firstImage && typeof firstImage.src === 'string') return firstImage.src;
  }
  return null;
}

function normalizeProduct(
  value: unknown,
  store: Store,
  requestedSku: string,
): WooCommerceProduct | null {
  if (!isRecord(value)) return null;
  const variationId = identifier(value.id);
  const parentId = identifier(value.parent_id);
  const sku = typeof value.sku === 'string' ? value.sku.trim() : '';
  const productName = typeof value.name === 'string' ? value.name.trim() : '';
  if (!variationId || !sku || sku.toUpperCase() !== requestedSku.toUpperCase()) return null;
  const storePrices = yayCurrencyPrices(value.meta_data);
  return {
    store,
    parentId,
    variationId,
    sku,
    priceCop: finiteNumber(value.price ?? value.regular_price),
    priceUsd: storePrices.priceUsd,
    priceMxn: storePrices.priceMxn,
    priceEur: storePrices.priceEur,
    stock: finiteNumber(value.stock_quantity),
    productName,
    imageUrl: imageUrl(value),
    dataWarnings: storePrices.invalid ? ['INVALID_USD_PRICE'] : [],
  };
}

@Injectable()
export class WooCommerceService {
  async updateOrderShipment(
    store: Store,
    orderId: string,
    shipment: WooCommerceShipmentUpdate,
  ): Promise<WooCommerceOrderReference> {
    const config = wooCommerceConfiguration(store);
    const normalizedOrderId = identifier(orderId);
    if (!normalizedOrderId) throw invalidIntegrationResponse(config.label);
    // Metadatos que consume la tienda. La URL de rastreo se arma con la guía cuando la
    // transportadora lo permite; Interrapidísimo solo publica su página de consulta.
    const tracking = resolveShipmentTracking(shipment.carrier, shipment.trackingNumber);
    const metadata = [
      { key: 'transportadora', value: shipment.carrier },
      { key: 'numero_guia', value: shipment.trackingNumber },
      { key: 'estado_envio', value: shipment.status },
      ...(tracking ? [{ key: 'url_seguimiento', value: tracking.url }] : []),
    ];
    const response = await integrationPut(
      integrationUrl(config.apiUrl, `orders/${normalizedOrderId}`),
      wooCommerceAuthorizationHeaders(config),
      { meta_data: metadata },
      config.label,
      { timeoutMs: 30_000, retryCount: 1 },
    );
    const order = normalizeOrder(response);
    if (
      !order ||
      order.id !== normalizedOrderId ||
      metadata.some(({ key, value }) => orderMetadata(response, key) !== value)
    ) {
      throw invalidIntegrationResponse(config.label);
    }
    return order;
  }

  async findOrderByExternalKey(
    store: Store,
    customerId: string,
    externalKey: string,
  ): Promise<WooCommerceOrderReference | null> {
    const config = wooCommerceConfiguration(store);
    const normalizedCustomerId = identifier(customerId);
    if (!normalizedCustomerId) throw invalidIntegrationResponse(config.label);

    for (let page = 1; page <= 10; page += 1) {
      const url = integrationUrl(config.apiUrl, 'orders');
      url.searchParams.set('customer', normalizedCustomerId);
      url.searchParams.set('status', 'any');
      url.searchParams.set('orderby', 'date');
      url.searchParams.set('order', 'desc');
      url.searchParams.set('per_page', '100');
      url.searchParams.set('page', String(page));
      const payload = await integrationGet(
        url,
        wooCommerceAuthorizationHeaders(config),
        config.label,
        { timeoutMs: 20_000, retryCount: 1 },
      );
      if (!Array.isArray(payload)) throw invalidIntegrationResponse(config.label);
      const orders: unknown[] = payload;
      const match = orders.find(
        (order) => orderMetadata(order, 'sevale_crm_order_key') === externalKey,
      );
      if (match) {
        const normalized = normalizeOrder(match);
        if (!normalized) throw invalidIntegrationResponse(config.label);
        return normalized;
      }
      if (orders.length < 100) return null;
    }
    return null;
  }

  async createOrder(
    store: Store,
    body: WooCommerceOrderCreatePayload,
  ): Promise<WooCommerceOrderReference> {
    const config = wooCommerceConfiguration(store);
    const response = await integrationPost(
      integrationUrl(config.apiUrl, 'orders'),
      wooCommerceAuthorizationHeaders(config),
      body,
      config.label,
      { timeoutMs: 30_000 },
    );
    const order = normalizeOrder(response);
    const externalKey = body.meta_data.find(({ key }) => key === 'sevale_crm_order_key')?.value;
    if (!order || !externalKey || orderMetadata(response, 'sevale_crm_order_key') !== externalKey) {
      throw invalidIntegrationResponse(config.label);
    }
    return order;
  }

  /**
   * Lee un pedido de la tienda. Hace falta antes de actualizarlo porque el `id` de cada línea vive
   * solo en WooCommerce: sin él, el `PUT` no puede distinguir un producto modificado de uno nuevo y
   * duplicaría líneas.
   */
  async getOrder(store: Store, orderId: string): Promise<WooCommerceOrderSnapshot> {
    const config = wooCommerceConfiguration(store);
    const normalizedOrderId = identifier(orderId);
    if (!normalizedOrderId) throw invalidIntegrationResponse(config.label);
    const response = await integrationGet(
      integrationUrl(config.apiUrl, `orders/${normalizedOrderId}`),
      wooCommerceAuthorizationHeaders(config),
      config.label,
    );
    const order = normalizeOrderSnapshot(response);
    if (!order || order.id !== normalizedOrderId) throw invalidIntegrationResponse(config.label);
    return order;
  }

  /**
   * Actualiza un pedido existente. Solo se envía lo que el CRM controla: estado, datos de la
   * operación y líneas. Las líneas que no viajan en `line_items` las borra WooCommerce, así que el
   * arreglo debe traer el conjunto completo.
   */
  async updateOrder(
    store: Store,
    orderId: string,
    body: WooCommerceOrderUpdatePayload,
  ): Promise<WooCommerceOrderReference> {
    const config = wooCommerceConfiguration(store);
    const normalizedOrderId = identifier(orderId);
    if (!normalizedOrderId) throw invalidIntegrationResponse(config.label);
    const response = await integrationPut(
      integrationUrl(config.apiUrl, `orders/${normalizedOrderId}`),
      wooCommerceAuthorizationHeaders(config),
      body,
      config.label,
      { timeoutMs: 30_000, retryCount: 1 },
    );
    const order = normalizeOrder(response);
    if (!order || order.id !== normalizedOrderId) throw invalidIntegrationResponse(config.label);
    return order;
  }

  async searchProductBySku(store: Store, sku: string): Promise<WooCommerceProduct | null> {
    const config = wooCommerceConfiguration(store);
    const url = integrationUrl(config.apiUrl, 'products');
    url.searchParams.set('sku', sku);
    url.searchParams.set('per_page', '2');
    const payload = await integrationGet(
      url,
      wooCommerceAuthorizationHeaders(config),
      config.label,
    );
    if (!Array.isArray(payload)) throw invalidIntegrationResponse(config.label);
    const matches = payload
      .map((product) => normalizeProduct(product, store, sku))
      .filter((product): product is WooCommerceProduct => product !== null);
    if (payload.length > 0 && matches.length === 0) {
      throw invalidIntegrationResponse(config.label);
    }
    if (matches.length > 1) throw invalidIntegrationResponse(config.label);
    return matches[0] ?? null;
  }

  async updateProduct({
    store,
    parentId,
    productId,
    priceCop,
    priceUsd,
    priceMxn,
    priceEur,
    stock,
  }: WooCommerceProductUpdate): Promise<void> {
    const config = wooCommerceConfiguration(store);
    const normalizedProductId = identifier(productId);
    const normalizedParentId = parentId === null ? null : identifier(parentId);
    if (!normalizedProductId || (parentId !== null && !normalizedParentId)) {
      throw invalidIntegrationResponse(config.label);
    }

    const path = normalizedParentId
      ? `products/${normalizedParentId}/variations/${normalizedProductId}`
      : `products/${normalizedProductId}`;
    const url = integrationUrl(config.apiUrl, path);
    const payload = await integrationPut(
      url,
      wooCommerceAuthorizationHeaders(config),
      updateBody({ productId, priceCop, priceUsd, priceMxn, priceEur, stock }),
      config.label,
      { timeoutMs: 20_000, retryCount: 1 },
    );

    if (!isRecord(payload) || identifier(payload.id) !== normalizedProductId) {
      throw invalidIntegrationResponse(config.label);
    }
  }

  async updateProductsBatch({
    store,
    parentId,
    updates,
  }: {
    store: Store;
    parentId: string | null;
    updates: WooCommerceBatchProductUpdate[];
  }): Promise<WooCommerceBatchUpdateResult[]> {
    const config = wooCommerceConfiguration(store);
    const normalizedParentId = parentId === null ? null : identifier(parentId);
    if (parentId !== null && !normalizedParentId) throw invalidIntegrationResponse(config.label);

    const normalizedUpdates = updates.map((update) => {
      const productId = identifier(update.productId);
      const numericId = Number(productId);
      if (!productId || !Number.isSafeInteger(numericId) || numericId <= 0) {
        throw invalidIntegrationResponse(config.label);
      }
      return { ...update, productId, numericId };
    });
    const path = normalizedParentId
      ? `products/${normalizedParentId}/variations/batch`
      : 'products/batch';
    const payload = await integrationPost(
      integrationUrl(config.apiUrl, path),
      wooCommerceAuthorizationHeaders(config),
      {
        update: normalizedUpdates.map((update) => ({
          id: update.numericId,
          ...updateBody(update),
        })),
      },
      config.label,
      { timeoutMs: 30_000, retryCount: 1 },
    );
    if (!isRecord(payload)) {
      throw invalidIntegrationResponse(config.label);
    }
    const updatedItems = payload.update;
    if (!Array.isArray(updatedItems)) throw invalidIntegrationResponse(config.label);

    return normalizedUpdates.map((update, index) => {
      const result: unknown = updatedItems[index];
      if (isRecord(result) && identifier(result.id) === update.productId) {
        return { productId: update.productId, success: true, error: null };
      }
      const message =
        isRecord(result) && isRecord(result.error) && typeof result.error.message === 'string'
          ? result.error.message
          : `${config.label} no confirmó la actualización del producto.`;
      return { productId: update.productId, success: false, error: message };
    });
  }

  async createCoupon(
    store: Store,
    payload: WooCommerceCouponPayload,
  ): Promise<WooCommerceCouponReference> {
    const config = wooCommerceConfiguration(store);
    const response = await integrationPost(
      integrationUrl(config.apiUrl, 'coupons'),
      wooCommerceAuthorizationHeaders(config),
      payload,
      config.label,
      { timeoutMs: 20_000 },
    );
    return this.confirmCoupon(response, payload, config.label);
  }

  async updateCoupon(
    store: Store,
    couponId: number,
    payload: WooCommerceCouponPayload,
  ): Promise<WooCommerceCouponReference> {
    const config = wooCommerceConfiguration(store);
    const id = identifier(couponId);
    if (!id) throw invalidIntegrationResponse(config.label);
    const response = await integrationPut(
      integrationUrl(config.apiUrl, `coupons/${id}`),
      wooCommerceAuthorizationHeaders(config),
      payload,
      config.label,
      { timeoutMs: 20_000, retryCount: 1 },
    );
    const result = this.confirmCoupon(response, payload, config.label);
    if (result.id !== id) throw invalidIntegrationResponse(config.label);
    return result;
  }

  async deleteCoupon(store: Store, couponId: number): Promise<void> {
    const config = wooCommerceConfiguration(store);
    const id = identifier(couponId);
    if (!id) throw invalidIntegrationResponse(config.label);
    const url = integrationUrl(config.apiUrl, `coupons/${id}`);
    // Sin force, WooCommerce mueve el cupón a la papelera y mantiene el código ocupado.
    url.searchParams.set('force', 'true');
    const response = await integrationDelete(
      url,
      wooCommerceAuthorizationHeaders(config),
      config.label,
      { timeoutMs: 20_000, retryCount: 1 },
    );
    if (!isRecord(response) || response.deleted !== true) {
      throw invalidIntegrationResponse(config.label);
    }
  }

  private confirmCoupon(
    response: unknown,
    expected: WooCommerceCouponPayload,
    label: string,
  ): WooCommerceCouponReference {
    if (!isRecord(response)) throw invalidIntegrationResponse(label);
    const id = identifier(response.id);
    if (!id) throw invalidIntegrationResponse(label);
    // WooCommerce normaliza el código a minúsculas; el CRM lo envía ya normalizado.
    if (typeof response.code === 'string' && response.code !== expected.code) {
      throw invalidIntegrationResponse(label);
    }
    return { id };
  }
}
