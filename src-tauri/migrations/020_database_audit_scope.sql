ALTER TABLE database_audit ADD COLUMN scope TEXT NOT NULL DEFAULT 'none';
ALTER TABLE database_audit ADD COLUMN operation_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS database_audit_operation_action ON database_audit(operation_ref, action) WHERE operation_ref IS NOT NULL;
