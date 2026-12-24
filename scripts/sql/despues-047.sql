-- Comprueba el EFECTO de la 047 sobre los datos de antes-047.sql: que el SQL
-- compile no dice si protege lo que tiene que proteger.
DO $$
DECLARE
  n   TEXT;
  ids TEXT[];
BEGIN
  FOREACH n IN ARRAY ARRAY['sancion', 'liquidacion', 'examen', 'informe', 'ascenso'] LOOP
    BEGIN
      DELETE FROM referees WHERE id = 't047-' || n;
      RAISE EXCEPTION '047: se pudo borrar al juez con %', n;
    -- PostgreSQL 18 distingue RESTRICT con su propio código (23001).
    EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN NULL;
    END;
  END LOOP;

  DELETE FROM referees WHERE id = 't047-limpio';
  IF NOT FOUND THEN
    RAISE EXCEPTION '047: no se pudo borrar a un juez sin historial';
  END IF;
  IF EXISTS (SELECT 1 FROM competition_availability WHERE referee_id = 't047-limpio') THEN
    RAISE EXCEPTION '047: la disponibilidad no cayó con la ficha';
  END IF;

  -- Una sola clave ajena por tabla, y de tipo RESTRICT.
  FOREACH n IN ARRAY ARRAY[
    'referee_sanctions', 'judge_compensation_claims', 'referee_exams', 'referee_reports'
  ] LOOP
    IF (SELECT array_agg(confdeltype::TEXT) FROM pg_constraint
        WHERE contype = 'f' AND conrelid = n::regclass AND confrelid = 'referees'::regclass)
       IS DISTINCT FROM ARRAY['r'] THEN
      RAISE EXCEPTION '047: % no tiene exactamente una clave ajena RESTRICT hacia referees', n;
    END IF;
  END LOOP;

  SELECT array_agg(id ORDER BY id) INTO ids FROM promotion_requests WHERE referee_id = 't047-ascenso';
  IF ids IS DISTINCT FROM ARRAY['t047-p3', 't047-p4'] THEN
    RAISE EXCEPTION '047: quedaron las solicitudes % (se esperaban p3 y p4)', ids;
  END IF;
  SELECT array_agg(fila->>'id' ORDER BY fila->>'id') INTO ids FROM promotion_requests_duplicadas_047;
  IF ids IS DISTINCT FROM ARRAY['t047-p1', 't047-p2'] THEN
    RAISE EXCEPTION '047: en cuarentena están % (se esperaban p1 y p2)', ids;
  END IF;

  BEGIN
    INSERT INTO promotion_requests (id, referee_id, referee_name, from_level, to_level, zona, submitted_at)
    VALUES ('t047-p5', 't047-ascenso', 'Juez', 'Regional', 'Nacional', 'T047', '2026-05-01');
    RAISE EXCEPTION '047: se pudo abrir una segunda solicitud pendiente';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- Resuelta la pendiente, se puede abrir otra.
  UPDATE promotion_requests SET status = 'rechazado' WHERE id = 't047-p3';
  INSERT INTO promotion_requests (id, referee_id, referee_name, from_level, to_level, zona, submitted_at)
  VALUES ('t047-p5', 't047-ascenso', 'Juez', 'Regional', 'Nacional', 'T047', '2026-05-01');
END $$;
