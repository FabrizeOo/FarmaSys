# Pendientes técnicos

## Fase 4 (productos e inventario)
- **Rendimiento del costo promedio:** `averageCostMicro` recorre todo el kardex del producto en cada salida, y lo hará en cada venta en la Fase 6. Con historiales grandes conviene un caché de costo promedio por (sucursal, producto), recalculable, para cumplir la meta de buscar + cobrar en menos de 150 ms.
- **Importación de Excel:** carga el .xlsx completo en memoria. El límite es de 10 MB y solo admin/QF pueden importar, pero un archivo comprimido malicioso podría descomprimirse a mucha memoria. Riesgo aceptado.
- **Transferencias entre sucursales:** se postergan a la Fase 10.
- **Índice de búsqueda:** `reindexProduct` borra por `product_id` (columna UNINDEXED, recorrido lineal). Con catálogos de decenas de miles de productos, conviene mapear al `rowid`.
- **Residuo de valorización (Codex #16):** al agotar un producto puede quedar un residuo ≤ 0,5 microcéntimos por unidad. Si se necesita conservación exacta, guardar el costo total por movimiento de salida (columna nueva) en lugar de solo el unitario.

## Fase 8 — Dashboard
- Valor del inventario a costo: el primer cálculo recorre todo el kardex (costo promedio); con más de ~1 M de movimientos tarda segundos (luego se reutiliza). En la fase de sincronización, mantener un saldo valorizado por producto actualizado en la misma transacción del movimiento, o calcularlo en el worker.
- El filtro de sucursal solo sirve cuando haya varias sucursales sincronizadas (fase 10); hoy solo el administrador puede elegir otra.

## Fase 9 — Reportes
- Los reportes se construyen en el worker, pero la exportación completa (2 años, cientos de miles de filas) aún arma todo en memoria antes de escribir el Excel/PDF. Si una farmacia llega a ese volumen, escribir el Excel por lotes (`exceljs` streaming) y limitar el PDF por periodo.
- DIGEMID para meses cerrados: no hay historial de activación de productos/empaques; se aproxima con `updated_at` (ver DECISIONES). Si se necesita exactitud, guardar una instantánea mensual inmutable del catálogo de precios.
- ~~Logo en el membrete~~: resuelto el 2026-12-14 (Configuración › Farmacia). Falta pedirlo también en el asistente de primer arranque.
- El menú "Reportes" se muestra con `reportes.ver`; un rol personalizado que solo tenga `reportes.regulatorios` no lo verá (los roles por defecto tienen ambos).

## Fase 10 — Supabase
- **Riesgo residual aceptado**: quien controla Windows en una PC enrolada puede leer su base local y sus credenciales de máquina, y alterar su propio kardex. El servidor no reejecuta toda la lógica de negocio: valida identidad, sucursal, tablas, seguridad, series, lotes e invariantes de venta.
- **Costo definitivo en el servidor** (promedio en orden `seq`, stock negativo, ajustes de valoración): no implementado; se mantiene el costo provisional de cada PC. Requiere definir la valorización con sobreventa (revisión Codex).
- Referencias entre filas de distintas sucursales (p. ej. una venta que apunte a una caja de otra sucursal) no se validan en el servidor (no hay claves foráneas).
- Ajustes de impresora: se excluyen de la sincronización por clave (`impresora_tickets`); conviene moverlos a `local_meta` en una próxima migración.
- **Cuentas en la nube pendientes**: la creación de la cuenta de un usuario (con su contraseña) se guarda solo en memoria hasta que su perfil sube; si la app se cierra antes (p. ej. sin internet), el administrador debe restablecer la contraseña de ese usuario desde una PC conectada.
- **Usuarios previos a la nube**: al conectar, solo el administrador que conecta recibe cuenta en la nube; los demás la obtienen cuando el administrador restablece su contraseña. Desde 2026-11-26 su ingreso sin internet vence a los 30 días de conectar (DECISIONES.md), así que el administrador debe restablecerles la contraseña dentro de ese plazo. Desde 2026-12-14 la pantalla Usuarios los marca («Sin cuenta en la nube · vence …») y ofrece «Activar en la nube».
- **Desconectar una PC de la nube** (o cambiar de proyecto) no tiene pantalla todavía: hoy se hace revocando su cuenta de máquina en Supabase (GUIA_SUPABASE.md §9).
- **Restauración de respaldos** desde la app: fase 12 (los archivos ya se generan y verifican).

- **Decisión del usuario — Windows 32 bits**: ver DECISIONES.md (fase 12). Hoy solo se compila x64.
