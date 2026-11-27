# Manual de FarmaSys

## Empezar

Abra FarmaSys con su acceso del escritorio. La primera vez, el encargado puede configurar una farmacia nueva: complete los datos de la farmacia, del Director Técnico, los comprobantes y el usuario administrador. Anote su usuario y guarde su contraseña y PIN en un lugar seguro. Puede trabajar solo en esta computadora.

Si la farmacia ya usa FarmaSys en otra computadora, elija **Unirse a una farmacia existente**. Pida ayuda al administrador: necesita internet, la dirección y clave pública de la farmacia y su usuario administrador. Elija PC de caja o PC de administración según el trabajo que hará. Espere a que termine de traer la información. No cree otra farmacia para agregar una computadora.

Los datos de ejemplo sirven para practicar. No registre ventas reales mientras esté practicando.

## Ingresar

Escriba su usuario y contraseña. Si recibió una contraseña temporal, el programa le pedirá cambiarla. No comparta su contraseña ni su PIN. Cierre su sesión al terminar el turno.

En una computadora nueva de una farmacia conectada a la nube, el primer ingreso necesita internet. Después puede ingresar sin conexión durante el plazo permitido por el administrador (normalmente 30 días). Cada vez que ingresa con internet, el plazo vuelve a empezar. Los usuarios que ya existían antes de conectar la farmacia a la nube también tienen 30 días: si su acceso vence y no puede entrar aunque tenga internet, pida al administrador que restablezca su contraseña (Configuración → Usuarios) con internet. Si se bloquea por intentos fallidos, espere el plazo indicado o avise al administrador.

## Vender

Primero abra su caja e indique cuánto efectivo tiene para comenzar.

1. Entre al punto de venta. Escanee el producto o búsquelo por nombre, principio activo o laboratorio.
2. Agregue el producto. Revise cantidad, unidad (caja, blíster, tableta…), precio y disponibilidad. No confunda una caja con una tableta. El programa elige primero los lotes que vencen antes y no permite vender vencidos.
3. Elija boleta, factura o nota de venta. La nota de venta es un registro interno. Para factura complete el RUC y los datos del cliente; para boletas mayores a S/700 se exige identificación.
4. Agregue al cliente si corresponde. Revise descuentos; si exceden su límite, un supervisor debe autorizar con su PIN.
5. Presione **Cobrar**, revise los medios de pago y confirme la venta. Luego puede imprimir el comprobante o guardarlo en PDF según las opciones disponibles.

| Tecla | Para qué sirve |
|---|---|
| F2 | Buscar un producto |
| F4 | Datos del cliente |
| F9 | Cobrar |
| F10 | Dejar la venta en espera para atender otra |
| Esc | Limpiar la búsqueda; con la búsqueda vacía, cancelar la venta actual tras confirmar |

Recupere una venta en espera desde el punto de venta y revise el contenido antes de cobrarla.

**Receta:** al cobrar complete médico, CMP, paciente y fecha. Si es un producto controlado, complete también el número de receta especial y solicite el PIN de un Químico Farmacéutico autorizado. No use el PIN de otra persona.

**Pagos mixtos:** use **Agregar otro medio de pago** para combinar efectivo, Yape, Plin, tarjeta o transferencia (hasta cuatro líneas). Los montos deben sumar el total de la venta. Registre el número de operación cuando corresponda. En efectivo, escriba lo que entrega el cliente en **Efectivo recibido**. El vuelto se calcula solo sobre esa parte. Ejemplo: venta S/30, Yape S/20 y efectivo S/10; si recibe un billete de S/20, devuelve S/10.

## Anular una venta

Abra la lista de ventas de hoy, seleccione la venta y elija anular. Escriba el motivo y solicite la autorización con PIN. Revise el resultado antes de devolver dinero. El programa devuelve las cantidades a los lotes originales. Con nube, haga la anulación en la computadora donde se emitió la venta. Si la caja está cerrada, avise al responsable para seguir el procedimiento permitido; no registre una venta negativa.

## Caja

Abra con el monto inicial real. Para añadir o retirar dinero fuera de una venta, registre un ingreso o egreso y explique el motivo.

Al terminar, entre a Caja y cierre con arqueo: cuente lo que tiene y complete el monto por cada medio de pago. Compare **esperado**, **contado** y **diferencia**. Si no coinciden, vuelva a contar y deje una observación. No cambie el contado para ocultar la diferencia. Confirme y conserve el reporte. En el historial puede revisar cierres anteriores; reabrir exige motivo y autorización.

## Productos y unidades

En Productos busque por nombre o código. Al crear o editar revise presentación, laboratorio, condición de venta, vencimientos y datos del producto. En **Unidades de venta**, indique cuántas unidades pequeñas contiene cada presentación y su precio. Por ejemplo, caja de 100 tabletas y blíster de 10 tabletas. Revise las conversiones antes de vender. Puede escoger un nombre sugerido o escribir otro. Asigne cada código de barras a la presentación correcta.

El inventario inicial sirve para cargar existencias de productos que aún no tienen movimientos. Después registre entradas mediante compras o ajustes autorizados. La importación desde Excel ofrece una plantilla y señala las filas que deben corregirse.

## Inventario

En **Alertas** revise productos con poco stock, próximos a vencer y vencidos. Separe físicamente los vencidos para que nadie los entregue. En **Kardex** puede consultar las entradas y salidas por producto y lote.

En **Ajustes y bajas**, elija producto, lote, cantidad y motivo. Use baja por vencimiento para vencidos y merma para pérdidas o daños. Un supervisor autoriza con su PIN.

En **Toma de inventario**, genere la lista, cuente por lote y escriba lo que encontró. Revise diferencias y avisos de movimientos durante el conteo. Si hubo ventas mientras contaba, vuelva a comprobar el lote afectado. Confirme con autorización; los lotes sin contar no se ajustan.

## Compras

En Compras use **Proveedores** para registrar la droguería. Entre en **Nueva compra** y complete proveedor, comprobante y fecha. Agregue cada producto con su lote, vencimiento, unidad, cantidad y costo; registre las bonificaciones cuando corresponda. Revise todo y confirme para ingresar las existencias. Consulte **Compras registradas** para revisar lo guardado, **Cuentas por pagar** para pagos pendientes y **Pedido sugerido** para preparar reposiciones.

## Reportes e indicadores

En Reportes elija el informe y las fechas, consulte el resultado y use las opciones de Excel o PDF. Revise ventas, compras, vencidos y registros de recetas según los permisos de su usuario.

En Indicadores puede revisar ventas, cantidades, gráficos y alertas. Cambie las fechas para comparar períodos. Los costos y ganancias solo aparecen a las personas autorizadas. Entregue los reportes contables al encargado para su revisión.

## Configuración y copias de seguridad

El administrador entra a Configuración y desbloquea el modo configuración con su PIN. Al terminar puede usar **Bloquear configuración**. En **Usuarios** crea, desactiva o restablece contraseñas; en **Roles y permisos** define qué puede hacer cada persona. **Esta computadora** permite cambiar la apariencia y activar el modo liviano.

En **Respaldos** el programa guarda copias al comenzar el día, a las 12:00, a las 18:00, cada cinco horas mientras está abierto y al cerrar caja. Conserva los últimos 30 días y al menos las diez copias más recientes. Revise la fecha del último respaldo y cualquier aviso de falta de espacio.

Use **Respaldar ahora** para guardar otra copia y **Copiar a USB u otra carpeta** para llevarla a un lugar seguro. Espere la confirmación antes de retirar la USB. Una copia en el mismo disco no protege si se daña la computadora.

Para recuperar datos, pida al administrador entrar en **Respaldos** y elegir **Restaurar** en la lista o **Restaurar desde un archivo…**. Revise fecha y archivo: los datos de esta PC volverán al estado de esa copia y se perderán los cambios posteriores. Escriba **RESTAURAR** y confirme solo si corresponde. Se guarda una copia previa en “antes-de-restaurar” y el programa se reinicia. Si usa nube, volverá a traer sus datos al reiniciar; consulte al encargado antes de restaurar una farmacia con varias PCs.

En **Nube**, el administrador conecta la farmacia siguiendo la guía del técnico. La barra superior indica **Solo esta PC**, **Sincronizado**, **Pendiente** o **Sin conexión**. Antes de apagar, espere a que esté sincronizado si necesita que otra PC reciba sus cambios.

En **SUNAT e impresora**, el encargado revisa la impresión y el modo de facturación. El modo de pruebas no produce comprobantes válidos para clientes. No cambie a producción sin la validación del responsable.

## Si no hay internet

Puede seguir vendiendo, comprando y cerrando caja con los datos disponibles en esta PC. Los cambios pendientes se enviarán cuando vuelva la conexión. Los comprobantes que requieren envío quedan pendientes; no suponga que ya fueron aceptados. Evite vender la última unidad desde varias computadoras desconectadas. Avise al encargado si aparece una diferencia de existencias o una autorización pendiente de revisión.

## Preguntas frecuentes

**No puedo vender.** Compruebe que abrió caja, eligió una unidad y hay existencias disponibles no vencidas. Lea el aviso y, si sigue igual, llame al encargado.

**No veo una opción.** Su usuario puede no tener permiso. Pida al administrador que lo revise.

**No sale el ticket.** Revise papel, encendido y conexión de la impresora. Consulte la venta guardada antes de volver a cobrar: no cobre dos veces.

**La otra computadora no ve mis cambios.** Revise la conexión y el indicador de ambas PCs. Espere a que terminen los pendientes. Si persiste, avise al responsable.

**Olvidé mi contraseña o PIN.** Pida al administrador que lo restablezca. No cree otro usuario para resolverlo.

**Falló un respaldo.** Avise al encargado y revise espacio libre. Haga una copia manual y compruebe que figure en la lista.
