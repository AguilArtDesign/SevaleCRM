import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  AlertDialog,
  Button,
  Calendar,
  DateField,
  DatePicker,
  DateRangePicker,
  Description,
  Dropdown,
  EmptyState,
  InputOTP,
  Label,
  ListBox,
  Modal,
  Radio,
  RadioGroup,
  RangeCalendar,
  SearchField,
  Separator,
  Spinner,
  Table,
  TextField,
} from '@heroui/react';
import { parseDate, type CalendarDate } from '@internationalized/date';
import {
  ArrowDown,
  ArrowRightArrowLeft,
  ArrowRotateLeft,
  ArrowUp,
  CircleCheck,
  EllipsisVertical,
  Eye,
  FileText,
  Gem,
  SquarePlus,
  TrashBin,
  Xmark,
} from '@gravity-ui/icons';
import { pointsDocumentTypes, type PointsDocumentType } from '@sevale/validation';
import {
  amountForRedemptionPoints,
  pointsForAccrualAmount,
  pointsForRedemptionAmount,
  pointsRedemptionMinimum,
  redemptionProblem,
} from '@sevale/shared';
import { hasGlobalScope, hasPermission } from '@sevale/permissions';
import { Chip } from '../components/Chip';
import { Input } from '../components/Input';
import { getPaginationItems, Pagination } from '../components/Pagination';
import { Select } from '../components/Select';
import { formattedMoney, formattedMoneyWithCode } from '../orders/presentation';
import { useCurrentUser } from '../users/useCurrentUser';
import { PointsColombiaLogo } from './PointsColombiaLogo';
import { PointsFeedback } from './PointsFeedback';
import { PointsErrorDiagnosisBox } from './PointsErrorDiagnosis';
import {
  pointsColombiaApi,
  PointsApiError,
  type PointsInvoiceRecord,
  type PointsPrefixOption,
  type PointsRedemptionRecord,
} from './api';
import {
  accrualTimestamp,
  canAccrue,
  canAttachInvoice,
  canDelete,
  canDeleteRedemption,
  canReconcileRedemption,
  canRevoke,
  canRevokeRedemption,
  invoiceDate,
  pointsStatusFilters,
  redemptionStatusMeta,
  siigoProductName,
  statusMeta,
  type PointsStatusFilter,
} from './presentation';

type DateRangeValue = { start: CalendarDate; end: CalendarDate };

/** Datos mínimos para consultar o acumular: el tipo de documento no se hereda de la factura. */
type LookupRequest = { document: string; type: PointsDocumentType };

/**
 * Vigencia del código de un solo uso acordada con Puntos Colombia. El proveedor no la devuelve en
 * la respuesta, así que el contador de la pantalla se apoya en este valor: al llegar a cero el
 * código deja de ser válido y se ofrece reenviarlo.
 */
const otpValidityMs = 3 * 60_000;

/** Tiempo restante del código en formato `m:ss`. */
function otpCountdown(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * Panel de Puntos Colombia. Lo operan ADMIN, SUPERVISOR y COMMERCIAL; revocar, eliminar, conciliar
 * y las facturas UAT se ocultan por permiso. `PCO_ADMIN_ONLY` sigue pudiendo cerrarlo en el backend.
 */
export function PointsColombiaPage() {
  const queryClient = useQueryClient();
  const { user, isLoading: userLoading } = useCurrentUser();
  // Revocar es destructivo y tiene su propio permiso: el botón no se muestra si el rol no lo tiene,
  // así el usuario no descubre el límite con un 403.
  const canRevokePoints = Boolean(user && hasPermission(user.role, 'loyalty.revoke'));
  // Quitar una factura borra el registro y su historial: permiso propio, no el de acumular.
  const canDeletePoints = Boolean(user && hasPermission(user.role, 'loyalty.delete'));
  // Crear facturas de prueba es una ayuda de certificación, separada de operar el panel. El permiso
  // solo no basta: el servidor también tiene que tenerla habilitada con `PCO_UAT_ENABLED`.
  const canCreateUatByRole = Boolean(user && hasPermission(user.role, 'loyalty.uat'));
  // Redimir le quita puntos al cliente: permiso propio, no el de acumular.
  const canRedeem = Boolean(user && hasPermission(user.role, 'loyalty.redeem'));
  // Conciliar un resultado ambiguo cambia el estado de una operación financiera sin llamar al
  // proveedor: es una acción de administración, después de validar con Puntos Colombia.
  const canReconcilePoints = Boolean(user && hasPermission(user.role, 'loyalty.reconcile'));
  // El alcance global (ADMIN y SUPERVISOR) ve las facturas de todos y puede elegir a nombre de
  // quién opera; el comercial solo opera las suyas y la columna le repetiría su propio nombre.
  const hasGlobalAccess = Boolean(user && hasGlobalScope(user.role));
  // La columna Comercial no se renderiza para el comercial (ni mientras no se sabe el rol). Esperar
  // a que cargue el usuario evita que la cabecera y las celdas cuenten columnas distintas.
  const showsOwnerColumn = !userLoading && hasGlobalAccess;
  const [status, setStatus] = useState<PointsStatusFilter>('all');
  const [search, setSearch] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeValue | null>(null);
  const [ownerId, setOwnerId] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [searchOpen, setSearchOpen] = useState(false);
  const [uatOpen, setUatOpen] = useState(false);
  const [accrualTarget, setAccrualTarget] = useState<PointsInvoiceRecord | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<PointsInvoiceRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PointsInvoiceRecord | null>(null);
  const [reconcileTarget, setReconcileTarget] = useState<PointsRedemptionRecord | null>(null);
  const [detailTarget, setDetailTarget] = useState<PointsInvoiceRecord | null>(null);
  const [redeemOpen, setRedeemOpen] = useState(false);
  const [mixedOpen, setMixedOpen] = useState(false);
  const [invoiceTarget, setInvoiceTarget] = useState<PointsRedemptionRecord | null>(null);
  const [revokeRedemptionTarget, setRevokeRedemptionTarget] =
    useState<PointsRedemptionRecord | null>(null);
  const [deleteRedemptionTarget, setDeleteRedemptionTarget] =
    useState<PointsRedemptionRecord | null>(null);
  const [redemptionDetailTarget, setRedemptionDetailTarget] =
    useState<PointsRedemptionRecord | null>(null);

  const listQuery = useQuery({
    // Las fechas entran a la clave como `YYYY-MM-DD`: el objeto del calendario cambia de identidad
    // en cada render y provocaría una consulta por render.
    queryKey: [
      'points-colombia',
      status,
      search,
      dateRange?.start.toString() ?? '',
      dateRange?.end.toString() ?? '',
      ownerId,
      page,
      pageSize,
    ],
    queryFn: () =>
      pointsColombiaApi.list({
        search,
        status,
        page,
        pageSize,
        ownerId: ownerId === 'all' ? undefined : ownerId,
        dateFrom: dateRange ? new Date(`${dateRange.start.toString()}T00:00:00`) : undefined,
        dateTo: dateRange ? new Date(`${dateRange.end.toString()}T23:59:59`) : undefined,
      }),
  });
  const prefixesQuery = useQuery({
    queryKey: ['points-colombia', 'prefixes'],
    queryFn: pointsColombiaApi.prefixes,
    // Solo los roles con alcance global eligen a nombre de quién operan; el comercial usa su propio
    // prefijo en el servidor y no necesita ver la lista de comerciales.
    enabled: hasGlobalAccess,
    staleTime: 5 * 60_000,
  });
  const configQuery = useQuery({
    queryKey: ['points-colombia', 'config'],
    queryFn: pointsColombiaApi.config,
    staleTime: 5 * 60_000,
  });
  // Si la consulta aún no respondió, el botón no se muestra: en producción es preferible que
  // aparezca un instante tarde a que quede visible una ayuda que el servidor va a rechazar.
  const canCreateUat = canCreateUatByRole && configQuery.data?.uatEnabled === true;

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['points-colombia'] });
  const result = listQuery.data;
  const totalPages = result?.pagination.totalPages ?? 1;
  // El filtro agrupa por comercial del CRM, no por seller: varios comparten seller desde que el
  // negocio cerró cuentas de Siigo, y agrupar por seller escondería a uno de los dos.
  const sellerOptions = prefixesQuery.data ?? [];

  return (
    <section className="customers-layout">
      <header className="customers-heading">
        <div>
          <h2>Puntos Colombia</h2>
          <Chip>{result?.pagination.total ?? 0}</Chip>
        </div>
        <div className="points-heading-actions">
          {/* Va primero porque es la ayuda de ensayo, la que se usa mientras se certifica; y aparte
              del botón principal porque no es una función de negocio. Se cierra con
              `PCO_UAT_ENABLED`. */}
          {canCreateUat && (
            <Button className="points-uat-button" onPress={() => setUatOpen(true)}>
              <FileText width={16} height={16} />
              Factura UAT
            </Button>
          )}
          {/* Redimir va antes de agregar factura por el orden en que se lee la fila de acciones, y
              en variante `outline` para que no compita con «Agregar factura», que es la principal. */}
          {canRedeem && (
            <Button variant="outline" onPress={() => setRedeemOpen(true)}>
              <img
                src="/img/puntos-colombia.svg"
                alt=""
                aria-hidden="true"
                className="points-redeem-icon"
              />
              Redimir puntos
            </Button>
          )}
          {/* El pago mixto redime y acumula en una sola operación: mismo permiso que redimir, y su
              propio modal para no meter los campos nuevos en el de redención. */}
          {canRedeem && (
            <Button
              variant="primary"
              className="points-mixed-button"
              onPress={() => setMixedOpen(true)}
            >
              <ArrowRightArrowLeft width={16} height={16} />
              Pago mixto
            </Button>
          )}
          <Button variant="primary" onPress={() => setSearchOpen(true)}>
            <FileText width={16} height={16} />
            Agregar factura
          </Button>
        </div>
      </header>

      <div className="customers-toolbar">
        <div className="customers-filters">
          <Select
            aria-label="Filtrar por estado"
            value={status}
            variant="secondary"
            onChange={(value) => {
              setStatus(String(value) as PointsStatusFilter);
              setPage(1);
            }}
          >
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                <ListBox.Item id="all">Todos los estados</ListBox.Item>
                {pointsStatusFilters.map((option) => (
                  <ListBox.Item key={option.value} id={option.value}>
                    {option.label}
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
          {/* El comercial ya ve solo sus filas, así que el filtro por comercial no le sirve y
              expondría los nombres de sus colegas. */}
          {hasGlobalAccess && sellerOptions.length > 1 && (
            <Select
              aria-label="Filtrar por comercial"
              value={ownerId}
              variant="secondary"
              onChange={(value) => {
                setOwnerId(String(value));
                setPage(1);
              }}
            >
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  <ListBox.Item id="all">Todos los comerciales</ListBox.Item>
                  {sellerOptions.map((option) => (
                    <ListBox.Item
                      key={option.userId}
                      id={option.userId}
                      textValue={option.userName}
                    >
                      {option.userName}
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          )}
          <DateRangePicker
            className="points-date-range"
            aria-label="Filtrar por fecha de factura"
            value={dateRange}
            onChange={(value) => {
              setDateRange(value);
              setPage(1);
            }}
          >
            <DateField.Group variant="secondary">
              <DateField.Input slot="start">
                {(segment) => <DateField.Segment segment={segment} />}
              </DateField.Input>
              <DateRangePicker.RangeSeparator />
              <DateField.Input slot="end">
                {(segment) => <DateField.Segment segment={segment} />}
              </DateField.Input>
              <DateField.Suffix>
                {/* Igual que en el resto del panel, el disparador va dentro del grupo: el botón
                    envuelve los campos y el foco se queda en los segmentos. */}
                <DateRangePicker.Trigger>
                  <DateRangePicker.TriggerIndicator />
                </DateRangePicker.Trigger>
              </DateField.Suffix>
            </DateField.Group>
            <DateRangePicker.Popover>
              <RangeCalendar aria-label="Rango de fechas de factura">
                <RangeCalendar.Header>
                  <RangeCalendar.YearPickerTrigger>
                    <RangeCalendar.YearPickerTriggerHeading />
                    <RangeCalendar.YearPickerTriggerIndicator />
                  </RangeCalendar.YearPickerTrigger>
                  <RangeCalendar.NavButton slot="previous" />
                  <RangeCalendar.NavButton slot="next" />
                </RangeCalendar.Header>
                <RangeCalendar.Grid>
                  <RangeCalendar.GridHeader>
                    {(day) => <RangeCalendar.HeaderCell>{day}</RangeCalendar.HeaderCell>}
                  </RangeCalendar.GridHeader>
                  <RangeCalendar.GridBody>
                    {(date) => <RangeCalendar.Cell date={date} />}
                  </RangeCalendar.GridBody>
                </RangeCalendar.Grid>
                <RangeCalendar.YearPickerGrid>
                  <RangeCalendar.YearPickerGridBody>
                    {({ year }) => <RangeCalendar.YearPickerCell year={year} />}
                  </RangeCalendar.YearPickerGridBody>
                </RangeCalendar.YearPickerGrid>
              </RangeCalendar>
            </DateRangePicker.Popover>
          </DateRangePicker>
          {/* Sin esto, quitar el filtro obliga a borrar los seis segmentos uno por uno. */}
          {dateRange && (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                setDateRange(null);
                setPage(1);
              }}
            >
              <Xmark width={14} height={14} />
              Quitar fecha
            </Button>
          )}
        </div>
        <div className="customers-search">
          <SearchField
            value={search}
            aria-label="Buscar factura o documento"
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
          >
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input placeholder="Factura o documento" />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
        </div>
      </div>

      {listQuery.isError && (
        <Alert status="danger">
          <Alert.Content>
            <Alert.Description>{listQuery.error.message}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      <Table className="inventory-products-table points-table">
        <Table.ScrollContainer>
          <Table.Content aria-label="Facturas del panel de Puntos Colombia">
            <Table.Header>
              {/* Tipo: acumulación o redención. Son dos operaciones distintas en la misma tabla. */}
              <Table.Column>Tipo</Table.Column>
              <Table.Column isRowHeader>Factura</Table.Column>
              <Table.Column>Fecha</Table.Column>
              <Table.Column>Documento</Table.Column>
              {/* Solo la administración ve de quién es cada operación. Cabecera y celdas usan el
                  mismo `showsOwnerColumn` (que espera a que cargue el usuario), así el número de
                  columnas y de celdas coincide siempre y HeroUI no desmonta la tabla. */}
              {showsOwnerColumn && <Table.Column>Comercial</Table.Column>}
              <Table.Column>Total COP</Table.Column>
              <Table.Column>Puntos</Table.Column>
              <Table.Column>Estado</Table.Column>
              <Table.Column>Acumulado</Table.Column>
              {/* La columna de acciones no lleva título: el botón se explica solo y centra la
                  atención en los datos. */}
              <Table.Column className="points-actions-column" aria-label="Acciones">
                {''}
              </Table.Column>
            </Table.Header>
            <Table.Body
              renderEmptyState={() =>
                listQuery.isPending ? (
                  <div className="customers-empty">
                    <Spinner />
                    <span>Cargando facturas…</span>
                  </div>
                ) : (
                  <EmptyState className="customers-empty">
                    <Gem width={28} height={28} />
                    <strong>Sin facturas en el panel</strong>
                    <span>Busca una factura de Siigo para empezar a acumular puntos.</span>
                  </EmptyState>
                )
              }
            >
              {(result?.data ?? []).map((row) => {
                /**
                 * Una redención nace sin factura: se redimen los puntos y el comercial factura después
                 * en Siigo. Factura y Fecha quedan en «—» hasta que alguien asocie la factura.
                 */
                if (row.kind === 'REDEMPTION') {
                  const redemptionMeta = redemptionStatusMeta[row.status];
                  return (
                    <Table.Row key={`redemption-${row.id}`}>
                      <Table.Cell>
                        {/* El pago mixto comparte la fila de la redención: misma tabla, mismas
                            columnas y acciones, solo cambia el tipo que documenta la operación. */}
                        <Chip
                          color="accent"
                          className={row.type === 'MIXED' ? 'points-type-mixed' : undefined}
                        >
                          {row.type === 'MIXED' ? 'Pago Mixto' : 'Redención'}
                        </Chip>
                      </Table.Cell>
                      <Table.Cell>
                        {row.invoice ? <strong>{row.invoice.name}</strong> : '—'}
                      </Table.Cell>
                      <Table.Cell>
                        {row.invoice?.date ? invoiceDate(row.invoice.date) : '—'}
                      </Table.Cell>
                      <Table.Cell>
                        <div className="customer-copy">
                          <strong>{row.documentNumber}</strong>
                          <span>{pointsDocumentLabel(row.documentType)}</span>
                        </div>
                      </Table.Cell>
                      {showsOwnerColumn && <Table.Cell>{row.createdBy?.name ?? '—'}</Table.Cell>}
                      <Table.Cell>
                        {/* Un pago mixto muestra el total de la venta; la redención normal sigue
                            mostrando el importe que cubren los puntos. */}
                        {formattedMoneyWithCode(
                          row.invoice?.total ?? row.saleTotalCop ?? row.amountCop,
                          'COP',
                        )}
                      </Table.Cell>
                      <Table.Cell>
                        {/* Un pago mixto mueve puntos en los dos sentidos. Se muestran los dos
                            valores por separado, sin netearlos: el que se redime y el que se
                            acumula por la parte pagada en dinero. */}
                        {row.type === 'MIXED' ? (
                          <div
                            className={
                              row.status === 'REVOKED'
                                ? 'points-mixed-movements is-revoked'
                                : 'points-mixed-movements'
                            }
                          >
                            <span className="points-mixed-logo">
                              <img src="/img/puntos-colombia.svg" alt="" aria-hidden="true" />
                            </span>
                            <strong className="points-mixed-number">
                              {row.pointsRedeemed ?? row.pointsRequested}
                            </strong>
                            {/* La flecha distingue el sentido del movimiento sin alargar la
                                celda con las palabras «redimidos» y «acumulados». */}
                            <ArrowDown
                              className="points-mixed-arrow"
                              role="img"
                              aria-label="Puntos redimidos"
                              width={13}
                              height={13}
                              style={{ color: 'var(--danger)' }}
                            />
                            {/* La segunda fila deja vacía la columna del logo: así los números y
                                las flechas comparten columnas y quedan alineados. */}
                            <span aria-hidden="true" />
                            <span className="points-mixed-number points-mixed-accrual">
                              {row.pointsEarned ?? '—'}
                            </span>
                            <ArrowUp
                              className="points-mixed-arrow"
                              role="img"
                              aria-label="Puntos acumulados"
                              width={13}
                              height={13}
                              style={{ color: 'var(--success)' }}
                            />
                          </div>
                        ) : (
                          /* Los puntos de una redención anulada volvieron al cliente: se muestran
                             tachados para que no se lean como puntos gastados. */
                          <span
                            className={
                              row.status === 'REVOKED' ? 'points-cell is-revoked' : 'points-cell'
                            }
                          >
                            <img src="/img/puntos-colombia.svg" alt="" aria-hidden="true" />
                            <strong>{row.pointsRedeemed ?? row.pointsRequested}</strong>
                          </span>
                        )}
                      </Table.Cell>
                      <Table.Cell>
                        <Chip color={redemptionMeta.color}>{redemptionMeta.label}</Chip>
                        {/* Los dos errores son distintos: fallar al redimir no es fallar al anular,
                            y una anulación fallida deja los puntos gastados. */}
                        {row.errorMessage && (
                          <p className="points-invoice-error">{row.errorMessage}</p>
                        )}
                        {row.revocationErrorMessage && (
                          <p className="points-invoice-error">{row.revocationErrorMessage}</p>
                        )}
                      </Table.Cell>
                      <Table.Cell>
                        {row.completedAt ? accrualTimestamp(row.completedAt) : '—'}
                      </Table.Cell>
                      <Table.Cell>
                        <div className="inventory-row-actions">
                          <Dropdown>
                            <Button
                              className="inventory-actions-trigger"
                              isIconOnly
                              size="sm"
                              variant="ghost"
                              aria-label={`Acciones para la redención de ${row.documentNumber}`}
                            >
                              <EllipsisVertical className="text-muted" width={17} height={17} />
                            </Button>
                            <Dropdown.Popover
                              className="inventory-actions-popover"
                              placement="bottom end"
                            >
                              <Dropdown.Menu
                                aria-label={`Acciones para la redención de ${row.documentNumber}`}
                                onAction={(key) => {
                                  if (String(key) === 'detail') setRedemptionDetailTarget(row);
                                  if (String(key) === 'reconcile') setReconcileTarget(row);
                                  if (String(key) === 'invoice') setInvoiceTarget(row);
                                  if (String(key) === 'revoke') setRevokeRedemptionTarget(row);
                                  if (String(key) === 'delete') setDeleteRedemptionTarget(row);
                                }}
                              >
                                <Dropdown.Section>
                                  {/* Detalles siempre existe: es el histórico de lo que pasó, y una
                                      redención anulada también necesita poder consultarse. */}
                                  <Dropdown.Item id="detail" textValue="Detalles">
                                    <Eye
                                      className="size-4 shrink-0 text-muted"
                                      aria-hidden="true"
                                    />
                                    <Label>Detalles</Label>
                                  </Dropdown.Item>
                                  {/* Un resultado ambiguo no tiene otra salida: ni se factura ni se
                                      anula ni se borra hasta que Puntos Colombia confirme qué pasó
                                      con los puntos. */}
                                  {canReconcileRedemption(row) && canReconcilePoints && (
                                    <Dropdown.Item id="reconcile" textValue="Conciliar">
                                      <CircleCheck className="size-4 shrink-0 text-muted" />
                                      <Label>Conciliar</Label>
                                    </Dropdown.Item>
                                  )}
                                  {canAttachInvoice(row) && (
                                    <Dropdown.Item id="invoice" textValue="Asociar factura">
                                      <FileText className="size-4 shrink-0 text-muted" />
                                      <Label>Asociar factura</Label>
                                    </Dropdown.Item>
                                  )}
                                  {/* Revocar devuelve los puntos al cliente y no se puede deshacer
                                      desde el CRM, así que va con su propio permiso. */}
                                  {canRevokeRedemption(row) && canRevokePoints && (
                                    <Dropdown.Item id="revoke" textValue="Revocar" variant="danger">
                                      <ArrowRotateLeft
                                        className="size-4 shrink-0 text-danger"
                                        aria-hidden="true"
                                      />
                                      <Label>Revocar</Label>
                                    </Dropdown.Item>
                                  )}
                                </Dropdown.Section>
                                {/* Quitar la redención va apartado, como en las facturas: es para
                                    limpiar una operación de prueba, no una acción del día a día. */}
                                {canDeleteRedemption(row) && canDeletePoints && (
                                  <>
                                    <Separator />
                                    <Dropdown.Section>
                                      <Dropdown.Item
                                        id="delete"
                                        textValue="Eliminar"
                                        variant="danger"
                                      >
                                        <TrashBin
                                          className="size-4 shrink-0 text-danger"
                                          aria-hidden="true"
                                        />
                                        <Label>Eliminar</Label>
                                      </Dropdown.Item>
                                    </Dropdown.Section>
                                  </>
                                )}
                              </Dropdown.Menu>
                            </Dropdown.Popover>
                          </Dropdown>
                        </div>
                      </Table.Cell>
                    </Table.Row>
                  );
                }
                const invoice = row;
                const meta = statusMeta[invoice.status];
                // El tipo lo elige quien acumula; si todavía no hay intento, se usa el que vino de
                // Siigo al registrar la factura.
                const typeCode = invoice.accrual?.documentType ?? invoice.customerDocumentType;
                const documentLabel = typeCode ? pointsDocumentLabel(typeCode) : null;
                return (
                  <Table.Row key={invoice.id}>
                    <Table.Cell>
                      <Chip color="default" className="points-type-accrual">
                        Acumulación
                      </Chip>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="points-invoice-copy">
                        <button
                          type="button"
                          className="points-invoice-link"
                          aria-label={`Ver detalle de ${invoice.name}`}
                          onClick={() => setDetailTarget(invoice)}
                        >
                          {invoice.name}
                        </button>
                        {/* Una factura de prueba nunca debe confundirse con una real de Siigo. */}
                        {invoice.source === 'UAT_SEED' && <Chip color="default">UAT</Chip>}
                      </div>
                    </Table.Cell>
                    <Table.Cell>{invoiceDate(invoice.invoiceDate)}</Table.Cell>
                    <Table.Cell>
                      {/* Mismo patrón que la tabla de Clientes: número arriba y el tipo debajo.
                          El tipo llega de Siigo al registrar o del que eligió quien acumuló. */}
                      <div className="customer-copy">
                        <strong>{invoice.customerIdentification}</strong>
                        {documentLabel && <span>{documentLabel}</span>}
                      </div>
                    </Table.Cell>
                    {showsOwnerColumn && (
                      <Table.Cell>
                        {/* El comercial del CRM, no el seller de Siigo: varios comparten seller desde
                            que el negocio cerró cuentas. Solo el nombre: el correo alargaba la
                            columna y no hace falta para identificarlo en la tabla. */}
                        {invoice.createdBy?.name ?? '—'}
                      </Table.Cell>
                    )}
                    <Table.Cell>{formattedMoneyWithCode(invoice.total, 'COP')}</Table.Cell>
                    <Table.Cell>
                      {/* Revocado significa que los puntos se devolvieron: el número se tacha y se
                          apaga para que no se confunda con puntos vigentes. */}
                      <span
                        className={
                          invoice.status === 'REVOKED' ? 'points-cell is-revoked' : 'points-cell'
                        }
                      >
                        <img src="/img/puntos-colombia.svg" alt="" aria-hidden="true" />
                        <strong>{invoice.points}</strong>
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <Chip color={meta.color}>{meta.label}</Chip>
                      {invoice.accrual?.errorMessage && (
                        <p className="points-invoice-error">{invoice.accrual.errorMessage}</p>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      {invoice.accrual?.completedAt
                        ? accrualTimestamp(invoice.accrual.completedAt)
                        : '—'}
                    </Table.Cell>
                    <Table.Cell>
                      <div className="inventory-row-actions">
                        <Dropdown>
                          <Button
                            className="inventory-actions-trigger"
                            isIconOnly
                            size="sm"
                            variant="ghost"
                            aria-label={`Acciones para ${invoice.name}`}
                          >
                            <EllipsisVertical className="text-muted" width={17} height={17} />
                          </Button>
                          <Dropdown.Popover
                            className="inventory-actions-popover"
                            placement="bottom end"
                          >
                            <Dropdown.Menu
                              aria-label={`Acciones para ${invoice.name}`}
                              onAction={(key) => {
                                if (String(key) === 'accrue') setAccrualTarget(invoice);
                                if (String(key) === 'detail') setDetailTarget(invoice);
                                if (String(key) === 'revoke') setRevokeTarget(invoice);
                                if (String(key) === 'delete') setDeleteTarget(invoice);
                              }}
                            >
                              <Dropdown.Section>
                                {/* Acumular solo existe mientras no haya puntos acreditados: una
                                    factura completada no puede volver a acumular. */}
                                {canAccrue(invoice) && (
                                  <Dropdown.Item id="accrue" textValue="Acumular puntos">
                                    <SquarePlus
                                      className="size-4 shrink-0 text-muted"
                                      aria-hidden="true"
                                    />
                                    <Label>
                                      {invoice.status === 'FAILED'
                                        ? 'Reintentar acumulación'
                                        : 'Acumular puntos'}
                                    </Label>
                                  </Dropdown.Item>
                                )}
                                <Dropdown.Item id="detail" textValue="Detalles">
                                  <Eye className="size-4 shrink-0 text-muted" aria-hidden="true" />
                                  <Label>Detalles</Label>
                                </Dropdown.Item>
                                {/* Revocar es irreversible y solo aplica sobre puntos ya
                                    acreditados; desaparece cuando la anulación se completó. */}
                                {canRevoke(invoice) && canRevokePoints && (
                                  <Dropdown.Item id="revoke" textValue="Revocar" variant="danger">
                                    <ArrowRotateLeft
                                      className="size-4 shrink-0 text-danger"
                                      aria-hidden="true"
                                    />
                                    <Label>Revocar</Label>
                                  </Dropdown.Item>
                                )}
                              </Dropdown.Section>
                              {/* Quitar solo aparece mientras la factura no se haya operado en
                                  Puntos Colombia: es para deshacer un registro equivocado, así que
                                  va apartado del resto de acciones. */}
                              {canDelete(invoice) && canDeletePoints && (
                                <>
                                  <Separator />
                                  <Dropdown.Section>
                                    <Dropdown.Item
                                      id="delete"
                                      textValue="Eliminar"
                                      variant="danger"
                                    >
                                      <TrashBin
                                        className="size-4 shrink-0 text-danger"
                                        aria-hidden="true"
                                      />
                                      <Label>Eliminar</Label>
                                    </Dropdown.Item>
                                  </Dropdown.Section>
                                </>
                              )}
                            </Dropdown.Menu>
                          </Dropdown.Popover>
                        </Dropdown>
                      </div>
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
        {(result?.data.length ?? 0) > 0 && (
          <Table.Footer>
            <Pagination aria-label="Paginación de facturas">
              <Pagination.Summary>
                <span className="customers-page-size-control">
                  Filas por página
                  <Select
                    className="customers-page-size"
                    value={String(pageSize)}
                    aria-label="Filas por página"
                    onChange={(selected) => {
                      setPageSize(Number(selected));
                      setPage(1);
                    }}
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
                    isDisabled={page <= 1 || listQuery.isFetching}
                    onPress={() => setPage((current) => current - 1)}
                  >
                    <Pagination.PreviousIcon />
                    Anterior
                  </Pagination.Previous>
                </Pagination.Item>
                {getPaginationItems(page, totalPages).map((item, index) =>
                  item === 'ellipsis' ? (
                    <Pagination.Item key={`ellipsis-${index}`}>
                      <Pagination.Ellipsis />
                    </Pagination.Item>
                  ) : (
                    <Pagination.Item key={item}>
                      <Pagination.Link
                        isActive={item === page}
                        isDisabled={listQuery.isFetching}
                        onPress={() => setPage(item)}
                      >
                        {item}
                      </Pagination.Link>
                    </Pagination.Item>
                  ),
                )}
                <Pagination.Item>
                  <Pagination.Next
                    isDisabled={page >= totalPages || listQuery.isFetching}
                    onPress={() => setPage((current) => current + 1)}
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

      <InvoiceSearchModal
        isOpen={searchOpen}
        prefixes={prefixesQuery.data ?? []}
        onClose={() => setSearchOpen(false)}
        onRegistered={(invoice) => {
          setSearchOpen(false);
          void refresh();
          setAccrualTarget(invoice);
        }}
      />

      {canCreateUat && (
        <UatInvoiceModal
          isOpen={uatOpen}
          onClose={() => setUatOpen(false)}
          onCreated={() => {
            setUatOpen(false);
            void refresh();
          }}
        />
      )}

      {/* Cada modal se monta con su factura y se desmonta al cerrar. Si se dejaban montados, React
          conservaba su estado y la siguiente factura abría con el tipo de documento y el resultado
          de la operación anterior. */}
      {detailTarget && (
        <InvoiceDetailModal
          key={detailTarget.id}
          invoice={detailTarget}
          onClose={() => setDetailTarget(null)}
        />
      )}

      {accrualTarget && (
        <AccrualModal
          key={accrualTarget.id}
          invoice={accrualTarget}
          onClose={() => setAccrualTarget(null)}
          onDone={() => {
            setAccrualTarget(null);
            void refresh();
          }}
        />
      )}

      {revokeTarget && (
        <RevokeModal
          key={revokeTarget.id}
          invoice={revokeTarget}
          onClose={() => setRevokeTarget(null)}
          onDone={() => {
            setRevokeTarget(null);
            void refresh();
          }}
        />
      )}

      {deleteTarget && (
        <DeleteInvoiceModal
          key={deleteTarget.id}
          invoice={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDone={() => {
            setDeleteTarget(null);
            void refresh();
          }}
        />
      )}

      {canRedeem && (
        <RedeemModal
          isOpen={redeemOpen}
          onClose={() => setRedeemOpen(false)}
          onDone={() => {
            setRedeemOpen(false);
            void refresh();
          }}
        />
      )}

      {canRedeem && (
        <MixedPayModal
          isOpen={mixedOpen}
          onClose={() => setMixedOpen(false)}
          onDone={() => {
            setMixedOpen(false);
            void refresh();
          }}
        />
      )}

      {invoiceTarget && (
        <AttachInvoiceModal
          key={invoiceTarget.id}
          redemption={invoiceTarget}
          onClose={() => setInvoiceTarget(null)}
          onDone={() => {
            setInvoiceTarget(null);
            void refresh();
          }}
        />
      )}

      {revokeRedemptionTarget && (
        <RevokeRedemptionModal
          key={revokeRedemptionTarget.id}
          redemption={revokeRedemptionTarget}
          onClose={() => setRevokeRedemptionTarget(null)}
          onDone={() => {
            setRevokeRedemptionTarget(null);
            void refresh();
          }}
        />
      )}

      {reconcileTarget && (
        <ReconcileRedemptionModal
          key={reconcileTarget.id}
          redemption={reconcileTarget}
          onClose={() => setReconcileTarget(null)}
          onDone={() => {
            setReconcileTarget(null);
            void refresh();
          }}
        />
      )}

      {deleteRedemptionTarget && (
        <DeleteRedemptionModal
          key={deleteRedemptionTarget.id}
          redemption={deleteRedemptionTarget}
          onClose={() => setDeleteRedemptionTarget(null)}
          onDone={() => {
            setDeleteRedemptionTarget(null);
            void refresh();
          }}
        />
      )}

      {redemptionDetailTarget && (
        <RedemptionDetailModal
          redemption={redemptionDetailTarget}
          onClose={() => setRedemptionDetailTarget(null)}
        />
      )}
    </section>
  );
}

/**
 * Detalle de la factura. Muestra lo que sabe Siigo —fecha, documento, comercial, total y los
 * productos—; el estado de la acumulación y sus fechas viven en la fila y sus acciones, no aquí.
 * Los SKU se cruzan con el inventario para usar el nombre local; una línea que no está importada
 * se muestra igual con la descripción de Siigo.
 */
function InvoiceDetailModal({
  invoice,
  onClose,
}: {
  invoice: PointsInvoiceRecord;
  onClose: () => void;
}) {
  const isSiigo = invoice.source === 'SIIGO';
  const itemsQuery = useQuery({
    queryKey: ['points-invoice-products', invoice.id],
    queryFn: () => pointsColombiaApi.detail(invoice.id),
    enabled: isSiigo,
    staleTime: 60_000,
  });
  const items = isSiigo ? itemsQuery.data?.items : [];
  const loading = isSiigo && itemsQuery.isPending;
  // `null` es «Siigo no respondió»; una lista vacía es una factura sin productos (o una UAT).
  const unavailable = isSiigo && (itemsQuery.isError || items === null);
  const count = items?.length || invoice.itemCount;
  // El mismo comercial que muestra la tabla: la cuenta del CRM que registró la factura. El seller
  // de Siigo se comparte entre varias cuentas, así que solo se usa cuando la fila no tiene autor.
  const seller =
    invoice.createdBy?.name ??
    invoice.sellerName ??
    (invoice.sellerId === null ? '—' : `Siigo #${invoice.sellerId}`);

  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()}>
      <Modal.Backdrop>
        <Modal.Container placement="center">
          <Modal.Dialog className="siigo-quotation-modal points-invoice-detail-modal">
            <Modal.CloseTrigger aria-label="Cerrar detalle" />
            <Modal.Header>
              {/* La misma cabecera de «Agregar factura»: la marca de Siigo encabeza el modal,
                  centrada, y debajo van el título y la factura concreta. */}
              {isSiigo ? (
                <div className="points-accrual-header">
                  <img className="points-invoice-logo" src="/img/siigo.svg" alt="Siigo" />
                  <Modal.Heading>Factura de venta</Modal.Heading>
                  <p className="siigo-quotation-subtitle">Detalles de factura {invoice.name}</p>
                </div>
              ) : (
                <div>
                  <Modal.Heading>Factura de prueba</Modal.Heading>
                  <p className="siigo-quotation-subtitle">Detalles de factura {invoice.name}</p>
                </div>
              )}
            </Modal.Header>
            <Modal.Body>
              <dl className="order-ticket-data siigo-quotation-meta">
                <div>
                  <dt>Fecha de factura</dt>
                  <dd>{invoiceDate(invoice.invoiceDate)}</dd>
                </div>
                <div>
                  <dt>Documento del cliente</dt>
                  <dd>{invoice.customerIdentification}</dd>
                </div>
                <div>
                  <dt>Comercial</dt>
                  <dd>{seller}</dd>
                </div>
                <div>
                  <dt>Total</dt>
                  <dd>{formattedMoneyWithCode(invoice.total, 'COP')}</dd>
                </div>
              </dl>

              {isSiigo ? (
                <section className="siigo-quotation-summary points-invoice-products">
                  <header>
                    <strong>Productos</strong>
                    <span>
                      {loading
                        ? 'Consultando…'
                        : `${count} ${count === 1 ? 'producto' : 'productos'}`}
                    </span>
                  </header>
                  {loading && (
                    <div className="points-invoice-products-state">
                      <Spinner size="sm" />
                      <span>Consultando productos en Siigo…</span>
                    </div>
                  )}
                  {!loading && unavailable && (
                    <div className="points-invoice-products-state">
                      <span>No pudimos consultar los productos en Siigo.</span>
                      <Button
                        size="sm"
                        variant="tertiary"
                        onPress={() => void itemsQuery.refetch()}
                      >
                        Reintentar
                      </Button>
                    </div>
                  )}
                  {!loading && !unavailable && items?.length === 0 && (
                    <div className="points-invoice-products-state">
                      <span>La factura no tiene productos registrados.</span>
                    </div>
                  )}
                  {!loading && !unavailable && items && items.length > 0 && (
                    <Table className="siigo-quotation-table">
                      <Table.Content aria-label={`Productos de ${invoice.name}`}>
                        <Table.Header className="siigo-quotation-table-head">
                          <Table.Column isRowHeader>Producto</Table.Column>
                          <Table.Column>Cantidad</Table.Column>
                          <Table.Column>Total</Table.Column>
                        </Table.Header>
                        <Table.Body>
                          {items.map((item, index) => (
                            <Table.Row key={`${item.code}-${index}`}>
                              <Table.Cell>
                                <div className="siigo-quotation-item-copy">
                                  <strong>
                                    {item.product?.productName ||
                                      (item.description
                                        ? siigoProductName(item.description)
                                        : 'Producto sin descripción')}
                                  </strong>
                                  <span>{item.code || '—'}</span>
                                </div>
                              </Table.Cell>
                              <Table.Cell>
                                <span className="siigo-quotation-item-qty">{item.quantity}</span>
                              </Table.Cell>
                              <Table.Cell>
                                <div className="siigo-quotation-amount">
                                  {/* La factura está en COP; el código se omite en la línea para
                                      que el importe no se parta en pantallas estrechas. */}
                                  <span>{formattedMoney(String(item.total), 'COP')}</span>
                                </div>
                              </Table.Cell>
                            </Table.Row>
                          ))}
                        </Table.Body>
                      </Table.Content>
                    </Table>
                  )}
                </section>
              ) : (
                <p className="siigo-quotation-subtitle">
                  Esta factura existe solo en el CRM para ensayar la acumulación; no se consulta en
                  Siigo.
                </p>
              )}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={onClose}>
                Cerrar
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

/** Etiqueta del tipo de documento tal como la ve el operador al elegirlo. */
/**
 * Histórico de una redención. Igual que en la acumulación, lo que ya se operó no se puede repetir,
 * así que el resultado tiene que quedar consultable: la aprobación, el saldo que dejó, el documento
 * con el que se envió y, si se anuló, quién y cuándo.
 */
function RedemptionDetailModal({
  redemption,
  onClose,
}: {
  redemption: PointsRedemptionRecord;
  onClose: () => void;
}) {
  const meta = redemptionStatusMeta[redemption.status];

  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()}>
      <Modal.Backdrop>
        <Modal.Container placement="center">
          <Modal.Dialog className="siigo-quotation-modal">
            <Modal.CloseTrigger aria-label="Cerrar detalle" />
            <Modal.Header>
              <div>
                <Modal.Heading>
                  {redemption.type === 'MIXED'
                    ? 'Detalle del pago mixto'
                    : 'Detalle de la redención'}
                </Modal.Heading>
                <p className="siigo-quotation-subtitle">
                  {redemption.type === 'MIXED'
                    ? 'Resultado del pago mixto'
                    : 'Resultado de la redención'}
                </p>
              </div>
            </Modal.Header>
            <Modal.Body>
              <dl className="order-ticket-data siigo-quotation-meta">
                <div>
                  <dt>Documento del cliente</dt>
                  <dd>
                    {pointsDocumentLabel(redemption.documentType)} {redemption.documentNumber}
                  </dd>
                </div>
                {redemption.customerName && (
                  <div>
                    <dt>Nombre en el programa</dt>
                    <dd>{redemption.customerName}</dd>
                  </div>
                )}
                <div>
                  <dt>Estado</dt>
                  <dd>
                    <Chip color={meta.color}>{meta.label}</Chip>
                  </dd>
                </div>
                <div>
                  <dt>Puntos redimidos</dt>
                  <dd>
                    <strong>{redemption.pointsRedeemed ?? redemption.pointsRequested}</strong>
                  </dd>
                </div>
                {/* Un pago mixto acredita además los puntos de la parte pagada en dinero; la
                    redención normal no tiene ese movimiento. */}
                {redemption.type === 'MIXED' && (
                  <>
                    <div>
                      <dt>Puntos acumulados</dt>
                      <dd>
                        <strong>{redemption.pointsEarned ?? '—'}</strong>
                      </dd>
                    </div>
                    <div>
                      <dt>Total de la venta</dt>
                      <dd>
                        {redemption.saleTotalCop
                          ? formattedMoneyWithCode(redemption.saleTotalCop, 'COP')
                          : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt>Pagado con dinero</dt>
                      <dd>
                        {redemption.cashAmountCop
                          ? formattedMoneyWithCode(redemption.cashAmountCop, 'COP')
                          : '—'}
                      </dd>
                    </div>
                  </>
                )}
                <div>
                  <dt>{redemption.type === 'MIXED' ? 'Valor con puntos' : 'Valor aplicado'}</dt>
                  <dd>{formattedMoneyWithCode(redemption.amountCop, 'COP')}</dd>
                </div>
                <div>
                  <dt>Saldo después</dt>
                  <dd>
                    {redemption.pointsBalance === null ? '—' : `${redemption.pointsBalance} pts`}
                  </dd>
                </div>
                <div>
                  <dt>Aprobación</dt>
                  <dd>{redemption.approbationNumber ?? '—'}</dd>
                </div>
                {/* El identificador exacto es lo que se le entrega a Puntos Colombia para conciliar
                    un resultado ambiguo; solo lo recibe el administrador. */}
                {redemption.transactionIdentifier && (
                  <>
                    <div>
                      <dt>Identificador</dt>
                      <dd>{redemption.transactionIdentifier.transactionId}</dd>
                    </div>
                    <div>
                      <dt>NUT</dt>
                      <dd>{redemption.transactionIdentifier.nut}</dd>
                    </div>
                    <div>
                      <dt>Punto de venta</dt>
                      <dd>{redemption.transactionIdentifier.locationCode}</dd>
                    </div>
                    <div>
                      <dt>Fecha de la transacción</dt>
                      <dd>{redemption.transactionIdentifier.transactionDate}</dd>
                    </div>
                  </>
                )}
                <div>
                  <dt>Autorización</dt>
                  <dd>{redemption.validationMethod ?? '—'}</dd>
                </div>
                <div>
                  <dt>Factura asociada</dt>
                  <dd>{redemption.invoice?.name ?? '—'}</dd>
                </div>
                <div>
                  <dt>Fecha de factura</dt>
                  <dd>{redemption.invoice?.date ? invoiceDate(redemption.invoice.date) : '—'}</dd>
                </div>
                <div>
                  <dt>Redimido por</dt>
                  <dd>{redemption.createdBy?.name ?? '—'}</dd>
                </div>
                <div>
                  <dt>Fecha de redención</dt>
                  <dd>{redemption.completedAt ? accrualTimestamp(redemption.completedAt) : '—'}</dd>
                </div>
                {redemption.reconciliation && (
                  <>
                    <div>
                      <dt>Conciliación</dt>
                      <dd>
                        <Chip
                          color={
                            redemption.reconciliation.outcome === 'APPLIED' ? 'success' : 'warning'
                          }
                        >
                          {redemption.reconciliation.outcome === 'APPLIED'
                            ? 'Aplicada'
                            : 'No aplicada'}
                        </Chip>
                      </dd>
                    </div>
                    <div>
                      <dt>Referencia de la conciliación</dt>
                      <dd>{redemption.reconciliation.note ?? '—'}</dd>
                    </div>
                    <div>
                      <dt>Conciliada por</dt>
                      <dd>{redemption.reconciliation.reconciledBy?.name ?? '—'}</dd>
                    </div>
                    <div>
                      <dt>Conciliada el</dt>
                      <dd>
                        {redemption.reconciliation.reconciledAt
                          ? accrualTimestamp(redemption.reconciliation.reconciledAt)
                          : '—'}
                      </dd>
                    </div>
                  </>
                )}
                {redemption.revocationStatus && (
                  <>
                    <div>
                      <dt>Revocación</dt>
                      <dd>
                        <Chip
                          color={
                            redemption.revocationStatus === 'COMPLETED'
                              ? 'default'
                              : redemption.revocationStatus === 'PROCESSING'
                                ? 'warning'
                                : 'danger'
                          }
                        >
                          {revocationLabels[redemption.revocationStatus]}
                        </Chip>
                      </dd>
                    </div>
                    <div>
                      <dt>Revocado el</dt>
                      <dd>{redemption.revokedAt ? accrualTimestamp(redemption.revokedAt) : '—'}</dd>
                    </div>
                  </>
                )}
              </dl>

              {redemption.errorMessage && (
                <Alert status="danger">
                  <Alert.Content>
                    <Alert.Description>{redemption.errorMessage}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              <PointsErrorDiagnosisBox
                label="Diagnóstico de la redención"
                diagnosis={redemption.diagnosis}
                code={redemption.errorCode}
                message={redemption.errorMessage}
              />
              {/* Un fallo al anular no deshace la redención: se muestra aparte del de redimir. */}
              {redemption.revocationErrorMessage && (
                <Alert status="danger">
                  <Alert.Content>
                    <Alert.Description>{redemption.revocationErrorMessage}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              <PointsErrorDiagnosisBox
                label="Diagnóstico de la anulación"
                diagnosis={redemption.revocationDiagnosis}
                code={redemption.revocationErrorCode}
                message={redemption.revocationErrorMessage}
              />
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={onClose}>
                Cerrar
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

function pointsDocumentLabel(value: string) {
  return pointsDocumentTypes.find((type) => type.value === value)?.label ?? value;
}

/**
 * Interpreta un importe como se escribe en Colombia (`250.000`, `250,50` o `250000`). Es la misma
 * regla que aplica el backend; aquí solo alimenta la parte en dinero y la estimación de acumulación.
 */
function moneyValue(value: string): number {
  const clean = value.replace(/\s/g, '');
  const normalized = /^\d{1,3}(\.\d{3})+$/.test(clean)
    ? clean.replace(/\./g, '')
    : clean.replace(',', '.');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Resultado del intento de anulación, tal como se lee en el detalle. */
const revocationLabels: Record<string, string> = {
  PROCESSING: 'En curso',
  COMPLETED: 'Completada',
  FAILED: 'Fallida',
  UNVERIFIED: 'Por verificar',
};

/** Borrador del alta manual: todo texto, porque es lo que se teclea en el formulario. */
type UatDraft = {
  name: string;
  invoiceDate: string;
  customerIdentification: string;
  documentType: PointsDocumentType | null;
  total: string;
};

function emptyUatDraft(): UatDraft {
  return {
    name: '',
    invoiceDate: '',
    customerIdentification: '',
    documentType: null,
    total: '',
  };
}

/** Solo los importes con al menos un dígito pueden enviarse; el backend valida el resto. */
function uatComplete(draft: UatDraft): boolean {
  return (
    draft.name.trim() !== '' &&
    /^\d{4}-\d{2}-\d{2}$/.test(draft.invoiceDate) &&
    draft.customerIdentification.trim() !== '' &&
    draft.documentType !== null &&
    /\d/.test(draft.total)
  );
}

/**
 * El calendario trabaja con un `CalendarDate`, no con texto. El borrador guarda `YYYY-MM-DD` porque
 * es lo que viaja al backend, así que se convierte en los dos sentidos.
 */
function dateValue(value: string): CalendarDate | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return parseDate(value);
}

function uatPayload(draft: UatDraft) {
  return {
    name: draft.name.trim(),
    invoiceDate: draft.invoiceDate,
    customerIdentification: draft.customerIdentification.trim(),
    documentType: draft.documentType as PointsDocumentType,
    // Se envía tal cual se escribió: el backend acepta tanto `250.000` como `250000`.
    total: draft.total.trim(),
  };
}

/**
 * Datos de una factura de prueba. No pide líneas de producto porque el proveedor no las necesita
 * para acumular y el panel solo las muestra como referencia.
 */
function UatInvoiceFields({
  value,
  onChange,
}: {
  value: UatDraft;
  onChange: (next: UatDraft) => void;
}) {
  const set = <K extends keyof UatDraft>(key: K, next: UatDraft[K]) =>
    onChange({ ...value, [key]: next });

  return (
    <>
      <div className="customer-field">
        <Label>Nombre de la factura</Label>
        <Input
          variant="secondary"
          aria-label="Nombre de la factura"
          placeholder="FV-1-001"
          value={value.name}
          onChange={(event) => set('name', event.target.value.toUpperCase())}
        />
      </div>
      <DatePicker
        value={dateValue(value.invoiceDate)}
        onChange={(date) => set('invoiceDate', date ? date.toString() : '')}
      >
        <Label>Fecha de la factura</Label>
        <DateField.Group fullWidth variant="secondary">
          <DateField.Input>{(segment) => <DateField.Segment segment={segment} />}</DateField.Input>
          <DateField.Suffix>
            {/* El disparador va dentro del grupo, como en el resto del CRM: el botón envuelve los
                campos y el foco se queda en los segmentos. */}
            <DatePicker.Trigger>
              <DatePicker.TriggerIndicator />
            </DatePicker.Trigger>
          </DateField.Suffix>
        </DateField.Group>
        <DatePicker.Popover>
          <Calendar aria-label="Fecha de la factura">
            <Calendar.Header>
              <Calendar.YearPickerTrigger>
                <Calendar.YearPickerTriggerHeading />
                <Calendar.YearPickerTriggerIndicator />
              </Calendar.YearPickerTrigger>
              <Calendar.NavButton slot="previous" />
              <Calendar.NavButton slot="next" />
            </Calendar.Header>
            <Calendar.Grid>
              <Calendar.GridHeader>
                {(day) => <Calendar.HeaderCell>{day}</Calendar.HeaderCell>}
              </Calendar.GridHeader>
              <Calendar.GridBody>{(date) => <Calendar.Cell date={date} />}</Calendar.GridBody>
            </Calendar.Grid>
            <Calendar.YearPickerGrid>
              <Calendar.YearPickerGridBody>
                {({ year }) => <Calendar.YearPickerCell year={year} />}
              </Calendar.YearPickerGridBody>
            </Calendar.YearPickerGrid>
          </Calendar>
        </DatePicker.Popover>
      </DatePicker>
      <div className="customer-field">
        <Label>Número de documento</Label>
        <Input
          variant="secondary"
          aria-label="Número de documento"
          placeholder="1011237867"
          inputMode="numeric"
          value={value.customerIdentification}
          onChange={(event) => set('customerIdentification', event.target.value)}
        />
      </div>
      <div className="customer-field">
        <Label>Tipo de documento</Label>
        <Select
          aria-label="Tipo de documento"
          placeholder="Seleccionar tipo"
          value={value.documentType ?? ''}
          variant="secondary"
          onChange={(selected) => set('documentType', String(selected) as PointsDocumentType)}
        >
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          <Select.Popover>
            <ListBox>
              {pointsDocumentTypes.map((option) => (
                <ListBox.Item key={option.value} id={option.value} textValue={option.label}>
                  {option.label}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>
      </div>
      <div className="customer-field">
        <Label>Total COP</Label>
        <Input
          variant="secondary"
          aria-label="Total de la factura en pesos"
          placeholder="110000"
          inputMode="numeric"
          value={value.total}
          onChange={(event) => set('total', event.target.value)}
        />
      </div>
    </>
  );
}

/**
 * Busca la factura en Siigo. El operador solo escribe el número: el prefijo lo pone el backend desde
 * su usuario, así que desde aquí no se puede pedir la factura de otro vendedor.
 */
function InvoiceSearchModal({
  isOpen,
  prefixes,
  onClose,
  onRegistered,
}: {
  isOpen: boolean;
  prefixes: PointsPrefixOption[];
  onClose: () => void;
  onRegistered: (invoice: PointsInvoiceRecord) => void;
}) {
  const { user } = useCurrentUser();
  const hasGlobalAccess = Boolean(user && hasGlobalScope(user.role));
  const [number, setNumber] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [error, setError] = useState('');

  const searchMutation = useMutation({
    mutationFn: () => pointsColombiaApi.search(number.trim(), ownerId || undefined),
    onError: (failure: Error) => setError(failure.message),
    onSuccess: () => setError(''),
  });
  const registerMutation = useMutation({
    mutationFn: () => pointsColombiaApi.register(number.trim(), ownerId || undefined),
    onSuccess: onRegistered,
    onError: (failure: Error) => setError(failure.message),
  });

  const preview = searchMutation.data;
  /**
   * Elegir a nombre de quién se opera es de los roles con alcance global (ADMIN y SUPERVISOR): el
   * comercial siempre trabaja con su propio prefijo y solo escribe el número. Antes el selector
   * aparecía para todos en cuanto había más de un prefijo configurado, y en producción eso le
   * mostraba al comercial los de sus colegas.
   */
  const needsOwner = hasGlobalAccess && prefixes.length > 1;
  const close = () => {
    setNumber('');
    setOwnerId('');
    setError('');
    searchMutation.reset();
    registerMutation.reset();
    onClose();
  };

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && close()}>
      <Modal.Backdrop>
        <Modal.Container placement="center" size="sm">
          <Modal.Dialog className="siigo-quotation-modal points-invoice-search-modal">
            <Modal.CloseTrigger aria-label="Cerrar búsqueda" />
            <Modal.Header>
              {/* Misma distribución que «Redimir Puntos»: el logotipo del proveedor encabeza el
                  modal, centrado, y debajo van el título y la línea de contexto. */}
              <div className="points-accrual-header">
                <img className="points-invoice-logo" src="/img/siigo.svg" alt="Siigo" />
                <Modal.Heading>Agregar factura</Modal.Heading>
                <p className="siigo-quotation-subtitle">Consulta la factura en Siigo</p>
              </div>
            </Modal.Header>
            <Modal.Body>
              {error && <PointsFeedback>{error}</PointsFeedback>}
              {needsOwner && (
                <div className="customer-field">
                  <Label>Comercial</Label>
                  <Select
                    aria-label="Comercial de la factura"
                    placeholder="Seleccionar comercial"
                    value={ownerId}
                    variant="secondary"
                    onChange={(value) => {
                      setOwnerId(String(value));
                      searchMutation.reset();
                    }}
                  >
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        {prefixes.map((option) => (
                          <ListBox.Item
                            key={option.userId}
                            id={option.userId}
                            textValue={option.userName}
                          >
                            {option.userName}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                </div>
              )}
              <div className="customer-field">
                <Label>Número de factura</Label>
                <SearchField
                  aria-label="Número de factura"
                  value={number}
                  variant="secondary"
                  onChange={setNumber}
                  onSubmit={() => number.trim() && searchMutation.mutate()}
                >
                  <SearchField.Group>
                    <SearchField.SearchIcon />
                    <SearchField.Input placeholder="789" inputMode="numeric" />
                    {/* Mientras Siigo responde, el botón de limpiar no dice nada: lo sustituye
                        el indicador de espera, igual que en las consultas de cliente. */}
                    {searchMutation.isPending ? (
                      <span className="points-search-loader">
                        <Spinner color="current" size="sm" aria-label="Consultando la factura" />
                      </span>
                    ) : (
                      <SearchField.ClearButton />
                    )}
                  </SearchField.Group>
                </SearchField>
              </div>

              {preview && (
                <dl className="order-ticket-data siigo-quotation-meta points-invoice-search-preview">
                  <div>
                    <dt>Factura</dt>
                    <dd>{preview.invoice.name}</dd>
                  </div>
                  <div>
                    <dt>Fecha</dt>
                    <dd>{invoiceDate(preview.invoice.date)}</dd>
                  </div>
                  <div>
                    <dt>Documento</dt>
                    <dd>{preview.invoice.customerIdentification}</dd>
                  </div>
                  <div>
                    <dt>Total</dt>
                    <dd>{formattedMoneyWithCode(preview.invoice.total, 'COP')}</dd>
                  </div>
                  <div>
                    <dt>Productos</dt>
                    <dd>{preview.invoice.itemCount}</dd>
                  </div>
                  <div>
                    <dt>Puntos</dt>
                    <dd>
                      <strong>{preview.invoice.points}</strong>
                    </dd>
                  </div>
                </dl>
              )}
              {preview?.existingId && (
                <PointsFeedback tone="warning">
                  Esta factura ya está registrada en el panel. Ábrela desde la tabla para acumular
                  sus puntos, sin volver a agregarla.
                </PointsFeedback>
              )}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={close}>
                Cancelar
              </Button>
              <Button
                variant="primary"
                isPending={registerMutation.isPending}
                isDisabled={!preview || Boolean(preview.existingId) || preview.invoice.points <= 0}
                onPress={() => registerMutation.mutate()}
              >
                Usar factura
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

/**
 * Alta manual de una factura de prueba. Siigo no tiene cargadas las facturas con las que el
 * proveedor ensaya, así que crearlas aquí evita sembrarlas por código. Vive en su propio modal y no
 * como una pestaña del buscador: son dos operaciones distintas, una de negocio y una de ensayo.
 */
function UatInvoiceModal({
  isOpen,
  onClose,
  onCreated,
}: {
  isOpen: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [draft, setDraft] = useState<UatDraft>(emptyUatDraft);
  const [error, setError] = useState('');

  const createMutation = useMutation({
    mutationFn: () => pointsColombiaApi.createUat(uatPayload(draft)),
    onSuccess: () => {
      setDraft(emptyUatDraft());
      setError('');
      createMutation.reset();
      onCreated();
    },
    onError: (failure: Error) => setError(failure.message),
  });

  const close = () => {
    setDraft(emptyUatDraft());
    setError('');
    createMutation.reset();
    onClose();
  };

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && close()}>
      <Modal.Backdrop>
        <Modal.Container placement="center">
          <Modal.Dialog className="siigo-quotation-modal points-uat-modal">
            <Modal.CloseTrigger aria-label="Cerrar factura UAT" />
            <Modal.Header>
              <div>
                <Modal.Heading>Factura UAT</Modal.Heading>
                <p className="siigo-quotation-subtitle">Solo para entorno de desarrollo</p>
              </div>
            </Modal.Header>
            <Modal.Body>
              {error && <PointsFeedback>{error}</PointsFeedback>}
              <UatInvoiceFields value={draft} onChange={setDraft} />
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={close}>
                Cancelar
              </Button>
              <Button
                className="points-uat-button"
                isPending={createMutation.isPending}
                isDisabled={!uatComplete(draft)}
                onPress={() => createMutation.mutate()}
              >
                Agregar factura UAT
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

/**
 * Consulta la cuenta en Puntos Colombia y acumula. Cambiar el documento o el tipo invalida la
 * consulta anterior: el botón no puede quedar habilitado con datos que ya no corresponden.
 */
function AccrualModal({
  invoice,
  onClose,
  onDone,
}: {
  invoice: PointsInvoiceRecord;
  onClose: () => void;
  onDone: () => void;
}) {
  const [documentNumber, setDocumentNumber] = useState<string | null>(null);
  // Sin tipo elegido: el operador tiene que decidir cuál aplica en vez de heredar la cédula.
  const [documentType, setDocumentType] = useState<PointsDocumentType | null>(null);
  const [error, setError] = useState('');
  // Solo el número acreditado: es lo único que se muestra al confirmar.
  const [result, setResult] = useState<number | null>(null);

  const lookupMutation = useMutation({
    mutationFn: ({ document, type }: LookupRequest) =>
      pointsColombiaApi.lookupAccount(document, type),
    onError: (failure: Error) => setError(failure.message),
    onSuccess: () => setError(''),
  });
  const accrueMutation = useMutation({
    mutationFn: ({ document, type }: LookupRequest) =>
      pointsColombiaApi.accrue(invoice.id, document, type),
    onError: (failure: Error) => setError(failure.message),
    onSuccess: (data) => {
      setError('');
      setResult(data.pointsEarned);
    },
  });

  /**
   * Documento con el que se consulta. Mientras el operador no escriba nada se usa el que trajo
   * Siigo: el campo se ve precargado, así que consultar con el estado vacío sería una contradicción.
   */
  function currentDocument() {
    const value = documentNumber ?? invoice.customerIdentification ?? '';
    return { value: value.trim() };
  }

  const shownDocument = currentDocument().value;
  const lookup = lookupMutation.data;
  const canSubmit = Boolean(documentType) && lookup?.found === true && lookup.balance.allowAccrual;
  /** Consulta y acumulación comparten los mismos requisitos: documento y tipo de documento. */
  const lookupRequest = (): LookupRequest | null =>
    documentType && shownDocument ? { document: shownDocument, type: documentType } : null;
  const invalidate = () => {
    lookupMutation.reset();
    setError('');
  };
  const close = () => {
    setDocumentNumber(null);
    setError('');
    setResult(null);
    lookupMutation.reset();
    accrueMutation.reset();
    onClose();
  };

  return (
    <Modal isOpen onOpenChange={(open) => !open && close()}>
      <Modal.Backdrop>
        <Modal.Container placement="center" size="sm">
          <Modal.Dialog className="siigo-quotation-modal points-accrual-modal">
            <Modal.CloseTrigger aria-label="Cerrar acumulación" />
            <Modal.Header>
              <div className="points-accrual-header">
                <PointsColombiaLogo className="points-accrual-logo" />
                <Modal.Heading>
                  {result === null ? 'Acumular Puntos' : 'Resumen'}
                  <Chip color="default">{invoice.name}</Chip>
                </Modal.Heading>
                <p className="siigo-quotation-subtitle">
                  Valor de {formattedMoneyWithCode(invoice.total, 'COP')}
                </p>
                {/* Antes de acumular muestra lo que vale la factura; después, lo que quedó
                    acreditado. Es el mismo bloque morado del alta de redención. */}
                <div className="points-accrual-amount">
                  {result === null ? (
                    <>
                      <strong>{invoice.points}</strong> Puntos
                    </>
                  ) : (
                    <>
                      <strong>{result}</strong>
                      <span className="points-amount-caption">Puntos Acreditados</span>
                    </>
                  )}
                </div>
              </div>
            </Modal.Header>
            {/* En el resumen el cuerpo sobra: el dato ya está en la cabecera y un `Modal.Body` vacío
                dejaba un hueco que parecía un margen de más. */}
            {result === null && (
              <Modal.Body>
                {error && <PointsFeedback>{error}</PointsFeedback>}
                <div className="customer-field">
                  <Label>Tipo de documento</Label>
                  <Select
                    aria-label="Tipo de documento"
                    value={documentType}
                    placeholder="Seleccionar tipo"
                    variant="secondary"
                    onChange={(value) => {
                      setDocumentType(
                        value === null ? null : (String(value) as PointsDocumentType),
                      );
                      invalidate();
                    }}
                  >
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        {pointsDocumentTypes.map((option) => (
                          <ListBox.Item key={option.value} id={option.value}>
                            {option.label}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                </div>
                <div className="customer-field">
                  <Label>Número de documento</Label>
                  <SearchField
                    aria-label="Número de documento"
                    value={shownDocument}
                    variant="secondary"
                    onChange={(value) => {
                      setDocumentNumber(value);
                      invalidate();
                    }}
                    onSubmit={() => {
                      const request = lookupRequest();
                      if (request) lookupMutation.mutate(request);
                    }}
                  >
                    <SearchField.Group>
                      <SearchField.SearchIcon />
                      <SearchField.Input placeholder="Documento del cliente" />
                      {/* Mientras se consulta, el icono de limpiar no dice nada: lo sustituye el
                          indicador de espera, igual que en el alta de redención. */}
                      {lookupMutation.isPending ? (
                        <span className="points-search-loader">
                          <Spinner color="current" size="sm" aria-label="Consultando el cliente" />
                        </span>
                      ) : (
                        <SearchField.ClearButton />
                      )}
                    </SearchField.Group>
                  </SearchField>
                </div>

                {lookup?.found === false && (
                  <p className="points-accrual-notice">Cliente no registrado en Puntos Colombia.</p>
                )}
                {lookup?.found === true && (
                  <p
                    className="points-accrual-notice"
                    data-tone={canSubmit ? 'success' : 'warning'}
                  >
                    {canSubmit
                      ? 'Cliente registrado en Puntos Colombia.'
                      : 'La cuenta no permite acumular puntos.'}
                  </p>
                )}
              </Modal.Body>
            )}
            <Modal.Footer>
              {result !== null ? (
                <Button variant="primary" onPress={onDone}>
                  Listo
                </Button>
              ) : (
                <>
                  <Button variant="tertiary" onPress={close}>
                    Cancelar
                  </Button>
                  <Button
                    variant="primary"
                    isPending={accrueMutation.isPending}
                    isDisabled={!canSubmit || accrueMutation.isPending}
                    onPress={() => {
                      const request = lookupRequest();
                      if (request) accrueMutation.mutate(request);
                    }}
                  >
                    {/* HeroUI no dibuja nada con `isPending`, así que el indicador se arma aquí,
                        igual que en el resto de modales del CRM. Sin él la petición tarda varios
                        segundos y el botón parece no responder. */}
                    {accrueMutation.isPending && <Spinner color="current" size="sm" />}
                    Acumular puntos
                  </Button>{' '}
                </>
              )}
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

/**
 * Revoca los puntos ya acreditados. Se confirma en un modal aparte porque es irreversible desde el
 * CRM: si el proveedor anula la acumulación, el panel no tiene forma de volver a acreditarla.
 */
function RevokeModal({
  invoice,
  onClose,
  onDone,
}: {
  invoice: PointsInvoiceRecord;
  onClose: () => void;
  onDone: () => void;
}) {
  const [error, setError] = useState('');
  const revokeMutation = useMutation({
    mutationFn: () => pointsColombiaApi.revoke(invoice.id),
    onError: (failure: Error) => setError(failure.message),
    onSuccess: () => {
      setError('');
      onDone();
    },
  });

  const accrual = invoice.accrual;
  const revoked = accrual?.pointsEarned ?? accrual?.pointsRequested ?? invoice.points;

  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()}>
      <Modal.Backdrop>
        <Modal.Container placement="center">
          <Modal.Dialog className="siigo-quotation-modal">
            <Modal.CloseTrigger aria-label="Cerrar revocación" />
            <Modal.Header>
              <div>
                <Modal.Heading>
                  Revocar puntos
                  <Chip color="default">{invoice.name}</Chip>
                </Modal.Heading>
                <p className="siigo-quotation-subtitle">
                  {revoked} puntos · {invoice.customerIdentification}
                </p>
              </div>
            </Modal.Header>
            <Modal.Body>
              {error && (
                <Alert status="danger">
                  <Alert.Content>
                    <Alert.Description>{error}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              {/* Un intento anterior fallido se puede repetir; el mensaje dice por qué falló. */}
              {accrual?.revocationErrorMessage && (
                <Alert status="warning">
                  <Alert.Content>
                    <Alert.Description>{accrual.revocationErrorMessage}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              <dl className="order-ticket-data">
                <div>
                  <dt>Factura</dt>
                  <dd>{invoice.name}</dd>
                </div>
                <div>
                  <dt>Documento</dt>
                  <dd>{accrual?.documentNumber ?? invoice.customerIdentification}</dd>
                </div>
                <div>
                  <dt>Puntos a revocar</dt>
                  <dd>
                    <strong>{revoked}</strong>
                  </dd>
                </div>
                <div>
                  <dt>Acumulados el</dt>
                  <dd>{accrual?.completedAt ? accrualTimestamp(accrual.completedAt) : '—'}</dd>
                </div>
              </dl>
              <Alert status="warning">
                <Alert.Content>
                  <Alert.Description>
                    Los puntos se anulan en Puntos Colombia y la factura queda como Revocada. Desde
                    el CRM no se puede volver a acreditarlos.
                  </Alert.Description>
                </Alert.Content>
              </Alert>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={onClose}>
                Cancelar
              </Button>
              <Button
                variant="danger"
                isPending={revokeMutation.isPending}
                isDisabled={revokeMutation.isPending}
                onPress={() => revokeMutation.mutate()}
              >
                {revokeMutation.isPending ? (
                  <Spinner color="current" size="sm" />
                ) : (
                  <ArrowRotateLeft width={16} height={16} />
                )}
                Revocar puntos
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

/**
 * Revoca una redención: los puntos vuelven a la cuenta del cliente. Se confirma aparte porque es
 * irreversible desde el CRM y porque, si la redención ya tenía factura, esa venta se queda sin los
 * puntos que la pagaban y hay que corregirla en Siigo.
 */
function RevokeRedemptionModal({
  redemption,
  onClose,
  onDone,
}: {
  redemption: PointsRedemptionRecord;
  onClose: () => void;
  onDone: () => void;
}) {
  const [error, setError] = useState('');
  const revokeMutation = useMutation({
    mutationFn: () => pointsColombiaApi.revokeRedemption(redemption.id),
    onError: (failure: Error) => setError(failure.message),
    onSuccess: () => {
      setError('');
      onDone();
    },
  });

  const points = redemption.pointsRedeemed ?? redemption.pointsRequested;

  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()}>
      <Modal.Backdrop>
        <Modal.Container placement="center">
          <Modal.Dialog className="siigo-quotation-modal">
            <Modal.CloseTrigger aria-label="Cerrar revocación" />
            <Modal.Header>
              <div>
                <Modal.Heading>Revocar redención</Modal.Heading>
                <p className="siigo-quotation-subtitle">
                  {points} puntos · {redemption.documentNumber}
                </p>
              </div>
            </Modal.Header>
            <Modal.Body>
              {error && (
                <Alert status="danger">
                  <Alert.Content>
                    <Alert.Description>{error}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              {/* Un intento anterior fallido se puede repetir; el mensaje dice por qué falló. */}
              {redemption.revocationErrorMessage && (
                <Alert status="warning">
                  <Alert.Content>
                    <Alert.Description>{redemption.revocationErrorMessage}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              <dl className="order-ticket-data">
                <div>
                  <dt>Documento</dt>
                  <dd>{redemption.documentNumber}</dd>
                </div>
                <div>
                  <dt>Puntos a revocar</dt>
                  <dd>
                    <strong>{points}</strong>
                  </dd>
                </div>
                <div>
                  <dt>Redimidos el</dt>
                  <dd>{redemption.completedAt ? accrualTimestamp(redemption.completedAt) : '—'}</dd>
                </div>
                {/* La factura se conserva en la fila: existe en Siigo y hay que corregirla allí. */}
                {redemption.invoice && (
                  <div>
                    <dt>Factura asociada</dt>
                    <dd>{redemption.invoice.name}</dd>
                  </div>
                )}
              </dl>
              <Alert status="warning">
                <Alert.Content>
                  <Alert.Description>
                    Los puntos vuelven a la cuenta del cliente en Puntos Colombia y la redención
                    queda como Revocada. Desde el CRM no se puede volver a redimir.
                  </Alert.Description>
                </Alert.Content>
              </Alert>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={onClose}>
                Cancelar
              </Button>
              <Button
                variant="danger"
                isPending={revokeMutation.isPending}
                isDisabled={revokeMutation.isPending}
                onPress={() => revokeMutation.mutate()}
              >
                {revokeMutation.isPending ? (
                  <Spinner color="current" size="sm" />
                ) : (
                  <ArrowRotateLeft width={16} height={16} />
                )}
                Revocar puntos
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

/**
 * Conciliación manual de una redención «Por verificar».
 *
 * El CRM no sabe si Puntos Colombia alcanzó a quemar los puntos, así que el estado ambiguo no se
 * resuelve solo. El administrador valida por fuera y aquí deja el resultado con la referencia de esa
 * validación. `APPLIED` la deja por facturar —y entonces puede asociar la factura o revocarla—;
 * `NOT_APPLIED` la deja fallida, que es lo que habilita reintentar o eliminarla. No llama al
 * proveedor.
 */
function ReconcileRedemptionModal({
  redemption,
  onClose,
  onDone,
}: {
  redemption: PointsRedemptionRecord;
  onClose: () => void;
  onDone: () => void;
}) {
  const [outcome, setOutcome] = useState<'APPLIED' | 'NOT_APPLIED' | null>(null);
  const [note, setNote] = useState('');
  const [approbationNumber, setApprobationNumber] = useState('');
  const [error, setError] = useState('');
  const reconcileMutation = useMutation({
    mutationFn: () =>
      pointsColombiaApi.reconcileRedemption(redemption.id, {
        outcome: outcome ?? 'NOT_APPLIED',
        note,
        ...(outcome === 'APPLIED' && approbationNumber.trim()
          ? { approbationNumber: approbationNumber.trim() }
          : {}),
      }),
    onError: (failure: Error) => setError(failure.message),
    onSuccess: () => {
      setError('');
      onDone();
    },
  });

  const points = redemption.pointsRedeemed ?? redemption.pointsRequested;
  const identifier = redemption.transactionIdentifier;
  const complete = outcome !== null && note.trim().length >= 5;

  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()}>
      <Modal.Backdrop>
        <Modal.Container placement="center">
          <Modal.Dialog className="siigo-quotation-modal">
            <Modal.CloseTrigger aria-label="Cerrar conciliación" />
            <Modal.Header>
              <div>
                <Modal.Heading>Conciliar redención</Modal.Heading>
                <p className="siigo-quotation-subtitle">
                  {points} puntos · {redemption.documentNumber}
                </p>
              </div>
            </Modal.Header>
            <Modal.Body>
              {error && (
                <Alert status="danger">
                  <Alert.Content>
                    <Alert.Description>{error}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              <Alert status="warning">
                <Alert.Content>
                  <Alert.Description>
                    Hazlo solo después de que Puntos Colombia confirme si la redención se aplicó.
                    Esta acción no consulta al proveedor y cambia el estado de la operación.
                  </Alert.Description>
                </Alert.Content>
              </Alert>
              <dl className="order-ticket-data">
                <div>
                  <dt>Documento</dt>
                  <dd>{redemption.documentNumber}</dd>
                </div>
                <div>
                  <dt>Puntos</dt>
                  <dd>
                    <strong>{points}</strong>
                  </dd>
                </div>
                {/* Es el identificador que se le entrega al proveedor para que confirme la
                    operación; sin él la validación por fuera del CRM no se puede hacer. */}
                {identifier && (
                  <>
                    <div>
                      <dt>Identificador</dt>
                      <dd>{identifier.transactionId}</dd>
                    </div>
                    <div>
                      <dt>NUT</dt>
                      <dd>{identifier.nut}</dd>
                    </div>
                    <div>
                      <dt>Punto de venta</dt>
                      <dd>{identifier.locationCode}</dd>
                    </div>
                    <div>
                      <dt>Fecha de la transacción</dt>
                      <dd>{identifier.transactionDate}</dd>
                    </div>
                  </>
                )}
              </dl>

              <RadioGroup
                aria-label="Resultado de la validación"
                className="points-reconcile-options"
                value={outcome}
                onChange={(selected) => setOutcome(selected as 'APPLIED' | 'NOT_APPLIED')}
              >
                <Radio className="points-reconcile-option" value="APPLIED">
                  <Radio.Content>
                    <Radio.Control>
                      <Radio.Indicator />
                    </Radio.Control>
                    <div className="points-reconcile-copy">
                      <span>Se aplicó</span>
                      <Description>
                        Los puntos se descontaron. Queda por facturar y podrás asociar la factura o
                        revocarla.
                      </Description>
                    </div>
                  </Radio.Content>
                </Radio>
                <Radio className="points-reconcile-option" value="NOT_APPLIED">
                  <Radio.Content>
                    <Radio.Control>
                      <Radio.Indicator />
                    </Radio.Control>
                    <div className="points-reconcile-copy">
                      <span>No se aplicó</span>
                      <Description>
                        Los puntos siguen en la cuenta. Queda fallida y podrás reintentar o
                        eliminarla del panel.
                      </Description>
                    </div>
                  </Radio.Content>
                </Radio>
              </RadioGroup>

              <TextField isRequired>
                <Label>Referencia de la validación</Label>
                <Input
                  variant="secondary"
                  placeholder="Caso, fecha o funcionario de Puntos Colombia"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </TextField>
              {outcome === 'APPLIED' && (
                <TextField>
                  <Label>Número de aprobación (opcional)</Label>
                  <Input
                    variant="secondary"
                    value={approbationNumber}
                    onChange={(event) => setApprobationNumber(event.target.value)}
                  />
                </TextField>
              )}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={onClose}>
                Cancelar
              </Button>
              <Button
                variant="primary"
                isPending={reconcileMutation.isPending}
                isDisabled={!complete || reconcileMutation.isPending}
                onPress={() => reconcileMutation.mutate()}
              >
                {reconcileMutation.isPending ? (
                  <Spinner color="current" size="sm" />
                ) : (
                  <CircleCheck width={16} height={16} />
                )}
                Guardar conciliación
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

/**
 * Quita del panel una factura que todavía no se operó en Puntos Colombia. Se confirma aparte porque
 * el registro y su historial desaparecen: es la forma de deshacer una factura agregada por error sin
 * dejar en la tabla filas que nadie va a usar.
 */
function DeleteInvoiceModal({
  invoice,
  onClose,
  onDone,
}: {
  invoice: PointsInvoiceRecord;
  onClose: () => void;
  onDone: () => void;
}) {
  const [error, setError] = useState('');
  const deleteMutation = useMutation({
    mutationFn: () => pointsColombiaApi.remove(invoice.id),
    onError: (failure: Error) => setError(failure.message),
    onSuccess: onDone,
  });

  return (
    <AlertDialog isOpen onOpenChange={(open) => !open && onClose()}>
      <AlertDialog.Backdrop>
        <AlertDialog.Container size="sm">
          <AlertDialog.Dialog>
            <AlertDialog.Header>
              <AlertDialog.Icon status="danger">
                <TrashBin />
              </AlertDialog.Icon>
              <AlertDialog.Heading>Eliminar factura</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              {error && <PointsFeedback>{error}</PointsFeedback>}
              <p>
                Se quitará del panel la factura <strong>{invoice.name}</strong> (
                {invoice.customerIdentification} · {formattedMoneyWithCode(invoice.total, 'COP')})
                con su historial.{' '}
                {invoice.source === 'UAT_SEED'
                  ? 'Si la vuelves a necesitar, puedes crearla otra vez desde el formulario de factura UAT.'
                  : 'Si la vuelves a necesitar, tendrás que agregarla otra vez desde Siigo.'}
              </p>
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button variant="tertiary" onPress={onClose} isDisabled={deleteMutation.isPending}>
                Cancelar
              </Button>
              <Button
                variant="danger"
                isPending={deleteMutation.isPending}
                isDisabled={deleteMutation.isPending}
                onPress={() => deleteMutation.mutate()}
              >
                {deleteMutation.isPending ? (
                  <Spinner color="current" size="sm" />
                ) : (
                  <TrashBin width={16} height={16} />
                )}
                Eliminar
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </AlertDialog>
  );
}

/**
 * Quita del panel una redención ya resuelta. Se confirma aparte porque el registro y su historial
 * desaparecen, y desde el CRM no hay forma de recuperarlos: el proveedor ya no tiene la operación.
 */
function DeleteRedemptionModal({
  redemption,
  onClose,
  onDone,
}: {
  redemption: PointsRedemptionRecord;
  onClose: () => void;
  onDone: () => void;
}) {
  const [error, setError] = useState('');
  const deleteMutation = useMutation({
    mutationFn: () => pointsColombiaApi.removeRedemption(redemption.id),
    onError: (failure: Error) => setError(failure.message),
    onSuccess: onDone,
  });
  const points = redemption.pointsRedeemed ?? redemption.pointsRequested;

  return (
    <AlertDialog isOpen onOpenChange={(open) => !open && onClose()}>
      <AlertDialog.Backdrop>
        <AlertDialog.Container size="sm">
          <AlertDialog.Dialog>
            <AlertDialog.Header>
              <AlertDialog.Icon status="danger">
                <TrashBin />
              </AlertDialog.Icon>
              <AlertDialog.Heading>Eliminar redención</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              {error && <PointsFeedback>{error}</PointsFeedback>}
              <p>
                Se quitará del panel la redención de <strong>{points}</strong> puntos (
                {formattedMoneyWithCode(redemption.amountCop, 'COP')}) del documento{' '}
                <strong>{redemption.documentNumber}</strong> con su historial.
              </p>
              <p>
                Los puntos del cliente no se devuelven: para eso hay que revocar la redención antes
                de eliminarla.
              </p>
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button variant="tertiary" onPress={onClose} isDisabled={deleteMutation.isPending}>
                Cancelar
              </Button>
              <Button
                variant="danger"
                isPending={deleteMutation.isPending}
                isDisabled={deleteMutation.isPending}
                onPress={() => deleteMutation.mutate()}
              >
                {deleteMutation.isPending ? (
                  <Spinner color="current" size="sm" />
                ) : (
                  <TrashBin width={16} height={16} />
                )}
                Eliminar
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </AlertDialog>
  );
}

/**
 * Redención en dos fases. La primera consulta al cliente en Puntos Colombia y acuerda cuántos puntos
 * se queman; la segunda pide el código y lo envía. El código lo recibe el cliente en su celular o su
 * correo y se lo dicta al comercial: el CRM nunca lo ve, así que la autorización es del cliente.
 */
function RedeemModal({
  isOpen,
  onClose,
  onDone,
}: {
  isOpen: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [document, setDocument] = useState('');
  // Sin tipo elegido: el comercial tiene que decidir cuál aplica en vez de heredar la cédula.
  const [documentType, setDocumentType] = useState<PointsDocumentType | null>(null);
  const [lookup, setLookup] = useState<{
    name: string | null;
    pointsAmount: number;
    allowRedemption: boolean;
  } | null>(null);
  const [notFound, setNotFound] = useState(false);
  /** Los dos campos se editan entre sí: escribir pesos calcula los puntos y al revés. */
  const [pesos, setPesos] = useState('');
  const [puntos, setPuntos] = useState('');
  /** Si el código ya se pidió: el modal pasa de ofrecerlo a pedirlo. */
  const [challengeSent, setChallengeSent] = useState(false);
  const [pin, setPin] = useState('');
  /** Vigencia del código pedido: se cuenta desde la respuesta del proveedor. */
  const [otpExpiresAt, setOtpExpiresAt] = useState<number | null>(null);
  const [otpNow, setOtpNow] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /**
   * Identifica la búsqueda en curso. Cerrar o cambiar el documento la deja atrás, y la respuesta que
   * llegue tarde se descarta en vez de pintar el saldo de una consulta que ya no interesa.
   */
  const sessionRef = useRef(0);

  // El contador se apoya en una fecha de vencimiento, no en restar segundos: si la pestaña queda en
  // segundo plano, al volver el tiempo restante sigue siendo el real.
  useEffect(() => {
    if (otpExpiresAt === null || otpNow >= otpExpiresAt) return;
    const timer = setTimeout(() => setOtpNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [otpExpiresAt, otpNow]);

  const otpSecondsLeft =
    otpExpiresAt === null ? null : Math.max(0, Math.ceil((otpExpiresAt - otpNow) / 1000));

  const reset = () => {
    sessionRef.current += 1;
    setDocument('');
    setDocumentType(null);
    setLookup(null);
    setNotFound(false);
    setPesos('');
    setPuntos('');
    setChallengeSent(false);
    setPin('');
    setOtpExpiresAt(null);
    setOtpNow(0);
    setError(null);
  };

  /**
   * Cambiar el documento o su tipo invalida lo consultado: seguir mostrando el saldo de otra cuenta
   * —o dejar el código pedido para el anterior— haría redimir a quien no es.
   */
  const invalidateLookup = () => {
    sessionRef.current += 1;
    setLookup(null);
    setNotFound(false);
    setChallengeSent(false);
    setPin('');
    setOtpExpiresAt(null);
    setOtpNow(0);
    setPesos('');
    setPuntos('');
    setError(null);
  };

  const lookupMutation = useMutation({
    mutationFn: async (type: PointsDocumentType) => ({
      session: sessionRef.current,
      result: await pointsColombiaApi.redemptionLookup(document.trim(), type),
    }),
    onSuccess: ({ session, result }) => {
      if (session !== sessionRef.current) return;
      setError(null);
      if (!result.found) {
        setLookup(null);
        setNotFound(true);
        return;
      }
      setNotFound(false);
      setLookup(result.balance);
    },
    onError: (failure: Error) => setError(failure.message),
  });

  const challengeMutation = useMutation({
    mutationFn: async (type: PointsDocumentType) => ({
      session: sessionRef.current,
      result: await pointsColombiaApi.redemptionChallenge(document.trim(), type),
    }),
    onSuccess: ({ session }) => {
      if (session !== sessionRef.current) return;
      setError(null);
      setChallengeSent(true);
      setPin('');
      const now = Date.now();
      setOtpNow(now);
      setOtpExpiresAt(now + otpValidityMs);
    },
    onError: (failure: Error) => setError(failure.message),
  });

  const requestChallenge = () => {
    if (documentType) challengeMutation.mutate(documentType);
  };

  const redeemMutation = useMutation({
    mutationFn: (type: PointsDocumentType) =>
      pointsColombiaApi.redeem({
        documentNumber: document.trim(),
        documentType: type,
        points: Number(puntos),
        pin: pin.trim(),
      }),
    onSuccess: () => {
      reset();
      onDone();
    },
    onError: (failure: Error) => {
      setError(failure.message);
      // El código escrito no sirvió, pero el OTP sigue vigente: se limpia solo la casilla para que
      // el comercial escriba el correcto sin tener que solicitar otro.
      if (failure instanceof PointsApiError && failure.code === 'POINTS_OTP_INVALID') {
        setPin('');
      }
    },
  });

  /**
   * Cerrar descarta la consulta, pero también el estado de las peticiones. Sin reiniciarlas, una
   * búsqueda que seguía en vuelo dejaba el campo marcado como ocupado y bloqueado al reabrir.
   */
  const close = () => {
    reset();
    lookupMutation.reset();
    challengeMutation.reset();
    redeemMutation.reset();
    onClose();
  };

  const pointsValue = Number(puntos) || 0;
  /**
   * Un solo motivo por el que no se puede redimir: el mínimo del proveedor o el saldo del cliente. El
   * aviso se muestra debajo de los dos campos, así que el campo solo se marca.
   */
  const problem = lookup ? redemptionProblem(pointsValue, lookup.pointsAmount) : null;
  const canRedeemPoints = Boolean(
    lookup?.allowRedemption &&
    documentType &&
    pointsValue > 0 &&
    problem === null &&
    pin.trim().length >= 4 &&
    otpSecondsLeft !== null &&
    otpSecondsLeft > 0,
  );

  /** Escribir pesos llena los puntos; escribir puntos llena los pesos. */
  const onPesos = (value: string) => {
    setPesos(value);
    const amount = Number(value.replace(/[^\d]/g, ''));
    setPuntos(amount > 0 ? String(pointsForRedemptionAmount(amount)) : '');
  };
  const onPuntos = (value: string) => {
    const digits = value.replace(/[^\d]/g, '');
    setPuntos(digits);
    const points = Number(digits) || 0;
    setPesos(points > 0 ? String(amountForRedemptionPoints(points)) : '');
  };
  /**
   * Lo que se aplica en la factura sale siempre de los puntos, así que $2.000 no existe: son 334
   * puntos y $2.004. Al salir del campo se ajusta al múltiplo real, para que las dos cifras digan lo
   * mismo sin tener que explicarlo debajo.
   */
  const snapPesos = () => {
    if (pointsValue > 0) setPesos(String(amountForRedemptionPoints(pointsValue)));
  };

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && close()}>
      <Modal.Backdrop>
        <Modal.Container placement="center" size="sm">
          <Modal.Dialog className="siigo-quotation-modal points-redeem-modal">
            <Modal.CloseTrigger aria-label="Cerrar redención" />
            {/* Misma cabecera que la acumulación: la marca del programa manda, el título concreta la
                operación y la línea de debajo dice qué se está haciendo en este paso. */}
            <Modal.Header>
              <div className="points-accrual-header">
                <PointsColombiaLogo className="points-accrual-logo" />
                <Modal.Heading>Redimir Puntos</Modal.Heading>
                <p className="siigo-quotation-subtitle">Validar datos del cliente</p>
              </div>
            </Modal.Header>
            <Modal.Body>
              {/* Fase 1: el cliente y el acuerdo de cuántos puntos se queman. Se busca al enviar el
                  documento, igual que en el alta de clientes, sin un botón aparte. Van apilados
                  porque a 24rem dos columnas dejan los campos demasiado estrechos. */}
              <div className="points-redeem-client">
                <div className="customer-field">
                  <Label>Tipo de documento</Label>
                  <Select
                    aria-label="Tipo de documento"
                    value={documentType}
                    placeholder="Seleccionar tipo"
                    variant="secondary"
                    onChange={(value) => {
                      setDocumentType(
                        value === null ? null : (String(value) as PointsDocumentType),
                      );
                      // El tipo es parte de la llave de búsqueda: el resultado anterior deja de valer.
                      invalidateLookup();
                    }}
                  >
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        {pointsDocumentTypes.map((option) => (
                          <ListBox.Item
                            key={option.value}
                            id={option.value}
                            textValue={option.label}
                          >
                            {option.label}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                </div>
                <div className="customer-field">
                  <SearchField
                    aria-label="Número de documento"
                    value={document}
                    variant="secondary"
                    isDisabled={lookupMutation.isPending}
                    onChange={(value) => {
                      setDocument(value);
                      invalidateLookup();
                    }}
                    onSubmit={() => {
                      if (document.trim() && documentType) lookupMutation.mutate(documentType);
                    }}
                    onClear={() => {
                      setDocument('');
                      invalidateLookup();
                    }}
                  >
                    <Label>Número de documento</Label>
                    <SearchField.Group>
                      <SearchField.SearchIcon />
                      <SearchField.Input placeholder="Buscar número de documento…" />
                      {/* El icono de limpiar no dice nada mientras se consulta, así que en ese
                          momento lo sustituye el indicador de espera. */}
                      {lookupMutation.isPending ? (
                        <span className="points-search-loader">
                          <Spinner color="current" size="sm" aria-label="Consultando el cliente" />
                        </span>
                      ) : (
                        <SearchField.ClearButton />
                      )}
                    </SearchField.Group>
                  </SearchField>
                </div>
              </div>

              {/* El resultado manda: un mensaje solo cuando el cliente no está, y debajo el saldo
                  cuando lo está. Sin aviso intermedio mientras se consulta. */}
              {notFound && (
                <p className="points-accrual-notice">Cliente no registrado en Puntos Colombia.</p>
              )}

              {lookup && (
                <>
                  {!lookup.allowRedemption && (
                    <p className="points-accrual-notice">La cuenta no permite redimir puntos.</p>
                  )}

                  <div className="points-accrual-amount">
                    <strong>{lookup.pointsAmount}</strong>
                    <span className="points-amount-caption">Puntos disponibles</span>
                  </div>

                  {/* Los dos campos se llenan entre sí, así que van juntos con las flechas en medio:
                      se escribe lo que el cliente pide y se ve el equivalente al instante. */}
                  <div className="points-redeem-exchange">
                    {/* `isInvalid` es lo que tiñe la etiqueta y el borde: HeroUI marca el campo
                        entero, no solo el input. El motivo se explica debajo de los dos campos,
                        no aquí, para no desalinear la fila. */}
                    <TextField isInvalid={problem !== null} className="customer-field">
                      <Label>Puntos</Label>
                      <Input
                        variant="secondary"
                        aria-label="Puntos a redimir"
                        inputMode="numeric"
                        value={puntos}
                        onChange={(event) => onPuntos(event.target.value)}
                      />
                    </TextField>
                    <span className="points-redeem-swap" aria-hidden="true">
                      <ArrowRightArrowLeft width={16} height={16} />
                    </span>
                    <div className="customer-field">
                      <TextField>
                        <Label>Pesos</Label>
                        <Input
                          variant="secondary"
                          aria-label="Pesos a redimir"
                          inputMode="numeric"
                          value={pesos}
                          onChange={(event) => onPesos(event.target.value)}
                          onBlur={snapPesos}
                        />
                      </TextField>
                    </div>
                  </div>

                  {/* Los dos motivos por los que no se puede redimir, con el mismo aviso ámbar que
                      el resto de la consulta. */}
                  {problem === 'BELOW_MINIMUM' && (
                    <p className="points-accrual-notice">
                      Mínimo permitido {pointsRedemptionMinimum} Puntos Colombia.
                    </p>
                  )}
                  {problem === 'OVER_BALANCE' && (
                    <p className="points-accrual-notice">
                      Excede los puntos disponibles del cliente.
                    </p>
                  )}
                </>
              )}

              {/* Fase 2: el código. Solo aparece cuando el cliente existe y la cantidad es válida. */}
              {lookup && problem === null && pointsValue > 0 && (
                <>
                  {challengeSent ? (
                    <>
                      <div className="otp-field">
                        <Label>Código de verificación</Label>
                        <InputOTP
                          value={pin}
                          onChange={setPin}
                          maxLength={6}
                          inputMode="numeric"
                          variant="secondary"
                          isDisabled={redeemMutation.isPending || otpSecondsLeft === 0}
                        >
                          <InputOTP.Group>
                            {Array.from({ length: 6 }, (_, index) => (
                              <InputOTP.Slot key={index} index={index} />
                            ))}
                          </InputOTP.Group>
                        </InputOTP>
                        {otpSecondsLeft !== null && otpSecondsLeft > 0 && (
                          <p className="points-otp-timer">
                            El código vence en <strong>{otpCountdown(otpSecondsLeft)}</strong>
                          </p>
                        )}
                      </div>
                      {otpSecondsLeft === 0 && (
                        <Alert status="accent" className="points-redeem-otp">
                          <Alert.Content>
                            <Alert.Title>El código venció</Alert.Title>
                          </Alert.Content>
                          <Button
                            size="sm"
                            variant="primary"
                            isDisabled={challengeMutation.isPending}
                            onPress={requestChallenge}
                          >
                            {challengeMutation.isPending && <Spinner color="current" size="sm" />}
                            Reenviar
                          </Button>
                        </Alert>
                      )}
                    </>
                  ) : (
                    // El paso del código, como un aviso más del modal pero en azul: dice qué toca
                    // hacer y lleva la acción al lado, sin ocupar una línea extra.
                    <Alert status="accent" className="points-redeem-otp">
                      <Alert.Content>
                        <Alert.Title>Solicitar código OTP</Alert.Title>
                      </Alert.Content>
                      <Button
                        size="sm"
                        variant="primary"
                        isDisabled={challengeMutation.isPending}
                        onPress={requestChallenge}
                      >
                        {challengeMutation.isPending && <Spinner color="current" size="sm" />}
                        Solicitar
                      </Button>
                    </Alert>
                  )}
                </>
              )}
              {/* El error va al final del cuerpo: es donde queda la vista después de operar y no
                  obliga a desplazarse hasta arriba para enterarse de lo que pasó. */}
              {error && <PointsFeedback>{error}</PointsFeedback>}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={close} isDisabled={redeemMutation.isPending}>
                Cancelar
              </Button>
              <Button
                variant="primary"
                isDisabled={!canRedeemPoints || redeemMutation.isPending}
                onPress={() => documentType && redeemMutation.mutate(documentType)}
              >
                {redeemMutation.isPending && <Spinner color="current" size="sm" />}
                Redimir puntos
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

/**
 * Pago mixto en dos fases, como la redención. La primera consulta al cliente y acuerda el total de la
 * venta y cuántos puntos se redimen; la segunda pide el código al cliente y envía una sola
 * transacción al endpoint combinado del proveedor.
 *
 * La parte que se paga con dinero se calcula sola —total menos valor en pesos de los puntos— y el
 * comercial no tiene que escribirla. El servidor revalida todos los importes antes de enviar.
 */
function MixedPayModal({
  isOpen,
  onClose,
  onDone,
}: {
  isOpen: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [document, setDocument] = useState('');
  const [documentType, setDocumentType] = useState<PointsDocumentType | null>(null);
  const [lookup, setLookup] = useState<{
    name: string | null;
    pointsAmount: number;
    pointsValueInMoney: number;
    allowAccrual: boolean;
    allowRedemption: boolean;
  } | null>(null);
  const [notFound, setNotFound] = useState(false);
  /** Total de la venta tal como se escribe; el backend lo normaliza. */
  const [saleTotal, setSaleTotal] = useState('');
  /** Los dos campos de la redención se editan entre sí, igual que en el modal de redención. */
  const [pesos, setPesos] = useState('');
  const [puntos, setPuntos] = useState('');
  const [challengeSent, setChallengeSent] = useState(false);
  const [pin, setPin] = useState('');
  /** Vigencia del código pedido: se cuenta desde la respuesta del proveedor. */
  const [otpExpiresAt, setOtpExpiresAt] = useState<number | null>(null);
  const [otpNow, setOtpNow] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** Descarta respuestas que llegan tarde, de una consulta que ya no interesa. */
  const sessionRef = useRef(0);
  /** Evita que un doble clic abra dos transacciones antes de que React pinte el estado pendiente. */
  const submittingRef = useRef(false);

  // Igual que en la redención: fecha de vencimiento absoluta para que el contador no se desfase si
  // la pestaña queda en segundo plano.
  useEffect(() => {
    if (otpExpiresAt === null || otpNow >= otpExpiresAt) return;
    const timer = setTimeout(() => setOtpNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [otpExpiresAt, otpNow]);

  const otpSecondsLeft =
    otpExpiresAt === null ? null : Math.max(0, Math.ceil((otpExpiresAt - otpNow) / 1000));

  const reset = () => {
    sessionRef.current += 1;
    submittingRef.current = false;
    setDocument('');
    setDocumentType(null);
    setLookup(null);
    setNotFound(false);
    setSaleTotal('');
    setPesos('');
    setPuntos('');
    setChallengeSent(false);
    setPin('');
    setOtpExpiresAt(null);
    setOtpNow(0);
    setError(null);
  };

  const invalidateLookup = () => {
    sessionRef.current += 1;
    setLookup(null);
    setNotFound(false);
    setChallengeSent(false);
    setPin('');
    setOtpExpiresAt(null);
    setOtpNow(0);
    setSaleTotal('');
    setPesos('');
    setPuntos('');
    setError(null);
  };

  const lookupMutation = useMutation({
    mutationFn: async (type: PointsDocumentType) => ({
      session: sessionRef.current,
      result: await pointsColombiaApi.redemptionLookup(document.trim(), type),
    }),
    onSuccess: ({ session, result }) => {
      if (session !== sessionRef.current) return;
      setError(null);
      if (!result.found) {
        setLookup(null);
        setNotFound(true);
        return;
      }
      setNotFound(false);
      setLookup(result.balance);
    },
    onError: (failure: Error) => setError(failure.message),
  });

  const challengeMutation = useMutation({
    mutationFn: async (type: PointsDocumentType) => ({
      session: sessionRef.current,
      result: await pointsColombiaApi.redemptionChallenge(document.trim(), type),
    }),
    onSuccess: ({ session }) => {
      if (session !== sessionRef.current) return;
      setError(null);
      setChallengeSent(true);
      setPin('');
      const now = Date.now();
      setOtpNow(now);
      setOtpExpiresAt(now + otpValidityMs);
    },
    onError: (failure: Error) => setError(failure.message),
  });

  const requestChallenge = () => {
    if (documentType) challengeMutation.mutate(documentType);
  };

  const mixedMutation = useMutation({
    mutationFn: (type: PointsDocumentType) =>
      pointsColombiaApi.redeemMixed({
        documentNumber: document.trim(),
        documentType: type,
        points: Number(puntos),
        pin: pin.trim(),
        saleTotal: saleTotal.trim(),
      }),
    onSuccess: () => {
      reset();
      onDone();
    },
    onError: (failure: Error) => {
      setError(failure.message);
      // El código escrito no sirvió, pero el OTP sigue vigente: se limpia solo la casilla para que
      // el comercial escriba el correcto sin tener que solicitar otro.
      if (failure instanceof PointsApiError && failure.code === 'POINTS_OTP_INVALID') {
        setPin('');
      }
    },
    onSettled: () => {
      submittingRef.current = false;
    },
  });

  const close = () => {
    reset();
    lookupMutation.reset();
    challengeMutation.reset();
    mixedMutation.reset();
    onClose();
  };

  const totalValue = moneyValue(saleTotal);
  const pointsValue = Number(puntos) || 0;
  /** Valor en pesos de los puntos redimidos: es la parte que cubre Puntos Colombia. */
  const redeemedValue = amountForRedemptionPoints(pointsValue);
  /** Lo que el cliente paga con dinero: el total menos la parte cubierta por puntos. */
  const cashValue = totalValue - redeemedValue;
  const accrualEstimate = pointsForAccrualAmount(cashValue);
  const problem = lookup ? redemptionProblem(pointsValue, lookup.pointsAmount) : null;
  const splitInvalid = totalValue > 0 && redeemedValue >= totalValue;
  const amountsValid = totalValue > 0 && pointsValue > 0 && cashValue > 0;
  const canSubmit = Boolean(
    lookup?.allowRedemption &&
    lookup?.allowAccrual &&
    documentType &&
    amountsValid &&
    problem === null &&
    pin.trim().length >= 4 &&
    otpSecondsLeft !== null &&
    otpSecondsLeft > 0 &&
    !mixedMutation.isPending,
  );

  /** Igual que en la redención: pesos y puntos son el mismo importe escrito de dos formas. */
  const onPesos = (value: string) => {
    setPesos(value);
    const amount = Number(value.replace(/[^\d]/g, ''));
    setPuntos(amount > 0 ? String(pointsForRedemptionAmount(amount)) : '');
  };
  const onPuntos = (value: string) => {
    const digits = value.replace(/[^\d]/g, '');
    setPuntos(digits);
    const points = Number(digits) || 0;
    setPesos(points > 0 ? String(amountForRedemptionPoints(points)) : '');
  };
  const snapPesos = () => {
    if (pointsValue > 0) setPesos(String(amountForRedemptionPoints(pointsValue)));
  };

  const submit = () => {
    if (!documentType || !canSubmit || submittingRef.current) return;
    submittingRef.current = true;
    mixedMutation.mutate(documentType);
  };

  const money = (value: number) => formattedMoneyWithCode(String(value), 'COP');

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && close()}>
      <Modal.Backdrop>
        <Modal.Container placement="center" size="sm">
          <Modal.Dialog className="siigo-quotation-modal points-redeem-modal">
            <Modal.CloseTrigger aria-label="Cerrar pago mixto" />
            <Modal.Header>
              <div className="points-accrual-header">
                <PointsColombiaLogo className="points-accrual-logo" />
                <Modal.Heading>Pago mixto</Modal.Heading>
                <p className="siigo-quotation-subtitle">Redimir y acumular en una sola operación</p>
              </div>
            </Modal.Header>
            <Modal.Body>
              <div className="points-redeem-client">
                <div className="customer-field">
                  <Label>Tipo de documento</Label>
                  <Select
                    aria-label="Tipo de documento"
                    value={documentType}
                    placeholder="Seleccionar tipo"
                    variant="secondary"
                    onChange={(value) => {
                      setDocumentType(
                        value === null ? null : (String(value) as PointsDocumentType),
                      );
                      invalidateLookup();
                    }}
                  >
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        {pointsDocumentTypes.map((option) => (
                          <ListBox.Item
                            key={option.value}
                            id={option.value}
                            textValue={option.label}
                          >
                            {option.label}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                </div>
                <div className="customer-field">
                  <SearchField
                    aria-label="Número de documento"
                    value={document}
                    variant="secondary"
                    isDisabled={lookupMutation.isPending}
                    onChange={(value) => {
                      setDocument(value);
                      invalidateLookup();
                    }}
                    onSubmit={() => {
                      if (document.trim() && documentType) lookupMutation.mutate(documentType);
                    }}
                    onClear={() => {
                      setDocument('');
                      invalidateLookup();
                    }}
                  >
                    <Label>Número de documento</Label>
                    <SearchField.Group>
                      <SearchField.SearchIcon />
                      <SearchField.Input placeholder="Buscar número de documento…" />
                      {lookupMutation.isPending ? (
                        <span className="points-search-loader">
                          <Spinner color="current" size="sm" aria-label="Consultando el cliente" />
                        </span>
                      ) : (
                        <SearchField.ClearButton />
                      )}
                    </SearchField.Group>
                  </SearchField>
                </div>
              </div>

              {notFound && (
                <p className="points-accrual-notice">Cliente no registrado en Puntos Colombia.</p>
              )}

              {lookup && (
                <>
                  {/* Un pago mixto exige las dos habilitaciones: se avisa de la que falte antes de
                      pedir el código. */}
                  {!lookup.allowRedemption && (
                    <p className="points-accrual-notice">La cuenta no permite redimir puntos.</p>
                  )}
                  {!lookup.allowAccrual && (
                    <p className="points-accrual-notice">La cuenta no permite acumular puntos.</p>
                  )}

                  <div className="points-accrual-amount">
                    <strong>{lookup.pointsAmount}</strong>
                    <span className="points-amount-caption">Puntos disponibles</span>
                    {/* Equivalencia del saldo que devuelve la consulta, sin calcularla nosotros. */}
                    {lookup.pointsValueInMoney > 0 && (
                      <span className="points-amount-caption">
                        {money(lookup.pointsValueInMoney)} en saldo
                      </span>
                    )}
                  </div>

                  <div className="customer-field">
                    <TextField>
                      <Label>Total de la venta</Label>
                      <Input
                        variant="secondary"
                        aria-label="Total de la venta"
                        inputMode="decimal"
                        placeholder="Ej. 250.000"
                        value={saleTotal}
                        onChange={(event) =>
                          setSaleTotal(event.target.value.replace(/[^\d.,]/g, ''))
                        }
                      />
                    </TextField>
                  </div>

                  <div className="points-redeem-exchange">
                    <TextField isInvalid={problem !== null} className="customer-field">
                      <Label>Puntos</Label>
                      <Input
                        variant="secondary"
                        aria-label="Puntos a redimir"
                        inputMode="numeric"
                        value={puntos}
                        onChange={(event) => onPuntos(event.target.value)}
                      />
                    </TextField>
                    <span className="points-redeem-swap" aria-hidden="true">
                      <ArrowRightArrowLeft width={16} height={16} />
                    </span>
                    <div className="customer-field">
                      <TextField>
                        <Label>Pesos</Label>
                        <Input
                          variant="secondary"
                          aria-label="Pesos a redimir"
                          inputMode="numeric"
                          value={pesos}
                          onChange={(event) => onPesos(event.target.value)}
                          onBlur={snapPesos}
                        />
                      </TextField>
                    </div>
                  </div>

                  {/* El valor en dinero no se pide: se deriva del total y de los puntos redimidos
                      y se muestra junto con los dos movimientos de puntos en un solo resumen. */}
                  <div className="customer-field">
                    <Label>Resumen de transacción</Label>
                    <dl className="points-mixed-summary">
                      <div className="points-mixed-summary-row">
                        <dt>Redimidos</dt>
                        <dd>
                          <strong>{pointsValue}</strong>
                          <ArrowDown
                            role="img"
                            aria-label="Puntos redimidos"
                            width={13}
                            height={13}
                            style={{ color: 'var(--danger)' }}
                          />
                        </dd>
                      </div>
                      <div className="points-mixed-summary-row">
                        <dt>Acumulados</dt>
                        <dd>
                          <strong>{accrualEstimate}</strong>
                          <ArrowUp
                            role="img"
                            aria-label="Puntos acumulados"
                            width={13}
                            height={13}
                            style={{ color: 'var(--success)' }}
                          />
                        </dd>
                      </div>
                      <div className="points-mixed-summary-row">
                        <dt>Paga con Dinero</dt>
                        <dd>{cashValue > 0 ? money(cashValue) : '—'}</dd>
                      </div>
                    </dl>
                  </div>

                  {problem === 'BELOW_MINIMUM' && (
                    <p className="points-accrual-notice">
                      Mínimo permitido {pointsRedemptionMinimum} Puntos Colombia.
                    </p>
                  )}
                  {problem === 'OVER_BALANCE' && (
                    <p className="points-accrual-notice">
                      Excede los puntos disponibles del cliente.
                    </p>
                  )}
                  {splitInvalid && (
                    <p className="points-accrual-notice">
                      El total de la venta debe ser mayor que el valor pagado con puntos.
                    </p>
                  )}
                </>
              )}

              {/* Fase 2: el código, igual que la redención. Solo se ofrece si la cuenta permite
                  las dos operaciones y los importes ya son válidos. */}
              {lookup?.allowRedemption &&
                lookup.allowAccrual &&
                problem === null &&
                amountsValid && (
                  <>
                    {challengeSent ? (
                      <>
                        <div className="otp-field">
                          <Label>Código de verificación</Label>
                          <InputOTP
                            value={pin}
                            onChange={setPin}
                            maxLength={6}
                            inputMode="numeric"
                            variant="secondary"
                            isDisabled={mixedMutation.isPending || otpSecondsLeft === 0}
                          >
                            <InputOTP.Group>
                              {Array.from({ length: 6 }, (_, index) => (
                                <InputOTP.Slot key={index} index={index} />
                              ))}
                            </InputOTP.Group>
                          </InputOTP>
                          {otpSecondsLeft !== null && otpSecondsLeft > 0 && (
                            <p className="points-otp-timer">
                              El código vence en <strong>{otpCountdown(otpSecondsLeft)}</strong>
                            </p>
                          )}
                        </div>
                        {otpSecondsLeft === 0 && (
                          <Alert status="accent" className="points-redeem-otp">
                            <Alert.Content>
                              <Alert.Title>El código venció</Alert.Title>
                            </Alert.Content>
                            <Button
                              size="sm"
                              variant="primary"
                              isDisabled={challengeMutation.isPending}
                              onPress={requestChallenge}
                            >
                              {challengeMutation.isPending && <Spinner color="current" size="sm" />}
                              Reenviar
                            </Button>
                          </Alert>
                        )}
                      </>
                    ) : (
                      <Alert status="accent" className="points-redeem-otp">
                        <Alert.Content>
                          <Alert.Title>Solicitar código OTP</Alert.Title>
                        </Alert.Content>
                        <Button
                          size="sm"
                          variant="primary"
                          isDisabled={challengeMutation.isPending}
                          onPress={requestChallenge}
                        >
                          {challengeMutation.isPending && <Spinner color="current" size="sm" />}
                          Solicitar
                        </Button>
                      </Alert>
                    )}
                  </>
                )}
              {/* El error va al final del cuerpo para que se vea sin desplazarse hasta arriba. */}
              {error && <PointsFeedback>{error}</PointsFeedback>}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={close} isDisabled={mixedMutation.isPending}>
                Cancelar
              </Button>
              <Button variant="primary" isDisabled={!canSubmit} onPress={submit}>
                {mixedMutation.isPending && <Spinner color="current" size="sm" />}
                Procesar puntos
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

/**
 * Asocia a una redención la factura de Siigo que documenta la venta. Sin ella los puntos del cliente
 * están gastados sin un documento que los respalde, así que el panel insiste con «Pendiente por
 * factura» hasta que alguien la cierra.
 */
function AttachInvoiceModal({
  redemption,
  onClose,
  onDone,
}: {
  redemption: PointsRedemptionRecord;
  onClose: () => void;
  onDone: () => void;
}) {
  const { user } = useCurrentUser();
  const [number, setNumber] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const hasGlobalAccess = Boolean(user && hasGlobalScope(user.role));

  const prefixesQuery = useQuery({
    queryKey: ['points-colombia', 'prefixes'],
    queryFn: () => pointsColombiaApi.prefixes(),
    enabled: hasGlobalAccess,
  });

  const attach = useMutation({
    mutationFn: () =>
      pointsColombiaApi.attachRedemptionInvoice(redemption.id, number.trim(), ownerId || undefined),
    onSuccess: () => {
      setNumber('');
      setOwnerId('');
      setError(null);
      onDone();
    },
    onError: (failure: Error) => setError(failure.message),
  });

  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()}>
      <Modal.Backdrop>
        <Modal.Container placement="center" size="sm">
          <Modal.Dialog className="siigo-quotation-modal points-invoice-attach-modal">
            <Modal.CloseTrigger aria-label="Cerrar asociación de factura" />
            <Modal.Header>
              {/* Misma cabecera de marca que «Agregar factura»: el logotipo de Siigo encabeza el
                  modal, centrado, y debajo van el título y el contexto de la redención. */}
              <div className="points-accrual-header">
                <img className="points-invoice-logo" src="/img/siigo.svg" alt="Siigo" />
                <Modal.Heading>Asociar factura</Modal.Heading>
                <p className="siigo-quotation-subtitle">
                  {redemption.type === 'MIXED' ? (
                    <>
                      Pago mixto de {redemption.pointsRequested} puntos · total{' '}
                      {formattedMoneyWithCode(
                        redemption.saleTotalCop ?? redemption.amountCop,
                        'COP',
                      )}
                    </>
                  ) : (
                    <>
                      Redención de {redemption.pointsRequested} puntos ·{' '}
                      {formattedMoneyWithCode(redemption.amountCop, 'COP')}
                    </>
                  )}
                </p>
              </div>
            </Modal.Header>
            <Modal.Body>
              {error && <PointsFeedback>{error}</PointsFeedback>}
              <div className="customer-field">
                <Label>Número de la factura</Label>
                {/* Mismo buscador que «Agregar factura»: lupa dentro del campo y, mientras se
                    consulta en Siigo, el indicador de espera sustituye al botón de limpiar. */}
                <SearchField
                  aria-label="Número de la factura"
                  value={number}
                  variant="secondary"
                  onChange={setNumber}
                  onSubmit={() => number.trim() && !attach.isPending && attach.mutate()}
                >
                  <SearchField.Group>
                    <SearchField.SearchIcon />
                    <SearchField.Input placeholder="789" inputMode="numeric" />
                    {attach.isPending ? (
                      <span className="points-search-loader">
                        <Spinner color="current" size="sm" aria-label="Asociando la factura" />
                      </span>
                    ) : (
                      <SearchField.ClearButton />
                    )}
                  </SearchField.Group>
                </SearchField>
              </div>
              {hasGlobalAccess && (
                <div className="customer-field">
                  <Label>Comercial</Label>
                  <Select
                    aria-label="Comercial de la factura"
                    value={ownerId}
                    variant="secondary"
                    onChange={(value) => setOwnerId(String(value))}
                  >
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        <ListBox.Item id="" textValue="Seleccionar comercial">
                          Seleccionar comercial
                        </ListBox.Item>
                        {(prefixesQuery.data ?? []).map((option) => (
                          <ListBox.Item
                            key={option.userId}
                            id={option.userId}
                            textValue={option.userName}
                          >
                            {option.userName}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                </div>
              )}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={onClose} isDisabled={attach.isPending}>
                Cancelar
              </Button>
              <Button
                variant="primary"
                isDisabled={!number.trim() || attach.isPending}
                onPress={() => attach.mutate()}
              >
                {attach.isPending && <Spinner color="current" size="sm" />}
                Asociar
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
