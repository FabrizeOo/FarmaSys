# FarmaSys

Aplicación de escritorio para farmacias y boticas del Perú. Windows 10/11; objetivo de 4 GB de RAM y CPU de doble núcleo. Consulte [MANUAL_USUARIO.md](MANUAL_USUARIO.md), [GUIA_SUPABASE.md](GUIA_SUPABASE.md) y [CHECKLIST_PRUEBAS.md](CHECKLIST_PRUEBAS.md).

## Requisitos y desarrollo

Node.js 24 LTS, npm, Git y una sesión de escritorio para ejecutar Electron. Use las versiones fijadas en `package-lock.json`. Windows 7/8/8.1 no están soportados.

```powershell
npm install
npm run dev
```

En CI se usa `npm ci`. No ejecute dos instancias sobre la misma carpeta de datos.

Variables opcionales, solo para desarrollo/pruebas:

| Variable | Uso |
|---|---|
| `FARMASYS_DATA_DIR` | Carpeta independiente de datos; permite simular otra PC |
| `FARMASYS_SEED_DEMO=1` | Carga datos de ejemplo si la base está vacía |
| `FARMASYS_SMOKE_TEST=1` | Modo interno de prueba de humo; lo activa el script |
| `FARMASYS_SMOKE_DEMO=1` | Escenario de ejemplo del smoke |
| `FARMASYS_NO_UPDATES=1` | Desactiva la búsqueda de actualizaciones en esta ejecución |
| `FARMASYS_SMOKE_SHOTS` | Carpeta opcional de capturas del smoke |

PowerShell:

```powershell
$env:FARMASYS_DATA_DIR = Join-Path $env:TEMP 'farmasys-pruebas'
$env:FARMASYS_SEED_DEMO = '1'
npm run dev
# Al terminar:
Remove-Item Env:FARMASYS_DATA_DIR, Env:FARMASYS_SEED_DEMO
```

Git Bash:

```bash
FARMASYS_DATA_DIR="$TEMP/farmasys-pruebas" FARMASYS_SEED_DEMO=1 npm run dev
```

No use la sintaxis `VARIABLE=valor comando` en PowerShell. La nube se configura desde la aplicación con URL y clave pública, no con claves secretas en variables del renderer.

## Pruebas

```powershell
npm run typecheck
npm test
npm run smoke
npm run test:cloud
```

`npm test` ejecuta Vitest local. `smoke` compila y abre Electron con datos temporales; requiere escritorio. `test:cloud` utiliza `%USERPROFILE%\.farmasys-dev\supabase.env`, fuera del repositorio (campos en la guía). **Borra datos del proyecto de pruebas: jamás usar producción.** Los comandos npm son iguales en PowerShell y Git Bash; cambia la forma de asignar variables. En Windows evite lanzar npm desde shells con rutas o permisos distintos durante una misma instalación.

## Compilar y publicar actualizaciones

**Windows 32 bits:** Electron retiró los binarios Windows de 32 bits desde la versión 44 (la app usa Electron 45), así que solo se publica x64: funciona en Windows 10 y 11 de 64 bits (Windows 11 solo existe en 64 bits). Decisión confirmada por el usuario (DECISIONES.md, 2026-11-26). Véase el [aviso oficial de Electron](https://www.electronjs.org/docs/latest/breaking-changes#removed-windows-32-bit-ia32-and-linux-32-bit-arm-armv7l-support).

Las actualizaciones se publican en el repositorio público [FabrizeOo/FarmaSys](https://github.com/FabrizeOo/FarmaSys) (fijo en `electron-builder.yml`).

```powershell
npm run dist:win
```

Genera el instalador x64 en `release/<versión>/` según `electron-builder.yml`.

1. Suba la versión de `package.json` y actualice `package-lock.json` con npm. Revise los cambios y complete el checklist.
2. Configure el repositorio de publicación y habilite Actions con permiso de escritura de contenidos. El workflow usa `GITHUB_TOKEN` como `GH_TOKEN`, limitado al paso de publicación.
3. Cree y suba el tag correspondiente, por ejemplo `git tag vX.Y.Z` y `git push origin vX.Y.Z`.
4. `release.yml` instala, comprueba tipos, ejecuta Vitest, compila y publica el instalador x64 y los metadatos de actualización en GitHub Releases. El tag debe coincidir con la versión.
5. Verifique que el release esté publicado y contenga instaladores, archivos de actualización y `latest.yml`. Pruebe desde una versión anterior instalada en cada arquitectura.

`electron-updater` consulta GitHub Releases utilizando la configuración incluida en el instalador. La actualización requiere conexión y un release con versión superior. El instalador distribuido nunca debe contener un token GitHub. La distribución a clientes presupone un repositorio de releases accesible para ellos; un repositorio privado requiere diseñar un canal de distribución autorizado antes de entregar.

## Estructura y arquitectura

| Carpeta | Contenido |
|---|---|
| `src/main/` | Electron, base local, dominios, seguridad y sincronización |
| `src/preload/` | Puente limitado hacia la interfaz |
| `src/renderer/` | Pantallas React, componentes y estado |
| `src/shared/` | Contratos IPC, validaciones y tipos compartidos |
| `supabase/` | Migraciones PostgreSQL y Edge Functions |
| `tests/`, `scripts/` | Pruebas y herramientas |
| `resources/` | Recursos del instalador |
| `.github/workflows/` | Disponibilidad, respaldo y publicación |

Local-first: SQLite permite vender y cerrar caja sin internet. El renderer solicita operaciones por IPC tipado; main valida datos y permisos. El worker realiza tareas pesadas sin congelar la pantalla. Los importes se calculan en céntimos. El stock proviene de movimientos; los lotes salen por vencimiento más cercano y los vencidos quedan bloqueados.

Con nube, cada PC tiene identidad propia. Una cola registra operaciones completas y las sube con reintentos; descarga cambios por cursor y avisos Realtime. Las restricciones del servidor y RLS limitan sucursal y alcance. Las ventas simultáneas entre PCs sin conexión pueden producir discrepancias que deben revisarse. Sin nube se trabaja exclusivamente en esta PC.

## Seguridad y operación

Nunca incluya claves secretas, `service_role`, contraseña PostgreSQL, token `sbp_` en la app, repositorio o instalador. Las credenciales SUNAT nunca se incluyen en el código ni en el instalador: en el modo local aprobado, el administrador las ingresa y se guardan cifradas con safeStorage en esta PC; no se sincronizan. La app solo recibe URL y clave pública y protege credenciales locales con el almacenamiento seguro de Windows. Las claves privilegiadas pertenecen a las funciones del servidor; los secretos de respaldos pertenecen a GitHub Actions.

`keep-alive.yml` consulta cada 2–3 días los proyectos configurados. `backup-db.yml` guarda diariamente SQL comprimido y cifrado AES256 durante 30 días. Configure y ensaye la recuperación siguiendo la sección 8 de la guía. Los respaldos locales SQLite y los del servidor son diferentes; los archivos de Storage requieren su propia copia.


