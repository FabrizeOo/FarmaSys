# PROYECTO: FarmaSys — Sistema de gestión para farmacias/boticas en Perú

Eres un ingeniero de software senior. Vas a construir de principio a fin una aplicación
de escritorio completa, lista para instalar y usar en una farmacia real en Perú.
Lee todo este documento antes de empezar.

## 0. FORMA DE TRABAJO
1. Primero guarda este documento completo como CLAUDE.md en la raíz del proyecto,
   para que el contexto persista entre sesiones.
2. Muéstrame un plan general (fases, estructura de carpetas, diagrama ER en Mermaid)
   y espera mi OK solo esta vez. Después trabaja de forma autónoma fase por fase.
3. Al terminar cada fase: corre el typecheck, los tests y la app; corrige errores;
   haz un commit de git con mensaje descriptivo; y dame un resumen de 3-5 líneas.
4. Solo detente a preguntarme cuando necesites: credenciales (URL y clave de Supabase),
   elegir proveedor PSE/OSE de SUNAT, o una decisión de negocio que no puedas deducir.
   Para todo lo demás, elige la opción estándar más sensata y anótala en DECISIONES.md.
5. Si un requisito normativo peruano no está claro, implementa la versión configurable
   y anótalo en PENDIENTES_NORMATIVOS.md para que lo valide el Químico Farmacéutico
   o el contador.

## 1. STACK (no cambiar sin preguntarme)
- Electron + React + TypeScript (strict) + Vite
- Tailwind CSS + shadcn/ui, íconos lucide-react, gráficos Recharts
- Formularios con react-hook-form + Zod; estado con Zustand; tablas con TanStack Table
- SQLite local con better-sqlite3 + Drizzle ORM (fuente de verdad para vender)
- Nube: Supabase (plan gratuito): PostgreSQL, Auth, Row Level Security, Storage,
  Realtime y Edge Functions. Cliente @supabase/supabase-js. Supabase CLI para migraciones.
- electron-builder: instalador .exe (NSIS) para Windows 10/11
- electron-updater con GitHub Releases para actualizaciones automáticas
- Vitest para tests de lógica de negocio

## 2. PRINCIPIOS
- LOCAL-FIRST: vender, cobrar, imprimir, comprar y cerrar caja debe funcionar 100% sin
  internet. La nube es para respaldo, multi-PC y dashboard remoto.
- Interfaz en español, simple y amigable para personal no técnico: botones grandes,
  textos claros, confirmaciones antes de acciones destructivas, mensajes de error
  comprensibles (nunca errores técnicos crudos al usuario). Tema claro/oscuro.
- Moneda S/ con 2 decimales (usar enteros en céntimos o decimal seguro, nunca float
  para dinero). Zona horaria America/Lima. IGV 18% configurable. Afectación tributaria
  por producto (gravado / exonerado / inafecto).
- Todas las tablas: id UUID, created_at, updated_at, deleted_at (borrado lógico),
  synced_at, branch_id (sucursal).
- Auditoría de toda acción importante: usuario, acción, entidad, valores antes/después,
  fecha, PC.
- Arquitectura Electron segura: contextIsolation activado, nodeIntegration desactivado,
  preload con API IPC tipada. Toda la lógica de base de datos en el proceso main.
- Código modular por dominio (productos, inventario, ventas, caja, etc.).

## 3. SEGURIDAD CON SUPABASE (obligatorio)
- La app solo usa la clave pública (anon/publishable). La service_role key JAMÁS va
  en el código ni en el instalador; solo existe dentro de Edge Functions.
- RLS activado en todas las tablas, con políticas por sucursal y por rol.
- El proyecto de Supabase es nuevo (2026): cada tabla expuesta por la API necesita
  GRANT explícito para el rol authenticated además de sus políticas RLS. No dar
  permisos a anon salvo lo estrictamente necesario.
- La URL y la clave pública se ingresan en el asistente de primer arranque y se guardan
  cifradas con safeStorage de Electron.

## 4. ROLES Y USUARIOS
- Roles: Administrador/Dueño, Químico Farmacéutico (Director Técnico),
  Técnico/Cajero, Almacenero. Permisos granulares editables por el administrador.
- Usuarios en Supabase Auth + tabla profiles (rol, sucursal, PIN de supervisor hasheado).
- Login offline: si el usuario ya inició sesión antes en esa PC, guardar hash argon2
  local de su contraseña y su rol para permitir acceso sin internet.
- Crear/desactivar usuarios solo vía Edge Function que valide que quien llama es admin.
- Bloqueo tras 5 intentos fallidos. Cierre de sesión por inactividad configurable.
- PIN de supervisor para: anular venta, descuento mayor al límite del rol, ajustar stock,
  dar de baja productos, reabrir caja.
- El cajero nunca ve costos ni utilidades.

## 5. MÓDULOS

### 5.1 Asistente de primer arranque
Datos de la farmacia: RUC, razón social, nombre comercial, dirección, N° de autorización
sanitaria, Director Técnico (nombre y CQFP), series de comprobantes, IGV, logo,
impresora de tickets, conexión a Supabase, usuario administrador.

### 5.2 Productos
- Campos: código interno, código(s) de barras, nombre comercial, DCI (principio activo),
  concentración, forma farmacéutica, presentación, laboratorio, N° de registro sanitario,
  código DIGEMID, categoría, condición de venta (sin receta / con receta /
  receta especial controlada), afectación IGV, stock mínimo, ubicación en estante, activo.
- Unidades de venta con conversión (caja = 10 blísters = 100 tabletas), cada una con
  su precio.
- Búsqueda instantánea por nombre, DCI, código de barras o laboratorio.
- Mostrar genéricos equivalentes (mismo DCI + concentración + forma).
- Importación masiva desde Excel con plantilla descargable y validación por fila.
- Historial de precios.

### 5.3 Inventario
- Lotes con fecha de vencimiento. Salida FEFO automática.
- Productos vencidos bloqueados para la venta automáticamente.
- Alertas: stock bajo el mínimo; por vencer a 30/60/90 días (configurable); vencidos.
- Kardex por producto, físico y valorizado (costo promedio), con exportación a Excel.
- Movimientos: compra, venta, devolución de cliente, devolución a proveedor, ajuste,
  baja por vencimiento, merma, transferencia entre sucursales. Motivo obligatorio
  en ajustes y bajas.
- Toma de inventario físico: lista generada, ingreso de lo contado, diferencias,
  confirmación con PIN.
- El stock NUNCA se guarda como número editable: siempre se deriva de los movimientos
  (puede haber una tabla de saldo cacheado, recalculable).

### 5.4 Compras (ingreso de productos)
- Proveedores/droguerías (RUC, contacto, condiciones de pago).
- Registrar compra: proveedor, tipo y N° de comprobante, fecha, ítems con lote,
  vencimiento, unidad, cantidad, costo, bonificaciones.
- Al confirmar: crea/actualiza lotes, genera kardex, recalcula costo promedio.
- Precio de venta sugerido por margen configurable por categoría.
- Advertencia si el vencimiento es menor a X meses (configurable).
- Sugerencia de pedido según stock mínimo y rotación de los últimos 30 días.
- Cuentas por pagar a proveedores.

### 5.5 Punto de venta (la pantalla más importante: debe ser rapidísima)
- Lector de código de barras y búsqueda por teclado. Atajos: F2 buscar, F4 cliente,
  F9 cobrar, F10 venta en espera, Esc cancelar.
- Venta por caja, blíster o unidad. Muestra stock, lote y vencimiento.
- Ofrece genéricos equivalentes más baratos.
- Producto con receta: formulario de receta (médico, CMP, paciente, fecha).
- Producto controlado: registro especial obligatorio + aprobación del Químico
  Farmacéutico con su PIN.
- Descuentos por ítem o total, con límite por rol.
- Pago mixto: efectivo, Yape, Plin, tarjeta, transferencia. Cálculo de vuelto.
- Comprobante: boleta, factura o nota de venta interna.
  Boleta mayor a S/700: exigir DNI/CE del cliente. Factura: exigir RUC válido
  (validar dígito verificador).
- Ticket para impresora térmica 80 mm (ESC/POS) con QR, y opción PDF A4.
- Ventas en espera. Anulación con motivo y PIN, devolviendo stock al lote original.
- Clientes frecuentes con historial de compras.

### 5.6 Caja
- No se puede vender sin caja abierta. Apertura con monto inicial.
- Ingresos y egresos de caja con motivo.
- Cierre con arqueo por método de pago: esperado vs contado, diferencia, observaciones.
  Reporte imprimible.
- Historial por usuario, PC y día.

### 5.7 Facturación electrónica SUNAT
- Integración con un PSE/OSE vía API REST detrás de una interfaz común (adapter),
  para cambiar de proveedor sin tocar el resto del código.
- El envío se hace desde una Supabase Edge Function (el token del proveedor vive
  en los secretos de Supabase, no en el instalador).
- Sin internet: el comprobante queda pendiente en SQLite y se envía al reconectar,
  con reintentos automáticos.
- Guardar XML, CDR y estado (pendiente / aceptado / rechazado / anulado) en un bucket
  privado de Supabase Storage y referencia local.
- Notas de crédito para devoluciones y anulaciones.
- Modo beta (pruebas) y producción.
- ANTES de implementar esta fase, preséntame 3 proveedores PSE/OSE populares en Perú
  con costos aproximados y requisitos, y espera mi elección. Mientras tanto, deja
  el adapter con un proveedor simulado (mock) para que todo lo demás funcione.

### 5.8 Dashboard
- Tarjetas: ventas de hoy, número de ventas, ticket promedio, utilidad bruta,
  comparación con ayer y con el mismo día de la semana anterior.
- Gráficos: ventas por día (30 días), ventas por hora, por método de pago,
  por categoría y por usuario.
- Top 10 productos por cantidad y por utilidad. Productos sin movimiento en 90 días.
- Alertas: stock bajo, por vencer, vencidos, comprobantes SUNAT pendientes,
  estado de sincronización.
- Valor del inventario a costo y a precio de venta.
- Filtro por rango de fechas y sucursal. Cada rol ve solo lo que le corresponde.

### 5.9 Reportes (exportables a Excel y PDF)
- Ventas detalladas, por producto, por usuario, por comprobante.
- Compras por proveedor. Kardex valorizado.
- Vencidos y bajas. Registro de recetas. Registro de sustancias controladas.
- Reporte mensual de precios para el Observatorio de Precios de DIGEMID
  (investiga el formato vigente; si no es posible confirmarlo, hazlo configurable
  y anótalo en PENDIENTES_NORMATIVOS.md).
- Registro de ventas para el contador.

### 5.10 Configuración
Datos de la farmacia, series, IGV, márgenes por categoría, días de alerta de
vencimiento, límites de descuento por rol, impresora, conexión a Supabase,
respaldos, sucursales.

## 6. SINCRONIZACIÓN CON SUPABASE
- Esquema Postgres espejo del local, como migraciones SQL versionadas en
  supabase/migrations, con RLS, GRANTs, políticas y triggers de updated_at.
- Motor en segundo plano:
  - Sube cambios pendientes (synced_at nulo o menor que updated_at) en lotes.
  - Baja cambios de otras PCs con Realtime cuando hay conexión, y por updated_at
    al reconectar.
  - Conflictos: "última escritura gana", excepto stock (siempre derivado de
    movimientos, que solo se insertan, nunca se editan).
  - Reintentos con backoff. Nunca bloquea la interfaz.
- Indicador visible: Sincronizado / Pendiente (N) / Sin conexión.

## 7. DISPONIBILIDAD Y RESPALDOS (el plan gratuito de Supabase se pausa tras
## 7 días sin actividad y no incluye respaldos)
- Workflow de GitHub Actions que haga una consulta liviana a Supabase cada 2-3 días.
- Workflow de GitHub Actions diario con pg_dump, respaldo cifrado, conservando 30 días.
- Respaldo local automático diario de SQLite en cada PC (últimos 30) y botón
  "Respaldar ahora" a carpeta o USB.
- Restauración guiada desde la app, probada con un test.

## 8. DATOS DE PRUEBA
Semilla con 30 productos comunes en Perú (paracetamol, ibuprofeno, amoxicilina,
omeprazol, loratadina, etc.) con lotes y vencimientos variados (incluye algunos
vencidos y por vencer), 3 proveedores, 4 usuarios (uno por rol) y 60 días de ventas
simuladas para que el dashboard se vea con datos. Debe poder borrarse con un botón
antes de pasar a producción.

## 9. ENTREGABLES FINALES
- Instalador .exe con ícono, acceso directo en escritorio y menú inicio.
- Actualizaciones automáticas configuradas.
- README.md técnico: cómo correr en desarrollo, compilar, publicar actualizaciones.
- GUIA_SUPABASE.md: paso a paso para crear los proyectos (uno de pruebas y uno de
  producción), aplicar migraciones, desplegar Edge Functions y cargar secretos
  en GitHub Actions.
- MANUAL_USUARIO.md en español sencillo para el personal de la farmacia.
- Checklist de pruebas finales: venta sin internet y sincronización posterior,
  cierre de caja con diferencia, compra con lotes, producto vencido bloqueado,
  venta con receta y controlado, anulación, dos PCs sincronizando, restauración
  de respaldo, permisos por rol.

## 10. ORDEN DE FASES
1. Estructura base, layout, IPC, SQLite y migraciones
2. Esquema completo de base de datos + semilla
3. Usuarios, roles, login (online y offline), auditoría
4. Productos e inventario (lotes, FEFO, kardex, alertas)
5. Compras y proveedores
6. Punto de venta + impresión
7. Caja
8. Dashboard
9. Reportes
10. Supabase: migraciones, RLS, sincronización, Storage
11. Facturación electrónica (tras mi elección de proveedor)
12. Respaldos, keep-alive, instalador, actualizaciones y documentación

## 11. TRABAJO EN EQUIPO CON CODEX

Tengo instalado el plugin de Codex para Claude Code. Durante TODO el proyecto
trabajarás en pareja con Codex. Tú eres el líder técnico e implementador principal;
Codex es tu revisor independiente y un segundo desarrollador para tareas acotadas.
Ninguno da por terminado algo que el otro no haya revisado.

### Antes de empezar
- Verifica que el plugin funcione con /codex:setup. Si falta login, avísame para
  que ejecute !codex login. Si no puedes ejecutar un comando del plugin por tu cuenta,
  dime exactamente qué comando escribir y espera el resultado.
- NO actives el "review gate" automático (genera bucles largos y consume mucho uso).
  Las revisiones las disparas tú en los momentos definidos abajo.

### 1. Revisión del plan
Antes de mostrarme el plan general (paso 0.2), pídele a Codex una revisión adversarial
del plan y del esquema de base de datos con /codex:adversarial-review, enfocada en:
modelo de datos para inventario por lotes, sincronización offline/online,
seguridad RLS y riesgos de la arquitectura. Incorpora lo que sea válido y
muéstrame el plan ya mejorado junto con un resumen de lo que Codex objetó.

### 2. Revisión al terminar cada fase (obligatoria, antes del commit)
- Corre /codex:review sobre los cambios de la fase (en segundo plano con
  --background si es grande; consulta con /codex:status y /codex:result).
- Clasifica cada hallazgo: CRÍTICO (bug, pérdida de datos, seguridad, dinero mal
  calculado), IMPORTANTE (lógica dudosa, falta de validación, performance),
  MENOR (estilo, nombres).
- CRÍTICO e IMPORTANTE: corrígelos y vuelve a pedir revisión hasta que Codex no
  encuentre problemas críticos.
- Si no estás de acuerdo con un hallazgo, no lo ignores: justifica por qué en el
  registro de revisiones.

### 3. Revisión adversarial en módulos de alto riesgo
Además de la revisión normal, usa /codex:adversarial-review pidiéndole que intente
romper la lógica en:
- Cálculos de dinero, IGV, descuentos, vuelto y redondeos
- Stock, lotes, FEFO y kardex (ventas simultáneas, anulaciones, devoluciones)
- Sincronización offline/online y conflictos entre 2 PCs
- Políticas RLS, GRANTs, manejo de claves y Edge Functions (que nada sensible
  quede expuesto en el instalador)
- Facturación electrónica SUNAT (reintentos, duplicados, notas de crédito)
- Caja (arqueo, cierres, reaperturas)
- Respaldos y restauración

### 4. Delegar tareas a Codex
Usa /codex:rescue para darle a Codex tareas independientes y bien delimitadas,
mientras tú avanzas en otra cosa. Buenos candidatos:
- Escribir tests unitarios y de integración de la lógica que tú implementaste
  (así los tests no los escribe el mismo autor del código)
- Generación de tickets ESC/POS y PDFs
- Importador de Excel con validaciones
- Workflows de GitHub Actions (keep-alive y pg_dump)
- Datos de prueba (semilla)
Reglas para delegar:
- Dale una instrucción completa: objetivo, archivos que puede tocar, archivos que
  NO debe tocar, criterios de aceptación y cómo probarlo.
- Nunca trabajen los dos sobre los mismos archivos al mismo tiempo.
- Todo lo que entregue Codex lo revisas tú antes de integrarlo, con el mismo
  rigor que él aplica a tu código. Corre los tests antes del commit.

### 5. Cuando se atasquen
- Si un bug no se resuelve después de 2 intentos tuyos, pásaselo a Codex con
  /codex:rescue incluyendo el error, lo que ya probaste y tu hipótesis.
- Si tú y Codex no se ponen de acuerdo después de 2 rondas, no sigan discutiendo:
  detente y preséntame ambas posturas en 5 líneas cada una, con tu recomendación,
  y yo decido.

### 6. Registro
Mantén el archivo REVISIONES_CODEX.md con una entrada por revisión:
fecha, fase, tipo de revisión, hallazgos (con severidad), qué se corrigió,
qué se rechazó y por qué. En el resumen que me das al final de cada fase,
incluye una línea: "Revisión Codex: X hallazgos, Y corregidos, Z justificados".

### 7. Cierre del proyecto
Antes de generar el instalador final, pide a Codex una revisión adversarial
completa de todo el proyecto con foco en seguridad, integridad de datos y
casos borde del punto de venta. Corrige lo crítico y deja el resto documentado
en PENDIENTES.md.

## 12. REQUISITOS ADICIONALES (aprobados 2026-11-13)
- Plan v2 (PLAN.md) aprobado, incluidas las propuestas de §5: aprobaciones con PIN
  offline van a la cola de revisión del supervisor; la sobreventa entre PCs genera una
  "discrepancia de stock" auditada (sin cupos por terminal).
- **Modo una sola PC**: muchas farmacias tienen una sola computadora. La app debe
  funcionar completa sin Supabase (la nube es opcional: respaldo y dashboard remoto).
  Sin nube: sin restricciones multi-PC, enrolamiento y series locales automáticas.
- **Modo configuración**: área protegida (solo administrador, con PIN) para configurar
  todo el sistema: farmacia, series, impuestos, impresora, nube, usuarios, sucursales,
  terminales, respaldos, rendimiento y datos de prueba.
- **Compatibilidad y rendimiento**: debe funcionar en PCs antiguas y nuevas.
  Builds Windows x64 y 32 bits (ia32); consumo de memoria bajo, arranque rápido,
  tablas virtualizadas, sin animaciones pesadas y un "modo liviano" para PCs antiguas.
  Ver DECISIONES.md sobre versiones de sistema operativo soportadas.
- **Boletas/facturación**: investigar desde ya proveedores PSE/OSE y el formato de
  boleta/ticket (requisitos SUNAT del comprobante impreso) para presentarlos al usuario.
