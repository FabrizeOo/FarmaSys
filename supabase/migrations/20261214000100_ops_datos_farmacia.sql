-- GENERADO por tests/unit/supabase-schema.test.ts (LATER_OPS). No editar a mano.

INSERT INTO private.op_types (op_type, permission, tables, movements, privileged) VALUES ('pharmacy.save', 'config.editar', ARRAY['settings', 'branches', 'audit_log']::text[], NULL, true);
INSERT INTO private.op_types (op_type, permission, tables, movements, privileged) VALUES ('pharmacy.loadLogo', 'config.editar', ARRAY['settings', 'audit_log']::text[], NULL, true);
INSERT INTO private.op_types (op_type, permission, tables, movements, privileged) VALUES ('pharmacy.removeLogo', 'config.editar', ARRAY['settings', 'audit_log']::text[], NULL, true);
