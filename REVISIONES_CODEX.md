# Registro de revisiones de Codex

Formato por entrada: fecha · fase · tipo · hallazgos (severidad) · corregido · rechazado y por qué.

---

## 2026-11-13 · Fase 0 (plan) · Revisión adversarial del plan y esquema

Modelo: gpt-6.1-sol (el primer intento con gpt-5.5 falló: modelo no soportado con login de ChatGPT).
Veredicto de Codex: **needs-attention**. 16 hallazgos: 11 CRÍTICOS, 5 IMPORTANTES.

| # | Severidad | Hallazgo | Resolución |
|---|---|---|---|
| 1 | CRÍTICO | RLS no oculta columnas de costo al cajero (vía REST) | Corregido: costos en tablas separadas con permiso `costos.ver` y cursor de descarga propio |
| 2 | CRÍTICO | Aprobación por PIN no verificable por el servidor | Corregido parcialmente: PIN verificado en servidor si hay internet; HMAC de terminal enrolada; las aprobaciones offline van a la cola de revisión del supervisor. **Justificación:** un PIN de baja entropía no puede ser prueba criptográfica offline. Decisión elevada al usuario (PLAN §5.1) |
| 3 | CRÍTICO | Sync por filas no es atómico | Corregido: outbox de operaciones + RPC `sync_push` atómica e idempotente |
| 4 | CRÍTICO | Cursor por timestamp pierde commits tardíos | Corregido: `change_log.seq` asignado bajo advisory lock global (orden de seq = orden de commit) |
| 5 | CRÍTICO | LWW/pendientes dependen del reloj local | Corregido: pendientes = outbox; LWW por orden de llegada al servidor + `version`; tombstones |
| 6 | CRÍTICO | La anulación contradice insert-only | Corregido: anulación/devolución como eventos; estado derivado |
| 7 | CRÍTICO | Doble anulación offline duplica stock | Corregido: autoridad de reversión offline = terminal emisora; `UNIQUE(sale_id)`; límite acumulado de devoluciones |
| 8 | CRÍTICO | Restaurar un respaldo reutiliza correlativos | Corregido: estado "requiere reprovisión" + serie registrada en servidor + test |
| 9 | CRÍTICO | Resultado incierto del PSE puede duplicar el envío | Corregido: `einvoice_emissions` en servidor con bloqueo, consulta previa al proveedor y hash del contenido |
| 10 | CRÍTICO | Kardex recalculado vs costo congelado | Corregido: costo provisional/definitivo, orden por `seq`, ajustes de valoración explícitos + invariante probado |
| 11 | CRÍTICO | No se congela la afectación tributaria por línea | Corregido: snapshot tributario completo por línea + descuento global prorrateado |
| 12 | IMPORTANTE | Identidad del lote vs sucursal | Corregido: lote con identidad global; existencias por (sucursal, lote) |
| 13 | IMPORTANTE | El ajuste no resuelve la sobreventa | Corregido parcialmente: "discrepancia de stock" auditada en vez de ajuste silencioso. **Rechazados los cupos por terminal** (complejidad alta, caso raro; el stock físico es la verdad). Elevado al usuario (PLAN §5.2) |
| 14 | IMPORTANTE | Permisos offline sobreviven a la revocación | Corregido: vigencia offline de 7 días (configurable), revocación al reconectar, cola de revisión |
| 15 | IMPORTANTE | Respaldos sin XML/CDR | Corregido: respaldo de objetos de Storage + copia local + ensayo de restauración |
| 16 | IMPORTANTE | Recalcular bloquea el main/POS | Corregido: WAL + worker_thread + test de latencia del POS |

Corregidos: 14 · Corregidos parcialmente con justificación: 2 · Rechazados: 0.

---

## 2026-11-13 · Fase 1 (base) · Tests independientes + revisión de código

**Tests escritos por Codex** (`tests/unit/{money,tax,dates}`, `tests/integration/{migrate,ipc-dispatch}`): 189 casos, con propiedades de 500 casos aleatorios. Encontraron 5 bugs en código de Claude:

| # | Severidad | Hallazgo | Resolución |
|---|---|---|---|
| T1 | CRÍTICO | `sumCents` perdía precisión en una suma intermedia que desborda (`[MAX, 2, -2]`) sin avisar | Corregido: `addCents` verifica cada suma parcial |
| T2 | CRÍTICO | `computeSale` podía devolver totales fuera del rango seguro | Corregido: todas las sumas usan `sumCents` |
| T3 | CRÍTICO | `computeChange` podía devolver un vuelto fuera de rango; aceptaba total negativo | Corregido: rechaza total negativo y verifica el resultado |
| T4 | MENOR | `isValidIsoDate('0099-01-01')` devolvía false (Date.UTC trata 0–99 como 19xx) | Corregido con `setUTCFullYear` |
| T5 | IMPORTANTE | `addDays` aceptaba días fraccionarios y truncaba en silencio | Corregido: exige entero |

Los 5 `it.fails` se convirtieron en pruebas normales: 189/189 pasan.

**Revisión `/codex:review`** (working tree de la fase): 1 hallazgo.

| # | Severidad | Hallazgo | Resolución |
|---|---|---|---|
| R1 | IMPORTANTE | Con tema "Automático", al cambiar la apariencia de Windows el botón de tema quedaba desactualizado e invertía mal el tema | Corregido: el store guarda `isDark` resuelto y lo actualiza con el evento del sistema |

Sin hallazgos críticos en la revisión → no se requirió segunda ronda.
Total fase 1: 6 hallazgos, 6 corregidos, 0 justificados.

---

## 2026-11-13 · Fase 2 (esquema + semilla) · Trabajo cruzado + 4 rondas de revisión

**Reparto:** Claude escribió el esquema (50 tablas), los triggers append-only y los tests de invariantes de la semilla (`seed-invariants.test.ts`). Codex escribió la semilla y el borrado (`src/main/db/seed/**`) usando esos tests como criterio de aceptación. Claude revisó el código de Codex: correcto (FEFO real, sin saldos negativos, importes vía `computeSale`); 3 observaciones menores registradas (costo total vs. unitario en `sale_item_costs` → documentado en el esquema; compras demo en unidades base; sal argon2 determinista solo para cuentas demo).

| Ronda | # | Severidad | Hallazgo | Resolución |
|---|---|---|---|---|
| 1 | 1 | IMPORTANTE | Triggers append-only solo comparaban algunas columnas: cambiando `synced_at` se podía mover un movimiento a otra sucursal o cambiar `qty_units` | Corregido: triggers generados comparando TODAS las columnas salvo `updated_at`/`synced_at`; extendidos a pagos, lotes vendidos, anulaciones, devoluciones y controlados |
| 1 | 2 | IMPORTANTE | La semilla sobrescribía permisos y límites de roles existentes | Corregido: solo crea roles faltantes |
| 1 | 3 | IMPORTANTE | Aprobaciones offline sembradas como "verificada" (saltaban la cola de revisión) | Corregido: recientes `offline_sin_verificar`, antiguas `revisada` |
| 2 | 4 | IMPORTANTE | `INSERT OR REPLACE` esquivaba los triggers (recursive_triggers apagado) | Corregido: `PRAGMA recursive_triggers = ON` en toda conexión de escritura + test |
| 2 | 5 | IMPORTANTE | `sale_returns` sin protección | Corregido + generador `scripts/gen-append-only-triggers.cjs` |
| 3 | 6 | CRÍTICO | El borrado eliminaba cualquier cuenta `demo.*`, incluso reales | Corregido: la semilla registra los ids que crea (`demo_profile_ids`) y solo borra esos |
| 3 | 7 | IMPORTANTE | Credenciales offline demo con permisos por defecto en vez de los del rol | Corregido: snapshot desde `role_permissions` |
| 3 | 8 | IMPORTANTE | IGV de compras demo calculado también sobre líneas exoneradas/inafectas | Corregido: IGV por línea según afectación |
| 4 | 9 | IMPORTANTE | No existe botón en la interfaz para borrar datos de prueba | **Justificado (se difiere a la fase 3):** la acción exige sesión con `config.editar` + PIN de administrador; el login es la fase 3. El canal IPC ya existe y exige permiso + frase de confirmación. Es el primer entregable de la fase 3 |

Total fase 2: 9 hallazgos, 8 corregidos, 1 justificado. Sin críticos abiertos. 224 tests en verde.

---

## 2026-11-13 · Fase 3 (usuarios, roles, ingreso, auditoría) · Trabajo cruzado + 4 rondas de revisión

**Reparto:** Claude implementó autenticación, aprobaciones, usuarios/roles, asistente, auditoría, modo configuración e interfaz. Codex escribió de forma independiente los tests de `ids.ts`/`validators.ts` (168, sin bugs) y de toda la fase 3 (199 tests), encontrando 5 bugs reales.

**Bugs encontrados por los tests de Codex (todos corregidos; los `it.fails` pasaron a pruebas normales):**

| # | Severidad | Hallazgo | Resolución |
|---|---|---|---|
| T1 | CRÍTICO | Se podían consumir aprobaciones borradas lógicamente | `consumeApproval` exige `deleted_at IS NULL` |
| T2 | CRÍTICO | Un rol borrado contaba como administrador de reserva | `assertAdminRemains` solo cuenta roles vigentes |
| T3 | CRÍTICO | `currentPin`/`supervisor_pin` quedaban visibles en la auditoría | Filtro por palabras (camelCase/snake_case); booleanos como `hasPin` se conservan |
| T4 | IMPORTANTE | Se ofrecían aprobadores con rol borrado | Filtro `roles.deleted_at IS NULL` |
| T5 | IMPORTANTE | JSON canónico confundía arrays dispersos con vacíos | Recorrido por índice |

**Revisiones `/codex:review`:**

| Ronda | # | Severidad | Hallazgo | Resolución |
|---|---|---|---|---|
| 1 | 1 | CRÍTICO | Borrar demo podía dejar la instalación sin administrador (cajero real sobrevive → sin asistente) | `safeWipeDemo`: rechaza si quedan usuarios reales sin administrador con PIN; test |
| 1 | 2 | IMPORTANTE | Cambiar contraseña/PIN no aplicaba el bloqueo (adivinar contraseña en sesión desatendida) | `reauthenticate` con el mismo contador; al bloquear se cierra la sesión; test |
| 1 | 3 | IMPORTANTE | La contraseña temporal solo se exigía en la interfaz | Lista blanca de canales en main; test |
| 1 | 4 | IMPORTANTE | La interfaz no conocía la renovación del modo configuración (cerraba formularios) | El main publica la sesión al renovar |
| 1 | 5 | IMPORTANTE | La cola de revisión ocultaba pendientes revisables tras las 8 primeras | Se excluyen las propias en main + "Ver todas"; test |
| 2 | 6 | CRÍTICO | El asistente podía crear un admin sin permisos administrativos (rol editado en demo) | `ensureAdminCore` + `assertAdminRemains` en el asistente; test |
| 2 | 7 | IMPORTANTE | Sin aviso de actividad durante el cambio obligatorio de contraseña | `useActivityPing` en la puerta de sesión |
| 3 | 8 | IMPORTANTE | Un admin sin CQFP podía aprobar venta de controlados | Acciones con `requiresCqfp`; filtrado y verificación; test |
| 3 | 9 | IMPORTANTE | `Date`/`Map` en el contenido aprobado se serializaban como `{}` | Solo JSON plano (`z.json()` + `TypeError`); test |
| 4 | 10 | IMPORTANTE | En ventanas bajas el asistente no permitía desplazarse hasta los botones | Contenedor de alto fijo con scroll (asistente, ingreso y cambio de contraseña) |

Total fase 3: 15 hallazgos (5 por tests + 10 por revisión), 15 corregidos, 0 justificados. Ronda 4 sin críticos. 600 tests en verde y prueba de humo de 3 escenarios.

---

## 2026-11-13 / 2026-11-18 · Fase 4 (productos e inventario) · Tests cruzados + 2 revisiones + 2 rondas adversariales

**Reparto:** Claude implementó kardex, FEFO, costo promedio, inventario, productos, búsqueda e interfaz. Codex escribió los exportadores/importadores de Excel y tests independientes de la fase (que encontraron bugs reales: I1, L1, P1-P3).

| # | Origen | Severidad | Hallazgo | Estado |
|---|---|---|---|---|
| 1 | Revisión 1 [P1] | CRÍTICO | Recontar un lote movido durante la toma descontaba la venta dos veces | Corregido: el esperado se toma al contar |
| 2 | Revisión 1 [P2] y test de Codex L1 | CRÍTICO | El valorizado se rehacía con el promedio redondeado y creaba o destruía valor | Corregido |
| 3 | Revisión 1 [P2] y test de Codex P1 | IMPORTANTE | La búsqueda no priorizaba el código exacto (bm25 es negativo) | Corregido |
| 4 | Revisión 1 [P2] y test de Codex P3 | IMPORTANTE | Un código manual "P123-TEST" rompía el correlativo automático | Corregido |
| 5 | Revisión 1 [P2] | IMPORTANTE | El kardex no listaba los lotes agotados en su filtro | Corregido |
| 6 | Test de Codex I1 | CRÍTICO | El kardex ignoraba el costo definitivo de las salidas | Corregido |
| 7 | Test de Codex P2 | IMPORTANTE | `ensureSearchIndex` solo comparaba la cantidad de filas | Corregido: reconstrucción completa |
| 8 | Adversarial 1 [medium] | IMPORTANTE | El promedio quedaba desfasado tras las salidas | Corregido: promedio = valor ÷ cantidad; test |
| 9 | Adversarial 1 [medium] | IMPORTANTE | Dos unidades podían sobrescribir el mismo registro | Corregido: rechazo `CONFLICTO`; test |
| 10 | Revisión 2 [P2] | IMPORTANTE | Costo desconocido convertido en cero (inventario inicial sin costo = "gratis") | Corregido: costo `null`; la primera entrada con costo fija el promedio; test |
| 11 | Revisión 2 [P2] | IMPORTANTE | `consumedRef` del ajuste apuntaba a un id de movimiento inexistente | Corregido: `postMovement` acepta `id`; test |
| 12 | Revisión 2 [P2] | IMPORTANTE | Reconstrucción FTS cuadrática al arrancar | Corregido: `INSERT … SELECT` en bloque; test 5000 productos < 300 ms |
| 13 | Adversarial 2 [medium] | IMPORTANTE | Agotar el stock dejaba un residuo de valor sin explicar | Mitigado: la salida que agota toma valor ÷ cantidad; test |
| 14 | Adversarial 2 [medium] | IMPORTANTE | Apertura del kardex con costo desconocido mostrada como S/ 0 | Corregido: queda `null`; test |
| 15 | Adversarial 2 [medium] | IMPORTANTE | FTS seguía cuadrático con códigos de barras (subconsulta correlacionada) | Corregido: CTE con `GROUP BY`; test con 5000 códigos |

| 16 | Confirmación [medium] | IMPORTANTE | Insiste en #13: el costo unitario entero en microcéntimos no puede repartir exactamente el valor restante | **Justificado:** el residuo máximo es 0,5 microcéntimos por unidad (S/ 0,00005). Codex lo reprodujo con 9 millones de unidades (S/ 3); con cantidades reales (< 100 000 unidades por producto) es < S/ 0,05 y solo afecta al valorizado informativo, no a la caja ni a los comprobantes. Conservarlo exacto exige guardar el costo total por movimiento (cambio de esquema). Segunda ronda en desacuerdo: se informa al usuario (§11.5); queda en PENDIENTES.md |

Total fase 4: 16 hallazgos, 14 corregidos, 1 mitigado, 1 justificado. 787 tests en verde y prueba de humo de 3 escenarios.

---

## 2026-11-18 · Fase 5 (compras y proveedores) · Tests cruzados + revisión adversarial + confirmación

**Reparto:** Claude implementó servicio, IPC y pantallas. Codex escribió 91 tests independientes (integración y unitarios) y encontró 3 bugs reales.

| # | Origen | Severidad | Hallazgo | Estado |
|---|---|---|---|---|
| 1 | Test de Codex | IMPORTANTE | Costo micro calculado con `Number` perdía precisión en importes grandes | Corregido: BigInt con redondeo half-up |
| 2 | Test de Codex | IMPORTANTE | La suma de líneas podía guardar un total con un céntimo menos (fuera de enteros seguros) | Corregido: suma en BigInt y rechazo `VALIDACION` fuera de rango |
| 3 | Test de Codex | IMPORTANTE | Reanular un comprobante corregido colisionaba el índice único (sufijo con 8 caracteres del UUID v7) | Corregido: sufijo con el id completo |
| 4 | Adversarial [critical] | CRÍTICO | Anular una compra no revertía su efecto en el costo promedio | Corregido: la devolución a proveedor sale al costo original y el replay lo respeta; test |
| 5 | Adversarial [critical] | CRÍTICO | Con `compras.registrar` se podían registrar pagos sin `cuentas_pagar.gestionar` | Corregido: contrato IPC e interfaz exigen `cuentas_pagar.gestionar`; test |
| 6 | Adversarial [high] | IMPORTANTE | Reponer un lote permitía anular una compra de la que ya se había vendido | Corregido: se rechaza si el lote tuvo salidas después de la compra; test |
| 7 | Adversarial [high] | IMPORTANTE | Cuentas por pagar y saldo de proveedores revelaban costos sin permiso | Corregido: canales de cuentas por pagar con `cuentas_pagar.gestionar`; `pendingCents` null sin ese permiso; test |
| 8 | Adversarial [high] | IMPORTANTE | El saldo del proveedor sumaba deudas de otras sucursales | Corregido: filtrado por la sucursal de la sesión; test |
| 9 | Confirmación [high] | IMPORTANTE | Salidas de otro lote del mismo producto permitían una anulación que dejaba el promedio en cero | Corregido: el bloqueo es por producto (cualquier lote); test |

Total fase 5: 9 hallazgos (3 por tests + 6 por revisión), 9 corregidos, 0 justificados.

---

## 2026-11-19 · Fase 6 (punto de venta, impresión, cola SUNAT) · Trabajo cruzado + revisión adversarial

**Reparto:** Claude implementó ventas, caja mínima, cola y configuración SUNAT, y las pantallas. Codex implementó la impresión (comprobante HTML 80 mm/A4 con QR, impresión y PDF) con 52 tests, y escribió 69 tests independientes de ventas y de la cola SUNAT.

| # | Origen | Severidad | Hallazgo | Estado |
|---|---|---|---|---|
| 1 | Test de Codex | MENOR | QR SUNAT: documento vacío no se convertía en "-" | Corregido |
| 2 | Test de Codex | IMPORTANTE | La cola podía reenviar un documento antes de su espera de reintento (reclamo sin revalidar `next_attempt_at`) | Corregido; test |
| 3 | Test de Codex | IMPORTANTE | Plazo SUNAT con offset −05:00 comparado como texto contra UTC (vencidos 5 h antes) | Corregido: se guarda en UTC; test |
| 4 | Test de Codex | IMPORTANTE | Boleta > S/ 700 acepta pasaporte | **Justificado:** SUNAT pide documento de identidad del comprador y el pasaporte lo es para extranjeros. Anotado en PENDIENTES_NORMATIVOS.md para el contador |
| 5 | Adversarial [high] | CRÍTICO | Dos líneas de efectivo perdían el vuelto mostrado | Corregido: una sola línea de efectivo (pantalla y main); test |
| 6 | Adversarial [high] | CRÍTICO | Anular un pago mixto registraba toda la devolución en el primer medio | Corregido: la devolución replica los medios originales (`mismos_medios`) |
| 7 | Adversarial [high] | CRÍTICO | El PIN de controlados no sellaba la receta completa | Corregido: sello con todos los campos de la receta; tests de Codex |
| 8 | Adversarial [high] | CRÍTICO | Registrar una venta eludía `clientes.editar` (creaba o sobrescribía clientes) | Corregido: sin permiso solo se usa la copia en la venta; test |
| 9 | Adversarial [high] | CRÍTICO | Con el id se podían leer/imprimir ventas de otros cajeros | Corregido: `assertCanView` (vendedor o `caja.ver_todas`); test |
| 10 | Adversarial [high] | CRÍTICO | Reutilizar el `opId` con otro contenido devolvía la venta anterior | Corregido: huella del contenido, `CONFLICTO` si cambia; test |
| 11 | Adversarial [medium] | IMPORTANTE | El PDF se guardaba con filtro de Excel | Corregido: filtro PDF |
| 12 | Confirmación [high] | IMPORTANTE | La huella del opId omitía cliente, receta, efectivo recibido y referencia | Corregido: huella completa; tests |

Total fase 6: 12 hallazgos (4 por tests + 8 por revisión), 11 corregidos, 1 justificado. 1032 tests en verde y prueba de humo con venta, reintento idempotente y anulación con nota de crédito.

---

## 2026-11-19 · Fase 7 (caja) · Trabajo cruzado + revisión adversarial

**Reparto:** Claude implementó el servicio de caja, los canales y la pantalla. Codex hizo el reporte imprimible de caja (26 tests) y 34 tests independientes del servicio.

| # | Origen | Severidad | Hallazgo | Estado |
|---|---|---|---|---|
| 1 | Test de Codex | IMPORTANTE | Al volver a cerrar tras reabrir, un medio en cero conservaba el arqueo anterior | Corregido: el arqueo anterior se marca borrado antes de escribir el nuevo; test |
| 2 | Adversarial [high] | IMPORTANTE | Repetir un ingreso/egreso (doble clic, reintento) lo duplicaba | Corregido: `opId` con índice único (migración 0005) y botón bloqueado; test |
| 3 | Adversarial [high] | IMPORTANTE | Un medio electrónico con esperado negativo (devolución de otro turno) no se podía arquear | Corregido: contado con signo en medios electrónicos, efectivo no negativo; test |
| 4 | Adversarial [medium] | IMPORTANTE | El "arqueo a ciegas" se podía eludir (historial, reporte, desglose) | **Resuelto quitando la función:** no era requisito (la especificación pide "esperado vs contado"); el esperado se muestra siempre y toda diferencia exige observaciones y queda auditada |

Total fase 7: 4 hallazgos (1 por tests + 3 por revisión), 4 resueltos, 0 críticos. 1094 tests en verde y prueba de humo con ingreso, egreso, cierre con faltante, venta bloqueada con caja cerrada y reapertura con PIN.


---

## 2026-11-19 · Fase 8 (dashboard) · Tests cruzados + revisión adversarial + 2 revisiones

**Reparto:** Claude implementó el servicio de indicadores, los canales y la pantalla. Codex escribió 30 tests independientes (18 de integración + 12 unitarios); Claude agregó 2 más para las correcciones.

| # | Origen | Severidad | Hallazgo | Estado |
|---|---|---|---|---|
| 1 | Adversarial [high] | IMPORTANTE | Cada consulta recorría todo el kardex (costo promedio) en el proceso main: ~3,6 s con 1 M de movimientos | Corregido: no se calcula sin `costos.ver` y se reutiliza mientras la huella del kardex no cambie; el cálculo inicial en bases enormes queda en PENDIENTES.md (saldo valorizado en la fase de sincronización) |
| 2 | Adversarial [medium] | CRÍTICO (dinero) | La utilidad restaba el costo ya redondeado y perdía un céntimo en empates de medio céntimo | Corregido: venta × 10 000 − costo en micro-céntimos, un solo redondeo half away from zero; test |
| 3 | Test de Codex | IMPORTANTE | El caché no detectaba un costo cambiado sin tocar `updated_at` | Corregido: la huella incluye sumas de costos y cantidades; test |
| 4 | Revisión [P2] | MENOR | Las alertas enlazaban al inventario propio aun viendo otra sucursal | Corregido: sin enlaces al ver otra sucursal |
| 5 | Revisión [P2] | MENOR | "Actualizar" no recalculaba "Hoy/7/30 días" pasada la medianoche | Corregido |

Revisión de confirmación: sin hallazgos. Total fase 8: 5 hallazgos, 5 corregidos, 0 justificados. 1126 tests en verde y prueba de humo con indicadores sobre 60 días de ventas de prueba.

## 2026-11-19 · Fase 9 (reportes) · Tests cruzados + revisión adversarial + 8 revisiones

**Reparto:** Claude implementó los 11 reportes, la plantilla común (Excel y PDF), los canales, el worker y la pantalla. Codex escribió 93 tests independientes (60 de integración + 33 unitarios de Excel y PDF); Claude agregó 10 más para las correcciones.

| # | Origen | Severidad | Hallazgo | Estado |
|---|---|---|---|---|
| 1 | Adversarial [medium] + test de Codex | CRÍTICO (dinero) | Ventas por producto y por usuario restaban el costo ya redondeado: la utilidad perdía un céntimo y no cuadraba con el panel | Corregido: un solo redondeo de (venta × 10 000 − costo); tests |
| 2 | Adversarial [medium] | CRÍTICO (dinero) | Kardex valorizado: el valor de salidas salía de restar importes redondeados y mostraba salidas inexistentes de 1 céntimo | Corregido: conciliación en micro-céntimos exactos; test |
| 3 | Adversarial [high] | IMPORTANTE | DIGEMID recorría todo el historial de precios por unidad (sin índice) | Corregido: migración 0006 con índice `price_history (unit_id, changed_at, id)` |
| 4 | Adversarial [high] | IMPORTANTE | Los reportes se construían en el hilo principal (un kardex de 1 M de movimientos lo bloqueaba ~2 s) | Corregido: se construyen en el worker con conexión de solo lectura; la vista previa se recorta allí |
| 5 | Adversarial [medium] | IMPORTANTE | DIGEMID de meses cerrados usaba el catálogo activo de hoy | Corregido: incluye productos/empaques modificados tras el cierre (sin historial de activación; anotado en PENDIENTES); test |
| 6 | Revisión 1 [P2] | IMPORTANTE (permisos) | El saldo por pagar se mostraba sin `cuentas_pagar.gestionar` | Corregido; test |
| 7 | Revisión 1 [P2] | MENOR | Las compras anuladas mostraban el sufijo interno `~anulada-` | Corregido (marca compartida en `shared/purchases.ts`); test |
| 8 | Revisión 2 [P2] | IMPORTANTE (regulatorio) | Un producto reclasificado dejaba de ser controlado y desaparecía del balance histórico | Corregido: también entra si tiene dispensaciones registradas; test |
| 9 | Revisión 2 [P2] | IMPORTANTE | Utilidad por usuario sin costos mostraba S/ 0.00 sin aviso | Corregido: en blanco y con nota; test |
| 10 | Revisión 3 [P2] | IMPORTANTE | DIGEMID tomaba unidades con precio 0 (no se venden) como precio unitario o empaque | Corregido; test |
| 11 | Revisión 4 [P1] | CRÍTICO (seguridad) | Una exportación lenta se guardaba aunque el usuario hubiera cerrado sesión (o entrado un cajero) | Corregido: se revalida la sesión (mismo usuario, mismo inicio, no vencida) tras el trabajo |
| 12 | Revisión 4 [P2] | IMPORTANTE | El Excel grande se armaba en el hilo principal (~5 s con 50 000 filas) | Corregido: Excel y HTML del PDF se generan en el worker |
| 13 | Revisión 5 [P2] | IMPORTANTE (seguridad) | Con el diálogo "Guardar como" abierto, un cierre por inactividad no impedía escribir el archivo | Corregido: revalidación justo antes de escribir |
| 14 | Revisión 5 [P2] | IMPORTANTE (permisos) | Si cambiaban los permisos (p. ej. `costos.ver`) durante la generación, se entregaba el resultado con costos | Corregido: se exige el mismo conjunto de permisos |
| 15 | Revisión 6 [P2] | IMPORTANTE | Totales de costo/utilidad desconocidos se mostraban como S/ 0.00 | Corregido: total en blanco e indicador "Sin costos registrados"; test |
| 16 | Revisión 7 [P2] | IMPORTANTE (regresión de #15) | Indicadores de kardex/vencidos con costos desconocidos rompían la vista previa y la exportación | Corregido: indicador en texto y formateador tolerante; test |
| 17 | Revisión 8 [P2] | MENOR | Los comprobantes rechazados se contaban como "sin respuesta de SUNAT" | Corregido: indicador aparte "Rechazados por SUNAT" |

Total fase 9: 17 hallazgos, 17 corregidos, 0 justificados. Las últimas rondas solo encontraron detalles importantes o menores, sin críticos. 1226 tests en verde y prueba de humo con los 11 reportes y exportación real a Excel y PDF desde el worker.

## 2026-11-20 · Fase 10, parte 1 (servidor, captura, motor) · Revisión del diseño + 3 revisiones adversariales + tests cruzados

**Reparto:** Claude diseñó (docs/SYNC_FASE10.md) e implementó las migraciones de Supabase, la captura local, el motor y las Edge Functions, y escribió la suite contra Supabase real (tests/cloud, 20 pruebas). Codex revisó el diseño antes de programar, hizo 3 revisiones adversariales de la implementación y escribió 65 tests independientes de captura y descarga.

**Revisión del diseño (12 hallazgos).** Se incorporaron 11 en el diseño v2: guardias por columna; sucursal de filas existentes; lotes con UUID v5 verificado; foto completa de la fila dentro de la transacción; descarga sin omitir filas; alcances de lectura por permiso; series reservadas al enrolar; autoridad de reversión; arranque con código; carga inicial reanudable; firmas no necesarias con cuentas de máquina. **Pospuesto (justificado):** costo definitivo en el servidor con stock negativo (queda el costo provisional; PENDIENTES.md).

| # | Ronda | Severidad | Hallazgo | Estado |
|---|---|---|---|---|
| 1 | Impl. 1 [critical] | CRÍTICO (seguridad) | Una PC podía atribuirse a un administrador y cambiar roles con una operación de sesión | Corregido: perfiles, roles y permisos exigen autorización en línea del autor (`privileged_grants`) |
| 2 | Impl. 1 | CRÍTICO (seguridad) | Operaciones de sesión podían crear administradores o borrar perfiles | Corregido (ver 1 y 15) |
| 3 | Impl. 1 | IMPORTANTE (permisos) | `sync_pull` entregaba costos, compras y auditoría a cualquier PC | Corregido: alcances por PC definidos al enrolar |
| 4 | Impl. 1 | IMPORTANTE (datos) | Filas con dependencias pendientes se perdían al avanzar el cursor | Corregido: bandeja `sync_inbox` con reintento |
| 5 | Impl. 1 | IMPORTANTE | Faltaban tablas en `products.save` y `sales.void` (operaciones legítimas rechazadas) | Corregido; los tests de Codex verifican los flujos reales |
| 6 | Impl. 1 | IMPORTANTE | El salto de cursores tras la carga inicial omitía correcciones del servidor | Corregido: descarga normal |
| 7 | Impl. 1 | IMPORTANTE (dinero) | Una descarga antigua hacía retroceder el correlativo local | Corregido: correlativo monotónico |
| 8 | Impl. 1 | IMPORTANTE | El reclamo de anulación no estaba conectado | Reemplazado por la regla de la #17 |
| 9 | Impl. 1 | IMPORTANTE (dinero) | Las invariantes de venta se eludían omitiendo filas | Corregido: se validan sobre el estado guardado (líneas = total, pagos ≥ total) |
| 10 | Impl. 1 | IMPORTANTE (seguridad) | El código de arranque permitía reiniciar credenciales | Corregido: se consulta el estado de la organización antes de tocar Auth |
| 11 | Impl. 1 | IMPORTANTE | Reintentar el enrolamiento perdía la contraseña | Corregido: enrolamiento idempotente |
| 12 | Impl. 1 [medium] | MENOR | El autor de una operación podía cambiar a mitad de una llamada | Corregido: autor fijo (solo el ingreso lo fija al final) |
| 13 | Impl. 2 | IMPORTANTE (seguridad) | Autorizarse uno mismo permitía insertar un perfil administrador vía cambio de PIN | Corregido: cambio de PIN/contraseña solo sobre el propio perfil y esas columnas; guardias `deleted_at` y `role_id` |
| 14 | Impl. 2 | IMPORTANTE (datos) | La bandeja podía pisar una versión más nueva con una foto vieja | Corregido: `sync_row_versions` |
| 15 | Impl. 2 | IMPORTANTE (dinero/stock) | La PC emisora sin internet y otra con reclamo podían anular la misma venta | Corregido: con nube, solo la PC emisora anula (cliente y servidor) |
| 16 | Impl. 2 [medium] | IMPORTANTE | Un enrolamiento rechazado rotaba igual la contraseña | Corregido: validación previa (`admin_enroll_check`) |
| 17 | Impl. 3 | IMPORTANTE (datos) | El mismo cliente en dos PCs rechazaba la venta completa | Corregido: ids por clave natural y choque de catálogo anotado sin frenar la operación |
| 18 | Impl. 3 | IMPORTANTE | Restaurar un permiso retirado se descartaba | Corregido: se aplica si es más reciente que el borrado |
| 19 | Tests de Codex | IMPORTANTE (dinero) | Serie que llega antes que sus ventas dejaba el correlativo bajo | Corregido: recálculo tras cada página |

Total parte 1: 19 hallazgos de implementación, 19 corregidos, 0 justificados (más 12 de diseño: 11 incorporados y 1 pospuesto con justificación). 1298 tests locales, 20 contra Supabase real y prueba de humo en verde.

## 2026-11-26 · Fase 10, parte 2 (conexión, PC nueva, ingreso en línea) + unidades + respaldos automáticos

**Reparto:** Claude implementó la conexión de la primera PC, la unión de PCs nuevas, el ingreso en línea, el motor en segundo plano, las pantallas (Nube, Respaldos, asistente), el catálogo de unidades y los respaldos automáticos, y escribió las pruebas contra Supabase real con las Edge Functions desplegadas (9 escenarios). Codex hizo 3 revisiones adversariales y escribió 28 tests independientes de las correcciones de respaldos y unidades.

**Revisión 1 — respaldos y unidades (9 hallazgos, 9 corregidos)**

| # | Severidad | Hallazgo | Estado |
|---|---|---|---|
| 1 | CRÍTICO (datos) | "Copiar a USB" permitía elegir la base viva como destino | Corregido: se rechaza la carpeta de datos (y subcarpetas, encontrado por los tests de Codex) en el main y en el worker |
| 2 | IMPORTANTE | Un cierre de caja durante otra copia reutilizaba una foto anterior al cierre | Corregido: se encola otra copia al terminar |
| 3 | IMPORTANTE | Cerrar la app tras cerrar caja cancelaba el respaldo | Corregido: la salida espera la copia (máx. 90 s) |
| 4 | IMPORTANTE | Un respaldo fechado en el futuro provocaba respaldos cada minuto | Corregido: no cuenta para el calendario |
| 5 | IMPORTANTE | Unidades homónimas heredadas ("Blister"/"blíster") bloqueaban la edición | Corregido; los tests de Codex hallaron además que el código de barras podía apuntar a la desactivada (corregido) |
| 6 | IMPORTANTE | La retención borraba respaldos manuales y temporales ajenos | Corregido |
| 7 | IMPORTANTE | Respaldos sin PIN de configuración (CLAUDE.md §12) | Corregido: canales con modo configuración |
| 8 | IMPORTANTE | La copia continuaba aunque la sesión venciera durante el diálogo | Corregido: revalidación tras el diálogo |
| 9 | IMPORTANTE | Un error al preparar la carpeta hacía fallar el cierre de caja | Corregido: el respaldo nunca lanza |

**Revisión 2 — nube (interrumpida por el filtro de Codex, 3 hallazgos parciales, 3 corregidos):** índice de búsqueda vacío tras unirse; reanudación con otro proyecto; la validación en segundo plano podía pisar una contraseña recién cambiada.

**Revisión 3 — nube (15 hallazgos, 15 corregidos)**

| # | Severidad | Hallazgo | Estado |
|---|---|---|---|
| 1 | CRÍTICO | Credenciales "solo local" (año 9999) seguían sin vencer con nube | Corregido: el ingreso en línea fija el plazo de la nube; usuarios nuevos con nube vencen a los 30 días. Los usuarios previos sin cuenta en la nube conservan su acceso en la PC original hasta validar en línea (justificado: si no, quedarían bloqueados en su propia PC) |
| 2 | CRÍTICO | Desactivar o cambiar permisos en otra PC no afectaba la sesión abierta | Corregido: la descarga de usuarios/roles refresca o cierra la sesión |
| 3 | CRÍTICO | Dos canales de primer arranque simultáneos podían mezclar instalaciones | Corregido: candado común y revalidación |
| 4 | IMPORTANTE | La validación en línea saltaba el bloqueo por 5 intentos | Corregido |
| 5 | IMPORTANTE | Contraseña cambiada en otra PC no servía en esta | Corregido: reintento en línea |
| 6 | IMPORTANTE | Cambio de contraseña sin internet quedaba sin llegar a la nube | Corregido: se entra con la anterior y se fija la nueva |
| 7 | IMPORTANTE | Cambios de cuentas perdidos al cerrar la app, sin aviso | Corregido: marca durable sin contraseña y aviso en pantalla |
| 8 | IMPORTANTE | Tareas encoladas durante un envío se perdían | Corregido |
| 9 | IMPORTANTE | Reactivar un usuario no desbloqueaba su ingreso en la nube | Corregido: acción `enable` en admin-users (desplegada) |
| 10 | IMPORTANTE | Reintentar un enrolamiento sin respuesta creaba otra PC | Corregido: identidad guardada antes de llamar |
| 11 | IMPORTANTE | Unirse a otra sucursal dejaba el asistente incompleto | Corregido: el administrador de una sucursal enrola solo en la suya |
| 12 | IMPORTANTE | La descarga inicial ignoraba los permisos del administrador | Corregido |
| 13 | IMPORTANTE | Clientes de Supabase colgados tras errores o tiempos agotados | Corregido |
| 14 | IMPORTANTE | "Sincronizado" con cambios rechazados o cuentas por rehacer | Corregido: estado "Revisar (N)" |
| 15 | MENOR | Mensajes técnicos crudos y timeout confundido con clave incorrecta | Corregido |

**Encontrado por las pruebas reales:** cerrar sesión en la nube (`signOut`) cerraba la sesión de esa persona en TODAS las PCs (p. ej. unir una PC nueva quitaba al administrador su autorización en la PC principal). Corregido con alcance local.

**Verificación de las correcciones (Codex):** 10 de 15 confirmadas a la primera. Ajustadas después: cambios consecutivos de la propia contraseña sin internet (se conserva la que conoce la nube), sucursal revalidada al reanudar y también exigida en la Edge Function `enroll-terminal` (redesplegada), sesiones en línea cerradas en todos los caminos de error y errores remotos desconocidos reemplazados por un mensaje genérico.
**Justificado (desacuerdo, 2.ª ronda → decide el usuario):** al conectar la nube, las credenciales de los usuarios que ya existían en la PC principal NO se limitan a 30 días. Codex propone limitarlas; Claude no lo hace porque esos usuarios aún no tienen cuenta en la nube y quedarían bloqueados en su propia PC al mes, sin forma de revalidar hasta que el administrador les restablezca la contraseña. Vencen en cuanto ingresan una vez con internet o se les restablece la contraseña.

Total parte 2: 9 + 3 + 15 hallazgos (27), 26 corregidos, 1 justificado; además 1 bug encontrado por las pruebas reales (signOut global) y 2 por los tests de Codex. 1363 tests locales, 29 contra Supabase real y prueba de humo en verde.

## 2026-11-26 · Fase 11 (SUNAT directo, SEE del contribuyente)

**Reparto invertido:** Codex implementó la fase (XML UBL 2.1 de boleta/factura/nota de crédito, firma XML-DSig con el .pfx, ZIP, SOAP `sendBill`, lectura del CDR, archivo local de XML y CDR) y sus tests; hizo además una autorrevisión con 2 hallazgos importantes que corrigió. Claude revisó el código (totales en céntimos enteros que cuadran con la venta, afectaciones 10/20/30, monto en letras, validaciones previas, NC con referencia) y ejecutó la prueba contra el ambiente **beta de SUNAT** (`FARMASYS_SUNAT_BETA=1`): en verde. Sin hallazgos nuevos de Claude. Pendientes normativos (canal de boletas por resumen diario, código de establecimiento, representación impresa, custodia de XML/CDR, consulta de constancias ante el código 1033) en PENDIENTES_NORMATIVOS.md.

Revisión: 2 hallazgos (autorrevisión de Codex), 2 corregidos, 0 justificados. 1401 tests y prueba de humo en verde.

## 2026-11-26 · Fase 12 (restauración, instalador, actualizaciones, workflows, documentación)

**Reparto:** Claude hizo la restauración guiada, el ícono, la configuración del instalador y las actualizaciones automáticas; Codex escribió los workflows de GitHub Actions (keep-alive, respaldo cifrado diario de la base, publicación) y la documentación (README, MANUAL_USUARIO, CHECKLIST_PRUEBAS, GUIA_SUPABASE §8 y rotación de claves); Claude los revisó (quitó la marca BOM, dejó la publicación solo en x64). Codex detectó que **Electron 44+ ya no publica Windows de 32 bits** (verificado: v45 sin ia32, v43 sí) → decisión pendiente del usuario.

**Revisión de la parte de Claude (5 hallazgos, 5 corregidos)**

| # | Severidad | Hallazgo | Estado |
|---|---|---|---|
| 1 | CRÍTICO (datos) | Se borraban WAL/SHM sin comprobar exclusividad ni volcar el WAL | Corregido: bloqueo exclusivo + checkpoint TRUNCATE comprobado; si otra conexión lee, se aborta; limpieza al arrancar de un reemplazo cortado |
| 2 | IMPORTANTE | Durante la restauración seguían el calendario y otras restauraciones; sin revalidar sesión tras las esperas | Corregido |
| 3 | IMPORTANTE | Se aceptaba cualquier SQLite con 5 tablas con esos nombres | Corregido: exige la tabla de migraciones y rechaza respaldos de una versión más nueva |
| 4 | IMPORTANTE | Un enlace duro a la base viva pasaba la protección | Corregido: se compara la identidad del archivo |
| 5 | IMPORTANTE | Faltaban pruebas de WAL pendiente y conexión abierta | Corregido: 2 pruebas nuevas |

Actualizaciones y publicación: sin hallazgos. Instalador x64 generado (135 MB) y la app empaquetada pasa la prueba de humo.
Total: 5 hallazgos, 5 corregidos, 0 justificados.

## 2026-11-26 · Revisión final de todo el proyecto (CLAUDE.md §11.7)

Codex revisó todo el proyecto (dinero e integridad en el punto de venta, seguridad de la app, tareas en segundo plano). Verificó sin hallazgos: cálculos enteros de dinero e IGV (10 000 combinaciones de afectaciones y descuentos), pagos mixtos y vuelto, límite de descuento por rol, FEFO y bloqueo de vencidos, reversión al lote original, idempotencia del cobro, validaciones DNI/RUC, caja abierta del usuario, endurecimiento de Electron, IPC, preload y safeStorage.

| # | Severidad | Hallazgo | Corrigió | Estado |
|---|---|---|---|---|
| 1 | CRÍTICO | Restaurar un respaldo permitía repetir números de comprobante | Codex | Corregido: tras restaurar se bloquean boletas/facturas/NC hasta que un administrador confirme el siguiente número de cada serie (Configuración → SUNAT, auditado) |
| 2 | CRÍTICO | Una exportación podía sobrescribir la base activa | Claude | Corregido en `saveWithDialog` (todas las exportaciones) |
| 3 | CRÍTICO | Escanear el código de una caja cobraba una tableta | Codex | Corregido: el código conserva su unidad |
| 4 | CRÍTICO | La nota de crédito tomaba el ambiente SUNAT actual | Codex | Corregido: hereda proveedor y ambiente del original |
| 5 | CRÍTICO | El Kardex con costos se guardaba tras vencer la sesión | Claude | Corregido: revalidación tras armarlo y tras el diálogo |
| 6 | CRÍTICO | Reintentar un abono a proveedor lo duplicaba | Codex | Corregido: `op_id` con índice único (migración local y de Supabase, aplicada al proyecto de pruebas) |
| 7 | IMPORTANTE | Dos PCs podían enviar el mismo comprobante a SUNAT | Claude | Corregido: con nube, solo la PC emisora lo envía |
| 8 | IMPORTANTE | Restaurar cerraba la base con un envío a SUNAT en curso | Claude | Corregido: se detiene la cola y se espera el envío |
| 9 | IMPORTANTE | Enter tomaba resultados de una búsqueda anterior | Codex | Corregido |
| 10 | IMPORTANTE | Cargar el certificado continuaba tras vencer el modo configuración | Claude | Corregido: revalidación y transacción |
| 11 | IMPORTANTE | Retomar una venta en espera perdía el cliente | Codex | Corregido |
| 12 | IMPORTANTE | El carrito pasaba de un usuario a otro | Codex | Corregido: se limpia al cambiar o cerrar la sesión |

Ajuste de Claude a la corrección 1: la confirmación de series se guarda sin publicarse como operación (el servidor no la conoce); el correlativo corregido sube con la próxima venta.
Total: 12 hallazgos, 12 corregidos, 0 justificados. 1424 tests locales, 29 contra Supabase real, prueba de humo y app empaquetada en verde.

## 2026-11-26 · Decisiones del usuario: vencimiento de usuarios previos a la nube, solo 64 bits, repositorio de actualizaciones

Revisión normal (`review`) del diff.

| # | Severidad | Hallazgo | Estado |
|---|---|---|---|
| 1 | IMPORTANTE | El vencimiento se aplicaba antes de terminar la conexión a la nube: si quedaba a medias, pasado el plazo nadie (ni el administrador) podía entrar para reanudarla | Corregido: se aplica solo después de activar con éxito |

Segunda revisión: sin hallazgos.
Total: 1 hallazgo, 1 corregido, 0 justificados. 1425 tests locales en verde (un timeout aislado de `demo-wipe` bajo carga, pasa al repetirlo).

## 2026-11-26 · Logo oficial en ícono, instalador y pantallas

Revisión normal (`review`): sin hallazgos. Typecheck y prueba de humo (con capturas) en verde.
Total: 0 hallazgos.

## 2026-12-14 · POS: selector de unidad y consulta DNI/RUC (apiperu.dev)

Tests delegados a Codex (`task`): `tests/unit/doclookup.test.ts`, 65 casos (formatos reales, errores HTTP, timeout, esquemas). Revisados e integrados.

Revisión normal (`review`), 5 rondas:
1. IMPORTANTE · Auditoría del token generaba una operación de sincronización desconocida para el servidor → corregido: el token es secreto por PC, su auditoría queda local (`withoutCapture`).
2. IMPORTANTE · Al cambiar de documento se conservaban nombre/dirección del cliente anterior → corregido (`setDoc` limpia datos al cambiar de DNI/RUC completo).
3. IMPORTANTE · Consultaba la API sin revisar clientes locales (gasto y sobrescritura de datos guardados) → corregido: primero cliente registrado.
4. IMPORTANTE · Corregir un dígito dejaba el formulario vacío → corregido con cache por documento.
5. IMPORTANTE · Respuestas de búsqueda obsoletas cambiaban el documento → corregido (bandera de cancelación).
6. IMPORTANTE · La respuesta pisaba ediciones manuales hechas durante la consulta → corregido (solo campos sin tocar).
7. IMPORTANTE · Búsqueda parcial impedía autocompletar si había coincidencias no exactas → corregido (coincidencia exacta de tipo y número).
8. IMPORTANTE · Búsqueda pendiente pisaba el formulario editado → corregido (se compara el formulario al inicio).
9. IMPORTANTE · Nombre armado podía superar 200 caracteres del formulario → corregido y test ajustado.
Ronda 5: sin hallazgos. Typecheck y 1498 tests en verde.
Total: 9 hallazgos, 9 corregidos, 0 justificados.

## 2026-12-14 · Respaldo de comprobantes (XML/CDR) y datos de la farmacia con logo

Tests delegados a Codex (`task`): `tests/integration/backup-einvoice.test.ts` (16 + 2 omitidos por permisos de symlink en Windows), `tests/unit/image.test.ts` y `tests/integration/pharmacy.test.ts` (73). Los tests de Codex documentaron 4 bugs con `it.fails`, corregidos y convertidos en tests normales:
1. IMPORTANTE · `imageSize` aceptaba PNG sin firma completa ni IHDR → corregido.
2. IMPORTANTE · `imageSize` aceptaba segmento SOF truncado → corregido.
3. IMPORTANTE · `parseImageDataUrl` lanzaba con base64 de longitud inválida → devuelve null.
4. IMPORTANTE · `pharmacyLogo` aceptaba base64 no canónico (manipulado) → se exige canónico.

Revisión normal (`review`), 4 rondas:
5. IMPORTANTE · Respaldo automático quedaba publicado aunque fallara la copia de comprobantes (posponía el reintento 5 h) → se publica solo tras el espejo.
6. IMPORTANTE · El logo podía tapar el membrete en Excel → columnas reservadas según ancho real; tablas angostas, fila propia.
7. IMPORTANTE · Restaurar una carpeta de respaldos automáticos traída de otra PC no recuperaba su `comprobantes` → corregido.
8. IMPORTANTE · Copia a USB publicaba el `.db` aunque fallaran los comprobantes (y pisaba la copia anterior) → copia pendiente y publicación al final.
9. IMPORTANTE · Fallo al recuperar comprobantes durante la restauración solo se registraba → se recuperan antes del reemplazo y, si falla, se cancela con mensaje claro.
Ronda 4: sin hallazgos. Typecheck y 1608 tests en verde.
Total: 9 hallazgos, 9 corregidos, 0 justificados.

## 2026-12-14 · Usuarios: «Activar en la nube» para usuarios previos a la nube

Revisión normal (`review`), 2 rondas:
1. IMPORTANTE · El estado «Sin cuenta en la nube» no se refrescaba tras crearse la cuenta en segundo plano → la lista se recarga tras cada sincronización mientras haya pendientes.
Ronda 2: sin hallazgos. Typecheck y 1608 tests en verde.
Total: 1 hallazgo, 1 corregido, 0 justificados.

