-- Fase 10: funciones de sincronización (docs/SYNC_FASE10.md §3–§6).
-- Todas SECURITY DEFINER con search_path vacío. EXECUTE explícito: terminales (authenticated) solo las de sync;
-- las admin_* solo service_role (Edge Functions).

-- Error reintentable (la PC vuelve a enviar la operación más tarde).
-- SQLSTATE 'FS001': la organización no está activa, o la operación privilegiada aún no fue autorizada.

-- Escribe (inserta o actualiza) una fila completa en una tabla espejo.
CREATE FUNCTION private.upsert_row(p_tbl text, p_row jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_cols text;
BEGIN
  SELECT string_agg(format('%I = EXCLUDED.%I', a.attname, a.attname), ', ')
    INTO v_cols
    FROM pg_attribute a
   WHERE a.attrelid = format('public.%I', p_tbl)::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> 'id';
  EXECUTE format(
    'INSERT INTO public.%I SELECT * FROM jsonb_populate_record(NULL::public.%I, $1) ON CONFLICT (id) DO UPDATE SET %s',
    p_tbl, p_tbl, v_cols
  ) USING p_row;
END $$;

-- Guardias por columna: cambiar ciertas columnas exige un permiso del autor de la operación.
CREATE FUNCTION private.check_guards(p_tbl text, p_new jsonb, p_old jsonb, p_author text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  g private.column_guards;
  v_new jsonb;
  v_old jsonb;
BEGIN
  FOR g IN SELECT * FROM private.column_guards WHERE tbl = p_tbl LOOP
    v_new := COALESCE(p_new -> g.col, 'null'::jsonb);
    IF p_old IS NULL THEN
      IF NOT g.on_insert OR v_new = 'null'::jsonb OR v_new = COALESCE(g.insert_free, 'null'::jsonb) THEN CONTINUE; END IF;
    ELSE
      v_old := COALESCE(p_old -> g.col, 'null'::jsonb);
      IF v_new = v_old THEN CONTINUE; END IF;
    END IF;
    IF g.never THEN
      RAISE EXCEPTION 'La columna %.% solo la asigna el servidor', p_tbl, g.col;
    END IF;
    IF g.allow_self AND (p_new ->> 'id') = p_author THEN CONTINUE; END IF;
    IF p_author IS NULL OR NOT app.profile_has_permission(p_author, g.permission) THEN
      RAISE EXCEPTION 'El autor no tiene permiso (%) para cambiar %.%', g.permission, p_tbl, g.col;
    END IF;
  END LOOP;
END $$;

-- Columnas que pueden diferir en una fila de solo inserción reenviada (las demás deben ser idénticas).
CREATE FUNCTION private.immutable_view(p_row jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_row - 'updated_at' - 'synced_at'
$$;

-- Aplica las filas de UNA operación (se ejecuta dentro del bloque con EXCEPTION de apply_op).
CREATE FUNCTION private.apply_op_rows(
  p_op_id text, p_type text, p_author text, p_rows jsonb, p_terminal text, p_branch text
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_org private.org;
  v_spec private.op_types;
  v_import boolean := false;
  v_rule private.table_rules;
  r jsonb;
  v_tbl text;
  v_row jsonb;
  v_id text;
  v_branch text;
  v_old jsonb;
  v_written integer := 0;
  v_sale jsonb;
  v_items bigint;
  v_paid bigint;
  v_n integer;
  v_granted boolean := false;
  v_sale_id text;
BEGIN
  SELECT * INTO v_org FROM private.org WHERE id = 1;
  IF p_type = 'nube.importar' THEN
    IF NOT FOUND OR v_org.status <> 'inicializando' OR v_org.bootstrap_terminal_id <> p_terminal THEN
      RAISE EXCEPTION 'La carga inicial solo la hace la PC que creó la organización, antes de activarla';
    END IF;
    v_import := true;
  ELSE
    IF NOT FOUND OR v_org.status <> 'activa' THEN
      RAISE EXCEPTION 'La organización todavía no está activa' USING ERRCODE = 'FS001';
    END IF;
    SELECT * INTO v_spec FROM private.op_types WHERE op_type = p_type;
    IF NOT FOUND THEN RAISE EXCEPTION 'Tipo de operación desconocido: %', p_type; END IF;
    IF v_spec.permission IS NOT NULL THEN
      IF p_author IS NULL OR NOT app.profile_has_permission(p_author, v_spec.permission) THEN
        RAISE EXCEPTION 'El autor no tiene el permiso % para %', v_spec.permission, p_type;
      END IF;
    END IF;
    v_granted := EXISTS (SELECT 1 FROM private.privileged_grants g WHERE g.op_id = p_op_id AND g.author_id = p_author);
    IF v_spec.privileged AND NOT v_granted THEN
      RAISE EXCEPTION 'La operación % requiere la autorización en línea de su autor', p_type USING ERRCODE = 'FS001';
    END IF;
  END IF;

  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    v_tbl := r ->> 't';
    v_row := r -> 'r';
    SELECT * INTO v_rule FROM private.table_rules WHERE tbl = v_tbl;
    IF NOT FOUND THEN RAISE EXCEPTION 'Tabla no sincronizable: %', v_tbl; END IF;
    IF NOT v_import AND NOT (v_tbl = ANY (v_spec.tables)) THEN
      RAISE EXCEPTION 'La operación % no puede escribir en %', p_type, v_tbl;
    END IF;
    -- Tablas de seguridad (perfiles, roles, permisos): siempre con autorización en línea del autor, sea cual sea el tipo.
    IF NOT v_import AND v_rule.privileged AND NOT v_granted THEN
      RAISE EXCEPTION '% es una tabla de seguridad: requiere la autorización en línea de su autor', v_tbl USING ERRCODE = 'FS001';
    END IF;
    v_id := v_row ->> 'id';
    IF v_id IS NULL OR v_id = '' THEN RAISE EXCEPTION 'Fila sin id en %', v_tbl; END IF;
    v_branch := v_row ->> 'branch_id';

    -- Sucursal: la de la terminal; NULL solo en tablas globales.
    IF v_branch IS NULL THEN
      IF NOT v_rule.global THEN RAISE EXCEPTION '%: falta la sucursal', v_tbl; END IF;
    ELSIF v_branch <> p_branch AND NOT v_import THEN
      RAISE EXCEPTION '%: la fila es de otra sucursal', v_tbl;
    END IF;

    EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE t.id = $1', v_tbl) INTO v_old USING v_id;
    IF v_old IS NOT NULL THEN
      IF (v_old ->> 'branch_id') IS DISTINCT FROM v_branch THEN
        RAISE EXCEPTION '%: no se puede cambiar la sucursal de una fila existente', v_tbl;
      END IF;
      IF v_rule.append_only THEN
        IF private.immutable_view(v_old) <> private.immutable_view(v_old || v_row) THEN
          RAISE EXCEPTION '%: es de solo inserción y la fila ya existe con otro contenido', v_tbl;
        END IF;
        CONTINUE;
      END IF;
      -- Un borrado lógico no se revierte con una edición VIEJA; una restauración posterior al borrado sí se aplica.
      IF (v_old ->> 'deleted_at') IS NOT NULL AND (v_row ->> 'deleted_at') IS NULL
         AND COALESCE(v_row ->> 'updated_at', '') <= COALESCE(v_old ->> 'updated_at', '') THEN
        CONTINUE;
      END IF;
    END IF;

    -- Cambiar el propio PIN o la contraseña temporal: SOLO el perfil existente del autor y SOLO esas columnas.
    IF NOT v_import AND v_tbl = 'profiles' AND p_type IN ('auth.changePin', 'auth.changePassword') THEN
      IF v_old IS NULL OR v_id IS DISTINCT FROM p_author THEN
        RAISE EXCEPTION 'profiles: solo puede cambiar su propio PIN o contraseña';
      END IF;
      IF (v_old - 'pin_hash' - 'must_change_password' - 'updated_at') <> ((v_old || v_row) - 'pin_hash' - 'must_change_password' - 'updated_at') THEN
        RAISE EXCEPTION 'profiles: el cambio de PIN o contraseña no puede tocar otras columnas';
      END IF;
    END IF;

    IF v_import THEN
      -- Solo el perfil del dueño queda vinculado a Auth; los demás se vinculan con admin-users.
      IF v_tbl = 'profiles' THEN
        v_row := v_row || jsonb_build_object(
          'auth_user_id', CASE WHEN v_id = v_org.owner_profile_id THEN v_org.owner_auth_id::text ELSE COALESCE(v_old ->> 'auth_user_id', NULL) END
        );
      END IF;
    ELSE
      PERFORM private.check_guards(v_tbl, v_row, v_old, p_author);
    END IF;

    -- Reglas específicas
    IF v_tbl = 'lots' AND v_id <> private.lot_id_for(v_row ->> 'product_id', v_row ->> 'lot_code', v_row ->> 'expiry_date') THEN
      RAISE EXCEPTION 'lots: el id no corresponde al producto, código y vencimiento';
    END IF;
    IF v_tbl = 'lots' AND v_old IS NOT NULL AND (
      v_old ->> 'product_id' IS DISTINCT FROM v_row ->> 'product_id' OR v_old ->> 'expiry_date' IS DISTINCT FROM v_row ->> 'expiry_date'
    ) THEN
      RAISE EXCEPTION 'lots: el producto y el vencimiento de un lote no cambian';
    END IF;
    IF NOT v_import AND v_tbl IN ('sales', 'inventory_movements', 'cash_sessions', 'cash_movements', 'sale_voids')
       AND (v_row ->> 'terminal_id') IS NOT NULL AND (v_row ->> 'terminal_id') <> p_terminal THEN
      RAISE EXCEPTION '%: la fila pertenece a otra PC', v_tbl;
    END IF;
    IF NOT v_import AND v_tbl = 'sales' AND v_old IS NULL AND NOT EXISTS (
      SELECT 1 FROM private.series_owners s WHERE s.series = v_row ->> 'series' AND s.terminal_id = p_terminal
    ) THEN
      RAISE EXCEPTION 'sales: la serie % no está reservada para esta PC', v_row ->> 'series';
    END IF;
    IF NOT v_import AND v_tbl = 'document_series' THEN
      IF NOT EXISTS (SELECT 1 FROM private.series_owners s WHERE s.series = v_row ->> 'series' AND s.terminal_id = p_terminal) THEN
        RAISE EXCEPTION 'document_series: la serie % no es de esta PC', v_row ->> 'series';
      END IF;
      -- El correlativo nunca retrocede.
      IF v_old IS NOT NULL AND (v_old ->> 'next_number')::bigint > (v_row ->> 'next_number')::bigint THEN
        v_row := v_row || jsonb_build_object('next_number', (v_old ->> 'next_number')::bigint);
      END IF;
    END IF;
    IF NOT v_import AND v_tbl = 'inventory_movements' AND v_spec.movements IS NOT NULL
       AND NOT ((v_row ->> 'type') = ANY (v_spec.movements)) THEN
      RAISE EXCEPTION 'La operación % no puede registrar movimientos de tipo %', p_type, v_row ->> 'type';
    END IF;
    IF NOT v_import AND v_tbl = 'sale_voids' AND v_old IS NULL THEN
      -- Autoridad de reversión: con la nube, una venta solo se anula en la PC que la emitió (con o sin internet).
      SELECT to_jsonb(s) INTO v_sale FROM public.sales s WHERE s.id = v_row ->> 'sale_id';
      IF v_sale IS NOT NULL AND (v_sale ->> 'terminal_id') <> p_terminal THEN
        RAISE EXCEPTION 'sale_voids: la venta solo puede anularse en la PC que la emitió';
      END IF;
    END IF;

    BEGIN
      PERFORM private.upsert_row(v_tbl, v_row);
    EXCEPTION WHEN unique_violation THEN
      -- Catálogo global (cliente, proveedor, categoría, producto…) registrado igual en dos PCs: se conserva el que ya está
      -- y se anota el conflicto, SIN rechazar la operación (la venta y el kardex siguen). Ventas, series y filas de solo
      -- inserción sí se rechazan: un número de comprobante repetido nunca se acepta.
      IF v_rule.append_only OR NOT v_rule.global OR v_import THEN RAISE; END IF;
      INSERT INTO private.sync_conflicts (op_id, tbl, row_id, error, data) VALUES (p_op_id, v_tbl, v_id, SQLERRM, v_row);
      CONTINUE;
    END;
    INSERT INTO public.change_log (tbl, row_id, branch_id, scope, op_id, data)
    SELECT v_tbl, v_id, v_branch, v_rule.scope, p_op_id, to_jsonb_row
      FROM (SELECT private.row_json(v_tbl, v_id) AS to_jsonb_row) x;
    v_written := v_written + 1;
  END LOOP;

  -- Invariantes sobre el estado GUARDADO de cada venta tocada (cabecera, líneas o pagos), no solo sobre el payload:
  -- una venta debe tener líneas que sumen su total y pagos que lo cubran; una NC, si trae líneas, que sumen su total.
  IF NOT v_import THEN
    FOR v_sale_id IN
      SELECT DISTINCT CASE WHEN value ->> 't' = 'sales' THEN value -> 'r' ->> 'id' ELSE value -> 'r' ->> 'sale_id' END
        FROM jsonb_array_elements(p_rows) WHERE value ->> 't' IN ('sales', 'sale_items', 'sale_payments')
    LOOP
      SELECT to_jsonb(s) INTO v_sale FROM public.sales s WHERE s.id = v_sale_id;
      IF v_sale IS NULL THEN RAISE EXCEPTION 'Líneas o pagos de una venta inexistente'; END IF;
      SELECT count(*), COALESCE(sum(i.total_cents), 0) INTO v_n, v_items FROM public.sale_items i WHERE i.sale_id = v_sale_id AND i.deleted_at IS NULL;
      SELECT COALESCE(sum(p.amount_cents), 0) INTO v_paid FROM public.sale_payments p WHERE p.sale_id = v_sale_id AND p.deleted_at IS NULL;
      IF (v_sale ->> 'doc_type') <> 'nota_credito' THEN
        IF v_n = 0 OR v_items <> (v_sale ->> 'total_cents')::bigint THEN
          RAISE EXCEPTION 'sales: el total (%) no es la suma de sus líneas (%)', v_sale ->> 'total_cents', v_items;
        END IF;
        IF v_paid < (v_sale ->> 'total_cents')::bigint THEN
          RAISE EXCEPTION 'sales: los pagos (%) no cubren el total (%)', v_paid, v_sale ->> 'total_cents';
        END IF;
      ELSIF v_n > 0 AND v_items <> (v_sale ->> 'total_cents')::bigint THEN
        RAISE EXCEPTION 'sales: el total de la nota de crédito no es la suma de sus líneas';
      END IF;
    END LOOP;
  END IF;
  RETURN v_written;
END $$;

-- Fila actual de una tabla espejo como JSON (lo que se publica en change_log).
CREATE FUNCTION private.row_json(p_tbl text, p_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE t.id = $1', p_tbl) INTO v USING p_id;
  RETURN v;
END $$;

-- Una operación, aislada: si falla, sus filas se deshacen y las demás operaciones del lote siguen.
CREATE FUNCTION private.apply_op(p_op jsonb, p_terminal text, p_branch text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id text := p_op ->> 'op_id';
  v_type text := p_op ->> 'op_type';
  v_author text := p_op ->> 'author_id';
  v_rows jsonb := p_op -> 'rows';
  v_hash text;
  v_prev private.sync_ops;
  v_status text;
BEGIN
  IF v_id IS NULL OR v_type IS NULL OR jsonb_typeof(v_rows) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('op_id', v_id, 'status', 'rechazada', 'error', 'Operación mal formada');
  END IF;
  v_hash := encode(sha256(convert_to(v_rows::text, 'UTF8')), 'hex');
  SELECT * INTO v_prev FROM private.sync_ops WHERE op_id = v_id;
  IF FOUND THEN
    IF v_prev.payload_hash <> v_hash THEN
      RETURN jsonb_build_object('op_id', v_id, 'status', 'rechazada', 'error', 'El id de operación ya se usó con otro contenido');
    END IF;
    IF v_prev.status = 'aplicada' THEN
      RETURN jsonb_build_object('op_id', v_id, 'status', 'aplicada', 'duplicada', true);
    END IF;
    IF v_prev.status = 'rechazada' THEN
      RETURN jsonb_build_object('op_id', v_id, 'status', 'rechazada', 'error', v_prev.error);
    END IF;
  END IF;
  BEGIN
    PERFORM private.apply_op_rows(v_id, v_type, v_author, v_rows, p_terminal, p_branch);
    v_status := 'aplicada';
    INSERT INTO private.sync_ops (op_id, payload_hash, op_type, terminal_id, author_id, status)
    VALUES (v_id, v_hash, v_type, p_terminal, v_author, v_status)
    ON CONFLICT (op_id) DO UPDATE SET status = EXCLUDED.status, error = NULL, received_at = now();
    RETURN jsonb_build_object('op_id', v_id, 'status', v_status);
  EXCEPTION WHEN OTHERS THEN
    v_status := CASE WHEN SQLSTATE = 'FS001' THEN 'pendiente' ELSE 'rechazada' END;
    INSERT INTO private.sync_ops (op_id, payload_hash, op_type, terminal_id, author_id, status, error)
    VALUES (v_id, v_hash, v_type, p_terminal, v_author, v_status, SQLERRM)
    ON CONFLICT (op_id) DO UPDATE SET status = EXCLUDED.status, error = EXCLUDED.error, received_at = now();
    RETURN jsonb_build_object('op_id', v_id, 'status', v_status, 'error', SQLERRM);
  END;
END $$;

-- Actualiza las "cabezas" (para que Realtime despierte a las demás PCs).
CREATE FUNCTION private.touch_heads() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.sync_heads (scope, last_seq, updated_at)
  SELECT c.scope, max(c.seq), now() FROM public.change_log c GROUP BY c.scope
  ON CONFLICT (scope) DO UPDATE SET last_seq = EXCLUDED.last_seq, updated_at = now()
  WHERE public.sync_heads.last_seq < EXCLUDED.last_seq
$$;

-- ---------- RPC para terminales ----------

CREATE FUNCTION public.sync_push(p_ops jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_terminal text := app.terminal_id();
  v_branch text;
  v_op jsonb;
  v_out jsonb := '[]'::jsonb;
BEGIN
  IF v_terminal IS NULL THEN
    RAISE EXCEPTION 'Solo una PC enrolada puede sincronizar' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_ops) IS DISTINCT FROM 'array' OR jsonb_array_length(p_ops) > 100 THEN
    RAISE EXCEPTION 'Lote inválido (máximo 100 operaciones)';
  END IF;
  SELECT branch_id INTO v_branch FROM private.terminals_auth WHERE terminal_id = v_terminal;
  -- Serializa a todos los escritores de change_log: el orden de seq es el orden de commit.
  PERFORM pg_advisory_xact_lock(4242001);
  FOR v_op IN SELECT value FROM jsonb_array_elements(p_ops) LOOP
    v_out := v_out || jsonb_build_array(private.apply_op(v_op, v_terminal, v_branch));
  END LOOP;
  PERFORM private.touch_heads();
  UPDATE public.terminals SET last_seen_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE id = v_terminal;
  RETURN v_out;
END $$;

CREATE FUNCTION public.sync_pull(p_scope text, p_cursor bigint, p_limit integer DEFAULT 500)
RETURNS TABLE (seq bigint, tbl text, row_id text, op_id text, data jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_terminal text := app.terminal_id();
  v_branch text;
BEGIN
  IF v_terminal IS NULL THEN
    RAISE EXCEPTION 'Solo una PC enrolada puede sincronizar' USING ERRCODE = '42501';
  END IF;
  SELECT t.branch_id INTO v_branch FROM private.terminals_auth t WHERE t.terminal_id = v_terminal;
  IF NOT EXISTS (SELECT 1 FROM private.terminals_auth t WHERE t.terminal_id = v_terminal AND p_scope = ANY (t.scopes)) THEN
    RAISE EXCEPTION 'Esta PC no está autorizada a descargar %', p_scope USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT c.seq, c.tbl, c.row_id, c.op_id, c.data FROM public.change_log c
     WHERE c.scope = p_scope AND c.seq > p_cursor AND (c.branch_id IS NULL OR c.branch_id = v_branch)
     ORDER BY c.seq
     LIMIT least(greatest(p_limit, 1), 1000);
END $$;

-- Estado de las operaciones enviadas (para reintentar las pendientes de autorización).
CREATE FUNCTION public.sync_op_status(p_op_ids text[]) RETURNS TABLE (op_id text, status text, error text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.op_id, o.status, o.error FROM private.sync_ops o
   WHERE o.op_id = ANY (p_op_ids) AND o.terminal_id = app.terminal_id()
$$;

-- Activa la organización tras la carga inicial (la llama la PC que la creó).
CREATE FUNCTION public.finish_bootstrap() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_org private.org;
BEGIN
  SELECT * INTO v_org FROM private.org WHERE id = 1;
  IF NOT FOUND OR v_org.bootstrap_terminal_id IS DISTINCT FROM app.terminal_id() THEN
    RAISE EXCEPTION 'Solo la PC que creó la organización puede activarla' USING ERRCODE = '42501';
  END IF;
  IF v_org.status = 'activa' THEN RETURN; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p JOIN public.roles r ON r.id = p.role_id
     WHERE p.id = v_org.owner_profile_id AND r.key = 'admin' AND p.active
  ) THEN
    RAISE EXCEPTION 'Falta subir el perfil administrador antes de activar';
  END IF;
  UPDATE private.org SET status = 'activa', activated_at = now() WHERE id = 1;
END $$;

-- ---------- Funciones administrativas (solo service_role, desde Edge Functions) ----------

-- Crea la organización (una sola vez) y registra la primera terminal con las series que ya usa.
CREATE FUNCTION public.admin_bootstrap_org(
  p_ruc text, p_name text, p_owner_auth uuid, p_owner_profile text,
  p_terminal_id text, p_terminal_auth uuid, p_branch_id text, p_terminal_name text, p_fingerprint text, p_series jsonb
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM private.org) THEN
    -- Reanudable: misma PC y mismo dueño → no hace nada; cualquier otro intento se rechaza.
    IF EXISTS (SELECT 1 FROM private.org WHERE bootstrap_terminal_id = p_terminal_id AND owner_profile_id = p_owner_profile) THEN RETURN; END IF;
    RAISE EXCEPTION 'La organización ya existe en este proyecto';
  END IF;
  INSERT INTO private.org (ruc, name, status, owner_auth_id, owner_profile_id, bootstrap_terminal_id)
  VALUES (p_ruc, p_name, 'inicializando', p_owner_auth, p_owner_profile, p_terminal_id);
  -- La PC del dueño descarga todo (ya tiene todos los datos).
  INSERT INTO private.terminals_auth (terminal_id, auth_user_id, branch_id, name, fingerprint, enrolled_by, scopes)
  VALUES (p_terminal_id, p_terminal_auth, p_branch_id, p_terminal_name, p_fingerprint, p_owner_profile,
          ARRAY['general', 'compras', 'auditoria', 'costos']::text[]);
  FOR s IN SELECT value FROM jsonb_array_elements(p_series) LOOP
    INSERT INTO private.series_owners (doc_type, series, terminal_id) VALUES (s ->> 'doc_type', s ->> 'series', p_terminal_id);
  END LOOP;
END $$;

-- Enrola una PC nueva: la registra y le reserva la siguiente serie libre de cada tipo de comprobante.
CREATE FUNCTION public.admin_enroll_terminal(
  p_terminal_id text, p_terminal_auth uuid, p_branch_id text, p_name text, p_fingerprint text, p_enrolled_by text, p_scopes text[]
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_series jsonb := '[]'::jsonb;
  d record;
  v_n integer;
  v_s text;
  v_at text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_row jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.org WHERE status = 'activa') THEN RAISE EXCEPTION 'La organización no está activa'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = p_branch_id AND b.deleted_at IS NULL) THEN RAISE EXCEPTION 'Sucursal inexistente'; END IF;
  IF NOT ('general' = ANY (p_scopes)) OR NOT (p_scopes <@ ARRAY['general', 'compras', 'auditoria', 'costos']::text[]) THEN
    RAISE EXCEPTION 'Alcances inválidos';
  END IF;
  PERFORM pg_advisory_xact_lock(4242001);
  -- Reintento (respuesta perdida): la misma PC en la misma sucursal recibe sus mismas series; la cuenta ya se rotó.
  IF EXISTS (SELECT 1 FROM private.terminals_auth WHERE terminal_id = p_terminal_id) THEN
    IF NOT EXISTS (SELECT 1 FROM private.terminals_auth WHERE terminal_id = p_terminal_id AND branch_id = p_branch_id AND auth_user_id = p_terminal_auth AND status = 'activa') THEN
      RAISE EXCEPTION 'Esa PC ya está enrolada con otros datos';
    END IF;
    UPDATE private.terminals_auth SET scopes = p_scopes WHERE terminal_id = p_terminal_id;
    SELECT jsonb_agg(jsonb_build_object('doc_type', s.doc_type, 'series', s.series) ORDER BY s.reserved_at, s.doc_type)
      INTO v_series FROM private.series_owners s WHERE s.terminal_id = p_terminal_id;
    RETURN COALESCE(v_series, '[]'::jsonb);
  END IF;
  INSERT INTO private.terminals_auth (terminal_id, auth_user_id, branch_id, name, fingerprint, enrolled_by, scopes)
  VALUES (p_terminal_id, p_terminal_auth, p_branch_id, p_name, p_fingerprint, p_enrolled_by, p_scopes);
  v_row := jsonb_build_object('id', p_terminal_id, 'branch_id', p_branch_id, 'created_at', v_at, 'updated_at', v_at,
    'deleted_at', NULL, 'name', p_name, 'hardware_fingerprint', p_fingerprint, 'status', 'activa', 'enrolled_at', v_at, 'last_seen_at', NULL);
  PERFORM private.upsert_row('terminals', v_row);
  INSERT INTO public.change_log (tbl, row_id, branch_id, scope, data) VALUES ('terminals', p_terminal_id, p_branch_id, 'general', private.row_json('terminals', p_terminal_id));
  -- Prefijos: boleta B, factura F, NC de boleta BC, NC de factura FC, nota de venta NV.
  FOR d IN SELECT * FROM (VALUES ('boleta', 'B', 3), ('factura', 'F', 3), ('nota_credito_boleta', 'BC', 2), ('nota_credito_factura', 'FC', 2), ('nota_venta', 'NV', 2)) AS x(doc_type, prefix, width) LOOP
    SELECT COALESCE(max(substr(series, length(d.prefix) + 1)::integer), 0) + 1 INTO v_n
      FROM private.series_owners WHERE doc_type = d.doc_type AND series ~ ('^' || d.prefix || '[0-9]+$');
    v_s := d.prefix || lpad(v_n::text, d.width, '0');
    INSERT INTO private.series_owners (doc_type, series, terminal_id) VALUES (d.doc_type, v_s, p_terminal_id);
    v_row := jsonb_build_object('id', gen_random_uuid()::text, 'branch_id', p_branch_id, 'created_at', v_at, 'updated_at', v_at,
      'deleted_at', NULL, 'terminal_id', p_terminal_id, 'doc_type', d.doc_type, 'series', v_s, 'next_number', 1, 'active', true);
    PERFORM private.upsert_row('document_series', v_row);
    INSERT INTO public.change_log (tbl, row_id, branch_id, scope, data) VALUES ('document_series', v_row ->> 'id', p_branch_id, 'general', private.row_json('document_series', v_row ->> 'id'));
    v_series := v_series || jsonb_build_array(jsonb_build_object('doc_type', d.doc_type, 'series', v_s));
  END LOOP;
  PERFORM private.touch_heads();
  RETURN v_series;
END $$;

-- Valida un enrolamiento ANTES de crear o rotar la cuenta de Auth de la PC (la Edge Function lo llama primero).
CREATE FUNCTION public.admin_enroll_check(p_terminal_id text, p_branch_id text, p_scopes text[]) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.org WHERE status = 'activa') THEN RAISE EXCEPTION 'La organización no está activa'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = p_branch_id AND b.deleted_at IS NULL) THEN RAISE EXCEPTION 'Sucursal inexistente'; END IF;
  IF NOT ('general' = ANY (p_scopes)) OR NOT (p_scopes <@ ARRAY['general', 'compras', 'auditoria', 'costos']::text[]) THEN
    RAISE EXCEPTION 'Alcances inválidos';
  END IF;
  IF EXISTS (SELECT 1 FROM private.terminals_auth WHERE terminal_id = p_terminal_id AND (branch_id <> p_branch_id OR status <> 'activa')) THEN
    RAISE EXCEPTION 'Esa PC ya está enrolada con otros datos';
  END IF;
END $$;

-- Autoriza una operación privilegiada (la crea el administrador en línea).
CREATE FUNCTION public.admin_grant_privileged(p_op_id text, p_author text, p_granted_by uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO private.privileged_grants (op_id, author_id, granted_by) VALUES (p_op_id, p_author, p_granted_by)
  ON CONFLICT (op_id) DO NOTHING
$$;

-- Vincula un perfil con su cuenta de Auth (la creó admin-users).
CREATE FUNCTION public.admin_link_profile(p_profile text, p_auth uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(4242001);
  UPDATE public.profiles SET auth_user_id = p_auth::text,
    updated_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  WHERE id = p_profile;
  IF NOT FOUND THEN RAISE EXCEPTION 'Perfil inexistente'; END IF;
  INSERT INTO public.change_log (tbl, row_id, branch_id, scope, data)
  SELECT 'profiles', p.id, p.branch_id, 'general', to_jsonb(p) FROM public.profiles p WHERE p.id = p_profile;
  PERFORM private.touch_heads();
END $$;

-- Datos para validar a quien llama una Edge Function administrativa.
CREATE FUNCTION public.admin_caller(p_auth uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'profile_id', p.id, 'branch_id', p.branch_id, 'active', p.active,
    'permissions', COALESCE((SELECT jsonb_agg(rp.permission) FROM public.role_permissions rp WHERE rp.role_id = p.role_id AND rp.deleted_at IS NULL), '[]'::jsonb),
    'org', (SELECT jsonb_build_object('ruc', o.ruc, 'status', o.status) FROM private.org o)
  )
  FROM public.profiles p WHERE p.auth_user_id = p_auth::text AND p.deleted_at IS NULL
$$;

-- Estado de la organización (la Edge Function bootstrap lo consulta ANTES de tocar cuentas de Auth).
CREATE FUNCTION public.admin_org_state() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('status', o.status, 'owner_profile_id', o.owner_profile_id, 'bootstrap_terminal_id', o.bootstrap_terminal_id)
  FROM private.org o WHERE o.id = 1
$$;

-- ---------- Permisos de ejecución ----------
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_push(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_pull(text, bigint, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_op_status(text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_bootstrap() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bootstrap_org(text, text, uuid, text, text, uuid, text, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_enroll_terminal(text, uuid, text, text, text, text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_org_state() TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_enroll_check(text, text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_grant_privileged(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_link_profile(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_caller(uuid) TO service_role;

-- Realtime: las terminales escuchan sync_heads (solo números de secuencia).
CREATE POLICY lectura_heads ON public.sync_heads FOR SELECT TO authenticated USING (app.terminal_id() IS NOT NULL);
ALTER PUBLICATION supabase_realtime ADD TABLE public.sync_heads;

-- Archivos de comprobantes (XML/CDR): bucket privado; se usa en la fase 11.
INSERT INTO storage.buckets (id, name, public) VALUES ('comprobantes', 'comprobantes', false) ON CONFLICT (id) DO NOTHING;

-- Secuencias y tablas futuras: nada por defecto para anon/authenticated (GRANT explícito, CLAUDE.md §3).
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
