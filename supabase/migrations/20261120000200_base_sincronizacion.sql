-- Fase 10: infraestructura de sincronización (docs/SYNC_FASE10.md).
-- private: tablas internas sin acceso para anon/authenticated (solo funciones SECURITY DEFINER y service_role).
-- app: funciones auxiliares para RLS (lectura directa del dashboard remoto).

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM anon, authenticated;

CREATE SCHEMA IF NOT EXISTS app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO authenticated;

-- Las funciones nuevas no deben quedar ejecutables por PUBLIC/anon por defecto (proyecto 2026: GRANT explícito).
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA app REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA private REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;

-- Organización (una por proyecto de Supabase).
CREATE TABLE private.org (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  ruc text NOT NULL,
  name text NOT NULL,
  status text NOT NULL CHECK (status IN ('inicializando', 'activa')),
  owner_auth_id uuid NOT NULL,
  owner_profile_id text NOT NULL,
  bootstrap_terminal_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz
);

-- PCs enroladas: cada una tiene su cuenta de máquina en Auth.
CREATE TABLE private.terminals_auth (
  terminal_id text PRIMARY KEY,
  auth_user_id uuid NOT NULL UNIQUE,
  branch_id text NOT NULL,
  name text NOT NULL,
  fingerprint text,
  status text NOT NULL DEFAULT 'activa' CHECK (status IN ('activa', 'revocada')),
  -- Alcances que esta PC puede descargar (los define el administrador al enrolarla: una PC de caja no baja costos).
  scopes text[] NOT NULL DEFAULT ARRAY['general']::text[],
  enrolled_by text,
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

-- Series de comprobantes reservadas en exclusiva para una terminal.
CREATE TABLE private.series_owners (
  doc_type text NOT NULL,
  series text NOT NULL,
  terminal_id text NOT NULL,
  reserved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_type, series)
);
CREATE UNIQUE INDEX series_owners_series_uq ON private.series_owners (series);

-- Operaciones recibidas (idempotencia por op_id + hash del contenido).
CREATE TABLE private.sync_ops (
  op_id text PRIMARY KEY,
  payload_hash text NOT NULL,
  op_type text NOT NULL,
  terminal_id text NOT NULL,
  author_id text,
  status text NOT NULL CHECK (status IN ('aplicada', 'rechazada', 'pendiente')),
  error text,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- Catálogo de operaciones (generado desde src/main/sync/ops.ts).
CREATE TABLE private.op_types (
  op_type text PRIMARY KEY,
  permission text,
  tables text[] NOT NULL,
  movements text[],
  privileged boolean NOT NULL DEFAULT false
);

-- Guardias por columna (generado desde src/main/sync/ops.ts).
CREATE TABLE private.column_guards (
  tbl text NOT NULL,
  col text NOT NULL,
  permission text,
  allow_self boolean NOT NULL DEFAULT false,
  never boolean NOT NULL DEFAULT false,
  on_insert boolean NOT NULL DEFAULT false,
  insert_free jsonb,
  PRIMARY KEY (tbl, col)
);

-- Reglas por tabla (generado desde el manifiesto): solo inserción, global, alcance de lectura.
CREATE TABLE private.table_rules (
  tbl text PRIMARY KEY,
  append_only boolean NOT NULL,
  global boolean NOT NULL,
  scope text NOT NULL,
  permission text,
  -- Tabla de seguridad: toda escritura exige autorización en línea de la persona autora.
  privileged boolean NOT NULL DEFAULT false
);

-- Operaciones privilegiadas autorizadas en línea por un administrador (Edge Function admin-users).
CREATE TABLE private.privileged_grants (
  op_id text PRIMARY KEY,
  author_id text NOT NULL,
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now()
);

-- Filas de catálogo que chocaron con otra por clave natural (mismo documento, RUC, nombre o código) y se omitieron
-- sin frenar la operación (la venta, el kardex y los pagos se aplican igual). Para revisión del administrador.
CREATE TABLE private.sync_conflicts (
  id bigserial PRIMARY KEY,
  op_id text NOT NULL,
  tbl text NOT NULL,
  row_id text NOT NULL,
  error text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Diario de cambios: lo que cada PC descarga (solo a través de sync_pull).
CREATE TABLE public.change_log (
  seq bigserial PRIMARY KEY,
  tbl text NOT NULL,
  row_id text NOT NULL,
  branch_id text,
  scope text NOT NULL,
  op_id text,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX change_log_scope_seq_idx ON public.change_log (scope, seq);
ALTER TABLE public.change_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.change_log FROM anon, authenticated;

-- "Despertador" para Realtime: última secuencia por alcance. Las terminales solo leen esto (nunca el contenido).
CREATE TABLE public.sync_heads (
  scope text PRIMARY KEY,
  last_seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.sync_heads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sync_heads FROM anon, authenticated;
GRANT SELECT ON public.sync_heads TO authenticated;

-- ---------- Funciones auxiliares ----------

-- Terminal del JWT actual (cuenta de máquina activa) o NULL.
CREATE FUNCTION app.terminal_id() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.terminal_id FROM private.terminals_auth t
  WHERE t.auth_user_id = auth.uid() AND t.status = 'activa'
    AND (auth.jwt() -> 'app_metadata' ->> 'kind') = 'terminal'
    AND t.terminal_id = (auth.jwt() -> 'app_metadata' ->> 'terminal_id')
$$;

-- Perfil de la persona del JWT actual (activo, no borrado) o NULL.
CREATE FUNCTION app.current_profile_id() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id FROM public.profiles p
  WHERE p.auth_user_id = auth.uid()::text AND p.active AND p.deleted_at IS NULL
$$;

CREATE FUNCTION app.profile_has_permission(p_profile text, p_permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    JOIN public.role_permissions rp ON rp.role_id = p.role_id AND rp.deleted_at IS NULL
    WHERE p.id = p_profile AND p.deleted_at IS NULL AND rp.permission = p_permission
  )
$$;

CREATE FUNCTION app.has_permission(p_permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.current_profile_id() IS NOT NULL AND app.profile_has_permission(app.current_profile_id(), p_permission)
$$;

CREATE FUNCTION app.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p JOIN public.roles r ON r.id = p.role_id
    WHERE p.id = app.current_profile_id() AND r.key = 'admin'
  )
$$;

-- Sucursal legible por la persona del JWT: datos globales (NULL), la suya, o todas si es administrador.
CREATE FUNCTION app.can_read_branch(p_branch text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.current_profile_id() IS NOT NULL AND (
    p_branch IS NULL OR app.is_admin()
    OR p_branch = (SELECT p.branch_id FROM public.profiles p WHERE p.id = app.current_profile_id())
  )
$$;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC, anon;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO authenticated;

-- Normalización del código de lote (misma regla que src/shared/ids.ts).
CREATE FUNCTION private.normalize_lot_code(p_code text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT regexp_replace(upper(normalize(p_code, NFKC)), '[\s\-_./\\]+', '', 'g')
$$;

-- Id determinístico del lote (UUID v5, mismo espacio de nombres que la app).
CREATE FUNCTION private.lot_id_for(p_product text, p_code text, p_expiry text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT extensions.uuid_generate_v5(
    '6f1c2a4e-8b0d-4c3f-9a51-2e7d8c9b0a13'::uuid,
    'lot|' || p_product || '|' || private.normalize_lot_code(p_code) || '|' || p_expiry
  )::text
$$;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA private FROM PUBLIC, anon, authenticated;
