export const roles = ['ADMIN', 'COMMERCIAL', 'LOGISTICS'] as const;

export const permissions = [
  'users.read',
  'users.create',
  'users.update',
  'users.disable',
  'users.delete',
  'inventory.read',
  'inventory.create',
  'inventory.update',
  'inventory.delete',
  'customers.read',
  'customers.create',
  'customers.update',
  'customers.disable',
  'customers.delete',
  'customers.sync',
  // Traza de responsabilidades del cliente. Solo el administrador: sirve para auditar a los
  // comerciales y el propio comercial no debería poder consultar ni interpretar ese historial.
  'customers.activity.read',
  'orders.read',
  'orders.create',
  'orders.update',
  'orders.complete',
  'orders.delete',
  'orders.shipping.update',
  'orders.siigo_quote.create',
  'orders.sync.retry',
  // Traza de responsabilidades del pedido. Solo el administrador, por la misma razón que la del
  // cliente: sirve para auditar a los comerciales.
  'orders.activity.read',
  // Novedades escritas sobre un pedido. Cualquier rol que vea Pedidos puede aportar; borrar queda
  // reservado a la administración, igual que el seguimiento de Convenios.
  'orders.comments.create',
  'orders.comments.delete',
  'coupons.read',
  'coupons.create',
  'coupons.update',
  'coupons.delete',
  'coupons.sync',
  'agreements.read',
  'agreements.create',
  'agreements.update',
  'agreements.comments.create',
  // Solo ADMIN y solo para limpiar contenido de prueba: el seguimiento y las tareas son historial
  // y no deberían borrarse en operación normal. Para retirar la función basta con quitar estas dos
  // de la lista: ADMIN las pierde y la interfaz esconde los botones sola. El borrado de comentarios
  // además está apagado por defecto con `COMMENTS_DELETE_ENABLED`, que cubre Convenios y Pedidos.
  'agreements.comments.delete',
  'agreements.tasks.create',
  'agreements.tasks.update',
  'agreements.tasks.delete',
  'prospects.read',
  'prospects.create',
  'prospects.update',
  'prospects.delete',
  'prospects.convert',
  // Importar es una carga masiva que puede crear miles de fichas de golpe; queda fuera del alcance
  // del comercial, que registra prospectos uno a uno.
  'prospects.import',
  'tags.manage',
  'loyalty.read',
  // Operar el panel de Puntos Colombia: buscar facturas, consultar cuentas y acumular. Solo el
  // administrador mientras se certifica con el proveedor; habilitar comerciales será un cambio de
  // esta lista, sin tocar las reglas de propiedad por seller.
  'loyalty.accrue',
  // Anular puntos ya acreditados es destructivo y no reversible desde el CRM: se separa de acumular
  // para poder cerrarlo sin cerrar el resto del panel cuando se habiliten los comerciales.
  'loyalty.revoke',
  // Conciliar a mano una redención que quedó «Por verificar». Solo lo hace la administración y
  // después de validar con Puntos Colombia: cambia el estado de una operación financiera sin llamar
  // al proveedor, así que no puede compartir permiso con redimir.
  'loyalty.reconcile',
  // Quitar del panel una factura que todavía no se operó en Puntos Colombia. Es su propio permiso
  // porque borra el registro y su historial: habilitar la acumulación a los comerciales no debe
  // habilitar el borrado.
  'loyalty.delete',
  // Crear facturas de prueba desde el panel. Es una ayuda de certificación, no una función de
  // negocio: en producción el ambiente real del proveedor debe tenerla apagada con `PCO_UAT_ENABLED`.
  'loyalty.uat',
  // Redimir puntos: quema el saldo del cliente en el programa, así que es aparte de acumular. Un
  // error aquí le quita puntos al cliente, no se los suma.
  'loyalty.redeem',
  // Panel de Envíos: la cola de despacho con sus guías y novedades. Por ahora es exclusivo de la
  // administración; abrirlo a logística será agregar esta clave a su rol, sin tocar la pantalla ni
  // el controlador. No se reutiliza `orders.read` para poder cerrarlo sin cerrar Pedidos.
  'shipments.read',
  // Bitácora de las llamadas a las APIs externas. Contiene cuerpos con datos de clientes y pedidos,
  // así que es exclusiva de la administración; vaciarla es un acto aparte.
  'logs.read',
  'logs.clear',
] as const;

export type Role = (typeof roles)[number];
export type Permission = (typeof permissions)[number];

export const rolePermissions = {
  ADMIN: permissions,
  COMMERCIAL: [
    'inventory.read',
    'customers.read',
    'customers.create',
    'customers.update',
    'customers.sync',
    'orders.read',
    'orders.create',
    'orders.update',
    'orders.complete',
    'orders.shipping.update',
    'orders.siigo_quote.create',
    'orders.sync.retry',
    'orders.comments.create',
    'coupons.read',
    'agreements.read',
    'agreements.create',
    'agreements.update',
    'agreements.comments.create',
    'agreements.tasks.create',
    'agreements.tasks.update',
    // Un comercial crea, edita y convierte prospectos, pero no los borra, no los importa y no
    // administra el catálogo de etiquetas.
    'prospects.read',
    'prospects.create',
    'prospects.update',
    'prospects.convert',
    // El panel de Puntos Colombia queda fuera del alcance del comercial mientras se certifica: no lo
    // ve, no lo consulta y no lo opera. Habilitarlo será agregar aquí `loyalty.read`.
  ],
  // Envíos queda fuera de logística mientras el panel se estabiliza: no lo ve ni lo consulta. Sus
  // dos permisos de escritura siguen aquí porque la guía se escribe por el endpoint de Pedidos.
  LOGISTICS: [
    'inventory.read',
    'orders.read',
    'orders.shipping.update',
    // Logística ve la cola de despacho y necesita dejar novedades en el pedido.
    'orders.comments.create',
  ],
} as const satisfies Record<Role, readonly Permission[]>;

export function hasPermission(role: Role, permission: Permission): boolean {
  return (rolePermissions[role] as readonly Permission[]).includes(permission);
}
