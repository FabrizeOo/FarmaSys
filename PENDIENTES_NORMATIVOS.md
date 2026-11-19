# Pendientes normativos (validar con Químico Farmacéutico / contador)

Fuente principal: `docs/investigacion/FORMATO_BOLETA.md` y `docs/investigacion/PSE_OSE.md` (investigación de Codex, 2026-11-13). Cada punto con [VERIFICAR] allí debe cerrarse antes de producción.

## Facturación electrónica
1. **Boleta sin internet (decisión de fase 11).** Con un PSE de firma remota (p. ej. Nubefact), sin internet no existe XML firmado ni hash, así que el ticket impreso no puede llevar QR/hash válidos. Opciones: (a) imprimir ticket "pendiente de emisión" y reimprimir/enviar la representación válida al reconectar; (b) firmar localmente con certificado digital propio (SEE del contribuyente + OSE), que permite imprimir QR/hash sin internet pero exige guardar el certificado en cada PC. Validar con el contador y el proveedor.
2. **Umbral de S/700 en boletas**: se exige DNI/CE y nombre cuando el total **supera** S/700,00 (S/700,01 sí; S/700,00 no). Implementado como `total > 70000` céntimos. R.S. 007-99 art. 8.3.10 (mod. R.S. 303-2018).
3. **Plazos de envío**: factura 3 días calendario; boleta individual 5 días; boletas por resumen diario 7 días. El sistema alertará antes del vencimiento.
4. **Baja vs. nota de crédito**: la baja (comunicación/resumen) solo para comprobantes **no otorgados**; si el cliente ya recibió el comprobante, la anulación/devolución va con nota de crédito. Confirmar con el contador el cómputo del plazo de baja (desde emisión vs. desde CDR, regla técnica 2957).
5. **Nota de venta interna**: no es comprobante de pago. Se imprimirá "NOTA DE VENTA INTERNA — NO ES COMPROBANTE DE PAGO" con numeración propia (decisión de diseño, no leyenda legal).
6. **Afectación de medicamentos**: no se presume exoneración. El contador debe validar la afectación de cada producto (gravado/exonerado/inafecto) y el beneficio del art. 2.p de la Ley del IGV.
7. **Token del PSE en modo una sola PC (sin Supabase)**: CLAUDE.md §5.7 pide que el token viva en secretos de Supabase. Sin nube, el token tendría que guardarse en la PC (cifrado con safeStorage). Decisión del dueño en la fase 11.
- **Costo de inventario con o sin IGV (Fase 5):** hoy el costo de compra se registra con IGV. Si la farmacia está en el Régimen General/MYPE y usa el IGV como crédito fiscal, el contador puede pedir valorizar sin IGV. Validar con el contador.
