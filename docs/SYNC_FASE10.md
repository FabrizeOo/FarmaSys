# Fase 10 — Diseño de sincronización con Supabase (v2, tras la revisión adversarial de Codex)

Implementa PLAN.md §1.2–1.4: operaciones de negocio, outbox, `sync_push`, `change_log`, RLS sin escritura directa.

## 0. Modelo de amenaza
- Las PCs **enroladas** ejecutan la app genuina. El servidor no reejecuta toda la lógica de negocio (sería duplicar la app en SQL),
  pero sí impide lo que daría poder a una PC alterada: escribir otra sucursal, cambiar roles/permisos/PIN/precios sin el permiso
  del autor, fabricar lotes, usar series ajenas, reescribir filas de solo inserción o leer datos sin permiso.
- Riesgo residual aceptado (PENDIENTES): quien controla Windows en una PC enrolada puede alterar su base local y su kardex.
- Una persona con la clave pública y un JWT de usuario **no** puede llamar a `sync_push`/`sync_pull`: exigen el JWT de una terminal.

## 1. Captura local de operaciones
- **Una llamada IPC = una operación**. Antes de ejecutar el handler se registra el sobre en `sync_envelope`
  (op_id UUIDv7, tipo = canal, autor, terminal, fecha). Un `AsyncLocalStorage` lleva el op_id durante toda la llamada.
- **Triggers** `AFTER INSERT/UPDATE` en cada tabla sincronizable guardan en `sync_capture` la **foto completa** de la fila
  (`json_object(...)` generado) con `fs_current_op()`, en la misma transacción que el cambio de negocio: un savepoint revertido
  revierte también su captura; un corte de luz deja sobre + capturas consistentes.
- Al terminar la llamada (éxito o error) se empaqueta: capturas del op (última foto por tabla+id) → `outbox` (payload, hash).
  Un sobre sin capturas se descarta. Al arrancar, los sobres que quedaron (corte) se empaquetan igual, con su tipo y autor originales.
- Escrituras fuera de una llamada IPC (temporizadores) usan una operación explícita del tipo correspondiente
  (`sistema.einvoice`, `sistema.auditoria`) con tablas permitidas acotadas.
- Pull y semilla de datos de prueba: `fs_capture_on()` = falso.
- El HMAC no hace falta: el transporte es la cuenta de la terminal (ver §5). El hash identifica el contenido (idempotencia).

## 2. Esquema en Postgres
- Generado desde Drizzle (`tests/unit/supabase-schema.test.ts`). Ids `text`, céntimos `bigint`, booleanos, `jsonb`.
- Sin claves foráneas entre tablas de negocio (llegan en cualquier orden). El servidor valida sucursal de filas existentes.
- `private` (sin GRANT): `org`, `terminals_auth`, `series_owners`, `sync_ops`, `op_types`, `column_guards`, `table_rules`,
  `reversal_claims`. `public.change_log` con RLS y sin GRANT (solo se lee por `sync_pull`).

## 3. `sync_push(p_ops jsonb)` — SECURITY DEFINER, `search_path = ''`, solo para JWT de terminal
Por cada operación, en su bloque con `EXCEPTION`:
1. Terminal = `auth.jwt()->'app_metadata'->>'terminal_id'`, activa. Sucursal = la de la terminal.
2. Idempotencia por `op_id` + hash.
3. Tipo de operación registrado (`private.op_types`): permiso requerido, tablas permitidas, tipos de movimiento de kardex permitidos.
4. Autor = perfil existente con ese permiso según el servidor (si fue desactivado después, se acepta y queda en revisión).
5. Por fila: tabla permitida; `branch_id` = sucursal de la terminal (nulo solo en tablas globales); la fila existente no cambia
   de sucursal; **solo inserción** → idéntica o nueva; **mutable** → upsert por orden de llegada, sin revivir borrados lógicos;
   **guardias por columna** (`private.column_guards`): roles, permisos, `role_id`, `active`, `auth_user_id`, `pin_hash`,
   precios → el autor necesita el permiso; `auth_user_id` nunca lo fija una PC.
   Lotes: el id debe ser el UUID v5 de (producto, código normalizado, vencimiento). Ventas nuevas: serie propia de la terminal.
   `document_series.next_number` nunca baja.
6. Invariantes: venta = suma de líneas; pagos ≥ total (salvo NC); movimientos con tipos permitidos para la operación.
7. Cada fila escrita → `change_log` con su alcance de lectura; `pg_advisory_xact_lock` antes de asignar `seq`.

## 4. `sync_pull(p_scope, p_cursor, p_limit)` — solo JWT de terminal
- Alcances con cursor propio: `general`, `compras` (`compras.ver`), `costos` (`costos.ver`), `auditoria` (`auditoria.ver`).
  La terminal pide los alcances del usuario que está usando la PC; si nunca entra alguien con costos, nunca baja costos.
- **El servidor siempre gana en la descarga**: si una fila tiene un cambio local aún no confirmado, igual se aplica la versión
  del servidor; el cambio local sube después, gana por llegada y vuelve a bajar. No se omite nada y el cursor nunca salta filas.
- El cliente aplica la página y avanza el cursor en la misma transacción, con la captura desactivada; recalcula saldos de lotes.

## 5. Identidades
- **Terminal**: cuenta de máquina en Supabase Auth creada por la Edge Function `enroll-terminal` (la llama un administrador con su
  sesión). `app_metadata = { terminal_id, branch_id, kind: 'terminal' }`. Correo sintético, contraseña aleatoria guardada con
  `safeStorage`. La misma función reserva series exclusivas (`private.series_owners`) y las devuelve.
- **Personas**: cuenta Auth con correo sintético `<usuario>@<ruc>.farmasys.invalid` (no exige correo real), creada/desactivada
  por la Edge Function `admin-users`. Sirve para enrolar PCs, administrar y el dashboard remoto.
- **Arranque**: Edge Function `bootstrap` con un código de un solo uso guardado como secreto de la función (GUIA_SUPABASE.md).
  Crea la organización, la cuenta del dueño (vinculada a su perfil local), enrola la primera PC con las series que ya usa y
  devuelve sus credenciales. Luego la PC sube la **carga inicial** completa (operaciones `nube.importar`, solo aceptadas de esa
  PC mientras la organización está `inicializando`), y `finish_bootstrap()` la activa. Reanudable e idempotente.
- **Segunda PC**: el asistente ofrece "Unirse a una farmacia existente": URL + clave pública + usuario administrador →
  enrolar → descarga completa.

## 6. Autoridad de reversión
- Con la nube conectada, **una venta solo se anula en la PC que la emitió** (con o sin internet); el servidor rechaza una
  anulación de otra PC. Así dos PCs nunca anulan la misma venta ni devuelven stock o dinero dos veces (revisión Codex: un reclamo en
  línea no basta, porque la emisora podría anular sin internet al mismo tiempo).

## 7. Pendiente (PENDIENTES.md)
- Costo definitivo en el servidor (orden `seq`, stock negativo, ajustes de valoración): se mantiene el costo provisional.
- Validación de referencias entre sucursales y reejecución completa de reglas de negocio en el servidor.
