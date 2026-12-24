-- Desfaz 202612241200 usando o retrato gravado na aplicação. REABRE as exposições.
BEGIN;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT undo FROM security_rollback.m202612241200 ORDER BY id LOOP
    EXECUTE r.undo;
  END LOOP;
END $$;
DROP TABLE security_rollback.m202612241200;
DROP SCHEMA security_rollback;
COMMIT;
NOTIFY pgrst, 'reload schema';
