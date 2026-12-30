# SevaleCRM

CRM modular para gestionar usuarios, inventario e integraciones de Sevale. El proyecto reemplazará gradualmente el CRM actual sin interrumpirlo.

## Stack base

- React, Vite y TypeScript
- NestJS con Fastify y Better Auth
- npm workspaces
- MySQL/MariaDB mediante Prisma (se configura en una fase posterior)

## Requisitos

- Node.js 24 LTS (`>=24.15 <25`)
- npm 11
- XAMPP con MySQL/MariaDB para las fases que requieren persistencia

## Instalación

```bash
npm install
Copy-Item .env.example .env
npm run dev
```

La interfaz queda disponible en `http://localhost:5173` y la API en `http://localhost:3000`. El endpoint inicial de salud es `GET /api/health`.

## Base de datos local

1. Iniciar MySQL desde XAMPP.
2. Crear la base de datos `sevale_crm`.
3. Configurar `DATABASE_URL` en `.env`, por ejemplo para una instalación local sin contraseña:

```env
DATABASE_URL="mysql://root:@127.0.0.1:3306/sevale_crm"
```

No reutilizar esta configuración en producción ni versionar `.env`.

Para preparar el cliente, aplicar migraciones y ejecutar el seed inicial:

```bash
npm run prisma:generate
npm run prisma:migrate -- --name nombre_de_la_migracion
npm run prisma:seed
```

El seed crea o normaliza el administrador configurado mediante `INITIAL_ADMIN_EMAIL`. Si `INITIAL_ADMIN_PASSWORD` contiene entre 8 y 128 caracteres y todavía no existe una credencial, la contraseña se procesa mediante el hash seguro de Better Auth. El seed puede ejecutarse repetidamente sin duplicar registros.

## Autenticación local

Configurar en `.env`:

- `BETTER_AUTH_SECRET`: secreto aleatorio de al menos 32 caracteres.
- `BETTER_AUTH_URL`: URL pública de la API; localmente `http://localhost:3000`.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` y `SMTP_FROM`: necesarios para entregar códigos OTP.
- `VITE_TURNSTILE_SITE_KEY` y `TURNSTILE_SECRET_KEY`: claves correspondientes de Cloudflare Turnstile.

En desarrollo, si Turnstile no está configurado, la aplicación utiliza exclusivamente las claves públicas de prueba oficiales de Cloudflare. Producción exige claves reales mediante variables de entorno y no inicia si falta la clave secreta.

No existe registro público. Los usuarios deben estar previamente creados y activos. El código OTP contiene seis dígitos, expira a los cinco minutos, se almacena mediante hash, es de un solo uso y limita intentos y reenvíos.

Si SMTP no está configurado durante el desarrollo local, el último código OTP se guarda en `.tmp/latest-otp.txt` para facilitar las pruebas. El archivo está excluido de Git y cada reenvío reemplaza su contenido. En producción no existe esta alternativa y el servicio de correo es obligatorio.

Para Gmail se utiliza `smtp.gmail.com`, puerto `587` y `SMTP_SECURE=false`; Nodemailer exige STARTTLS en producción. `SMTP_PASSWORD` debe ser una contraseña de aplicación de Google, no la contraseña normal de la cuenta, y `SMTP_FROM` debe contener un remitente autorizado y no vacío.

## Usuarios, roles y permisos

La ruta `/users` está disponible únicamente para administradores. Desde allí se pueden buscar, crear, editar, activar y desactivar cuentas, y asignar los roles `ADMIN`, `SUPERVISOR`, `COMMERCIAL` o `LOGISTICS`. Cada cuenta guarda un `seller_id` de Siigo obligatorio, que identifica a la persona como vendedor en las integraciones; la columna existe en la base de datos como opcional para no bloquear altas previas, pero la API exige el valor al crear y al editar. **No es único**: desde que el negocio cerró cuentas de Siigo que no usaba, dos o tres comerciales comparten el mismo `seller_id`, y dentro del CRM se distinguen por correo. Por eso el `seller_id` está indexado pero no restringido, y la propiedad de una factura o de una redención se resuelve por el usuario que la creó, no por el vendedor que reporta Siigo. Los usuarios nuevos acceden mediante el código OTP enviado a su correo; crear una cuenta no genera una contraseña.

El rol `SUPERVISOR` opera la mayor parte del CRM con alcance global (ve y opera registros de cualquier comercial), pero no administra usuarios, no borra registros ni ejecuta las acciones destructivas reservadas a `ADMIN`. El control de acceso no depende solo de la interfaz: la API aplica un mapa RBAC centralizado. También impide que un administrador cambie su propio rol o se desactive, conserva al menos un administrador activo y revoca las sesiones de una cuenta cuando cambia su rol o estado.

## Panel principal

Después de iniciar sesión, el CRM abre `/inventory` dentro del shell administrativo. La navegación incluye Inventario y Pedidos para todos los usuarios, Cupones cuando la cuenta tiene el permiso `coupons.read`, Clientes cuando tiene `customers.read`, la sección Marketing cuando tiene `marketing.read`, y Usuarios solo con `users.read`. El shell incorpora navegación responsive, cabecera contextual, selector de tema, campana de notificaciones y menú de sesión.

## Inventario local

La ruta `/inventory` consulta los productos almacenados en la base de datos local mediante `GET /api/products`. Incluye búsqueda por nombre, SKU Siigo o SKU WooCommerce; filtros por tienda y estado; paginación; tabla responsive y detalle comparativo entre los datos de Siigo y WooCommerce. La interfaz contempla estados de carga, error y ausencia de resultados. En la columna Stock, un icono junto a las unidades abre el desglose por bodega (ver «Bodegas del stock»).

El listado y el detalle leen la tabla local. Las conexiones externas se activan al abrir el flujo de vinculación, al abrir el desglose de bodegas de una fila y al usar **Actualizar desde Siigo** (permiso `inventory.update`); la consulta de bodegas está disponible para cualquier usuario con `inventory.read`. El valor entero de la columna Stock no depende de ellas.

## Monedas del producto

Cada producto guarda cuatro precios por cada lado —Siigo y WooCommerce—: **COP**, **USD**, **MXN** y **EUR**. COP y USD son obligatorios; MXN y EUR son opcionales porque Siigo puede no publicar esas listas y las filas anteriores no los tenían (`siigo_price_mxn`, `siigo_price_eur`, `woo_price_mxn`, `woo_price_eur`, todos `DECIMAL(14,2) NULL`).

En la tabla el precio principal es COP y un botón junto a él abre las cuatro monedas con su bandera. El detalle compara las cuatro entre Siigo y WooCommerce y marca con un triángulo las que no coinciden.

El estado de sincronización compara **las cuatro monedas y el stock**: coinciden los cuatro precios y las unidades, o el producto queda desactualizado. Un nulo contra un nulo cuenta como igual; un nulo contra un número es una diferencia, que es justo lo que pasa cuando Siigo ya tiene MXN y la tienda todavía no.

Cada sincronización envía las monedas adicionales en la meta `yay_currency_custom_fixed_prices`, con un
objeto por moneda y los precios como texto:

```json
[
  {
    "key": "yay_currency_custom_fixed_prices",
    "value": {
      "USD": { "regular_price": "50", "sale_price": "", "price": "50" },
      "MXN": { "regular_price": "847", "sale_price": "", "price": "847" },
      "EUR": { "regular_price": "45", "sale_price": "", "price": "45" }
    }
  }
]
```

Mientras una moneda no exista, su clave se omite en lugar de enviarse vacía; USD siempre viaja. COP
sigue siendo el `regular_price` superior y no aparece en la meta. El CRM también lee esta meta —toma
`regular_price` de cada moneda— y ya no usa `_regular_price_wmcp`, la clave serializada del plugin
anterior: el valor que WooCommerce aún devuelva en ella es residuo y se ignora.

El flujo de n8n que también escribe precios en WooCommerce envía esa misma meta (ver «Webhook interno
de n8n»). Ambos escritores deben mantener el mismo formato.

### Bodegas del stock

La columna Stock muestra `siigoStock`, que es **solo lo que hay en la bodega principal**: PALI (`177`) + SERATUS (`178`), agrupadas como **Bodega**. El resto de bodegas —**Sin asignar** (`-1`), Sabaneta (`188`), Portal 80 (`185`), Salitre Plaza (`193`) y cualquier otra— no suma para el stock del panel, el estado **Agotado**, los pedidos ni la sincronización con WooCommerce. El valor se calcula en el CRM con `principalWarehouseStock` de `@sevale/shared` a partir de `warehouses` de Siigo al vincular o actualizar un producto y al usar **Actualizar desde Siigo** o **Actualizar todo el inventario**. En el webhook de n8n el CRM usa directamente `siigo_stock_bodega` —la suma de PALI y SERATUS que n8n sincroniza con WooCommerce— y `siigo_warehouses` solo actualiza el desglose. Si el proveedor no envía un desglose reconocible, se conserva como respaldo `available_quantity` de Siigo.

Junto al stock, un icono de cubos abre un popover con el desglose por bodega que devuelve Siigo en `warehouses`. Solo se listan bodegas con `quantity > 0`; la bodega `-1` se muestra como **Sin asignar**. El popover separa **Disponible** (la fila **Bodega** con las unidades de la bodega principal), **Total en Siigo** (las demás bodegas con unidades) y, tras el divisor, **Disponibles** y **Total** (suma de todas las bodegas de Siigo). El popover lee el snapshot guardado en `products.siigo_warehouses` y su fecha en `siigo_warehouses_updated_at`. Solo si el producto todavía no tiene desglose (`null`) se consulta Siigo la primera vez mediante `POST /api/products/:id/warehouses/refresh`, que lo persiste; las lecturas siguientes salen de la base. La consulta inicial no modifica `siigo_stock`, `sync_status`, `last_check_at`, `last_sync_at` ni los precios, y conserva `updated_at` para no reordenar la tabla.

Los nombres visibles salen del glosario `apps/api/src/common/warehouse-catalog.ts`, que mapea el id de Siigo a un nombre comercial: por ejemplo, `185` (`SERATUS BOGOTA PORTAL 80`) se muestra como **Portal 80**. PALI (`177`) y SERATUS (`178`) son la bodega principal: se muestran como una sola fila **Bodega** y sus unidades se suman. El snapshot guarda el id y, si viene, el nombre crudo; la API resuelve el nombre visible y agrupa las bodegas principales al serializar, así que cambiar un `displayName` no obliga a volver a consultar Siigo. Para un id que todavía no esté en el glosario se usa el nombre recibido o, si tampoco vino, `Bodega {id}`.

El JSON guarda únicamente `{ id, name, quantity }` con `quantity > 0`. Si Siigo devuelve una cantidad negativa (por ejemplo, `-1` en «Sin asignar»), el CRM la normaliza a 0 y la descarta: una cantidad negativa no es una existencia válida y no debe romper la actualización. `null` significa que nunca se consultó o que Siigo no envió una lista reconocible; `[]` significa que Siigo respondió una lista válida sin existencias. Esa distinción evita borrar un snapshot útil cuando el proveedor omite el campo. El endpoint responde `502 SIIGO_WAREHOUSES_UNAVAILABLE` en ese caso; si el producto ya no existe en Siigo, `404 PRODUCT_NOT_FOUND_IN_SIIGO`.

El snapshot también se actualiza al vincular/actualizar un producto desde Siigo, al usar **Actualizar desde Siigo** y desde el webhook de n8n. El desglose se usa para calcular el stock de la bodega principal cuando se consulta Siigo, y para mostrarlo en el popover; en el webhook de n8n el stock sale de `siigo_stock_bodega`. No se envía a WooCommerce ni se exporta. Los productos que ya tenían snapshot se recalculan una vez con `npm run backfill:warehouse-stock` (admite `--dry-run`), que actualiza `siigo_stock` y recalcula `sync_status` contra WooCommerce sin tocar las tiendas; los productos sin snapshot se corrigen en su próxima actualización desde Siigo o n8n.

### Actualizar desde Siigo

La acción **Actualizar** del menú de acciones de cada fila está disponible para quien tenga `inventory.update`. Su icono ejecuta `POST /api/products/:id/refresh-from-siigo`; el backend consulta Siigo por el SKU, actualiza los precios Siigo COP/USD/MXN/EUR, el stock (solo la bodega principal), el snapshot de bodegas y `last_check_at`, y recalcula `sync_status` comparando esos valores con los precios y el stock WooCommerce ya almacenados del producto. Si las cuatro monedas o el stock no coinciden, la fila queda **Desactualizado**. No se envía nada a WooCommerce ni se crea una notificación; la acción solo actualiza el CRM y emite un evento realtime. El administrador puede revisar los productos desactualizados y luego usar **Sincronizar** o la sincronización masiva para empujarlos a la tienda. COP y USD son obligatorios: si Siigo no los devuelve, la API rechaza la actualización sin tocar el producto. Las bodegas se conservan si Siigo no envía la lista y se vacían si devuelve una lista válida sin existencias. Si Siigo devuelve una existencia negativa en `available_quantity` (por ejemplo, `-1` cuando no hay asignación), el CRM la normaliza a 0 y completa la actualización; solo se rechaza un stock que no sea un entero. La consulta por SKU es de lectura e idempotente, así que ante un `5xx` o `429` de Siigo se reintenta hasta cuatro veces con espera creciente (300 ms, 600 ms, 1,2 s y 2 s) dentro de una ventana de 15 s: `/v1/products` devuelve `500` sin cuerpo de forma intermitente y sin ese margen un solo titubeo del proveedor hacía fallar la acción. Solo si todos los intentos fallan se responde `502` y se muestra el error.

### Actualizar todo el inventario desde Siigo

El botón **Actualizar** de la cabecera del panel, visible para quien tenga `inventory.update`, crea un trabajo con `POST /api/products/refresh-jobs`. Es un barrido **de solo lectura** del catálogo completo de Siigo: no modifica Siigo ni WooCommerce. Siigo no ofrece un batch de actualización, pero sí listados paginados de cien productos (`GET /v1/products?page=N&page_size=100`); el trabajo los recorre en orden y busca cada resultado en el CRM por `siigo_id`. Los productos de Siigo que no están vinculados se descartan sin crear filas; los vinculados se actualizan con la misma regla que la acción individual: precios COP/USD/MXN/EUR, stock, bodegas, `last_check_at` y `sync_status` contra el espejo de WooCommerce. Aunque el producto no haya cambiado, se registra la consulta en `last_check_at`; se conserva `updated_at` para que el listado no se reordene con miles de filas actualizadas a la misma hora.

El trabajo vive en `product_refresh_jobs` y su avance se consulta con `GET /api/products/refresh-jobs/:id`: páginas recorridas, total informado por Siigo (`total_results`), productos vistos, vinculados, actualizados, sincronizados, desactualizados, descartados y con error. Solo puede haber un barrido activo; un segundo intento responde `409 PRODUCT_REFRESH_IN_PROGRESS`. Si el servidor se reinicia a mitad, el trabajo queda como fallido y puede relanzarse: el barrido es idempotente. Entre páginas se esperan 800 ms para no agotar el cupo de 100 solicitudes por minuto de Siigo, que comparten las demás integraciones; un catálogo de 7.102 productos son 72 solicitudes. Cada página se reintenta con espera creciente (hasta diez reintentos, 300 ms y duplicando hasta un tope de 2 s, dentro de una ventana de 60 s) porque Siigo responde `500` sin cuerpo de forma intermitente al catálogo: sin esa espera los reintentos inmediatos no alcanzaban y el barrido quedaba interrumpido en la primera página. Si una página sigue fallando tras la ventana, el trabajo queda `FAILED` y guarda el motivo legible (`errorMessage`). La respuesta de cada página no se guarda en el panel de Logs (solo el estado y la duración), para no volcar cientos de productos en el diagnóstico.

El progreso aparece en un modal `xs` de HeroUI con backdrop transparente, visible para quien tenga `inventory.update`: porcentaje, página actual, tiempo restante y el resumen vivo en la misma vista. Si el trabajo se interrumpe, el modal muestra el motivo (`Interrumpido` y el mensaje de error). La X lo minimiza a una píldora mientras corre y, al terminar, cierra el resumen; no empuja el contenido y sobrevive a la navegación entre módulos. `GET /api/products/refresh-jobs/latest` alimenta esa vista y permite recuperarla al recargar; un job terminado antes de abrir la página no reaparece solo. El resumen solo muestra la cantidad de productos con error, no el detalle por SKU: esa información se valida en la tabla del inventario.

Los webhooks de Siigo hacia n8n siguen siendo la vía de actualización en tiempo real; este botón es la reconciliación manual completa.

## Vinculación de productos

El botón **Vincular producto**, visible solo para administradores, consulta `GET /api/products/link-preview?sku=SKU`. La API comprueba primero que el SKU no esté vinculado, después exige que exista en Siigo y exactamente en una de las tiendas Seratus o Pali. La vista previa devuelve solamente los campos normalizados necesarios para comparar nombre, imagen, SKU, precios, stock, tienda y estado.

`POST /api/products` vuelve a ejecutar esas comprobaciones antes de insertar el producto. Bloquea datos incompletos, respuestas con otro SKU, productos ausentes, coincidencias en ambas tiendas y duplicados. La operación escribe únicamente en la base de datos del CRM; las integraciones externas continúan siendo de solo lectura, salvo la autenticación requerida para renovar el token de Siigo.

## Logos de convenios

Cada convenio puede llevar un logo que se muestra en la tabla, junto al nombre de la empresa, y en la ficha del convenio. El binario se guarda en **Cloudflare R2** y la base de datos solo conserva su URL pública en `agreements.logo_url`: así la fila no se infla y el archivo se sirve desde el CDN de Cloudflare en lugar de la API.

**El campo del logo solo lo ve el administrador** en el formulario de alta y edición: es una decisión de marca del convenio, no un dato operativo. El resto de los campos los edita cualquiera con `agreements.update`.

Un convenio guarda dos nombres porque no siempre coinciden: **nombre comercial** (`company_name`, obligatorio, es el que se lee en la tabla y en la ficha) y **razón social** (`legal_name`, opcional, es el que iría en un contrato). El contacto admite además **teléfono fijo** y **extensión** —`contact_landline` y `contact_extension`—, que se guardan tal como se escriben: una línea fija con extensión no encaja en el E.164 al que se normaliza el móvil de `contact_phone`.

La subida es una acción de edición y exige `agreements.update`, no `agreements.read`. Se aceptan **SVG y WebP** hasta **500 KB**; el tipo y el tamaño se validan en el backend, no solo en el formulario. Como la API no usa multipart, el navegador envía el archivo en base64 dentro del JSON (un logo de 500 KB ocupa 667 KB codificado, por debajo del `bodyLimit` de 1 MB).

Un SVG es texto y puede contener `<script>`, manejadores `on*`, `<foreignObject>` o referencias externas. El CRM lo pinta dentro de un `<img>` —donde el navegador no ejecuta scripts—, pero la URL del bucket es pública y alguien puede abrirla directamente, así que esos casos se rechazan antes de subir.

El archivo **se sube al guardar el convenio, no al elegirlo**. Mientras se edita, la previsualización usa un blob local, de modo que cancelar el formulario no crea ningún objeto en el bucket. Si la subida tiene éxito pero el guardado falla (por ejemplo, un NIT repetido), el objeto recién subido se descarta.

Cada subida usa una clave nueva (`agreements/<uuid>.svg|webp`): reutilizar el nombre haría que el CDN sirviera el logo anterior. Al reemplazar o quitar un logo, el objeto anterior se borra del bucket sin bloquear el guardado si R2 falla.

`DELETE /api/agreements/logo` existe para descartar una subida que quedó sin dueño. Solo borra objetos bajo el prefijo del bucket configurado —rechaza otros dominios y rutas con `..`— y devuelve `409 LOGO_IN_USE` si algún convenio usa esa URL, para que no quede una referencia rota.

La integración se configura con variables de entorno y es **opcional**: si falta alguna, la subida queda deshabilitada, el formulario lo explica y el convenio se sigue guardando sin logo.

| Variable               | Descripción                               |
| ---------------------- | ----------------------------------------- |
| `R2_ACCOUNT_ID`        | Identificador de la cuenta de Cloudflare  |
| `R2_ACCESS_KEY_ID`     | Clave de acceso del token de R2           |
| `R2_SECRET_ACCESS_KEY` | Secreto del token                         |
| `R2_BUCKET`            | Nombre del bucket                         |
| `R2_PUBLIC_URL`        | Dominio público del bucket, sin `/` final |

El token necesita permiso de lectura y escritura sobre el bucket. La URL pública (`R2_PUBLIC_URL`) debe corresponder a un dominio conectado al bucket o a su subdominio `r2.dev`; sin ella las imágenes no se podrían mostrar aunque la subida funcione.

## Importación de productos

La importación de inventario está detrás de `PRODUCT_IMPORT_ENABLED`, una variable independiente de la de prospectos para poder apagar una sin la otra. Con el valor `false` los tres endpoints (`GET /api/products/import/status`, `POST /api/products/import/preview` y `POST /api/products/import`) responden `404` con el código `PRODUCT_IMPORT_DISABLED`, y el botón **Importar CSV** desaparece del panel.

El archivo exige catorce columnas con un orden fijo, porque refleja la unión de Siigo y WooCommerce y no lo escribe una persona.

### CSV de monedas MXN y EUR

El mismo modal y los mismos endpoints aceptan un segundo formato para cargar solo las monedas nuevas. Se reconoce por la cabecera, que tiene que ser exactamente esta:

```csv
sku,siigo_price_mxn,siigo_price_eur
15005-VERDE-S,847,45
```

- Los SKU deben existir en `products.sku` (se comparan sin distinguir mayúsculas). Un SKU que no existe **se omite**: no se crea el producto, porque sin los datos de las tiendas la fila quedaría incompleta.
- COP y USD no se tocan; la vista previa informa cuántas filas se van a actualizar y cuántos SKU se omiten.
- No fuerza el estado: actualiza los precios y recalcula `sync_status` con la misma comparación de las cuatro monedas. Mientras WooCommerce no tenga MXN ni EUR, los productos quedan **desactualizados**, que es lo esperado hasta sincronizarlos a mano o hasta que n8n confirme los valores.
- No modifica `last_check_at`, que registra la comprobación con Siigo y no una carga manual.
- Una cabecera que no coincida con ninguno de los dos formatos devuelve `400 INVALID_CSV_HEADERS` indicando las columnas aceptadas.

## Importación de prospectos

La importación de prospectos se controla con `PROSPECT_IMPORT_ENABLED`, separada de `PRODUCT_IMPORT_ENABLED` para poder retirar una sin tocar la otra. Cuando vale `false`, los endpoints `/api/prospects/import/*` responden `404` con `PROSPECT_IMPORT_DISABLED` y el botón **Importar CSV** no se renderiza. La comprobación se hace en el backend: ocultar el botón es una consecuencia, no la protección.

A diferencia de Inventario, el CSV de prospectos lo arma una persona en Excel, así que los encabezados se reconocen **por nombre y en cualquier orden**. Se aceptan alias razonables (`correo`/`email`, `celular`/`telefono`/`movil`, `documento`/`cedula`/`nit`, `pais`/`country`, `convenio`/`programa`) y las columnas desconocidas se ignoran. Las columnas admitidas son `nombre`, `apellido`, `empresa`, `tipo_documento`, `documento`, `correo`, `telefono`, `pais` y `convenio`; el modal ofrece descargar una plantilla con ese formato, servida por la API para que el archivo descargado y el que se valida no puedan desincronizarse.

Las columnas `pais` y `convenio` existen para no tener que completar miles de fichas una por una después de importar. Ambas se resuelven **por nombre** contra su catálogo, sin una segunda lista que mantener y sin distinguir mayúsculas ni tildes:

- `pais` usa el mismo catálogo que alimenta el selector de país de los formularios y guarda el código resultante (`Colombia` → `CO`). `resolveCustomerCountryByName` vive en `@sevale/shared`, junto a los demás resolutores de ubicación.
- `convenio` usa el catálogo de Convenios y guarda el `agreementId`.

Si alguno de los dos nombres no existe, la importación se rechaza y se indica cuál falta, en lugar de dejar los prospectos sin la clasificación que les da sentido. El aviso se emite **una sola vez por nombre**, aunque afecte a todas las filas. Una celda vacía deja el campo sin definir, que es el caso de la plantilla.

### Archivos grandes

Una base de convenio puede traer cientos de miles de filas: 194.000 rondan los 22 MB, muy por encima del cuerpo que acepta la API. El modal divide el archivo en lotes de tamaño adaptativo (según la longitud media de las filas) y los envía en secuencia, mostrando el avance lote a lote. La validación recorre todos los lotes **antes** de insertar nada, de modo que un error en cualquier fila impide la importación completa; en el servidor, las consultas de duplicados y los `INSERT` también se parten en trozos para no superar `max_allowed_packet`.

El flujo es de dos pasos: `POST /api/prospects/import/preview` devuelve el resumen (filas, nuevas, ya existentes, errores por fila) y `POST /api/prospects/import` inserta. Cada fila se valida con el **mismo** `createProspectSchema` que el alta manual y se normaliza con `prepareImportedProspect`, que reutiliza las reglas de teléfono, correo, nombre visible y ubicación. Un archivo con errores se rechaza completo con `422 PROSPECT_IMPORT_INVALID`; no hay importación parcial silenciosa.

El tipo de documento es el único campo que no se guarda tal como llega: el CRM almacena el **código de Siigo** (`13` para cédula, `31` para NIT, `41` para pasaporte) porque es lo que exige la sincronización con Siigo y WooCommerce. En el archivo se escribe el **nombre tal como aparece en el selector de tipo de documento** (`Cédula de ciudadanía`, `NIT`, `Pasaporte`…), y `resolveCustomerDocumentType` lo traduce al código usando la misma tabla que alimenta ese selector, sin una segunda lista que mantener. Un valor que no está en el catálogo se rechaza en la vista previa indicando la columna, en lugar de guardar un tipo que rompería la conversión a Cliente.

Los duplicados se detectan por **documento** o, cuando la fila no trae documento, por **correo**. El teléfono queda fuera a propósito: no identifica a una persona y una base de convenio repite números con frecuencia, así que usarlo como clave descartaría registros legítimos. La comparación se hace contra la base y dentro del propio archivo, y las filas repetidas se **omiten** en lugar de bloquear: el resumen indica cuántas se agregarán y cuántas ya existen. Volver a subir el mismo archivo no crea filas repetidas.

## Registro de integraciones

Cada llamada a una API externa queda en `integration_logs` y se consulta desde **Logs**, disponible solo para `ADMIN`.

El registro nunca guarda credenciales. Hay dos capas:

1. **Las llamadas de autenticación no guardan cuerpos.** Se reconocen por la ruta (`/auth`, `/oauth`, `/token`, `/login`, `/session`) y no por una bandera en cada llamada, de modo que una integración nueva queda cubierta sin que nadie tenga que acordarse. De esa llamada se conservan la fecha, la duración, el estado y la ruta sin query; el cuerpo enviado, la respuesta y cualquier parámetro de la URL se descartan. Aplica a Siigo, Puntos Colombia y a cualquier proveedor futuro.
2. **El resto de cuerpos se enmascara.** Toda clave que coincida con `token`, `password`, `secret`, `authorization` o `access_key` se guarda como `[omitido]`, incluso si el cuerpo llegó como cadena ya serializada. Los datos legítimos se conservan.

`GET` con cuerpo no existe, y las cabeceras nunca se registran, así que un `Authorization` de WooCommerce no llega al panel.

Las filas escritas antes de que existiera esta regla conservan lo que se guardó entonces. Para limpiarlas en una base ya desplegada:

```sql
UPDATE integration_logs
SET request_body = NULL,
    response_body = NULL,
    url = CONCAT(SUBSTRING_INDEX(url, '?', 1))
WHERE operation LIKE '%/auth%'
   OR operation LIKE '%/oauth%'
   OR operation LIKE '%/token%';
```

Conviene revisar después con `SELECT id, integration, operation FROM integration_logs WHERE request_body LIKE '%access_key%';` que no quede ninguna credencial.

## Integraciones de lectura

La API encapsula consultas externas de solo lectura a Siigo, WooCommerce Seratus y WooCommerce Pali. Todas las credenciales permanecen en variables de entorno del backend; React nunca consulta directamente a los proveedores ni recibe sus credenciales.

WooCommerce utiliza `WOOCOMMERCE_SERATUS_CK`, `WOOCOMMERCE_SERATUS_CS`, `WOOCOMMERCE_PALI_CK` y `WOOCOMMERCE_PALI_CS`.

La búsqueda de cliente que alimenta el formulario de Clientes usa un endpoint propio de cada tienda y se hace por la pareja (tipo, número), que es la identidad real del cliente: `GET /wp-json/sevale/v1/customer/crm?billing_type_document=13&billing_identification=13832081`. La respuesta trae `customers[]` con todas las coincidencias, además de `count` y `ambiguous`: si hay más de una, el CRM no vincula a ninguna y lo informa en el formulario para corregir los duplicados en la tienda. El CRM sigue aceptando el contrato anterior (objeto plano con `customer_id`) mientras una tienda no tenga desplegada la versión nueva. Se autentica con `WOOCOMMERCE_USERNAME` (el mismo usuario de WordPress en ambas tiendas) y la contraseña de cada una, `SERATUS_PASSWORD` o `PALI_PASSWORD`. Son credenciales independientes de las CK/CS de la REST API de WooCommerce. La URL se resuelve contra el origen de `SERATUS_API_URL` o `PALI_API_URL`, porque ese endpoint vive fuera del namespace `wc/v3`. Las tres variables son obligatorias en producción.

Rutas disponibles para usuarios con permiso de lectura de inventario:

```text
GET /api/integrations/siigo/products?sku=SKU
GET /api/integrations/woocommerce/seratus/products?sku=SKU
GET /api/integrations/woocommerce/pali/products?sku=SKU
```

Siigo obtiene el token mediante `SIIGO_USERNAME` y `SIIGO_ACCESS_KEY`, lo guarda en `integration_tokens` y lo reutiliza mientras esté vigente. Si el token vence o Siigo rechaza una consulta, la API renueva el token una sola vez, lo persiste y repite transparentemente la petición. Las renovaciones simultáneas se agrupan en una única solicitud de autenticación dentro de la instancia NestJS.

Siigo responde `500` sin cuerpo de forma intermitente —también a la misma consulta— en cualquier endpoint, no solo en el catálogo: facturas de Puntos Colombia, vendedores, tipos de documento, clientes y productos. Las lecturas (`GET`) son idempotentes, así que todas se reintentan hasta cuatro veces con espera creciente (300 ms, 600 ms, 1,2 s y 2 s) dentro de una ventana de 15 s; el barrido paginado del catálogo usa hasta diez reintentos dentro de una ventana de 60 s. La renovación del token (`POST /auth`) también se reintenta hasta tres veces con una ventana de 10 s porque no crea documentos. Las escrituras (`POST`/`PUT` de cotizaciones y el alta de clientes) no se reintentan a ciegas, para no duplicar el documento; solo si todos los intentos de una lectura fallan se responde `502` con «Siigo no pudo completar la consulta.».

Las consultas devuelven únicamente datos normalizados y nunca el payload completo del proveedor.

## Webhook interno de n8n

n8n puede actualizar los datos conocidos de Siigo mediante:

```http
POST /api/integrations/siigo/product
Authorization: Bearer {N8N_API_KEY}
Content-Type: application/json
```

El payload aceptado es estricto y normalizado:

```json
{
  "siigo_id": "f32f68f9-3e9c-49a3-b096-dad028aac0bc",
  "sku": "18002",
  "siigo_price_cop": 45000,
  "siigo_price_usd": 30,
  "siigo_price_mxn": 847,
  "siigo_price_eur": 45,
  "siigo_stock": 116,
  "siigo_stock_bodega": 114,
  "siigo_warehouses": [
    { "id": -1, "quantity": 2 },
    { "id": 178, "quantity": 114 }
  ],
  "woo_sync": {
    "success": true,
    "store": "SERATUS",
    "price_cop": 45000,
    "price_usd": 30,
    "price_mxn": 847,
    "price_eur": 45,
    "stock": 114
  }
}
```

`siigo_price_mxn`, `siigo_price_eur`, `price_mxn`, `price_eur` y `siigo_warehouses` son **opcionales**: un n8n que todavía no los envía sigue funcionando y el producto conserva lo que ya tenía guardado en esas columnas. `siigo_stock_bodega` es **obligatorio**: es la suma de la bodega principal (PALI `177` + SERATUS `178`) y el stock que n8n sincroniza con WooCommerce; es el único valor que el CRM guarda en `siigoStock`. `siigo_stock` sigue siendo obligatorio en el payload, pero trae el total de todas las bodegas y el CRM lo ignora. Ambos admiten valores negativos y los normalizan a 0, porque Siigo usa `-1` como «Sin asignar». El resto del contrato es estricto y una clave desconocida devuelve `400`.

`siigo_warehouses` acepta `id` y `quantity` por bodega; `name` es **opcional** y solo se usa como respaldo si el id todavía no está en el glosario del CRM. `id: -1` es válido para «Sin asignar», `quantity` debe ser un entero, los valores negativos se normalizan a 0 y los ceros se descartan al guardar. Si el campo se omite, el snapshot anterior se conserva; si se envía `[]`, se limpia. El desglose alimenta únicamente el popover y no recalcula el stock: el resto de bodegas queda solo en el snapshot. El flujo de n8n vive fuera de este repositorio y debe reenviar `products[].warehouses` de Siigo con esos ids y cantidades.

El nodo de n8n que actualiza productos en WooCommerce envía también la meta de precios descrita en «Monedas del producto»: `yay_currency_custom_fixed_prices`, con el mismo criterio de omitir MXN/EUR cuando no hay dato. `_regular_price_wmcp` ya no se escribe ni se lee: era la clave serializada del plugin anterior.

La API busca el enlace por `siigo_id`, comprueba que el SKU coincida, actualiza los precios de Siigo y el stock —tomado de `siigo_stock_bodega`—, registra `last_check_at` y recalcula `sync_status` comparando las cuatro monedas y el stock contra los valores WooCommerce almacenados. Si el payload trae `siigo_warehouses`, también actualiza el snapshot; no se crean notificaciones y no se toca WooCommerce. La respuesta incluye el producto normalizado (con `siigoWarehouses` usando los nombres visibles del glosario y `siigoWarehousesUpdatedAt`) y los cambios reales detectados. No se modifican las tiendas externas.

`N8N_API_KEY` debe existir solo en el entorno del backend y en la credencial correspondiente de n8n. Este endpoint no utiliza sesiones de usuario.

## Actualizaciones en tiempo real

El CRM mantiene una conexión Socket.IO únicamente mientras existe una sesión autenticada. El servidor valida la cookie de Better Auth y el estado activo de la cuenta antes de aceptar el socket; las conexiones anónimas o de usuarios desactivados son rechazadas.

Eventos disponibles:

```text
product.created
product.updated
product.stock.updated
product.price.updated
product.sync.status_changed
notification.created
```

La creación de un enlace emite `product.created`. Las actualizaciones recibidas desde n8n emiten `product.updated` y los eventos específicos correspondientes a los cambios reales; `product.price.updated` lleva las cuatro monedas (`priceCop`, `priceUsd`, `priceMxn`, `priceEur`), y se emite cuando cambia cualquiera de ellas. En el frontend, esos avisos invalidan las consultas de TanStack Query para que REST vuelva a cargar el estado vigente. Cada notificación persistida emite además `notification.created`.

## Notificaciones

La campana del panel muestra el número de notificaciones pendientes y permite alternar entre leídas y no leídas, marcar una como leída o marcar todas. El estado de lectura se almacena por usuario en `notification_reads`, por lo que la acción de una cuenta no afecta a las demás.

Rutas autenticadas:

```text
GET   /api/notifications?status=unread|read|all&page=1&pageSize=20
PATCH /api/notifications/:id/read
PATCH /api/notifications/read-all
```

La campana solo anuncia clientes nuevos, pedidos nuevos y menciones en comentarios. Las actualizaciones de inventario que envía n8n no crean notificaciones: el volumen diario de sincronizaciones llenaba la campana de avisos repetidos, y esos cambios ya quedan en la ficha del producto y en los eventos en vivo del inventario. Después de persistir cada notificación, Socket.IO emite `notification.created` y los usuarios conectados reciben un toast HeroUI.

## Marketing

La sección **Marketing** del menú agrupa las acciones de comunicación con clientes. Hoy tiene una sola entrada, **SMS** (`/marketing/sms`), que está **en desarrollo**: la ruta exige el permiso `marketing.read` y el envío `marketing.send`; hoy ambos son exclusivos de `ADMIN`. Abrirla a otro rol es agregar esas claves a su lista de permisos, sin tocar la pantalla ni el controlador.

El Panel de SMS permite enviar un mensaje de texto a uno o varios números. El administrador elige el origen de los destinatarios en el selector junto a **Destinatarios**: **Manual** (un número por línea o separados por coma, como antes), **Desde archivo**, **Desde prospectos** o **Desde clientes**. Todos los mensajes se transliteran a GSM-7 con `transliteration: "CENTRAL_EUROPEAN"` para que salgan sin tildes y cada SMS rinda hasta 160 caracteres (conserva ñ, ¿, ¡ y ü; los caracteres sin equivalente pasan a punto), tanto en la vista previa como en el envío. El administrador valida el mensaje con el botón **Validar mensaje**; no se consulta al proveedor mientras escribe. La validación llama a `POST /api/marketing/sms/preview` (`POST {SMS_SERVICE_API_URL}/sms/1/preview` con `{ text, transliteration }`), elige el escenario transliterado de la respuesta (el proveedor devuelve también el texto original sin configurar) y actualiza el teléfono simulado con el texto sin tildes tal como lo verá el destinatario, cuántos SMS ocupará, los caracteres restantes en el último SMS y una estimación de créditos (`messageCount × destinatarios`). Si el mensaje cambia después de validarlo, la burbuja se limpia y hay que validarlo de nuevo. El botón **Enviar SMS** permanece deshabilitado hasta que **Validar mensaje** responda con éxito para el texto actual, y se vuelve a deshabilitar si el texto cambia o si hay una validación en curso. Al superar 160 caracteres el texto continúa en el SMS 2 y, en mensajes partidos, cada tramo admite 153 caracteres. El panel limita el texto a 1000 caracteres por envío como tope de seguridad. La vista previa es de solo lectura y no gasta créditos. El campo **Mensaje** arranca con alto de tres líneas y crece con el contenido; mientras se escribe, su esquina inferior derecha muestra en gris un contador en vivo con cuántos SMS ocupa el texto y los caracteres (`1 SMS · 74/160`, o `2 SMS · 268/306` cuando ocupa dos), sin esperar a **Validar mensaje**. Cuenta como el proveedor: caracteres GSM-7 en tramos de 160 para un solo SMS y de 153 por tramo al partirse, con las tildes transliteradas a una letra y los caracteres de extensión GSM-7 (`€`, `{`, `}`, `[`, `]`, `~`, `^`, `|`, `\`) valiendo dos. El resultado de **Validar mensaje** (cuántos SMS ocupa, caracteres restantes y créditos estimados) se muestra en un bloque **Resumen** debajo de los campos, en lugar de repetirse encima del textarea. Los botones **Validar mensaje** y **Enviar SMS** van en un footer anclado al pie de la columna del formulario (no debajo del teléfono) con separador, como el footer de un modal.

**Desde archivo** abre un modal para seleccionar o arrastrar un `.csv` o `.xlsx` (máximo 10 MB) con la cabecera exacta `Indicativo, Telefono`: solo esas dos columnas, sin datos adicionales; el indicativo solo con números (por ejemplo `57`) y el teléfono sin espacios ni caracteres especiales, solo dígitos. El modal muestra filas totales, válidas, duplicadas omitidas e inválidas con el detalle de cada error; los duplicados se descartan y el archivo solo se puede usar si no tiene filas inválidas y aporta entre 1 y 1000 números únicos. **Desde prospectos** y **Desde clientes** abren un drawer con búsqueda, filtro por país, paginación y selección múltiple (hasta 1000 destinatarios) que carga solo registros con teléfono: prospectos no convertidos y clientes no eliminados. Los teléfonos repetidos se omiten al armar los destinos y el resumen indica cuántos destinatarios y teléfonos únicos quedaron seleccionados.

El backend normaliza cada número al formato del proveedor —solo dígitos con indicativo, sin `+`, por ejemplo `573044251788`—, acepta `+57…`, `57…` o el número nacional colombiano de 10 dígitos, descarta duplicados y rechaza los inválidos antes de llamar al proveedor. El envío va a `POST {SMS_SERVICE_API_URL}/sms/3/messages` con `Authorization: App {SMS_SERVICE_API_KEY}`, remitente fijo `Onemall`, `content: { text, transliteration: "CENTRAL_EUROPEAN" }` y todos los destinos en una sola petición; la respuesta muestra el estado del proveedor por destino. El bloque opcional **Programar envío** tiene dos campos separados, fecha (con calendario) y hora (formato de 12 horas con su segmento `a. m.`/`p. m.` editable); si solo se completa uno, o la hora queda sin período, el envío se rechaza hasta llenar el otro. La API recibe `sendAt` en ISO, comprueba que sea futura y no supere 180 días, y agrega `options: { schedule: { sendAt } }` a la petición del proveedor; el resultado muestra la fecha programada. Sin fecha ni hora, el envío es inmediato. Cada mensaje consume un crédito, así que la llamada no se reintenta automáticamente y su cuerpo (teléfonos y texto) no se guarda en `integration_logs` (`confidential: true`). Las campañas segmentadas, las plantillas y el historial se implementarán más adelante; hoy el máximo es de 1000 destinatarios por envío.

La API expone `GET /api/marketing/sms/status`, que responde si `SMS_SERVICE_API_URL` y `SMS_SERVICE_API_KEY` están cargadas, sin llamar al proveedor ni devolver la clave. Ambas variables son opcionales mientras la funcionalidad está en desarrollo y se validan en el arranque cuando están presentes. También expone `GET /api/marketing/sms/recipients?audience=prospects|customers&country=CO&search=…&page=1&pageSize=50`, que devuelve `data` con `id`, `displayName`, `phone`, `country` y `countryName` más `pagination`; exige `marketing.read`, filtra los registros con teléfono y acepta búsqueda por nombre, empresa, documento, correo o teléfono y país ISO de dos letras.

## Pedidos y cupones

La ruta `/orders` está disponible para cualquier usuario autenticado y `/coupons` exige el permiso `coupons.read`; `/customers` exige el permiso `customers.read`. Crear o editar una operación requiere `orders.create` o `orders.update`, completarla requiere `orders.complete` y la logística actualiza el envío con `orders.shipping.update`.

Una operación se compone de un cliente, uno o más productos y las condiciones comerciales (moneda, método de pago, método de envío y, opcionalmente, un cupón). Cada operación se divide en un pedido por tienda (`SERATUS` y `PALI`) y los totales se consolidan a partir de esas filas.

### Regla del precio manual

El comercial puede modificar el precio unitario de un producto, pero ese precio **solo puede bajar**: puede volver a subir hasta igualar el valor original del producto, nunca superarlo. El valor de referencia es `wooPriceCop` o `wooPriceUsd` según la moneda de la operación.

La API aplica el límite en `prepareItem`, la única puerta de entrada de precios, así que cubre tanto la creación como la edición de una operación pendiente. Un valor superior se rechaza con `400` y el código `ORDER_ITEM_PRICE_EXCEEDS_ORIGINAL`:

```json
{
  "success": false,
  "error": {
    "code": "ORDER_ITEM_PRICE_EXCEEDS_ORIGINAL",
    "message": "El precio de Producto de Ejemplo no puede superar su valor original de 127000.00."
  }
}
```

El formulario replica el límite para avisar antes de enviar, pero la API es la fuente de verdad: un precio nunca se acepta solo porque el navegador lo permita. El campo de precio admite únicamente números enteros; no se capturan centavos.

### Regla de la moneda

La moneda se elige al crear la operación y queda fija: representa los importes que ya se enviaron a
las tiendas y a Siigo, así que reinterpretarla al editar sería un error de datos. El formulario
deshabilita el selector cuando se está editando y la API rechaza el intento con `409` y el código
`ORDER_CURRENCY_LOCKED`:

```json
{
  "success": false,
  "error": {
    "code": "ORDER_CURRENCY_LOCKED",
    "message": "La moneda de la operación no se puede cambiar después de crearla."
  }
}
```

Se admiten cuatro monedas: **COP**, **USD**, **MXN** y **EUR**. El catálogo vive en
`packages/shared/src/order-currencies.ts` junto al campo del producto que guarda cada precio
(`wooPriceCop`, `wooPriceUsd`, `wooPriceMxn`, `wooPriceEur`), y el formulario, la API y la cotización
lo leen de ahí.

El umbral de envío depende de la moneda, así que una operación que necesite EUR debe crearse en EUR
desde el principio:

| Moneda | Envío gratis desde | Precio fijo por debajo |
| ------ | ------------------ | ---------------------- |
| COP    | 100.000            | 16.000                 |
| USD    | 50                 | 20                     |
| MXN    | 600                | 200                    |
| EUR    | 50                 | 20                     |

El umbral se compara en la unidad de la moneda y es inclusivo: un subtotal exactamente igual al
mínimo activa el envío gratis.

`wooPriceMxn` y `wooPriceEur` son opcionales en el inventario, así que un producto sin precio en la
moneda elegida no se puede vender en ella. La API lo rechaza con `400` y el código
`ORDER_ITEM_PRICE_NOT_AVAILABLE`; el formulario lo bloquea antes de enviar y no deja añadir el
producto desde el buscador.

### Regla de la tasa de cambio

Siigo exige `exchange_rate` en las cotizaciones que no son en pesos, así que una operación en USD,
MXN o EUR necesita la tasa del día. Se consulta a **dolarapi**
(`https://co.dolarapi.com/v1/cotizaciones/{usd|mxn|eur}`) y se toma **`ultimoCierre`**, con caché de
una hora por moneda. Si la fuente falla, la cotización queda rechazada con
`EXCHANGE_RATE_UNAVAILABLE` en lugar de enviarse con una tasa inventada; la operación sigue existiendo
y se puede reintentar.

Para USD el valor **no es la TRM oficial** de la Superfinanciera sino el último cierre del mercado:
es la referencia pactada con el negocio, y conviene tenerlo en cuenta al conciliar. La variable que
elige la fuente es `EXCHANGE_RATE_API_URL`; la anterior `TRM_API_URL` quedó sin efecto.

### Regla del envío

La logística solo puede asignar datos de envío cuando la operación tiene cotización creada en Siigo. El estado del pedido en WooCommerce es indiferente. La API rechaza la asignación de una operación sin cotización con `409` y el código `SHIPMENT_NOT_ALLOWED`:

```json
{
  "success": false,
  "error": {
    "code": "SHIPMENT_NOT_ALLOWED",
    "message": "La operación debe tener una cotización creada en Siigo para asignar información de envío."
  }
}
```

### Regla del cupón

Un producto cuyo precio fue modificado a la baja **queda excluido de la base del cupón**, mientras que los productos sin modificar sí lo reciben. Si un producto cuesta 127.000 y el comercial lo deja en 100.000, ese producto no participa del descuento aunque la operación tenga un cupón aplicado.

El descuento se calcula por tienda sobre la suma de los productos elegibles y luego se consolida, de modo que un producto modificado en una tienda no altera la base del cupón de la otra. El catálogo de tipos de cupón se limita a porcentaje (`percent`) y vive en `packages/shared/src/coupon-types.json`.

El código, el tipo y el importe del cupón se guardan como snapshot en la operación: editar o eliminar el cupón después no modifica los pedidos ya creados. La relación con la operación es `onDelete: SetNull`, de modo que el histórico sobrevive al borrado del cupón.

### Sincronización de cupones con Seratus y Pali

El CRM es la fuente principal de los cupones. Crear o editar un cupón **solo** modifica el registro local: el envío a las tiendas es una acción explícita, `POST /api/coupons/:id/sync`, disponible en el menú de acciones de cada fila y protegida por el permiso `coupons.sync`.

La sincronización usa `POST {SERATUS_API_URL}/coupons` y `POST {PALI_API_URL}/coupons`, o `PUT /coupons/{id}` cuando el cupón ya tiene identificador externo. Así el mismo botón recupera una sincronización parcial anterior: las tiendas con identificador se actualizan y solo las que no lo tienen crean el cupón. El borrado sí actúa sobre las tiendas y usa `DELETE /coupons/{id}?force=true` en ambas.

Los datos se mapean a `code`, `description`, `discount_type`, `amount`, `date_expires`, `individual_use`, `exclude_sale_items`, `usage_limit` y `usage_limit_per_user`. El tipo de descuento se envía tal como está almacenado, sin codificarlo. La caducidad se guarda como fecha de calendario a las 23:59:59 UTC y se recompone en la zona horaria del sitio, que es la que espera WooCommerce.

Las dos tiendas son sincronizaciones independientes: cada identificador se persiste en `seratus_coupon_id` o `pali_coupon_id` en cuanto la tienda confirma, aunque la otra falle. Un fallo de WooCommerce no revierte el cupón local ni pierde el identificador ya obtenido.

El campo `sync_status` resume el resultado y es lo que muestra la columna Sincronización: `SYNCED` cuando ambas tiendas quedaron al día, `PARTIAL` cuando solo una, `ERROR` cuando fallaron las dos y `PENDING` mientras el cupón no se haya enviado o tenga cambios locales posteriores. Toda edición devuelve el cupón a `PENDING`, porque los identificadores externos por sí solos no permiten distinguir «pendiente» de «error»: si ambas tiendas fallan, ningún identificador se guarda y sin este campo el cupón parecería recién creado.

El resultado de cada intento se conserva en `last_sync_at` y en `seratus_last_error_code`, `seratus_last_error_message`, `pali_last_error_code` y `pali_last_error_message`, que guardan la causa por tienda y se limpian cuando esa tienda vuelve a responder. La API entrega ese detalle **solo a `ADMIN`** —el resto de los roles lo recibe en `null`, igual que el diagnóstico de las integraciones de Clientes— y el panel lo muestra en un diagnóstico que se abre desde el menú de la fila cuando el cupón quedó `PARTIAL` o `ERROR`, y que además se abre solo si una acción falla durante la sesión de un administrador. Un error interno que no venga de WooCommerce conserva su mensaje en lugar de un texto genérico, porque sin la causa un fallo de sincronización no es diagnosticable.

En los campos opcionales, «sin restricción» no se expresa igual en todos: la caducidad se envía como cadena vacía, porque su campo es de tipo texto y WooCommerce la normaliza a «sin expiración» con `StringUtil::is_null_or_empty`. Los límites de uso son enteros y WordPress rechaza la cadena vacía con `400 Invalid parameter(s): usage_limit`, mientras que un `null` es ignorado por el controlador y no borraría nada; por eso se envía `0`, que es el mismo valor que guarda el panel de WooCommerce al dejar el campo vacío y que su validación interpreta como «sin límite». De ese modo, quitar una fecha o un límite desde el CRM también lo quita en las tiendas.

El borrado se propaga a las dos tiendas **antes** de eliminar el registro local. Si una tienda falla, el cupón se conserva con su identificador para poder reintentar, y la API responde `409` con el código `COUPON_DELETE_INCOMPLETE` junto con el detalle por tienda en `error.details`. Un `404` de la tienda no cuenta como fallo: significa que el cupón ya no existe allí (por ejemplo, si se borró a mano) y la eliminación se da por hecha, de modo que el registro no queda atascado. Así nunca queda un cupón vigente en WooCommerce sin forma de localizarlo, y la columna Sincronización del panel resume el estado del cupón en ambas tiendas.

Como el precio manual nunca puede superar el valor original, toda modificación es por definición una baja: `price_modified` es verdadero exactamente en los productos que quedan fuera de la base del cupón. `npm run test:orders` verifica ese límite exacto, el rechazo por excederlo y la exclusión del cupón.

### Regla de la cotización en Siigo

En Siigo toda venta pasa por una cotización antes de facturarse, así que el pedido necesita la suya tanto si sigue abierto en la tienda como si ya se completó. La cotización se arma con los productos de todas las tiendas de la operación, porque Siigo distingue por SKU y no por tienda: hay un documento por operación, no uno por pedido de tienda.

Los pedidos cancelados, reembolsados y fallidos no se cotizan nunca. Un pedido del CRM que todavía no existe en WooCommerce se cotiza mientras la operación siga pendiente. Un pedido completado se cotiza solo desde `SIIGO_QUOTATION_CLOSED_FROM` (por defecto `2026-11-03`): los anteriores quedan fuera porque su cotización se creó a mano en Siigo y volver a crearla desde aquí la duplicaría.

La regla vive en un solo sitio, `quotableOrder`, que usan la vista previa, la sincronización y el listado del panel: la fila recibe `quotationAllowed` ya resuelto en lugar de repetir el cálculo en React. `npm run test:orders:siigo-quotation` cubre el corte por fecha, los estados que nunca se cotizan y que el corte se pueda mover desde el entorno.

Una cotización que ya existe en Siigo (con documento externo) nunca se vuelve a crear: se actualiza con un `PUT` sobre el mismo identificador. Mientras no esté sincronizada con el contenido actual del pedido —porque el pedido cambió o porque el último intento de actualización quedó con error— la fila ofrece «Actualizar Cotización» y el reintento no se bloquea aunque el contenido no haya cambiado desde el fallo.

Al actualizar se conserva el vendedor que ya tiene la cotización en Siigo (guardado en `siigo_quotations.seller_id`), aunque quien sincronice sea otro usuario o la cuenta que la creó ya no exista en el CRM: Siigo rechaza cambiar el `seller` de una cotización existente con «The seller cannot be edited.». El vendedor de Siigo del usuario que dispara la sincronización solo se usa al crear la cotización.

### Cuándo se cierra una operación desde el CRM

Una operación creada en el CRM se completa desde el panel y eso es lo que la crea en WooCommerce. Una que vino de la tienda la cierra normalmente la tienda, así que el CRM solo la cierra en dos casos:

- **La tienda la había cerrado** y el comercial la reabrió porque el cliente decidió continuar.
- **La tienda la dejó abierta esperando una gestión humana**: pendiente de pago, en espera o procesando. Es el caso del pago que falla en la pasarela y el cliente termina pagando por fuera —transferencia, datáfono, con el asesor—. Sin esta salida la operación quedaba congelada: se editaba en el CRM y nunca llegaba a la tienda, porque completar es lo que dispara la sincronización.

Al completar, el pedido que ya existe en la tienda se actualiza con un `PUT`: queda `completado` y pagado, y sus líneas se ajustan a lo que tiene el CRM —el producto que se reemplazó se agrega y el que salió se borra con `quantity: 0`—. La fecha de corte es la misma de la reapertura (`ORDERS_REOPEN_FROM`): los pedidos anteriores ya son historial y nadie los va a retomar.

La decisión vive en `completionAllowed`, que el backend resuelve por fila con `completableStoreOperation`, igual que `reopenAllowed` y `quotationAllowed`. `npm run test:orders:reopen` cubre los dos caminos y el corte.

### Reabrir una operación completada para corregir

Un administrador puede devolver a `PENDING` una operación completada creada en el CRM (`POST /api/orders/:id/reopen-completed`, permiso `orders.reopen`, exclusivo de `ADMIN`) para corregir productos, importes o la cotización de Siigo. La operación vuelve a ser editable y, al completarla otra vez, los pedidos que ya existen en Seratus y Pali se actualizan con `PUT` en lugar de crearse de nuevo; los pedidos de tienda cuyas operaciones vienen de WooCommerce no se reabren por esta vía. La cotización existente en Siigo se conserva y, si quedó desactualizada o con error, puede actualizarse después de editar. Si la edición deja una tienda sin productos, su pedido en la tienda no se modifica.

### Comentarios de la operación

La acción **Comentarios** del menú de cada fila abre un modal con las novedades escritas sobre la
operación. Es el mismo chat del seguimiento de Convenios: cada intervención muestra autor, fecha y
hora, y el propio mensaje queda a la derecha.

Los comentarios cuelgan de la **operación** (`order_operations`), no del pedido de tienda: una
operación partida en Seratus y Pali comparte el mismo historial desde las dos filas, y el encabezado
muestra el código de la operación (`OP...`). Borrar la operación elimina sus comentarios en cascada.

Cualquier rol que vea Pedidos puede escribir (`orders.comments.create`). La limpieza —borrar un
comentario o vaciar la conversación— es una herramienta temporal para contenido de prueba: está
**apagada por defecto** y solo aparece con `COMMENTS_DELETE_ENABLED=true` y el permiso
`orders.comments.delete` (solo `ADMIN`). La misma bandera habilita el borrado del seguimiento en
Convenios; con la bandera apagada el servidor responde `404 COMMENTS_DELETE_DISABLED`. Los endpoints
son `GET` y `POST /api/orders/:operationId/comments`, y `DELETE` sobre la colección o sobre
`/:commentId`. Un comentario admite hasta 5000 caracteres.

## Envíos

El panel de Envíos es la cola de despacho: muestra las operaciones que ya tienen cotización en Siigo, que son las que logística puede separar y despachar, y permite preparar el envío y, al despacharlo, asignarle transportadora, número de guía y estado, y dejar una nota con la novedad del envío.

**Preparando y despachado.** Un envío nuevo nace en «Preparando»: solo se guarda el estado y la nota, sin transportadora ni número de guía, y no se envía correo al cliente ni se sincroniza con las tiendas. Al pasar a «Despachado» se piden transportadora y número de guía para Coordinadora, FedEx e Interrapidísimo; los despachos interno y local se mantienen sin guía, pero sí registran estado de envío. El correo al cliente no sale automáticamente: logística usa la acción **Notificar** de la fila, disponible cuando hay transportadora y guía de esas tres, o cuando el envío es de **Despacho local** aunque no tenga guía, y todavía no se ha avisado. El correo del despacho local avisa que lo entregará un distribuidor local, sin número de guía ni botón de seguimiento. Después del envío la acción queda deshabilitada y los estados siguientes no reenvían el correo. Guardar de nuevo los mismos datos no agrega eventos ni comentarios a la operación.

**Comentarios de la operación.** Al guardar el envío solo se escribe un comentario automático al pasar a «Despachado» con Coordinadora, FedEx o Interrapidísimo: indica la transportadora y el número de guía. Los demás cambios de estado —incluidos los despachos interno y local— no dejan frase automática; la nota que escriba logística se conserva en la conversación y en la bitácora del envío. Cuando acompaña al comentario de despacho, la nota va en su propia línea bajo la etiqueta en negrita **Nota**.

**Transportadoras.** El formulario ofrece un catálogo de cinco —Coordinadora, FedEx, Interrapidísimo, Despacho interno y Despacho local— con el logotipo de la elegida sobre el formulario —en su variante de texto claro u oscuro según el tema— y su isotipo en el desplegable. Los dos despachos comparten el mismo logotipo e isotipo. Un envío nuevo no preselecciona ninguna: la transportadora se elige al despachar. El nombre sigue guardándose como texto libre, así que un envío anterior con otra transportadora conserva su valor como opción heredada.

**Qué entra al listado.** La fila es la **operación**, no el pedido de tienda. Una operación partida en Seratus y Pali tiene dos pedidos de tienda, pero es una sola fila y un solo envío. El filtro base es tener cotización creada en Siigo (`externalId`): es la única condición. El estado de los pedidos en WooCommerce —pendiente, procesando, completado, fallido— no filtra el panel; si el pedido todavía no existe en la tienda, la guía queda con error de sincronización hasta que se cree y se reintente. `Shipment.operationId` es `@unique`, así que una operación tiene como máximo un envío.

**Estados.** `shipmentStatuses` en `@sevale/shared` define el catálogo —preparando, despachado, en tránsito, entregado, novedad, devuelto— y lo consumen el panel y el modal. El campo era texto libre, así que en la base puede haber valores fuera del catálogo: `resolveShipmentStatus` devuelve la etiqueta cuando coincide y el valor crudo cuando no, y el modal ofrece ese valor heredado como opción extra para no borrar lo que escribió logística. El catálogo no migra datos.

**Dónde se asigna.** Solo desde Envíos. En Pedidos la acción es «Detalles de envío» y es de solo lectura: leer la guía y el estado. El `PUT` sigue siendo `PUT /api/orders/:id/shipment` con el permiso `orders.shipping.update` (rol `LOGISTICS`); el módulo de Envíos no duplica la escritura, solo lee. Las columnas de tienda de la tabla salen de `ShipmentStoreSync`, que es el resultado de sincronizar la guía con WooCommerce por `_wot_tracking_*`.

**Quién entra.** Quien tenga el permiso `shipments.read` (hoy `ADMIN`, `SUPERVISOR` y `LOGISTICS`). El panel tiene su propio permiso, en lugar de colgarse de `orders.read`: así se cierra este panel sin cerrar Pedidos. La ruta `/shipments`, el ítem del menú y `GET /api/shipments` exigen esa clave; el `POST` de novedades pide además `orders.shipping.update`, porque el decorador del método reemplaza al de la clase y no se suma.

**Novedades.** El envío tiene una bitácora propia: `ShipmentEvent` guarda el estado que tenía el envío al escribir y el texto de la novedad, con autor y fecha. Se escribe con `POST /api/shipments/:operationId/events` y pide `shipments.read` más `orders.shipping.update`, porque es una escritura sobre el envío. El envío no admite una novedad antes de existir —el comentario cuelga del `Shipment`, no de la operación— y en ese caso el endpoint responde 404 con el motivo; un envío en «Preparando» ya existe y admite novedades aunque todavía no tenga guía. Cambiar el estado sigue siendo cosa de asignar el envío: ese cambio dispara la sincronización con la tienda y abrir una segunda puerta dejaría la guía sin sincronizar.

**Rastreo de la transportadora.** El modal de Novedades pide en paralelo `GET /api/shipments/:operationId` (bitácora) y `GET /api/shipments/:operationId/tracking` (rastreo). Con Coordinadora el backend se autentica por OAuth `client_credentials` (`COORDINADORA_API_URL`, `COORDINADORA_CUSTOMER_KEY`, `COORDINADORA_CUSTOMER_SECRET`), reutiliza el token guardado en `integration_tokens` mientras siga vigente y consulta `POST /clientes-tracking/mio` con la guía del envío. Con FedEx usa su propio OAuth `client_credentials` (`FEDEX_API_URL`, `FEDEX_CLIENT_ID`, `FEDEX_CLIENT_SECRET`), con las credenciales en el cuerpo del formulario, y consulta `POST /track/v1/trackingnumbers` con `X-locale: es_CO`: los escaneos de la guía (`scanEvents`) son los eventos de la línea de tiempo con su `eventDescription`, las excepciones de entrega (`DE`) se muestran como novedades y una entrega confirmada (`DL`) se normaliza como «Entregado» para que el corte de estados finales funcione igual que con Coordinadora. El resultado se guarda como snapshot en `shipment_tracking` (una fila por envío, con la guía a la que corresponde): mientras el envío está en tránsito se vuelve a consultar solo si pasaron más de 5 minutos desde `checked_at`; en estado final (`Entregada`, `Devuelta`, `Rechazada`, `Cancelada`) se responde el snapshot sin llamar a la transportadora, salvo `?refresh=true`, que fuerza la consulta. Cada consulta exitosa actualiza `checked_at`, pero el snapshot y `changed_at` solo cambian cuando el estado o los eventos son distintos. Si la API falla y hay snapshot, se devuelve el último guardado con un aviso. El modal muestra transportadora, número de guía y el estado que devuelve la transportadora, la hora del último rastreo con un botón **Actualizar**, y una sola línea de tiempo con los `estado` y `novedad` de la API mezclados con la bitácora de logística, ordenados del más reciente al más antiguo. Una guía que la transportadora no reconoce (`403 BAD_MESSAGE` en Coordinadora, `TRACKING.TRACKINGNUMBER.NOTFOUND` en FedEx), una transportadora sin integración o un envío sin guía responden `available: false` con el motivo, conservan la bitácora y dejan el estado en el valor guardado en el CRM. Interrapidísimo queda pendiente: el enrutamiento por transportadora vive en `ShipmentsService.tracking`.

**Filtros.** Solo tres, los que logística usa de verdad: estado del catálogo, rango de fechas de creación y el buscador —orden, cliente, documento, guía, transportadora y cotización—. Las guías no tienen filtro propio: el contador «N sin guía» del encabezado es el atajo a esa cola y, al pulsarlo, se convierte en «Ver todos» para salir. Se descartaron los filtros por tienda y por transportadora: la fila es la operación, así que la tienda no es una dimensión de esta pantalla, y la transportadora se elige al asignar el envío, no al consultar la cola.

**Layout.** El panel reserva el alto disponible (`calc(100vh - 6rem)`) y la tabla cede lo que sobra, como Prospectos: sin eso la paginación quedaba fuera de la pantalla en ventanas estrechas.

**Comentarios.** El menú de acciones de la fila abre los comentarios de la operación, el mismo hilo que se ve en Pedidos; no hay una conversación separada para Envíos. Se leen con `orders.read` y se escriben con `orders.comments.create`.

**Alcance actual.** Listado, asignación de guía, notificación manual al cliente, bitácora de novedades, comentarios de la operación y reintento de sincronización.

## Puntos Colombia

El panel de Puntos Colombia permite buscar una factura de Siigo por su número, registrarla en el CRM y acumular los puntos del cliente en el programa. `ADMIN` siempre lo ve y lo opera. `COMMERCIAL` también lo ve y opera con `loyalty.read`, `loyalty.accrue` y `loyalty.redeem`: acumula, redime y hace pagos mixtos sobre sus propias facturas. Revocar, eliminar, conciliar y las facturas UAT quedan reservados a la administración. La bandera `PCO_ADMIN_ONLY` sigue siendo el interruptor del backend: con `true` cierra el panel a los no administradores aunque tengan los permisos.

La tabla mezcla acumulaciones, redenciones y pagos mixtos y se ordena por **cuándo se creó la fila**, de la más reciente a la más antigua. Así, una factura registrada hoy aparece arriba aunque su fecha de factura sea de otro día.

Cada usuario comercial configura su prefijo de facturación en Usuarios (`siigo_invoice_prefix`, por ejemplo `FV-1-`). El comercial solo escribe el número; el backend compone el nombre completo (`FV-1-` + `846` = `FV-1-846`) y comprueba que el `seller` que devuelve Siigo sea el suyo. Como varios comerciales pueden compartir `seller_id`, esa comprobación no alcanza para separarlos: la factura queda a nombre de la **cuenta del CRM** que la registró (`created_by_user_id`) y el listado, el registro y la asociación a una redención se filtran por ella. Compartir vendedor de Siigo no da acceso a las facturas del colega. El listado fuerza ese filtro al usuario de la sesión para un `COMMERCIAL` —aunque el navegador envíe otro `ownerId`— y también lo aplica el detalle por id; solo `ADMIN` ve todo el panel y la columna **Comercial** y el filtro por comercial. El prefijo se escribe con o sin el guion final (`FV-1` y `FV-1-` acaban igual); lo que no debe hacerse es dejar el prefijo sin guion en la base, porque la factura saldría `FV-1846`.

Además del prefijo, cada usuario lleva su **código de punto de venta** de Puntos Colombia (`pco_location_code`, por ejemplo `PDVBRA0001`). No es un dato de la empresa: cada usuario tiene el suyo y algunos lo comparten, así que vive en la ficha y no en el entorno. Es opcional al crear la cuenta; sin él el usuario no opera el programa y el panel le responde «tu usuario no está autorizado» antes de llamar al proveedor, en lugar de dejar que el proveedor rechace la petición con `POS_LOCATION_NOT_OF_PARTNER`.

Los puntos se calculan sobre el total original de la factura, sin redondear la cifra que se muestra: un peso por cada mil, con piso. `$110.999,99` son 110 puntos y `$999,99` son 0.

### Detalle de la factura

El nombre de la factura abre un detalle que muestra **solo lo que Siigo sabe de ella**: fecha, documento del cliente, comercial y total. El comercial es la cuenta del CRM que registró la factura —la misma persona que muestra la columna Comercial y que también puede haber elegido la acción **Acumular**—; el seller de Siigo se usa solo cuando la fila no tiene autor, porque varias cuentas comparten ese identificador. El estado de la acumulación, sus fechas, la aprobación y el diagnóstico no forman parte de esta vista: viven en la fila y en la acción **Acumular**.

Debajo va la lista de productos de la factura. Cada `code` de Siigo es un SKU y se cruza con `products.sku` para mostrar el nombre del producto del inventario; si el SKU no está importado, la línea se muestra igual con la descripción de Siigo, en formato de título (`CACHETERO MARLON` → `Cachetero Marlon`) y conservando las tallas y referencias con dígitos. La lista no lleva miniaturas ni marca las líneas como «sin inventario»: la factura y el inventario no tienen por qué coincidir y el aviso confundía al comercial. Al registrar la factura se guarda un **snapshot de sus líneas** en `points_invoices.items` —una factura emitida no cambia—, así que el detalle (`GET /api/points-colombia/invoices/:id`) ya no consulta Siigo en cada apertura; las facturas anteriores a la columna lo piden una vez en su primera apertura y quedan guardadas. Si Siigo no responde, la ficha sigue visible y el modal avisa que no se pudieron cargar, con un botón para reintentar. Una factura UAT no existe en Siigo, así que solo muestra su ficha y una nota que lo explica.

### Errores del proveedor

El comercial ve un mensaje corto —«El cliente no está registrado en Puntos Colombia.»— porque es lo que necesita para atender al cliente. Cuando el fallo viene de un rechazo del proveedor, ese mensaje ni siquiera reproduce su texto: se reduce a una frase según el estado —«No se pudo acumular los puntos.», «No se pudo confirmar la redención.»—. El texto técnico del proveedor se sigue guardando en la fila, junto con su `resultCode`, y es lo que alimenta el diagnóstico; sin él, distinguir dos motivos bajo el mismo código sería imposible.

El administrador ve además el **diagnóstico**: servicio, estado HTTP, código del proveedor, causa y acción recomendada.

El catálogo vive en `packages/shared/src/puntos-colombia-errors.ts` y sale del documento de errores del programa; cubre las 55 filas. La traducción no basta por código: `COMMON_BUSINESS_ERROR` agrupa motivos muy distintos —monto mínimo, límite diario, cuenta corporativa, autoacumulación, segmento del cliente—, así que el resolver filtra además por un fragmento del mensaje original. Cuando el código aparece en varios servicios con la misma causa —el error de punto de venta lo documenta la consulta de cuenta y lo termina mostrando la acumulación— se usa esa explicación. Si nada coincide, devuelve `null` y el panel conserva el código crudo: inventar una causa sería peor que mostrarla sin traducir.

El diagnóstico viaja como `diagnosis` en la acumulación y la redención, y como `revocationDiagnosis` en sus anulaciones. El backend solo lo serializa cuando quien consulta es `ADMIN`; para el resto de roles el campo llega en `null`.

Puntos Colombia devuelve un código de verificación inválido como **401** con `resultCode: UNAUTHORIZED_VERIFICATION_CODE_NOT_VALID`, el mismo estado que usa para credenciales. El CRM lo distingue por el `resultCode`: no renueva el token ni reintenta la operación, retira el intento del panel con el mensaje «El código OTP no es válido» y permite pedir un código nuevo y reintentar, en vez de bloquearlo como «Por verificar» o dejar una fila fallida.

### Variables de entorno

```dotenv
PCO_BASE_URL=https://apinp.puntoscolombia.com
PCO_CLIENT_ID=
PCO_CLIENT_SECRET=
PCO_PARTNER_CODE=901647454
PCO_CA_CHANNEL=V
PCO_REMOTE_IPV4=
PCO_TERMINAL_ID=PCAliados-01
PCO_CASHIER_ID=Yohander-01
PCO_ADMIN_ONLY=true
PCO_UAT_ENABLED=true
PCO_MIXED_POINTS_MODE=SEND
PCO_MIXED_PAYMENT_METHOD_CODE=UN
```

`PCO_CLIENT_ID` y `PCO_CLIENT_SECRET` son secretos y viven solo en el servidor. La tokenización envía el secreto en la URL, así que `integration-http` la registra como confidencial: guarda el origen y la ruta en `integration_logs`, nunca la cadena de consulta ni el cuerpo de la respuesta, que contiene el token. `PCO_REMOTE_IPV4` es informativo. `PCO_ADMIN_ONLY` cierra el panel a los no administradores aunque tengan los permisos; ausente equivale a `true`. `PCO_UAT_ENABLED` controla las facturas de prueba y también equivale a `true` cuando falta. `PCO_MIXED_POINTS_MODE` y `PCO_MIXED_PAYMENT_METHOD_CODE` permiten ajustar el pago mixto sin desplegar código; `SEND` y `UN` se validaron en UAT el 2026-11-23 y `ZERO` sigue pendiente (ver más abajo).

### Facturas de prueba

En UAT no hay facturas de Siigo con los datos que el proveedor tiene cargados, así que el panel permite crearlas a mano: **Agregar factura → Factura de prueba**. El botón **Factura UAT**, junto a _Agregar factura_, abre un formulario propio que pide nombre, fecha, documento del cliente, tipo de documento y total; los puntos se calculan al guardar con la misma regla de siempre y la factura nace `PENDING` con el chip `UAT`.

Los puntos se pueden escribir con separador de miles (`250.000`), coma decimal (`250,50`) o el número limpio (`250000`).

Estas facturas nunca se confunden con una real: se guardan como `UAT_SEED` y sin `siigoInvoiceId`. Se pueden eliminar en **cualquier estado** —también completadas o por verificar—, porque existen para ensayar y hay que poder retirarlas al terminar; una factura real solo se borra mientras siga pendiente o fallida y sin intentos acreditados. La creación exige el permiso `loyalty.uat` y se cierra con `PCO_UAT_ENABLED=false`, que es el valor que trae `.env.production.example`: cuando el CRM apunte al ambiente real del proveedor nadie debe poder meter facturas inventadas en un historial de producción.

### Ensayo en UAT

El seed crea cuatro facturas marcadas `UAT_SEED` y no se ejecuta con `NODE_ENV=production`. Los documentos existen en el ambiente UAT del proveedor:

| Factura    | Documento     | Total         | Puntos |
| ---------- | ------------- | ------------- | ------ |
| `FV-1-001` | 1011237866 CC | `$110.000`    | 110    |
| `FV-1-002` | 1011237867 CC | `$110.999,99` | 110    |
| `FV-1-003` | 1011237868 CE | `$250.000`    | 250    |

Por acuerdo con el programa, la acumulación y la redención solo operan con **cédula de ciudadanía** (`2`) y **cédula de extranjería** (`3`): el NIT (`5`) ya no se ofrece en el selector ni lo acepta el esquema, así que una factura a nombre de una empresa no se puede operar.

Para probar el flujo completo sin consumir una factura real: abrir `FV-1-002`, pulsar **Acumular**, consultar `1011237867` y confirmar. El resultado debe traer puntos acreditados, saldo y equivalente en dinero. Después, **Revocar** sobre esa misma factura devuelve los puntos al programa y deja la fila en `REVOCADO`.

`npm run test:points-colombia` cubre las reglas sin tocar la red: arranca un servidor del proveedor simulado y verifica el cálculo de puntos, la composición del prefijo, la propiedad de la factura, la revalidación de la cuenta, la unicidad del intento, el reintento único tras un `401`, el bloqueo de reintentos ante una respuesta ambigua y la anulación con sus dos identificadores.

### Anulación

Una factura acumulada muestra además la acción **Revocar**, que la anula en Puntos Colombia mediante `POST pos-management/v1/transactions/cancel`. El cuerpo lleva dos identificadores iguales salvo en la fecha: el `originalTransactionIdentifier` es el que quedó guardado al acumular, y el `transactionIdentifier` se genera en el momento de anular. La factura pasa a `REVOKING` mientras el proveedor responde y termina en `REVOKED`.

Anular es irreversible desde el CRM, así que va con su propio permiso (`loyalty.revoke`, hoy solo `ADMIN`) y una confirmación aparte. Un rechazo del proveedor —un `4xx` con `resultCode`— deja la anulación en `FAILED` y se puede repetir; un `5xx` o un tiempo de espera agotado la dejan en `UNVERIFIED` y la bloquean. En ninguno de los dos casos los puntos se dan por devueltos: la factura vuelve a `COMPLETED` y el error se guarda solo en el intento de anulación, porque un fallo al anular no deshace la acumulación.

### Eliminar una factura

Una factura que todavía no se operó en Puntos Colombia muestra la acción **Eliminar**, que la quita del panel con su historial (`DELETE /api/points-colombia/invoices/:id`). Sirve para deshacer un registro equivocado: sin ella, la tabla acumula facturas que nadie va a usar.

Solo aplica a los estados sin operación —`PENDING` y `FAILED`— y el bloqueo se comprueba en dos sitios: el estado de la factura y, dentro de una transacción, que no exista un intento `COMPLETED`, `PROCESSING` o `UNVERIFIED`. Una factura `COMPLETED` o `REVOKED` tiene puntos reales en el programa y su rastro no puede perderse; una `UNVERIFIED` necesita conciliarse antes. La condición viaja en el `where` del borrado, así que dos peticiones simultáneas no pueden borrar una factura que otra acaba de acumular.

Va con su propio permiso (`loyalty.delete`, hoy solo `ADMIN`), igual que la anulación: habilitar la acumulación a los comerciales no debe habilitar el borrado.

### Redención de puntos

Redimir es el camino inverso: el cliente paga una parte de su compra con puntos en el punto de venta de Siigo y el CRM descuenta ese saldo en el programa. El comercial pulsa **Redimir**, consulta al cliente por su documento, acuerda cuántos puntos quema —la pantalla convierte a pesos y al revés mientras se escribe—, pide el código y lo confirma con el cliente.

La conversión es la que el comercial hacía a mano en la calculadora: **un punto vale `$6`**. Para saber cuántos puntos hacen falta se divide el importe entre 6 y se redondea **hacia arriba** ($10.000 → 1667 puntos); los puntos se convierten a pesos multiplicando por 6, así que 1667 puntos son `$10.002`, que es lo que se aplica en la factura. La acumulación redondea al contrario —hacia abajo y un punto por cada mil pesos—, porque son dos operaciones distintas y no deben compartir fórmula. El proveedor no acepta redimir menos de **200 puntos**, y el saldo del cliente es el otro límite; ambos se validan en el modal antes de pedir el código y otra vez en el servidor antes de enviar la transacción.

La solicitud del código va a `POST Vinculacion/v1/accounts/me/beginidentityvalidation` con `otpActions` (`validate: false`, `redeem: true`) y la redención a `POST pos-management/v1/transactions/processredemption` con el PIN, `mainPointsRedeemed` y el `transactionIdentifier` que identifica la operación. **El proveedor devuelve el código en la respuesta**: el CRM lo descarta y lo enmascara en la bitácora (`otp`, `pin`, `otpCode`) igual que hace con las credenciales, porque guardarlo sería dejar el segundo factor en texto plano.

Una redención nace sin factura, porque el comercial factura después en Siigo: la fila muestra `—` en Factura y Fecha y el estado **Por facturar** (`PENDING_INVOICE`) hasta que alguien asocia la factura desde la propia fila. Los estados son `PROCESSING` mientras el proveedor responde, `PENDING_INVOICE` con los puntos ya quemados, `COMPLETED` cuando tiene factura, `UNVERIFIED` cuando el resultado quedó ambiguo (se conserva para conciliar) y `REVOKING`/`REVOKED` cuando se anula. Un rechazo definitivo —OTP inválido, validación de negocio— no deja fila: se retira del panel, el detalle queda en el log de integraciones y el comercial puede reintentar de inmediato; `FAILED` queda para las conciliaciones manuales que confirman que la operación no se aplicó. Se guarda en su propia tabla, `points_redemptions`, para no mezclar facturas acumuladas con operaciones que aún no tienen factura.

Va con el permiso `loyalty.redeem`, separado de `loyalty.accrue`: un error al redimir le quita puntos al cliente, no se los suma. `npm run test:points-redemption` cubre la consulta, que el código no quede en la bitácora, el saldo insuficiente, la cuenta inhabilitada, la redención correcta con su importe, el fallo ambiguo, el rechazo definitivo, la factura asociada y la anulación.

Como una redención ya no se puede repetir, cada fila tiene **Detalles**, el mismo histórico que la acumulación: aprobación, saldo resultante, método de autorización y, si se anuló, cuándo y con qué resultado.

El filtro de estados no replica la lista del modelo. Los dos estados que solo existen mientras el proveedor responde —`PROCESSING` en una acumulación o una redención, y `REVOKING` en cualquiera de las dos anulaciones— se ofrecen juntos como **En proceso**, porque en la práctica nadie filtra por uno solo y separados eran dos entradas que casi nunca devuelven nada. El resto sigue aparte a propósito, porque cada uno pide una acción distinta y agruparlos escondería trabajo: **Por facturar** hay que facturarlo, **Pendiente** acumularlo, **Fallido** reintentarlo y **Por verificar** conciliarlo con el proveedor.

### Anular una redención

Una redención se puede anular: los puntos vuelven a la cuenta del cliente. Se ofrece desde la propia fila con la acción **Revocar**, tanto en **Por facturar** como en **Completado**, porque el caso típico es la venta que se facturó mal y hay que devolver los puntos. Va con el permiso `loyalty.revoke`, el mismo de anular una acumulación: mueve el saldo en contra del cliente y no se puede deshacer desde el CRM.

Es el mismo endpoint que la anulación de la acumulación (`POST pos-management/v1/transactions/cancel`) y la misma forma de cuerpo: el `originalTransactionIdentifier` es el que quedó guardado al redimir y el `transactionIdentifier` se genera en el momento de anular, distinguido del original por la fecha. La redención pasa a `REVOKING` mientras el proveedor responde y termina en `REVOKED`.

**La factura asociada se conserva** como dato histórico: existe en Siigo y hay que corregirla allí, así que la fila sigue mostrando su número después de anular. Un rechazo del proveedor deja la anulación en `FAILED` y la redención vuelve a su estado anterior, de modo que se puede repetir; un `5xx` o un tiempo de espera agotado la dejan en `UNVERIFIED` y la bloquean, porque los puntos pudieron volver y reintentar a ciegas los devolvería dos veces. Una redención `FAILED` no se puede anular: nunca descontó puntos, así que no hay nada que devolver.

### Pago mixto

El **Pago mixto** es una operación adicional del panel: una sola transacción de Puntos Colombia en la que el cliente redime puntos y paga el resto en dinero. No se simula con `processredemption` + `processsale`: el CRM llama una única vez a `POST pos-management/v1/transactions/processpurchaseandredemption`. El comercial escribe el total de la venta y cuántos puntos (o pesos) se redimen; el CRM calcula la parte en dinero (`total − puntos × $6`) y la estimación de acumulación sobre esa parte (`$1.000 = 1 punto`, con piso), revalida la cuenta (`allowRedemption` y `allowAccrual`), el saldo y el mínimo de 200 puntos antes de enviar, y bloquea el envío si el documento ya tiene un pago mixto en curso o por verificar.

La fila se guarda en `points_redemptions` con `type = MIXED` y nace **Por facturar**, igual que una redención: se factura después en Siigo y se asocia desde la propia fila. La columna **Tipo** muestra «Pago Mixto» y el resto de columnas no cambia. Los puntos redimidos y los acumulados se conservan por separado (`points_redeemed` y `points_earned`) y la columna **Puntos** muestra las dos cifras —no se netean—. Asociar la factura exige que su total coincida con el total del pago mixto y que no esté ya asociada a otro movimiento ni registrada para acumular; una factura usada en un pago mixto bloquea después una acumulación normal. Revocar reutiliza la anulación de la redención con el identificador original. Un rechazo definitivo del proveedor —OTP inválido, validación de negocio— **no deja fila**: el intento se retira del panel y su detalle queda en el log de integraciones; solo un resultado ambiguo conserva la fila «Por verificar» para conciliarla.

**Verificado en UAT (2026-11-23):** con `PCO_MIXED_POINTS_MODE=SEND` y `PCO_MIXED_PAYMENT_METHOD_CODE=UN`, una operación mixta descontó y acumuló los puntos esperados, y `cancel` revirtió los dos efectos. **Sigue pendiente:** la modalidad `ZERO` —el ejemplo del portal muestra ceros, pero es un ejemplo estático—, otros códigos de medio de pago y el significado exacto de `totalCashRedeemed`, que hoy se envía como el valor en pesos de la redención. La API de Siigo que consulta el CRM no expone el desglose de medios de pago, así que solo se valida el total de la factura. Esto no constituye la certificación formal del proveedor. `npm run test:points-mixed` cubre la operación contra un proveedor simulado: validaciones previas, una sola llamada, fila «Pago Mixto», bloqueos de doble envío y resultado ambiguo, asociación con total exacto, revocación y bloqueo de la acumulación duplicada.

### Eliminar una redención

Una redención resuelta no ofrece ninguna acción, así que sin borrado se queda en la tabla para siempre. La fila tiene **Eliminar**, aparte del resto de acciones, para limpiar las operaciones de prueba que se hacen en UAT. Va con el permiso `loyalty.delete`, el mismo del borrado de facturas: el efecto es el mismo —el registro y su historial desaparecen— y no puede depender de quien tenga habilitado redimir.

No habla con el proveedor: la redención ya está resuelta y lo que se borra es el registro local. **Los puntos no se devuelven al cliente**; para eso hay que revocar la redención antes de eliminarla, y el diálogo de confirmación lo dice.

Lo que todavía puede necesitar conciliación no se borra: un intento `PROCESSING` o `UNVERIFIED`, o una anulación en el mismo estado, son la única prueba de lo que pasó con los puntos del cliente. Igual que en las facturas, la condición viaja en el `where` del `deleteMany`, así que una anulación que empiece en paralelo no se borra a mitad de camino, y un comercial solo puede borrar las redenciones que hizo él. `npm run test:points-redemption` cubre el borrado de una redención resuelta, el bloqueo de lo que sigue por conciliar y el rechazo de la redención de un colega.

### Intentos ambiguos

El identificador de transacción se persiste **antes** del `POST`, de modo que se reutiliza si el proceso se interrumpe. Un `5xx` o un tiempo de espera agotado dejan la factura en `UNVERIFIED`: el proveedor pudo haber acumulado, así que el panel bloquea el reintento en lugar de arriesgar una doble acumulación. La reconciliación manual de esos casos sigue pendiente de definir con el proveedor para la certificación.

## Sistema visual

El panel utiliza HeroUI, Inter y Gravity UI Icons. Las superficies administrativas deben ser planas: no utilizar degradados en fondos ni componentes.

## Scripts

```bash
npm run dev
npm run dev:web
npm run dev:api
npm run build
npm run start
npm run lint
npm run typecheck
npm run format:check
npm run test:auth
npm run test:users
npm run test:products
npm run test:integrations
npm run test:siigo-token
npm run test:product-link
npm run test:product-refresh
npm run test:product-import
npm run test:prospects:import
npm run test:n8n
npm run test:realtime
npm run test:notifications
npm run test:points-colombia
npm run test:marketing
npm run test:security
npm run test:exposure
npm run test:smoke
npm run check:release
npm run check:siigo-auth
```

Los scripts `prisma:*` administran el esquema, el cliente, las migraciones y el seed de Prisma.

## Hardening de V1

La API limita cada origen a 300 solicitudes por minuto y Better Auth aplica límites más estrictos al login y al envío/verificación de OTP. Las cookies de sesión son `HttpOnly`, `SameSite=Lax` y, en producción, `Secure`. Las sesiones vencen después de 2 horas sin actividad y tienen una duración absoluta máxima de 8 horas; el frontend avisa dos minutos antes del cierre por inactividad y sincroniza la actividad entre pestañas. CORS y Socket.IO aceptan únicamente `FRONTEND_URL`; las respuestas HTTP incorporan cabeceras defensivas y los errores no controlados no exponen trazas, consultas, rutas internas ni configuración.

El arranque valida con Zod la configuración esencial. En producción exige HTTPS, un secreto de autenticación de al menos 32 caracteres, SMTP completo y una credencial real de Turnstile; las credenciales de prueba son rechazadas. `TRUST_PROXY` debe permanecer en `false` salvo que la API esté detrás de un proxy inverso confiable que reemplace las cabeceras del cliente.

`npm run test:security` comprueba la política CORS, las cabeceras, el formato seguro de errores, que `.env` esté ignorado y que ningún valor secreto configurado aparezca en el código o bundle frontend. Debe ejecutarse después del build para inspeccionar `apps/web/dist`.

La auditoría de dependencias actualizó Nodemailer a la versión corregida. Prisma 7.10.0 aún fija `mariadb@3.4.5` y utiliza `deepmerge-ts@7.1.5`; npm reporta avisos sin actualización estable compatible del adaptador/CLI. El primero queda limitado a la conexión de base de datos definida por el servidor y el segundo al tooling de Prisma, sin entrada HTTP. Deben actualizarse tan pronto Prisma publique una versión estable corregida.

## Producción

El despliegue utiliza un único proceso NestJS que sirve la API, Socket.IO y el bundle React compilado. La configuración exacta está en [Despliegue en xCloud](docs/xcloud.md).

```text
Node.js:        24.16.0
Build command:  npm ci && npm run build
Start command:  npm run start
Migraciones:    npm run prisma:migrate:deploy (automático en el despliegue)
Health check:   /api/health
```

El script de despliegue ejecuta las migraciones en cada publicación, así que se aplican solas y no queda un paso manual pendiente. Como se ejecutan de forma automática, la revisión de los archivos nuevos de `prisma/migrations` ocurre antes de integrar el cambio, no durante el despliegue.

Las migraciones siguen sin formar parte del comando de arranque y ningún secreto se almacena en Git. El despliegue automático continúa desautorizado hasta que sea solicitado expresamente.
