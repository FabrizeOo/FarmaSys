# Decisiones técnicas (tomadas de forma autónoma)

Formato: fecha — decisión — motivo.

- 2026-11-13 — Build con `electron-vite` — integra Vite para main/preload/renderer con HMR; estándar de facto para Electron + Vite.
- 2026-11-13 — Rama principal `main`, repositorio git local en la raíz del proyecto.
- 2026-11-13 — Codex se invoca con `--model gpt-6.1-sol` en cada llamada del plugin — el modelo de `~/.codex/config.toml` (`gpt-5.5`) no está soportado con login de ChatGPT; se pasa por llamada para no modificar la configuración global del usuario.
- 2026-11-13 — Sistemas operativos: Windows 10 y 11 (64 y 32 bits) como objetivo principal; builds adicionales para Linux (AppImage/deb) y macOS 11+ sin costo extra. **Windows 7/8/8.1 no se soportan**: la última versión de Electron que corre en ellos (v22) dejó de recibir parches de seguridad en 2023, y un sistema que maneja dinero y datos de salud no debe correr en un navegador sin parches. Si una farmacia tiene Windows 7, se recomienda instalar Windows 10 o Linux (funciona en PCs de 2010 en adelante con 4 GB de RAM).
- 2026-11-13 — Rendimiento en PCs antiguas: objetivo de 4 GB de RAM y CPU de doble núcleo. "Modo liviano" desactiva animaciones, sombras y gráficos en vivo; tablas virtualizadas; rutas con carga diferida; arranque con ventana mínima.
- 2026-11-13 — Modo una sola PC: Supabase opcional. Sin nube configurada, la terminal se autoenrola localmente con series B001/F001 y no hay restricciones multi-PC. Se puede pasar a multi-PC después desde el modo configuración.
- 2026-11-13 — TypeScript 6.0.3 (no 7.0): la 7 es el compilador nativo nuevo y herramientas como drizzle-kit aún dependen de la API JS de TypeScript.
- 2026-11-13 — better-sqlite3 13 (N-API): sus binarios precompilados sirven para Node y Electron sin recompilar, así que no se necesita Visual Studio en desarrollo. **No trae binario para Windows 32 bits**: el instalador ia32 se compilará en GitHub Actions (runner Windows con Visual Studio) en la fase 12.
- 2026-11-13 — Preferencias por PC (tema, modo liviano, GPU, texto grande) en `preferencias.json` y no en SQLite: desactivar la GPU debe decidirse antes de que Electron termine de iniciar.
- 2026-11-13 — Tablas solo locales (p. ej. `local_meta`) no llevan las columnas de sincronización: nunca salen de la PC.
- 2026-11-13 — Contrato IPC único (`src/shared/ipc/contract.ts`): un canal `farmasys:invoke`, entrada validada con Zod en main y permiso por canal verificado en main. Respuestas `{ok, data} | {ok:false, error}` con mensajes en español; los errores internos se registran en el log con un código corto que ve el usuario.
- 2026-11-13 — Antes de aplicar migraciones nuevas sobre una base con datos se hace una copia exacta (`VACUUM INTO`) en la carpeta de respaldos.
- 2026-11-13 — Prueba de humo (`npm run smoke`): arranca la app compilada con una carpeta de datos temporal, verifica que la interfaz carga y que el IPC responde, dos veces (base nueva y base existente). Se ejecuta al cerrar cada fase.
- 2026-11-13 — `FARMASYS_DATA_DIR` permite usar otra carpeta de datos; servirá para simular 2 PCs en una sola máquina en las pruebas de sincronización.
