# FarmaSys — Plan general (v2, incorpora revisión adversarial de Codex)

> v1 → v2: el cambio de fondo es que **la sincronización deja de ser "upsert de filas" y pasa a ser
> "publicación de operaciones de negocio"** (outbox local → RPC atómica en Supabase → diario con
> secuencia serializada). Eso resuelve a la vez atomicidad, relojes, anulaciones, permisos y RLS.
> Detalle de cada objeción en REVISIONES_CODEX.md.

## 1. Decisiones de arquitectura

### 1.1 Datos y dinero
| Tema | Decisión |
|---|---|
| IDs | UUID v7 generado localmente |
| Dinero | `INTEGER` céntimos (SQLite) / `bigint` (Postgres). Costos unitarios con 4 decimales extra (`*_micro` = céntimos × 10 000). Módulo `money.ts`: redondeo half-up, prorrateo de descuentos por mayor residuo. Nunca float |
| IGV | Precios **con IGV incluido**. El descuento global se **prorratea a cada línea**; el impuesto se calcula sobre el importe final de la línea. Cada `sale_item` **congela**: afectación (gravado/exonerado/inafecto + código SUNAT), tasa IGV, base, IGV, descuento asignado, total. La emisión y las notas de crédito usan solo esos snapshots, nunca el producto actual |
| Cantidades | `INTEGER` en unidad base (tableta, ml). Unidades de venta = factor de conversión + precio propio |
| Lotes | **Identidad global** (no por sucursal): `UUID v5(product_id, código_lote_normalizado, vencimiento)` → 2 PCs que registran el mismo lote offline producen el mismo id. Normalización: mayúsculas, sin espacios/guiones. Corregir un vencimiento = lote nuevo + movimientos de reclasificación (no se edita la identidad). Las existencias son por (sucursal, lote) |
| Stock | Libro mayor append-only `inventory_movements`. `stock_balances` = caché recalculable. Nunca se edita stock |
| FEFO | Transacción SQLite corta en main: lotes no vencidos (fecha Lima) por vencimiento asc. `sale_item_lots` registra qué lote salió |
| Costo | **Costo provisional** en la PC al vender (promedio local). **Costo definitivo** lo asigna el servidor recorriendo los movimientos en el orden serializado del diario (`seq`), con promedio ponderado perpetuo por (sucursal, producto). Si una compra llega tarde, el servidor genera un **ajuste de valoración** explícito en vez de reescribir el pasado. Reportes de utilidad usan el definitivo cuando existe y marcan los provisionales. Invariante probado: inventario valorizado inicial + compras − costo de ventas ± ajustes = inventario valorizado final |
| Ventas | Inmutables. Anulación y devolución son **eventos** (`sale_voids`, `sale_returns`) que referencian la venta; el estado de la venta es derivado. `UNIQUE(sale_id)` en anulaciones |

### 1.2 Sincronización (rediseñada)
| Tema | Decisión |
|---|---|
| Unidad de sync | **Operación de negocio** (`venta.registrar`, `venta.anular`, `compra.confirmar`, `producto.guardar`, `ajuste.registrar`, `caja.cerrar`...). Al confirmarse localmente, la misma transacción SQLite escribe sus filas + una entrada en `outbox` con el payload completo. Pendientes = filas de outbox no confirmadas (no se comparan horas) |
| Push | RPC `sync_push(ops)` en Postgres (`SECURITY DEFINER`, `search_path=''`). Cada op se aplica en su propia transacción, de forma **idempotente** por `op_id` (si el id existe con el mismo hash → OK; con hash distinto → rechazo). Valida: usuario, terminal enrolada, sucursal, permiso por tipo de op, referencias, cantidades y que totales cuadren |
| Escritura en la nube | `authenticated` solo tiene **SELECT** (con RLS) en las tablas. **No tiene INSERT/UPDATE/DELETE**: toda escritura pasa por `sync_push` o por Edge Functions. Un cliente modificado con la anon key + JWT no puede escribir filas arbitrarias |
| Pull | Tabla `change_log(seq bigint, entity, entity_id, branch_id, scope, payload)`. `sync_push` toma `pg_advisory_xact_lock` global antes de asignar `seq` → el orden de `seq` = orden de commit (volumen de una farmacia lo permite). Pull: `seq > cursor ORDER BY seq LIMIT 500`; la página se aplica y el cursor avanza **en la misma transacción local** |
| Realtime | Solo como "despertador": avisa que hay cambios y dispara un pull; nunca se aplica el payload de Realtime directamente |
| Conflictos (catálogos) | "Última escritura gana" según **orden de llegada al servidor** (`seq`), no según el reloj de la PC. Cada entidad tiene `version` asignada por servidor. Borrados lógicos son tombstones: una edición vieja no resucita un registro borrado (solo una op explícita `restaurar`) |
| Relojes | `occurred_at` (hora local) solo es dato de negocio/reporte. El servidor guarda además `received_at`. Si la PC difiere > 5 min de la hora del servidor, se avisa en la barra de estado |
| Anulaciones/devoluciones offline | Sin internet, **solo la PC que emitió la venta** puede anularla o devolverla (autoridad de reversión). Desde otra PC se exige conexión. Devoluciones parciales: límite acumulado por `sale_item_lot`, validado local y en servidor |
| Sobreventa entre PCs | Ver §5 (decisión propuesta, requiere tu OK) |
| Hilos | SQLite en modo WAL. Ventas y IPC en main con transacciones cortas. Aplicar pulls grandes, recalcular saldos/kardex, reportes y respaldos corren en un **worker_thread** con su propia conexión, por bloques. Test de latencia: buscar + cobrar < 150 ms mientras se aplica un pull de 50 000 filas |

### 1.3 Seguridad, roles y aprobaciones
| Tema | Decisión |
|---|---|
| Electron | `contextIsolation`, `sandbox`, sin `nodeIntegration`. `window.api` tipado; cada canal valida con Zod y verifica permiso en main |
| Terminales | Cada PC se **enrola** (Edge Function `terminal-enroll`, solo admin): recibe `terminal_id`, serie(s) propias y un secreto de terminal guardado con `safeStorage`. Cada op del outbox lleva HMAC-SHA256 del payload con ese secreto; `sync_push` lo verifica (pgcrypto). Así el servidor distingue "app genuina en PC enrolada" de una llamada REST armada a mano |
| Costos ocultos | Costos y utilidades viven en **tablas separadas** (`movement_costs`, `sale_item_costs`, `purchase_item_costs`) con RLS que exige el permiso `costos.ver`. Se descargan con un cursor propio **solo cuando inicia sesión alguien con ese permiso**, así una PC de caja normalmente ni los tiene. Los handlers IPC filtran por permiso. Riesgo residual (archivo SQLite local legible por quien controla Windows) → PENDIENTES |
| Aprobaciones con PIN | Tabla `approvals` (operación, hash del contenido, aprobador, método, estado). **Online**: el PIN se verifica en el servidor (RPC) → `verificada`. **Offline**: se verifica contra el hash argon2 local → `offline_sin_verificar`; el servidor la acepta pero la pone en la **cola de revisión del supervisor** (visible en el dashboard). Ver §5 |
| Login offline | Hash argon2 local + rol/permisos en caché, con **vigencia configurable (por defecto 7 días)** sin revalidar online. Al reconectar, revocaciones/cambios de rol se aplican de inmediato y las ops hechas por un usuario ya revocado van a la cola de revisión (auditadas, no borradas). 5 intentos → bloqueo; cierre por inactividad |
| Supabase | RLS en todas las tablas. GRANT SELECT explícito a `authenticated`; GRANT EXECUTE solo a las RPC necesarias; **nada a `anon`**. Helpers `app.current_branch_ids()`, `app.has_permission(text)` (`SECURITY DEFINER`, `STABLE`, `search_path=''`). `profiles.pin_hash` y secretos de terminal en tablas sin GRANT al cliente (el hash del PIN llega a las PCs vía el payload del change_log, filtrado por sucursal). Tests SQL (pgTAP) que prueban acceso directo con el JWT de cada rol |
| Claves | Solo anon/publishable key en la app (cifrada con `safeStorage`). `service_role` solo en Edge Functions y en secretos de GitHub Actions |

### 1.4 Correlativos y facturación electrónica
| Tema | Decisión |
|---|---|
| Series | **Serie propia por terminal** (B001 PC1, B002 PC2...), registrada en el servidor (`document_series.owner_terminal_id`, `UNIQUE(ruc, tipo, serie, numero)` en Postgres) |
| Restauración / clonación | Al restaurar un respaldo o detectar otra máquina (huella de hardware distinta), la terminal queda en estado **"requiere reprovisión"**: no emite comprobantes hasta que (a) online: el servidor confirma el último número y/o asigna serie nueva, o (b) offline: el admin asigna una serie nueva con PIN. Test: restaurar respaldo viejo después de ventas no sincronizadas → no se repite ningún número |
| Emisión | Tabla servidor `einvoice_emissions` (clave documental completa + hash del contenido) con estado y **bloqueo de envío concurrente**. Ante resultado incierto (timeout, caída) el adapter primero **consulta el estado al proveedor** antes de reenviar. La aceptación se da por terminada solo cuando XML y CDR están guardados. Interfaz `EInvoiceProvider`: `emitir`, `consultar`, `anular/comunicarBaja`, `notaCredito`. `MockProvider` hasta tu elección |
| Archivos | XML y CDR en bucket privado de Storage **y** copia local en la PC emisora (entra en el respaldo local) |

### 1.5 Respaldos
- Local: `db.backup()` diario, últimos 30, + "Respaldar ahora" (incluye la carpeta de XML/CDR).
- Nube: workflow diario `pg_dump` + **descarga de objetos del bucket** con manifiesto y hashes, todo cifrado (age/GPG), retención de 30 días.
- Ensayo de restauración automatizado: base + archivos, y verifica que un comprobante histórico abre su XML/CDR.

## 2. Fases

1. **Base**: electron-vite + React + TS strict + Tailwind + shadcn/ui; layout, tema, indicador de sync; IPC tipado (Zod + permisos); better-sqlite3 (WAL) + Drizzle + migraciones; worker_thread para tareas pesadas; `money.ts`/`tax.ts` con tests.
2. **Esquema + semilla**: todas las tablas (incl. outbox, approvals, eventos de anulación/devolución, tablas de costos separadas); semilla con botón "Borrar datos de prueba".
3. **Usuarios, roles, auth, auditoría**: login online/offline con vigencia, permisos, PIN y aprobaciones, bloqueo, inactividad, asistente de primer arranque, enrolamiento de terminal (local, simulado hasta la fase 10).
4. **Productos e inventario**: catálogo, búsqueda FTS5, genéricos, Excel, historial de precios, lotes, FEFO, kardex, alertas, ajustes/bajas, toma física, transferencias.
5. **Compras y proveedores**: compras con lotes y bonificaciones, costo provisional, precio sugerido, alerta de vencimiento corto, sugerencia de pedido, cuentas por pagar.
6. **POS + impresión**: atajos, unidades, genéricos, receta/controlado, descuentos por rol, pago mixto, DNI/RUC, en espera, anulación/devolución (con autoridad de reversión), clientes, ESC/POS con QR + PDF A4.
7. **Caja**: sesión por terminal, ingresos/egresos, arqueo, reapertura con PIN, reportes.
8. **Dashboard**: tarjetas, gráficos, top 10, alertas, cola de revisión del supervisor, valor de inventario, filtros por rol.
9. **Reportes**: ventas, compras, kardex valorizado, vencidos/bajas, recetas, controlados, DIGEMID (configurable), registro de ventas.
10. **Supabase**: migraciones, RLS/GRANTs + pgTAP, `sync_push`/change_log, costo definitivo y ajustes de valoración, Edge Functions (`admin-users`, `terminal-enroll`, `verify-pin`), Storage, Realtime.
11. **Facturación electrónica**: 3 proveedores → tu elección → adapter real + `einvoice_emissions` + notas de crédito + beta/producción.
12. **Cierre**: respaldos y restauración, workflows, instalador NSIS, auto-update, documentación, checklist, revisión adversarial final.

Cada fase: typecheck + tests + arranque → `/codex:review` (+ adversarial en módulos de riesgo) → correcciones → commit → resumen.

## 3. Estructura de carpetas

```
Farmacia/
├─ CLAUDE.md PLAN.md DECISIONES.md PENDIENTES_NORMATIVOS.md REVISIONES_CODEX.md
├─ electron.vite.config.ts electron-builder.yml drizzle.config.ts vitest.config.ts
├─ resources/                       # ícono, plantillas Excel
├─ src/
│  ├─ shared/                       # puro y testeable: money, tax, units, validators (RUC/DNI),
│  │                                # dates (Lima), permissions, ipc/contract.ts, ops/ (esquemas de operaciones)
│  ├─ main/
│  │  ├─ index.ts window.ts security.ts
│  │  ├─ db/ (client, schema/, migrations/, seed/)
│  │  ├─ domains/<auth|users|audit|settings|products|inventory|purchases|sales|cash|customers|reports|dashboard|einvoice>/
│  │  ├─ services/ (sync/, outbox/, printing/, backup/, updater/, secure-store/, terminal/)
│  │  ├─ workers/ (heavy.worker.ts)
│  │  └─ ipc/registry.ts
│  ├─ preload/index.ts
│  └─ renderer/ (App, routes, components/ui, components/layout, features/<dominio>/, lib/)
├─ supabase/ (config.toml, migrations/, tests/ pgTAP, functions/admin-users, terminal-enroll, verify-pin, einvoice-send)
├─ tests/ (unit/, integration/, e2e-sync/  ← simula 2 PCs con 2 SQLite + Postgres local)
└─ .github/workflows/ (ci, keepalive, db-backup, release)
```

## 4. Diagrama ER (núcleo)

Columnas comunes (omitidas): `id, branch_id, created_at, updated_at, deleted_at, synced_at` (+ `version`, `seq`, `received_at` en Postgres).

```mermaid
erDiagram
  branches ||--o{ terminals : tiene
  terminals ||--o{ document_series : "serie propia"
  roles ||--o{ role_permissions : define
  roles ||--o{ profiles : asigna
  profiles ||--o{ audit_log : genera
  profiles ||--o{ approvals : aprueba

  categories ||--o{ products : agrupa
  laboratories ||--o{ products : fabrica
  products ||--o{ product_barcodes : tiene
  products ||--o{ product_units : "se vende en"
  products ||--o{ price_history : registra
  products ||--o{ lots : "lote global"
  lots ||--o{ inventory_movements : mueve
  inventory_movements ||--o| movement_costs : "costo (privado)"
  lots ||--o{ stock_balances : "cache por sucursal"

  suppliers ||--o{ purchases : provee
  purchases ||--o{ purchase_items : contiene
  purchase_items ||--o| purchase_item_costs : "costo (privado)"
  purchase_items }o--|| lots : alimenta
  purchases ||--o| payables : genera
  payables ||--o{ payable_payments : abona

  terminals ||--o{ cash_sessions : abre
  cash_sessions ||--o{ cash_movements : "ingresos/egresos"
  cash_sessions ||--o{ cash_counts : arqueo
  cash_sessions ||--o{ sales : registra

  customers ||--o{ sales : compra
  sales ||--o{ sale_items : contiene
  sale_items ||--o| sale_item_costs : "costo (privado)"
  sale_items ||--o{ sale_item_lots : "FEFO"
  sale_item_lots }o--|| lots : descuenta
  sales ||--o{ sale_payments : "pago mixto"
  sales ||--o| sale_voids : "anulación (evento único)"
  sales ||--o{ sale_returns : "devoluciones"
  sale_returns ||--o{ sale_return_items : "por sale_item_lot"
  sales ||--o| prescriptions : receta
  prescriptions ||--o{ controlled_records : controlado
  sales ||--o| einvoice_emissions : "SUNAT"
  sale_voids ||--o| approvals : requiere
  sale_returns ||--o| einvoice_emissions : "nota de crédito"

  stock_counts ||--o{ stock_count_items : "toma física"
  transfers ||--o{ transfer_items : envía

  sale_items {
    uuid product_id
    uuid unit_id
    int qty_units
    int qty_base
    int unit_price_cents
    int discount_line_cents
    int discount_global_alloc_cents
    text tax_affectation
    text sunat_affectation_code
    int igv_rate_bp
    int base_cents
    int igv_cents
    int total_cents
  }
  lots {
    uuid product_id
    text lot_code_norm
    date expiry_date
  }
  inventory_movements {
    uuid lot_id
    text type
    int qty_base
    uuid op_id
    text ref_type
    uuid ref_id
    text reason
    uuid user_id
    uuid approval_id
    datetime occurred_at
  }
  movement_costs {
    uuid movement_id
    bigint unit_cost_micro_provisional
    bigint unit_cost_micro_final
  }
  approvals {
    text action
    text payload_hash
    uuid approver_id
    text method "pin_online|pin_offline"
    text status "verificada|offline_sin_verificar|revisada|rechazada"
    uuid reviewed_by
  }
  einvoice_emissions {
    text doc_key "ruc-tipo-serie-numero"
    text content_hash
    text status "pendiente|enviando|incierto|aceptado|rechazado|anulado"
    int attempts
    text xml_path
    text cdr_path
  }
```

Solo local: `outbox` (op_id, tipo, payload, hmac, estado, intentos), `sync_cursors` (por scope), `local_credentials` (hash argon2 + vigencia), `held_sales`, `terminal_state` (huella, estado de reprovisión), `backups_log`.
Solo servidor: `change_log`, `applied_ops`, `terminal_secrets`, `cost_valuation_adjustments`.

## 5. Decisiones que necesitan tu OK

1. **Aprobaciones con PIN sin internet.** Un PIN de 4-6 dígitos no puede firmar nada que el servidor verifique después: se puede adivinar por fuerza bruta. **Mi propuesta:** aceptar la operación offline, marcarla como "aprobación sin verificar" y llevarla a una cola de revisión del supervisor, además de la firma HMAC de la terminal enrolada. La alternativa es exigir internet para anular, ajustar stock o reabrir caja. Eso es más seguro, pero rompe parte del local-first.
2. **Sobreventa entre 2 PCs sin internet.** Codex propone cupos de stock por terminal. **Mi propuesta:** no bloquear la venta, porque si el cajero tiene la caja en la mano, físicamente existe y el saldo negativo indica un error de registro (compra no ingresada, lote equivocado). En lugar de un ajuste silencioso se genera una **"discrepancia de stock"**. La resuelve el QF o el almacenero reasignando el lote o con una toma física, y queda auditada. Los cupos agregan mucha complejidad para un caso raro en una farmacia de 1-3 PCs.

## 6. Riesgos residuales (irán a PENDIENTES.md)
- El archivo SQLite local es legible por quien controla la cuenta de Windows de la PC (los costos solo están ahí si alguien con permiso inició sesión). Mitigación: cuenta de Windows sin privilegios para el cajero.
- Plan gratuito de Supabase: 500 MB y pausa a los 7 días → keep-alive, retención del change_log (compactación > 90 días) y monitoreo de tamaño.
