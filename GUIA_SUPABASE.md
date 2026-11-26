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

El plan gratuito se **pausa tras 7 días sin actividad** y **no incluye respaldos**. Los workflows de GitHub Actions
(keep-alive cada 2–3 días y `pg_dump` diario cifrado) se configuran en la fase 12; esta guía se completará entonces.

## 9. Si una clave se filtra

- **Clave secreta**: *Project Settings → API Keys* → cree una nueva, actualícela en los secretos de las Edge Functions y revoque la anterior.
- **Contraseña de la base**: *Project Settings → Database → Reset database password*.
- **Una PC robada o dada de baja**: revoque su acceso (desactive su cuenta de máquina en *Authentication → Users*, la que empieza con
  `terminal-`); sus operaciones ya subidas se conservan.
