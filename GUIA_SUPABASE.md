# Guía de Supabase para FarmaSys

Esta guía explica cómo preparar la nube de FarmaSys: respaldo, varias PCs sincronizadas y el panel remoto.
**La nube es opcional**: una farmacia con una sola PC funciona completa sin ella.

Se recomiendan **dos proyectos**: uno de **pruebas** y otro de **producción**. Repita los pasos en cada uno.

---

## 1. Crear el proyecto

1. Entre a <https://supabase.com> y cree una cuenta (plan gratuito).
2. **New project** → nombre (por ejemplo `farmasys-produccion`), una contraseña de base de datos **fuerte** (guárdela en un lugar
   seguro) y la región más cercana (por ejemplo *South America (São Paulo)* o *East US*).
3. Espere a que el proyecto termine de crearse.

## 2. Datos que necesitará

En **Project Settings → API Keys** y **Project Settings → Database**:

| Dato | Dónde se usa | ¿Es secreto? |
|---|---|---|
| URL del proyecto (`https://xxxx.supabase.co`) | En la app (Configuración → Nube) | No |
| Clave pública (`sb_publishable_…`) | En la app | No |
| Clave secreta (`sb_secret_…`) | **Solo** como secreto de las Edge Functions | **Sí. Nunca en la app ni en el instalador** |
| Contraseña de la base de datos | Solo para aplicar migraciones desde la PC del técnico | **Sí** |

## 3. Aplicar el esquema (migraciones)

Desde la carpeta del proyecto, en la PC del técnico (requiere Node.js):

```bash
npm install
# Use la cadena de conexión del "Session pooler" (Project Settings → Database → Connection string → Session pooler)
npx supabase db push --remote "postgresql://postgres.<ref>:<CONTRASEÑA>@aws-1-<region>.pooler.supabase.com:5432/postgres"
```

Esto crea las tablas, la seguridad por filas (RLS), los permisos y las funciones de sincronización. Puede repetirse: solo aplica lo nuevo.

**Comprobación de seguridad** (opcional, en el editor SQL de Supabase): las funciones visibles para usuarios deben ser solo
`sync_push`, `sync_pull`, `sync_op_status`, `claim_reversal` y `finish_bootstrap`, y el rol `anon` no debe tener ningún permiso.
La suite `npm run test:cloud` (ver §7) verifica todo esto automáticamente en el proyecto de pruebas.

## 4. Desplegar las Edge Functions

Las Edge Functions son las únicas piezas que usan la clave secreta. Necesita un **token personal** de Supabase:
**Account → Access Tokens → Generate new token** (empieza con `sbp_`).

```bash
npx supabase login            # pega el token sbp_… (o define SUPABASE_ACCESS_TOKEN)
npx supabase functions deploy bootstrap --project-ref <ref>
npx supabase functions deploy enroll-terminal --project-ref <ref>
npx supabase functions deploy admin-users --project-ref <ref>
```

Luego cargue los secretos de las funciones (**Edge Functions → Secrets**, o por consola):

```bash
# Código de un solo uso para crear la organización (mínimo 12 caracteres; invéntelo y anótelo)
npx supabase secrets set BOOTSTRAP_CODE="un-codigo-largo-y-unico" --project-ref <ref>
# Solo si su proyecto no expone SUPABASE_SERVICE_ROLE_KEY a las funciones:
npx supabase secrets set FARMASYS_SECRET_KEY="sb_secret_…" --project-ref <ref>
```

## 5. Conectar la primera PC (la que ya trabaja)

En la PC principal, como administrador: **Configuración → Nube → Conectar a la nube**:

1. URL del proyecto y clave pública.
2. El **código de arranque** del paso 4.
3. Su contraseña de administrador (la misma con la que ingresa; será también su contraseña para entrar desde otras PCs).

La app crea la organización, enrola esta PC y sube toda su información (puede tardar unos minutos la primera vez).
Si se corta, vuelva a presionar "Conectar" con los mismos datos: continúa donde quedó.
Al terminar, el código ya no sirve para nada más: **bórrelo o cámbielo** en los secretos.

## 6. Agregar otra PC

En la PC nueva, en el asistente de primer arranque: **Unirse a una farmacia existente**. Pide la URL, la clave pública y un
usuario **administrador**. El administrador elige qué puede descargar esa PC:
- **PC de caja**: solo datos generales (no descarga costos, compras ni auditoría).
- **PC de administración**: todo.

La nueva PC recibe sus propias series de comprobantes (B002, F002…) y descarga los datos de la farmacia.

**Usuarios en la PC nueva**: la primera vez que alguien ingresa en una PC, necesita internet (su contraseña se valida en
la nube). Después puede ingresar sin internet durante 30 días. Los usuarios que existían antes de conectar la nube
necesitan que el administrador les **restablezca la contraseña** una vez desde una PC conectada (Configuración →
Usuarios); los usuarios nuevos quedan listos solos.

## 7. Pruebas automáticas contra la nube (técnico)

Cree el archivo `%USERPROFILE%\.farmasys-dev\supabase.env` (**fuera** del proyecto) con los datos del proyecto de **pruebas**:

```
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_…
SUPABASE_SECRET_KEY=sb_secret_…
SUPABASE_DB_HOST=aws-1-<region>.pooler.supabase.com
SUPABASE_DB_PORT=5432
SUPABASE_DB_NAME=postgres
SUPABASE_DB_USER=postgres.<ref>
SUPABASE_DB_PASSWORD=…
```

y ejecute `npm run test:cloud`. **Nunca** lo apunte al proyecto de producción: la prueba borra los datos del proyecto.

## 8. Mantener el proyecto activo y con respaldo

En el repositorio GitHub entre a **Settings → Secrets and variables → Actions → New repository secret**. Cargue valores reales solo allí, nunca en archivos ni capturas. Habilite Actions en la rama predeterminada: los horarios se ejecutan desde esa rama, en UTC, y pueden retrasarse. Revise regularmente las ejecuciones y avisos de error; una consulta no garantiza que el proveedor nunca pause el proyecto. Los repositorios públicos sin actividad pueden tener sus tareas programadas deshabilitadas por GitHub.

| Secreto | Valor y destino |
|---|---|
| `SUPABASE_URL` | URL del proyecto de pruebas, para keep-alive |
| `SUPABASE_PUBLISHABLE_KEY` | Clave pública del mismo proyecto |
| `SUPABASE_URL_PROD` | URL de producción, opcional |
| `SUPABASE_PUBLISHABLE_KEY_PROD` | Clave pública de producción, junto con su URL |
| `SUPABASE_DB_URL` | Cadena completa **Session pooler**, puerto 5432, del proyecto que se respaldará (normalmente producción) |
| `BACKUP_PASSPHRASE` | Frase larga, aleatoria y exclusiva para cifrar los respaldos |

Codifique los caracteres especiales de la contraseña en la URL de conexión (percent-encoding). No use el Transaction pooler (6543). Guarde la frase de cifrado en un gestor de contraseñas con acceso de recuperación: sin ella no podrá recuperar las copias. Si la cambia, conserve también las frases anteriores mientras existan copias cifradas con ellas.

**Keep-alive:** `.github/workflows/keep-alive.yml` hace GET a `/auth/v1/settings` con `apikey` los lunes, jueves y sábados a las 09:17 UTC. Crea una consulta por proyecto completo; omite pares de secretos ausentes y falla si solo se cargó uno del par. Una respuesta fuera de 2xx falla el job.

**Respaldo:** `.github/workflows/backup-db.yml` corre cada día a las 07:43 UTC (02:43 de Lima). Instala el cliente PostgreSQL 17 desde PGDG y crea un SQL con `pg_dump --no-owner --no-acl`, comprimido con gzip y cifrado con `gpg --symmetric --cipher-algo AES256`. Solo sube el `.sql.gz.gpg` como artefacto, conservado 30 días (sujeto al límite de retención del repositorio). Este workflow respalda **un proyecto**, el indicado en `SUPABASE_DB_URL`; los secretos `_PROD` corresponden únicamente al keep-alive. Si necesita respaldar ambos, hace falta otra ejecución/configuración con credenciales separadas.

En **Actions**, abra cada workflow → **Run workflow** para probarlo. En el respaldo exitoso descargue el artefacto desde el resumen de la ejecución y extraiga el ZIP. Revise una recuperación de prueba periódicamente. Proteja el acceso al repositorio y a Actions.

### Descifrar y restaurar (técnico)

Instale GnuPG, gzip y cliente PostgreSQL 17. Trabaje en una carpeta privada del técnico. Primero use una base **aislada de recuperación**, compatible con PostgreSQL/Supabase y con los roles/extensiones necesarios. No apunte al proyecto activo: una restauración requiere planificar qué datos reemplazar y detener las escrituras de las PCs. Un SQL completo no se debe ejecutar sobre las mismas tablas ya pobladas.

En Git Bash o Linux (cambie los nombres de archivo):

```bash
# gpg solicita la frase sin escribirla en el historial.
gpg -d --output respaldo.sql.gz farmasys-FECHA.sql.gz.gpg
gzip -d respaldo.sql.gz
# Defina PGHOST, PGPORT, PGDATABASE y PGUSER para la base aislada.
# -W pide la contraseña sin incluirla en el comando.
PGSSLMODE=require psql -W --set ON_ERROR_STOP=on --file respaldo.sql
```

En PowerShell ejecute también `gpg -d --output respaldo.sql.gz archivo.sql.gz.gpg`. Descomprima con una herramienta gzip y use `psql -W --set ON_ERROR_STOP=on --file respaldo.sql`; defina las variables con `$env:PGHOST`, `$env:PGPORT`, `$env:PGDATABASE`, `$env:PGUSER` y `$env:PGSSLMODE='require'`. Evite redirigir contenido binario con `>` en Windows PowerShell antiguo.

Este formato es **SQL**, por lo que se restaura con `psql`, no `pg_restore`. Si prepara por separado una copia de formato custom (`pg_dump -Fc`), restaure esa otra copia con `pg_restore --no-owner --no-acl --exit-on-error -W -d BASE_RECUPERACION archivo.dump`.

Compruebe tablas, ventas, lotes y acceso antes de considerar válida la recuperación. Borre de forma segura los archivos descifrados al terminar. El dump omite propietarios y permisos: para una recuperación completa revise migraciones, GRANT y RLS. Los archivos físicos de **Storage**, secretos y despliegue de Edge Functions no están en el dump: respáldelos y repóngalos por separado. Tampoco incluye operaciones locales que aún no se enviaron desde las PCs. La restauración SQLite desde la app es otro procedimiento (manual de usuario).

Referencias: [instalación PGDG](https://www.postgresql.org/download/linux/ubuntu/), [pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html).

## 9. Rotar claves

Realice los cambios por separado en pruebas y producción. No publique valores nuevos o antiguos en incidencias, logs, capturas ni commits. Si hubo filtración, además de revocar, revise registros de acceso y cambios sospechosos.

### Clave secreta del servidor

1. En Supabase, **Project Settings → API Keys**, identifique si usa una clave nueva `sb_secret_` o la heredada `service_role`.
2. Para claves nuevas, cree una clave secreta de reemplazo y guárdela en el gestor seguro.
3. Actualice `FARMASYS_SECRET_KEY` en **Edge Functions → Secrets** si las funciones usan ese secreto; actualice también las herramientas de pruebas autorizadas fuera del repositorio.
4. Verifique bootstrap/enrolamiento y gestión de usuarios en pruebas sin ejecutar de nuevo un arranque sobre producción.
5. Revoque la clave anterior. Si usa `SUPABASE_SERVICE_ROLE_KEY` heredada, siga el procedimiento de rotación de claves JWT heredadas del panel: puede afectar también sesiones y claves anon; planifique esa transición con el responsable antes de ejecutarla.
6. Nunca ponga la clave nueva en la app. Una clave pública no reemplaza una clave secreta de servidor.

### Contraseña de la base

1. Coordine una ventana sin migraciones o respaldos en curso.
2. En **Project Settings → Database**, restablezca la contraseña y guárdela en el gestor.
3. Obtenga de nuevo la cadena Session pooler y actualice `SUPABASE_DB_URL` en GitHub Actions; codifique caracteres especiales.
4. Actualice `SUPABASE_DB_PASSWORD` en el archivo externo de pruebas si corresponde y las conexiones administrativas autorizadas.
5. Ejecute manualmente el respaldo y compruebe una recuperación aislada. Las PCs que usan la API pública no necesitan esta contraseña.

### Token personal `sbp_`

1. En la cuenta Supabase, **Access Tokens**, genere un token nuevo con el alcance/plazo disponible apropiado.
2. Actualice `SUPABASE_ACCESS_TOKEN` donde lo utilice o ejecute `npx supabase login` y pegue el nuevo token en el ingreso solicitado.
3. Compruebe acceso al proyecto con una operación de lectura, por ejemplo `npx supabase projects list`.
4. Revoque el token anterior en Access Tokens y quite copias locales obsoletas. El workflow de respaldo no necesita un token personal.

### Código de arranque

1. Antes del primer arranque, genere un código aleatorio de al menos 12 caracteres y guárdelo como `BOOTSTRAP_CODE` en **Edge Functions → Secrets**.
2. Si sospecha filtración antes de usarlo, reemplácelo allí y entregue el nuevo solo al administrador que conectará la primera PC.
3. Al terminar el arranque, elimínelo o reemplácelo en Secrets. No repita bootstrap para agregar PCs: use **Unirse a una farmacia existente**.
4. Rotarlo no elimina la organización ni revoca PCs existentes.

### PC robada o dada de baja

Desactive su cuenta de máquina en **Authentication → Users** (empieza con `terminal-`). Las operaciones ya subidas se conservan. La copia local que quedó en esa PC requiere protección y gestión del equipo; revocar el acceso no borra su disco.
