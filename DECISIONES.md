# Decisiones técnicas (tomadas de forma autónoma)

Formato: fecha — decisión — motivo.

- 2026-11-13 — Build con `electron-vite` — integra Vite para main/preload/renderer con HMR; estándar de facto para Electron + Vite.
- 2026-11-13 — Rama principal `main`, repositorio git local en la raíz del proyecto.
- 2026-11-13 — Codex se invoca con `--model gpt-6.1-sol` en cada llamada del plugin — el modelo de `~/.codex/config.toml` (`gpt-5.5`) no está soportado con login de ChatGPT; se pasa por llamada para no modificar la configuración global del usuario.
