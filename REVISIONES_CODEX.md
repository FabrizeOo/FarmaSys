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
