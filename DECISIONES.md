# Decisiones técnicas (tomadas de forma autónoma)

Formato: fecha — decisión — motivo.

- 2026-11-13 — Build con `electron-vite` — integra Vite para main/preload/renderer con HMR; estándar de facto para Electron + Vite.
- 2026-11-13 — Rama principal `main`, repositorio git local en la raíz del proyecto.
- 2026-11-13 — Codex se invoca con `--model gpt-6.1-sol` en cada llamada del plugin — el modelo de `~/.codex/config.toml` (`gpt-5.5`) no está soportado con login de ChatGPT; se pasa por llamada para no modificar la configuración global del usuario.
- 2026-11-13 — Sistemas operativos: Windows 10 y 11 (64 y 32 bits) como objetivo principal; builds adicionales para Linux (AppImage/deb) y macOS 11+ sin costo extra. **Windows 7/8/8.1 no se soportan**: la última versión de Electron que corre en ellos (v22) dejó de recibir parches de seguridad en 2023, y un sistema que maneja dinero y datos de salud no debe correr en un navegador sin parches. Si una farmacia tiene Windows 7, se recomienda instalar Windows 10 o Linux (funciona en PCs de 2010 en adelante con 4 GB de RAM).
- 2026-11-13 — Rendimiento en PCs antiguas: objetivo de 4 GB de RAM y CPU de doble núcleo. "Modo liviano" desactiva animaciones, sombras y gráficos en vivo; tablas virtualizadas; rutas con carga diferida; arranque con ventana mínima.
- 2026-11-13 — Modo una sola PC: Supabase opcional. Sin nube configurada, la terminal se autoenrola localmente con series B001/F001 y no hay restricciones multi-PC. Se puede pasar a multi-PC después desde el modo configuración.
