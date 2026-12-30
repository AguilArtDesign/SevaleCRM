import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Selection } from '@heroui/react';
import {
  Alert,
  AlertDialog,
  Button,
  Checkbox,
  Dropdown,
  Label,
  ListBox,
  Modal,
  Separator,
  Spinner,
  Table,
  toast,
} from '@heroui/react';
import {
  ArrowRotateLeft,
  ArrowRotateRight,
  ArrowUpRightFromSquare,
  Box,
  Check,
  ClockArrowRotateLeft,
  Comment,
  EllipsisVertical,
  Eye,
  FileText,
  Pencil,
  Plus,
  ShoppingCart,
  TrashBin,
  Xmark,
} from '@gravity-ui/icons';
import { hasPermission } from '@sevale/permissions';
import type { CreateOrderOperationInput } from '@sevale/validation';
import { Chip } from '../components/Chip';
import { getPaginationItems, Pagination } from '../components/Pagination';
import { SearchInput } from '../components/SearchInput';
import { Select } from '../components/Select';
import { TableEmptyState, TableLoadingState } from '../components/TableEmptyState';
import type { ProductStore } from '../inventory/api';
import { useCurrentUser } from '../users/useCurrentUser';
import { OrderForm } from './OrderForm';
import {
  addressLines,
  allowsShipment,
  allowsSiigoQuotation,
  formattedDate,
  formattedMoneyWithCode,
  OrderAddress,
  orderStatusEmoji,
  OrderStatusChip,
  OrderSourceChip,
  ProductThumb,
  quotationActionLabel,
  StoreChip,
  syncStatusMeta,
} from './presentation';
import { useFormattedPhone } from '../components/useFormattedPhone';
import { ShipmentViewModal } from './ShipmentViewModal';
import { SiigoQuotationModal } from './SiigoQuotationModal';
import { OrderActivityModal } from './OrderActivityModal';
import { OrderCommentsModal } from './OrderCommentsModal';
import {
  ordersApi,
  type OrderDetailRecord,
  type OrderListInput,
  type OrderListRecord,
} from './api';

const initialFilters: OrderListInput = {
  search: '',
  status: '',
  source: '',
  store: '',
  page: 1,
  pageSize: 20,
  sort: 'createdAt',
  order: 'desc',
};

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : 'No pudimos completar la solicitud.';
}

/** Acción de fila que necesita los datos del pedido antes de abrir su modal. */
type OrderActionTarget = {
  kind: 'shipment-view' | 'siigo-quotation';
  operationId: number;
  /** Solo para la cotización: distingue consultar una existente de crear o actualizar. */
  quotationAction?: 'CREATE' | 'UPDATE' | 'VIEW';
};

function stopRowSelection(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

function OrderDetail({
  order,
  store,
  onSelectStore,
}: {
  order: OrderDetailRecord;
  store: ProductStore;
  onSelectStore: (store: ProductStore) => void;
}) {
  const billingRecipient =
    [order.billingFirstName, order.billingLastName].filter(Boolean).join(' ') ||
    order.billingCompany ||
    '--';
  const shippingRecipient =
    [order.shippingFirstName, order.shippingLastName].filter(Boolean).join(' ') ||
    order.shippingCompany ||
    '--';
  const billingPhone = useFormattedPhone(order.billingPhone, order.billingCountry);
  const shippingPhone = useFormattedPhone(order.shippingPhone, order.shippingCountry);

  // La operación puede tener un pedido por tienda, pero el detalle es del pedido de la fila
  // consultada: se muestran solo sus productos y sus totales.
  const storeOrder = order.orders.find((candidate) => candidate.store === store) ?? order.orders[0];
  // Si la operación tiene productos de las dos marcas hay un pedido hermano al que saltar.
  const siblings = order.orders.filter(
    (candidate) => candidate.store !== storeOrder?.store && candidate.items.length > 0,
  );

  return (
    <div className="order-detail">
      {storeOrder && (
        <article className="order-ticket">
          <header className="order-ticket-head">
            <div className="order-ticket-chips">
              <StoreChip store={storeOrder.store} />
              <Chip color={syncStatusMeta[storeOrder.syncStatus].color}>
                {syncStatusMeta[storeOrder.syncStatus].label}
              </Chip>
            </div>
            <img
              className="order-ticket-emoji"
              src={orderStatusEmoji(order.status, storeOrder.wooStatus, order.source)}
              alt=""
            />
            <h3 className="order-ticket-title">Pedido #{storeOrder.wooOrderId ?? storeOrder.id}</h3>
            <p className="order-ticket-meta">
              {order.operationCode} · {order.source === 'CRM' ? 'CRM' : 'WooCommerce'}
            </p>
            <span className="order-ticket-status">
              <OrderStatusChip
                status={order.status}
                wooStatus={storeOrder.wooStatus}
                reopenedAt={order.reopenedAt}
                source={order.source}
              />
            </span>
          </header>

          <div className="order-ticket-perforation" aria-hidden="true" />

          <dl className="order-ticket-facts">
            <div>
              <dt>Fecha &amp; hora</dt>
              <dd>{formattedDate(storeOrder.wooCreatedAt ?? order.createdAt)}</dd>
            </div>
            <div className="order-ticket-fact-end">
              <dt>Método de pago</dt>
              <dd>{order.paymentMethodTitle || order.paymentMethod || 'N/A'}</dd>
            </div>
          </dl>

          <div className="order-ticket-items">
            <div className="order-ticket-items-head">
              <span>Producto</span>
              <span className="order-ticket-qty">Cant</span>
              <span className="order-ticket-amount">Total</span>
            </div>
            {storeOrder.items.map((item) => (
              <div className="order-ticket-item" key={item.id}>
                <div className="order-ticket-product">
                  <ProductThumb src={item.product?.imageUrl} />
                  <div>
                    <strong>{item.nameSnapshot}</strong>
                    <span>{item.skuSnapshot}</span>
                  </div>
                </div>
                <span className="order-ticket-qty">{item.quantity}</span>
                <div className="order-ticket-amount">
                  {item.priceModified && item.originalPrice && (
                    <del>{formattedMoneyWithCode(item.originalPrice, order.currency)}</del>
                  )}
                  <strong>{formattedMoneyWithCode(item.total, order.currency)}</strong>
                </div>
              </div>
            ))}
          </div>

          <div className="order-ticket-perforation" aria-hidden="true" />

          <dl className="order-ticket-lines">
            <div>
              <dt>Subtotal</dt>
              <dd>{formattedMoneyWithCode(storeOrder.subtotal, order.currency)}</dd>
            </div>
            <div>
              <dt>Envío</dt>
              <dd>{formattedMoneyWithCode(storeOrder.shippingTotal, order.currency)}</dd>
            </div>
            {storeOrder.coupons.map((coupon) => (
              <div key={coupon.id}>
                <dt className="order-ticket-coupon">
                  Cupón
                  <strong>{coupon.code}</strong>
                </dt>
                <dd>- {formattedMoneyWithCode(coupon.discountTotal, order.currency)}</dd>
              </div>
            ))}
          </dl>

          <div className="order-ticket-divider" aria-hidden="true" />

          <dl className="order-ticket-paid">
            <dt>Total pagado</dt>
            <dd>{formattedMoneyWithCode(storeOrder.total, order.currency)}</dd>
          </dl>

          <div className="order-ticket-perforation" aria-hidden="true" />

          <div className="order-ticket-data">
            <OrderAddress
              title="Datos de Facturación"
              name={billingRecipient}
              lines={[
                ...addressLines({
                  address1: order.billingAddress1,
                  address2: order.billingAddress2,
                  city: order.billingCity,
                  state: order.billingState,
                  postcode: order.billingPostcode,
                  country: order.billingCountry,
                }),
                order.billingEmail,
                billingPhone,
              ]}
            />
            <OrderAddress
              title="Datos de Envío"
              name={shippingRecipient}
              lines={[
                ...addressLines({
                  address1: order.shippingAddress1,
                  address2: order.shippingAddress2,
                  city: order.shippingCity,
                  state: order.shippingState,
                  postcode: order.shippingPostcode,
                  country: order.shippingCountry,
                }),
                shippingPhone,
              ]}
            />
            <div>
              <span>Creado por</span>
              <strong>
                {order.createdBy?.name ?? (order.source === 'WOOCOMMERCE' ? 'WooCommerce' : '--')}
              </strong>
              <p>{formattedDate(order.createdAt)}</p>
            </div>
            {/* Solo se dibuja si alguien la modificó de verdad: `updatedAt` cambia con cualquier
                escritura del sistema y mostraría una fecha que no corresponde a una persona. */}
            {order.updatedByAt && (
              <div>
                <span>Última modificación</span>
                <strong>{order.updatedBy?.name ?? '--'}</strong>
                <p>{formattedDate(order.updatedByAt)}</p>
              </div>
            )}
            {/* Ocupa las dos columnas: una nota larga se lee mejor a lo ancho del recibo que
                partida en la mitad del espacio. */}
            {order.customerNote?.trim() && (
              <div className="order-ticket-note">
                <span>Nota del Pedido</span>
                <p>{order.customerNote}</p>
              </div>
            )}
          </div>
        </article>
      )}
      {siblings.length > 0 && (
        <section className="order-detail-section">
          <h3>Pedidos asociados</h3>
          <div className="order-detail-siblings">
            {siblings.map((sibling) => (
              <Button
                key={sibling.id}
                className={`order-detail-sibling order-detail-sibling-${sibling.store.toLowerCase()}`}
                variant="secondary"
                onPress={() => onSelectStore(sibling.store)}
              >
                <span className="order-detail-sibling-store">
                  <StoreChip store={sibling.store} />
                  <OrderStatusChip
                    status={order.status}
                    wooStatus={sibling.wooStatus}
                    reopenedAt={order.reopenedAt}
                    source={order.source}
                  />
                </span>
                <strong className="order-detail-sibling-code">
                  #{sibling.wooOrderId ?? sibling.id}
                </strong>
                <span className="order-detail-sibling-total">
                  {formattedMoneyWithCode(sibling.total, order.currency)}
                </span>
              </Button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export function OrdersPage() {
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();
  // Operar pedidos va por permiso: el supervisor hereda la operación del comercial, mientras que
  // exportar y eliminar siguen reservados a la administración.
  const canManage = Boolean(
    user &&
    (hasPermission(user.role, 'orders.create') || hasPermission(user.role, 'orders.update')),
  );
  const canViewActivity = Boolean(user && hasPermission(user.role, 'orders.activity.read'));
  const canReopenCompleted = Boolean(user && hasPermission(user.role, 'orders.reopen'));
  const isAdmin = user?.role === 'ADMIN';
  const [searchDraft, setSearchDraft] = useState('');
  const [filters, setFilters] = useState<OrderListInput>(initialFilters);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  // El detalle es de un pedido concreto: la operación y la tienda de la fila consultada.
  const [selected, setSelected] = useState<{ operationId: number; store: ProductStore } | null>(
    null,
  );
  const selectedId = selected?.operationId ?? null;
  const [selectedKeys, setSelectedKeys] = useState<Selection>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<OrderListRecord | null>(null);
  const [completeTarget, setCompleteTarget] = useState<OrderListRecord | null>(null);
  const [reopenCompletedTarget, setReopenCompletedTarget] = useState<OrderListRecord | null>(null);
  const [activityTarget, setActivityTarget] = useState<{
    id: number;
    operationCode: string;
  } | null>(null);
  // Los comentarios son de la operación: una venta partida en dos tiendas comparte la conversación.
  const [commentTarget, setCommentTarget] = useState<{
    operationId: number;
    operationCode: string;
    quotationName: string | null;
  } | null>(null);
  const [actionTarget, setActionTarget] = useState<OrderActionTarget | null>(null);
  const actionOperationId = actionTarget?.operationId ?? null;

  const ordersQuery = useQuery({
    queryKey: ['orders', filters],
    queryFn: () => ordersApi.list(filters),
    placeholderData: keepPreviousData,
  });
  const selectedQuery = useQuery({
    queryKey: ['orders', 'detail', selectedId],
    queryFn: () => ordersApi.detail(selectedId as number),
    enabled: selectedId !== null,
  });
  // Comparte la clave de caché con el detalle, así al abrir una acción desde el propio detalle los
  // datos ya están cargados y el modal aparece sin espera. La cotización trae su propia vista previa.
  const actionNeedsDetail = actionTarget !== null && actionTarget.kind !== 'siigo-quotation';
  const actionQuery = useQuery({
    queryKey: ['orders', 'detail', actionOperationId],
    queryFn: () => ordersApi.detail(actionOperationId as number),
    enabled: actionOperationId !== null && actionNeedsDetail,
  });
  const editingQuery = useQuery({
    queryKey: ['orders', 'detail', editingId],
    queryFn: () => ordersApi.detail(editingId as number),
    enabled: formOpen && editingId !== null,
  });
  const saveOrder = useMutation({
    mutationFn: (input: CreateOrderOperationInput) =>
      editingId ? ordersApi.update(editingId, input) : ordersApi.create(input),
    onSuccess: async (order) => {
      queryClient.setQueryData(['orders', 'detail', order.id], order);
      setFormOpen(false);
      setEditingId(null);
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
  });
  const deleteOrder = useMutation({
    mutationFn: (order: OrderListRecord) => ordersApi.delete(order.operationId),
    onSuccess: async (order) => {
      queryClient.removeQueries({ queryKey: ['orders', 'detail', order.id] });
      if (selectedId === order.id) setSelected(null);
      setDeleteTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
  });
  const reopenOrder = useMutation({
    mutationFn: (order: OrderListRecord) => ordersApi.reopen(order.operationId),
    onSuccess: async (order) => {
      queryClient.setQueryData(['orders', 'detail', order.id], order);
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
  });
  const reopenCompletedOrder = useMutation({
    mutationFn: (order: OrderListRecord) => ordersApi.reopenCompleted(order.operationId),
    onSuccess: async (order) => {
      queryClient.setQueryData(['orders', 'detail', order.id], order);
      setReopenCompletedTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
  });
  const completeOrder = useMutation({
    mutationFn: (order: OrderListRecord) => ordersApi.complete(order.operationId),
    onSuccess: async (order) => {
      queryClient.setQueryData(['orders', 'detail', order.id], order);
      setCompleteTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
  });
  const retrySync = useMutation({
    mutationFn: (order: OrderListRecord) => ordersApi.retryOrderSync(order.id),
    onSuccess: async (order) => {
      queryClient.setQueryData(['orders', 'detail', order.id], order);
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
  });
  const quotation = useMutation({
    mutationFn: (operationId: number) => ordersApi.createSiigoQuotation(operationId),
    onSuccess: async (order) => {
      queryClient.setQueryData(['orders', 'detail', order.id], order);
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
      await queryClient.invalidateQueries({ queryKey: ['orders', 'siigo-quotation', order.id] });
      setActionTarget(null);
    },
  });

  const result = ordersQuery.data;
  const selectedIdSet = selectedKeys === 'all' ? new Set<number>() : selectedKeys;
  const currentPageIds = new Set((result?.data ?? []).map((order) => order.id));
  const currentPageSelection = new Set(
    [...selectedIdSet].filter((key) => currentPageIds.has(Number(key))),
  );
  const updatePageSelection = (selection: Selection) => {
    setSelectedKeys((current) => {
      const next = new Set(current === 'all' ? [] : current);
      currentPageIds.forEach((id) => next.delete(id));
      if (selection === 'all') currentPageIds.forEach((id) => next.add(id));
      else selection.forEach((key) => next.add(Number(key)));
      return next;
    });
  };
  const hasFilters = Boolean(filters.search || filters.status || filters.source || filters.store);
  const openCreate = () => {
    setEditingId(null);
    saveOrder.reset();
    setFormOpen(true);
  };
  const openEdit = (id: number) => {
    setEditingId(id);
    saveOrder.reset();
    setFormOpen(true);
  };
  const submitOrder = async (input: CreateOrderOperationInput) => {
    const isEditing = editingId !== null;
    const loadingId = toast(isEditing ? 'Guardando cambios del pedido…' : 'Creando pedido…', {
      isLoading: true,
      timeout: 0,
    });
    try {
      const order = await saveOrder.mutateAsync(input);
      toast.close(loadingId);
      toast.success(isEditing ? 'Pedido actualizado.' : `Pedido ${order.operationCode} creado.`);
    } catch (error) {
      toast.close(loadingId);
      toast.danger(messageFrom(error));
      throw error;
    }
  };
  const removeOrder = async () => {
    if (!deleteTarget || deleteOrder.isPending) return;
    try {
      await deleteOrder.mutateAsync(deleteTarget);
      toast.success('Pedido eliminado del CRM.');
    } catch (error) {
      toast.danger(messageFrom(error));
    }
  };
  const confirmOrder = async () => {
    if (!completeTarget || completeOrder.isPending) return;
    // El texto es corto a propósito: es un aviso que pasa, no un informe. «Creando» mentiría cuando
    // el pedido ya existe en la tienda y lo que se hace es actualizarlo.
    const loadingId = toast('Sincronizando con la tienda…', {
      isLoading: true,
      timeout: 0,
    });
    try {
      const order = await completeOrder.mutateAsync(completeTarget);
      toast.close(loadingId);
      const failures = order.orders.filter(({ syncStatus }) => syncStatus === 'ERROR').length;
      if (failures) {
        toast.warning('Pedido actualizado, pero la tienda rechazó la sincronización.');
      } else {
        toast.success('Operación completada y sincronizada.');
      }
    } catch (error) {
      toast.close(loadingId);
      toast.danger(messageFrom(error));
    }
  };
  const confirmReopenCompleted = async () => {
    if (!reopenCompletedTarget || reopenCompletedOrder.isPending) return;
    try {
      await reopenCompletedOrder.mutateAsync(reopenCompletedTarget);
      toast.success('Operación reabierta. Ya puedes editarla.');
    } catch (error) {
      toast.danger(messageFrom(error));
    }
  };
  const retryOrderSync = async (order: OrderListRecord) => {
    if (retrySync.isPending) return;
    const loadingId = toast('Reintentando sincronización…', { isLoading: true, timeout: 0 });
    try {
      const synchronized = await retrySync.mutateAsync(order);
      toast.close(loadingId);
      const synchronizedRow = synchronized.orders.find(({ id }) => id === order.id);
      if (synchronizedRow?.syncStatus === 'ERROR')
        toast.warning('La integración todavía requiere atención.');
      else toast.success('Sincronización recuperada.');
    } catch (error) {
      toast.close(loadingId);
      toast.danger(messageFrom(error));
    }
  };
  return (
    <section className="orders-layout">
      <header className="orders-heading">
        <div>
          <h2>Pedidos</h2>
          <Chip>{result?.pagination.total ?? 0}</Chip>
        </div>
        {canManage && (
          <Button variant="primary" onPress={openCreate}>
            <Plus width={17} height={17} />
            Crear pedido
          </Button>
        )}
      </header>

      <div className="orders-toolbar">
        <div className="orders-filters">
          <Select
            aria-label="Filtrar por estado"
            value={filters.status || 'ALL'}
            variant="secondary"
            onChange={(value) =>
              setFilters((current) => ({
                ...current,
                status: value === 'ALL' ? '' : (String(value) as OrderListInput['status']),
                page: 1,
              }))
            }
          >
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                <ListBox.Item id="ALL">Todos los estados</ListBox.Item>
                <ListBox.Item id="PENDING">Pendientes</ListBox.Item>
                <ListBox.Item id="COMPLETED">Completados</ListBox.Item>
                <ListBox.Item id="CANCELLED">Cancelados</ListBox.Item>
              </ListBox>
            </Select.Popover>
          </Select>
          <Select
            aria-label="Filtrar por tienda"
            value={filters.store || 'ALL'}
            variant="secondary"
            onChange={(value) =>
              setFilters((current) => ({
                ...current,
                store: value === 'ALL' ? '' : (String(value) as OrderListInput['store']),
                page: 1,
              }))
            }
          >
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                <ListBox.Item id="ALL">Todas las tiendas</ListBox.Item>
                <ListBox.Item id="SERATUS">Seratus</ListBox.Item>
                <ListBox.Item id="PALI">Pali</ListBox.Item>
              </ListBox>
            </Select.Popover>
          </Select>
          <Select
            aria-label="Ordenar pedidos"
            value={`${filters.sort}:${filters.order}`}
            variant="secondary"
            onChange={(value) => {
              const [sort, order] = String(value).split(':') as [
                OrderListInput['sort'],
                OrderListInput['order'],
              ];
              setFilters((current) => ({ ...current, sort, order, page: 1 }));
            }}
          >
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                <ListBox.Item id="createdAt:desc">Más recientes</ListBox.Item>
                <ListBox.Item id="createdAt:asc">Más antiguos</ListBox.Item>
                <ListBox.Item id="total:desc">Mayor total</ListBox.Item>
                <ListBox.Item id="total:asc">Menor total</ListBox.Item>
              </ListBox>
            </Select.Popover>
          </Select>
          {hasFilters && (
            <Button
              size="sm"
              variant="danger-soft"
              onPress={() => {
                setSearchDraft('');
                setFilters(initialFilters);
              }}
            >
              <Xmark width={15} height={15} />
              Limpiar
            </Button>
          )}
        </div>
        <SearchInput
          ariaLabel="Buscar pedidos"
          className="orders-search"
          placeholder="Orden, cliente, documento, SKU…"
          value={searchDraft}
          onValueChange={setSearchDraft}
          onSearch={(value) => setFilters((current) => ({ ...current, search: value, page: 1 }))}
        />
      </div>

      {ordersQuery.isError ? (
        <Alert status="danger">
          <Alert.Content>
            <Alert.Title>No pudimos cargar los pedidos</Alert.Title>
            <Alert.Description>{messageFrom(ordersQuery.error)}</Alert.Description>
          </Alert.Content>
        </Alert>
      ) : (
        <Table className="inventory-products-table orders-table">
          <Table.ScrollContainer>
            <Table.Content
              aria-label="Pedidos del CRM"
              selectionMode={isAdmin ? 'multiple' : 'none'}
              selectedKeys={isAdmin ? currentPageSelection : new Set()}
              onSelectionChange={isAdmin ? updatePageSelection : undefined}
            >
              <Table.Header>
                {isAdmin && (
                  <Table.Column id="selection" className="inventory-selection-column">
                    <Checkbox
                      slot="selection"
                      aria-label="Seleccionar todos los pedidos de esta página"
                    >
                      <Checkbox.Content>
                        <Checkbox.Control>
                          <Checkbox.Indicator />
                        </Checkbox.Control>
                      </Checkbox.Content>
                    </Checkbox>
                  </Table.Column>
                )}
                <Table.Column isRowHeader>Orden</Table.Column>
                <Table.Column>Cliente</Table.Column>
                <Table.Column>Tienda</Table.Column>
                <Table.Column>Origen</Table.Column>
                <Table.Column>Estado</Table.Column>
                <Table.Column>Cotización</Table.Column>
                <Table.Column>Total</Table.Column>
                <Table.Column>Fecha</Table.Column>
                {/* Sin título: el botón se explica solo y la columna se ajusta a su ancho. */}
                <Table.Column aria-label="Acciones">{''}</Table.Column>
              </Table.Header>
              <Table.Body
                renderEmptyState={() =>
                  ordersQuery.isPending ? (
                    <TableLoadingState label="Cargando pedidos…" />
                  ) : (
                    <TableEmptyState icon={<ShoppingCart />} description="No encontramos pedidos" />
                  )
                }
              >
                {(result?.data ?? []).map((order) => (
                  <Table.Row key={order.id} id={order.id}>
                    {isAdmin && (
                      <Table.Cell className="inventory-selection-cell">
                        <Checkbox
                          slot="selection"
                          aria-label={`Seleccionar orden ${order.wooOrderId ?? order.id}`}
                          variant="secondary"
                        >
                          <Checkbox.Content>
                            <Checkbox.Control>
                              <Checkbox.Indicator />
                            </Checkbox.Control>
                          </Checkbox.Content>
                        </Checkbox>
                      </Table.Cell>
                    )}
                    <Table.Cell onClick={stopRowSelection} onPointerDown={stopRowSelection}>
                      {/* El número abre el mismo detalle que «Ver pedido»: es el dato que se
                          busca cuando se quiere revisar un pedido concreto. */}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="order-code-button"
                        aria-label={`Ver detalle del pedido ${order.wooOrderId ?? order.id}`}
                        onPress={() =>
                          setSelected({ operationId: order.operationId, store: order.store })
                        }
                      >
                        <strong className="order-code" title={String(order.wooOrderId ?? order.id)}>
                          #{order.wooOrderId ?? order.id}
                        </strong>
                      </Button>
                    </Table.Cell>
                    <Table.Cell onClick={stopRowSelection} onPointerDown={stopRowSelection}>
                      <div className="order-customer-cell">
                        <strong>{order.customer.displayName}</strong>
                        <span>{order.customer.email || '--'}</span>
                      </div>
                    </Table.Cell>
                    <Table.Cell onClick={stopRowSelection} onPointerDown={stopRowSelection}>
                      <StoreChip store={order.store} />
                    </Table.Cell>
                    <Table.Cell onClick={stopRowSelection} onPointerDown={stopRowSelection}>
                      <OrderSourceChip source={order.source} />
                    </Table.Cell>
                    <Table.Cell onClick={stopRowSelection} onPointerDown={stopRowSelection}>
                      <OrderStatusChip
                        status={order.status}
                        wooStatus={order.wooStatus}
                        reopenedAt={order.reopenedAt}
                        source={order.source}
                      />
                    </Table.Cell>
                    <Table.Cell onClick={stopRowSelection} onPointerDown={stopRowSelection}>
                      {/* La cotización vive en Siigo y su enlace público la abre sin salir del
                          listado. Mientras no se haya enviado nada, la celda queda vacía. */}
                      {order.quotation?.url ? (
                        <a
                          className="order-quotation-link"
                          href={order.quotation.url}
                          target="_blank"
                          rel="noreferrer"
                          title={`Abrir la cotización ${order.quotation.name} en Siigo`}
                        >
                          {order.quotation.name}
                          <ArrowUpRightFromSquare width={14} height={14} aria-hidden="true" />
                        </a>
                      ) : (
                        <span className="order-quotation-name">{order.quotation?.name ?? '—'}</span>
                      )}
                    </Table.Cell>
                    <Table.Cell onClick={stopRowSelection} onPointerDown={stopRowSelection}>
                      <strong className="order-total">
                        {formattedMoneyWithCode(order.total, order.currency)}
                      </strong>
                    </Table.Cell>
                    <Table.Cell onClick={stopRowSelection} onPointerDown={stopRowSelection}>
                      <span className="order-date">
                        {formattedDate(order.wooCreatedAt ?? order.createdAt)}
                      </span>
                    </Table.Cell>
                    <Table.Cell onClick={stopRowSelection} onPointerDown={stopRowSelection}>
                      <div className="orders-row-actions">
                        <Dropdown>
                          <Button
                            className="inventory-actions-trigger"
                            isIconOnly
                            size="sm"
                            variant="ghost"
                            aria-label={`Acciones para la orden ${order.wooOrderId ?? order.id}`}
                          >
                            <EllipsisVertical width={17} height={17} />
                          </Button>
                          <Dropdown.Popover
                            className="inventory-actions-popover"
                            placement="bottom end"
                          >
                            <Dropdown.Menu
                              aria-label={`Acciones para la orden ${order.wooOrderId ?? order.id}`}
                              onAction={(key) => {
                                if (key === 'view')
                                  setSelected({
                                    operationId: order.operationId,
                                    store: order.store,
                                  });
                                if (key === 'edit') openEdit(order.operationId);
                                if (key === 'reopen') reopenOrder.mutate(order);
                                if (key === 'reopen-completed') setReopenCompletedTarget(order);
                                if (key === 'complete') setCompleteTarget(order);
                                if (key === 'retry') void retryOrderSync(order);
                                if (key === 'delete') setDeleteTarget(order);
                                if (key === 'activity')
                                  setActivityTarget({
                                    id: order.operationId,
                                    operationCode: order.operationCode,
                                  });
                                if (key === 'comments')
                                  setCommentTarget({
                                    operationId: order.operationId,
                                    operationCode: order.operationCode,
                                    quotationName: order.quotation?.name ?? null,
                                  });
                                if (key === 'siigo-quotation') {
                                  quotation.reset();
                                  setActionTarget({
                                    kind: 'siigo-quotation',
                                    operationId: order.operationId,
                                    quotationAction: order.quotationAction,
                                  });
                                }
                                if (key === 'shipment') {
                                  // Solo lectura: el envío se asigna en el panel de Envíos.
                                  setActionTarget({
                                    kind: 'shipment-view',
                                    operationId: order.operationId,
                                  });
                                }
                              }}
                            >
                              {allowsShipment(order) && (
                                <>
                                  <Dropdown.Section>
                                    <Dropdown.Item id="shipment" textValue="Detalles de envío">
                                      <Box className="size-4 shrink-0 text-muted" />
                                      <Label>Detalles de envío</Label>
                                    </Dropdown.Item>
                                  </Dropdown.Section>
                                  <Separator />
                                </>
                              )}
                              <Dropdown.Section>
                                <Dropdown.Item id="view" textValue="Ver pedido">
                                  <Eye className="size-4 shrink-0 text-muted" />
                                  <Label>Ver pedido</Label>
                                </Dropdown.Item>
                                {/* Disponible para todos los roles que ven Pedidos: logística
                                    también deja novedades sobre el despacho. */}
                                <Dropdown.Item id="comments" textValue="Comentarios">
                                  <Comment className="size-4 shrink-0 text-muted" />
                                  <Label>Comentarios</Label>
                                </Dropdown.Item>
                                {canManage && order.status === 'PENDING' && (
                                  <Dropdown.Item id="edit" textValue="Editar pedido">
                                    <Pencil className="size-4 shrink-0 text-muted" />
                                    <Label>Editar</Label>
                                  </Dropdown.Item>
                                )}
                                {/*
                                  Reabrir es para recuperar un pedido que la tienda cerró: el cliente
                                  decidió continuar y el comercial lo retoma desde el CRM.
                                */}
                                {canManage &&
                                  order.source === 'WOOCOMMERCE' &&
                                  order.status === 'CANCELLED' &&
                                  order.reopenAllowed && (
                                    <Dropdown.Item id="reopen" textValue="Reabrir pedido">
                                      <ArrowRotateLeft className="size-4 shrink-0 text-warning" />
                                      <Label>Reabrir</Label>
                                    </Dropdown.Item>
                                  )}
                                {/*
                                  Reabrir una operación completada para corregirla es un ajuste
                                  administrativo: la tienda no se entera hasta volver a completar.
                                */}
                                {canReopenCompleted &&
                                  order.source === 'CRM' &&
                                  order.status === 'COMPLETED' && (
                                    <Dropdown.Item
                                      id="reopen-completed"
                                      textValue="Reabrir para corregir"
                                      variant="danger"
                                    >
                                      <ArrowRotateLeft className="size-4 shrink-0 text-danger" />
                                      <Label>Reabrir para corregir</Label>
                                    </Dropdown.Item>
                                  )}
                                {canManage && order.completionAllowed && (
                                  <Dropdown.Item id="complete" textValue="Completar operación">
                                    <Check className="size-4 shrink-0 text-success" />
                                    <Label>Completar</Label>
                                  </Dropdown.Item>
                                )}
                                {canManage &&
                                  order.source === 'CRM' &&
                                  order.status === 'COMPLETED' &&
                                  order.syncStatus === 'ERROR' && (
                                    <Dropdown.Item
                                      id="retry"
                                      textValue="Reintentar sincronización Woo"
                                    >
                                      <ArrowRotateRight className="size-4 shrink-0 text-muted" />
                                      <Label>Reintentar sincronización Woo</Label>
                                    </Dropdown.Item>
                                  )}
                              </Dropdown.Section>
                              {canManage && (
                                <>
                                  <Separator />
                                  <Dropdown.Section>
                                    {allowsSiigoQuotation(order) && (
                                      <Dropdown.Item
                                        id="siigo-quotation"
                                        textValue={quotationActionLabel(order.quotationAction)}
                                      >
                                        <FileText className="size-4 shrink-0 text-muted" />
                                        <Label>{quotationActionLabel(order.quotationAction)}</Label>
                                      </Dropdown.Item>
                                    )}
                                    {/* Todavía sin funcionalidad: se activará más adelante. */}
                                    <Dropdown.Item
                                      id="colombia-points"
                                      textValue="Puntos Colombia"
                                      isDisabled
                                    >
                                      <img
                                        className="order-brand-icon"
                                        src="/img/puntos-colombia.svg"
                                        alt=""
                                        aria-hidden="true"
                                      />
                                      <Label>Puntos Colombia</Label>
                                    </Dropdown.Item>
                                  </Dropdown.Section>
                                </>
                              )}
                              {(canViewActivity || isAdmin) && (
                                <>
                                  <Separator />
                                  <Dropdown.Section>
                                    {canViewActivity && (
                                      <Dropdown.Item id="activity" textValue="Actividad del pedido">
                                        <ClockArrowRotateLeft className="size-4 shrink-0 text-muted" />
                                        <Label>Actividad</Label>
                                      </Dropdown.Item>
                                    )}
                                    {isAdmin && (
                                      <Dropdown.Item
                                        id="delete"
                                        textValue="Eliminar pedido"
                                        variant="danger"
                                      >
                                        <TrashBin className="size-4 shrink-0 text-danger" />
                                        <Label>Eliminar</Label>
                                      </Dropdown.Item>
                                    )}
                                  </Dropdown.Section>
                                </>
                              )}
                            </Dropdown.Menu>
                          </Dropdown.Popover>
                        </Dropdown>
                      </div>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
          {(result?.data.length ?? 0) > 0 && (
            <Table.Footer>
              <Pagination aria-label="Paginación de pedidos">
                <Pagination.Summary>
                  <span className="customers-page-size-control">
                    Filas por página
                    <Select
                      className="customers-page-size"
                      value={String(filters.pageSize)}
                      aria-label="Filas por página"
                      onChange={(value) =>
                        setFilters((current) => ({ ...current, pageSize: Number(value), page: 1 }))
                      }
                    >
                      <Select.Trigger>
                        <Select.Value />
                        <Select.Indicator />
                      </Select.Trigger>
                      <Select.Popover>
                        <ListBox>
                          {[10, 20, 50, 100].map((size) => (
                            <ListBox.Item key={size} id={String(size)}>
                              {size}
                              <ListBox.ItemIndicator />
                            </ListBox.Item>
                          ))}
                        </ListBox>
                      </Select.Popover>
                    </Select>
                  </span>
                </Pagination.Summary>
                <Pagination.Content>
                  <Pagination.Item>
                    <Pagination.Previous
                      isDisabled={filters.page <= 1 || ordersQuery.isFetching}
                      onPress={() =>
                        setFilters((current) => ({ ...current, page: current.page - 1 }))
                      }
                    >
                      <Pagination.PreviousIcon />
                      Anterior
                    </Pagination.Previous>
                  </Pagination.Item>
                  {getPaginationItems(filters.page, result?.pagination.totalPages ?? 1).map(
                    (item, index) =>
                      item === 'ellipsis' ? (
                        <Pagination.Item key={`ellipsis-${index}`}>
                          <Pagination.Ellipsis />
                        </Pagination.Item>
                      ) : (
                        <Pagination.Item key={item}>
                          <Pagination.Link
                            isActive={item === filters.page}
                            onPress={() => setFilters((current) => ({ ...current, page: item }))}
                          >
                            {item}
                          </Pagination.Link>
                        </Pagination.Item>
                      ),
                  )}
                  <Pagination.Item>
                    <Pagination.Next
                      isDisabled={
                        !result ||
                        filters.page >= result.pagination.totalPages ||
                        ordersQuery.isFetching
                      }
                      onPress={() =>
                        setFilters((current) => ({ ...current, page: current.page + 1 }))
                      }
                    >
                      Siguiente
                      <Pagination.NextIcon />
                    </Pagination.Next>
                  </Pagination.Item>
                </Pagination.Content>
              </Pagination>
            </Table.Footer>
          )}
        </Table>
      )}

      {formOpen && (editingId === null || editingQuery.data) && (
        <OrderForm
          key={editingId ?? 'new'}
          isOpen
          order={editingQuery.data ?? null}
          isSubmitting={saveOrder.isPending}
          serverError={saveOrder.isError ? messageFrom(saveOrder.error) : ''}
          onClose={() => {
            setFormOpen(false);
            setEditingId(null);
          }}
          onSubmit={submitOrder}
        />
      )}
      {formOpen && editingId !== null && editingQuery.isPending && (
        <div className="order-edit-loading" aria-label="Cargando pedido">
          <Spinner />
        </div>
      )}

      <Modal isOpen={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
        <Modal.Backdrop>
          <Modal.Container size="lg" placement="center" scroll="inside">
            <Modal.Dialog className="order-detail-modal">
              <Modal.CloseTrigger aria-label="Cerrar detalle" />
              <Modal.Header>
                <Modal.Heading>
                  {selectedQuery.data?.operationCode ?? 'Detalle del pedido'}
                </Modal.Heading>
              </Modal.Header>
              <Modal.Body>
                {selectedQuery.isPending && (
                  <div className="orders-empty">
                    <Spinner />
                    <span>Cargando pedido…</span>
                  </div>
                )}
                {selectedQuery.isError && (
                  <Alert status="danger">
                    <Alert.Content>
                      <Alert.Description>{messageFrom(selectedQuery.error)}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                )}
                {selected && selectedQuery.data && (
                  <OrderDetail
                    order={selectedQuery.data}
                    store={selected.store}
                    onSelectStore={(store) =>
                      setSelected({ operationId: selected.operationId, store })
                    }
                  />
                )}
              </Modal.Body>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal>

      {/* Una fila puede pedir datos que todavía no están cargados: el aviso evita el salto en seco.
          La vista de envío y la cotización no lo necesitan porque muestran su propia carga. */}
      {actionTarget && actionNeedsDetail && actionQuery.isPending && (
        <div className="order-edit-loading" aria-label="Cargando pedido">
          <Spinner />
        </div>
      )}

      {actionTarget?.kind === 'shipment-view' && (
        <ShipmentViewModal isOpen order={actionQuery.data} onClose={() => setActionTarget(null)} />
      )}

      {actionTarget?.kind === 'siigo-quotation' && (
        <SiigoQuotationModal
          isOpen
          operationId={actionTarget.operationId}
          quotationAction={actionTarget.quotationAction}
          isSubmitting={quotation.isPending}
          serverError={quotation.isError ? messageFrom(quotation.error) : ''}
          onClose={() => setActionTarget(null)}
          onSubmit={() => quotation.mutate(actionTarget.operationId)}
        />
      )}

      <OrderActivityModal order={activityTarget} onClose={() => setActivityTarget(null)} />

      <OrderCommentsModal operation={commentTarget} onClose={() => setCommentTarget(null)} />

      {/*
        Se abre con el objetivo en la mano y se desmonta al cerrar. Con la variante que mantiene el
        diálogo montado, al limpiar el objetivo la animación de salida repintaba el texto de «crear»
        para un pedido que en realidad se actualiza.
      */}
      {completeTarget !== null && (
        <AlertDialog isOpen onOpenChange={(open) => !open && setCompleteTarget(null)}>
          <AlertDialog.Backdrop>
            <AlertDialog.Container size="sm">
              <AlertDialog.Dialog>
                <AlertDialog.Header>
                  <AlertDialog.Icon status="success">
                    <Check />
                  </AlertDialog.Icon>
                  <AlertDialog.Heading>Completar operación</AlertDialog.Heading>
                </AlertDialog.Header>
                <AlertDialog.Body>
                  {completeTarget.wooOrderId ? (
                    <>
                      Se actualizará el pedido <strong>#{completeTarget.wooOrderId}</strong> en{' '}
                      {completeTarget.store === 'SERATUS' ? 'Seratus' : 'Pali'} y quedará
                      completado. Después no podrá editarse.
                    </>
                  ) : (
                    <>
                      Se creará el pedido en Seratus y Pali y quedará completado. Después no podrá
                      editarse.
                    </>
                  )}
                </AlertDialog.Body>
                <AlertDialog.Footer>
                  <Button
                    variant="tertiary"
                    onPress={() => setCompleteTarget(null)}
                    isDisabled={completeOrder.isPending}
                  >
                    Cancelar
                  </Button>
                  <Button
                    variant="primary"
                    onPress={() => void confirmOrder()}
                    isPending={completeOrder.isPending}
                  >
                    Completar
                  </Button>
                </AlertDialog.Footer>
              </AlertDialog.Dialog>
            </AlertDialog.Container>
          </AlertDialog.Backdrop>
        </AlertDialog>
      )}

      {reopenCompletedTarget !== null && (
        <AlertDialog isOpen onOpenChange={(open) => !open && setReopenCompletedTarget(null)}>
          <AlertDialog.Backdrop>
            <AlertDialog.Container size="sm">
              <AlertDialog.Dialog>
                <AlertDialog.Header>
                  <AlertDialog.Icon status="warning">
                    <ArrowRotateLeft />
                  </AlertDialog.Icon>
                  <AlertDialog.Heading>Reabrir operación completada</AlertDialog.Heading>
                </AlertDialog.Header>
                <AlertDialog.Body>
                  <strong>{reopenCompletedTarget.operationCode}</strong> volverá a estar pendiente y
                  podrás editarla. Al completarla de nuevo, los pedidos que ya existen en las
                  tiendas se actualizarán con los cambios; la cotización en Siigo se podrá
                  actualizar después de editar.
                  <br />
                  <br />
                  Si la edición deja una tienda sin productos, su pedido en la tienda no se
                  modifica.
                </AlertDialog.Body>
                <AlertDialog.Footer>
                  <Button
                    variant="tertiary"
                    onPress={() => setReopenCompletedTarget(null)}
                    isDisabled={reopenCompletedOrder.isPending}
                  >
                    Cancelar
                  </Button>
                  <Button
                    variant="danger"
                    onPress={() => void confirmReopenCompleted()}
                    isPending={reopenCompletedOrder.isPending}
                  >
                    Reabrir
                  </Button>
                </AlertDialog.Footer>
              </AlertDialog.Dialog>
            </AlertDialog.Container>
          </AlertDialog.Backdrop>
        </AlertDialog>
      )}

      <AlertDialog
        isOpen={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialog.Backdrop>
          <AlertDialog.Container size="sm">
            <AlertDialog.Dialog>
              <AlertDialog.Header>
                <AlertDialog.Icon status="danger">
                  <TrashBin />
                </AlertDialog.Icon>
                <AlertDialog.Heading>Eliminar pedido</AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                Se eliminará definitivamente la operación{' '}
                <strong>{deleteTarget?.operationCode}</strong> y todos sus pedidos asociados del CRM
                local. Los pedidos ya creados en WooCommerce no se eliminarán.
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  variant="tertiary"
                  onPress={() => setDeleteTarget(null)}
                  isDisabled={deleteOrder.isPending}
                >
                  Cancelar
                </Button>
                <Button
                  variant="danger"
                  onPress={() => void removeOrder()}
                  isPending={deleteOrder.isPending}
                >
                  Eliminar
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
    </section>
  );
}
