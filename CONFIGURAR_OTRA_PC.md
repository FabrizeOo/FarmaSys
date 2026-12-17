# Cómo dejar FarmaSys funcionando en otra PC

Lista de pasos para seguir en orden. Marca cada casilla cuando la termines.

---

## Paso 1 — ANTES de salir de la PC actual

En GitHub está el código, pero **no** están las claves ni los datos de la farmacia.
Esto tienes que llevarlo tú (en una USB, por ejemplo):

- [ ] **Archivo de claves de Supabase para pruebas.** Copia el archivo
      `C:\Users\fabri\.farmasys-dev\supabase.env`
      Tiene la URL, las claves, la contraseña de la base y el token de Supabase del
      proyecto de pruebas. **No está en GitHub a propósito**: tiene la clave secreta.
      Guárdalo solo en tu USB, no lo compartas.
- [ ] **Anota las claves que escribiste dentro de la app.** La app las guarda cifradas
      con la seguridad de Windows y **no se pueden leer en otra PC**. Tendrás que
      escribirlas de nuevo:
  - URL y clave pública de Supabase
  - Token de apiperu.dev (búsqueda de DNI/RUC)
  - Datos del proveedor de facturación electrónica (si ya los pusiste)
- [ ] **Respaldo de los datos de la farmacia** (ventas, productos, usuarios, caja):
      en la app, **Configuración → Respaldos → «Respaldar ahora»** y guárdalo en la USB.
      (Si los datos son solo de prueba, puedes saltarte esto.)
- [ ] Anota tu **PIN de administrador** y la **contraseña** de tu usuario de la app.

---

## Paso 2 — Instalar programas en la PC nueva

- [ ] **Git**: <https://git-scm.com/download/win> (opciones por defecto).
- [ ] **Node.js**: <https://nodejs.org> — versión 24 LTS o más nueva
      (en la PC actual está la 26.2.0 y funciona).
- [ ] **GitHub CLI** (para entrar a tu cuenta): <https://cli.github.com>
- [ ] Abre PowerShell y entra a tu cuenta de GitHub:
      ```powershell
      gh auth login
      ```
      Elige *GitHub.com → HTTPS → Login with a web browser* y entra con la cuenta **FabrizeOo**.
- [ ] (Opcional) **VS Code / Antigravity**, **Claude Code** y **Codex CLI**
      (`npm install -g @openai/codex` y luego `codex login`) si vas a seguir programando ahí.

---

## Paso 3 — Bajar el proyecto e instalarlo

En PowerShell:

```powershell
cd $HOME\Downloads
git clone https://github.com/FabrizeOo/FarmaSys.git Farmacia
cd Farmacia
npm install
```

- [ ] `npm install` terminó sin errores.
      **Si falla con un error de `better-sqlite3`**: instala
      *Visual Studio Build Tools* (<https://visualstudio.microsoft.com/visual-cpp-build-tools/>),
      marca **«Desarrollo para el escritorio con C++»**, reinicia la PC y vuelve a correr `npm install`.

---

## Paso 4 — Poner el archivo de claves en su sitio

- [ ] Crea la carpeta `C:\Users\<tu usuario>\.farmasys-dev\` y copia ahí el
      `supabase.env` que trajiste en la USB:
      ```powershell
      New-Item -ItemType Directory -Force "$env:USERPROFILE\.farmasys-dev"
      Copy-Item "E:\supabase.env" "$env:USERPROFILE\.farmasys-dev\supabase.env"
      ```
      (cambia `E:` por la letra de tu USB).

---

## Paso 5 — Comprobar que todo funciona

```powershell
npm run typecheck
npm test
npm run dev
```

- [ ] `typecheck` sin errores.
- [ ] `npm test` en verde (córrelo desde **PowerShell**, no desde Git Bash).
- [ ] `npm run dev` abre la app.

---

## Paso 6 — Configurar la app y traer los datos

Elige **una** de las dos opciones:

**A) La PC vieja deja de usarse (te mudas de PC):**
- [ ] Completa el asistente de primer arranque con datos mínimos (luego se reemplazan).
- [ ] Ve a **Configuración → Respaldos → Restaurar** y elige el archivo de la USB.
      La app restaura todos los datos de la PC vieja (usuarios, ventas, productos).
- [ ] Vuelve a escribir las claves del Paso 1 (Supabase, apiperu.dev, facturación)
      en **Configuración**.

**B) Las dos PCs van a usarse a la vez (con la nube):**
- [ ] **No** restaures el respaldo ni copies la carpeta de datos de la otra PC:
      cada PC debe tener su propia identidad o la sincronización se confunde.
- [ ] En el asistente, conecta la nube (URL y clave pública de Supabase), entra con tu
      usuario y deja que los datos se descarguen solos.
- [ ] Vuelve a escribir el token de apiperu.dev y los datos de facturación.

> Los datos de la app viven en `C:\Users\<tu usuario>\AppData\Roaming\FarmaSys\`.
> No copies esa carpeta a mano entre PCs: usa el respaldo o la nube.

---

## Paso 7 — Pendientes en GitHub (una sola vez, desde cualquier PC)

No son de la PC nueva, pero siguen sin hacerse. En GitHub → repositorio **FarmaSys**
→ **Settings → Secrets and variables → Actions → New repository secret**, crea:

| Nombre | Valor |
|---|---|
| `SUPABASE_URL` | URL del proyecto de pruebas |
| `SUPABASE_PUBLISHABLE_KEY` | Clave pública del proyecto de pruebas |
| `SUPABASE_URL_PROD` | URL del proyecto de producción |
| `SUPABASE_PUBLISHABLE_KEY_PROD` | Clave pública del proyecto de producción |
| `SUPABASE_DB_URL` | Cadena de conexión a la base (Supabase → **Connect**) |
| `BACKUP_PASSPHRASE` | Una contraseña que inventes para cifrar respaldos. **Guárdala**: sin ella no se abren. |

Sin esto, Supabase gratis se pausa a los 7 días sin uso y no se hacen los respaldos
diarios de la nube. Detalle completo en [GUIA_SUPABASE.md](GUIA_SUPABASE.md).

---

## Resumen rápido

1. USB con: `supabase.env` + respaldo + claves anotadas.
2. Instalar Git, Node.js, GitHub CLI → `gh auth login`.
3. `git clone` → `npm install`.
4. Copiar `supabase.env` a `%USERPROFILE%\.farmasys-dev\`.
5. `npm run typecheck`, `npm test`, `npm run dev`.
6. Restaurar respaldo (opción A) o conectar la nube (opción B) y reescribir claves.
7. Cargar los secretos en GitHub (pendiente).
