-- Comprueba revisar_propuesta_de_tarima (049) sobre una tarima de mentira y no
-- deja rastro: todo va en una transacción que se deshace.
BEGIN;

INSERT INTO zones (code, name) VALUES ('T049', 'Zona de prueba') ON CONFLICT DO NOTHING;
INSERT INTO referees (id, nombre, zona, nivel, iniciales)
VALUES ('t049-a', 'A', 'T049', 'Nacional', 'A'), ('t049-b', 'B', 'T049', 'Nacional', 'B');
INSERT INTO competitions (id, nombre, tipo, fecha, fecha_fin, sede)
VALUES ('t049-c', 'Copa', (enum_range(NULL::event_type))[1], '2099-01-01', '2099-01-01', 'Madrid');
INSERT INTO roster_assignments (competition_id, slot_key, referee_id, flags, cross_zone)
VALUES ('t049-c', 'S1_central_0', 't049-a', '{"compartido": true}', true),
       ('t049-c', 'S1_lateral_0', 't049-b', '{}', false);

DO $$
DECLARE
  -- Producción llama a estas columnas event_*; el repositorio, competition_*.
  col TEXT := (SELECT CASE WHEN count(*) > 0 THEN 'competition' ELSE 'event' END
                 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'approval_proposals'
                  AND column_name = 'competition_id');
  n INTEGER;
BEGIN
  EXECUTE format('INSERT INTO approval_proposals (id, %I, %I, zona, submitted_by) VALUES ($1, $2, $3, $4, $5)',
                 col || '_id', col || '_name')
    USING 't049-p', 't049-c', 'Copa', 'T049', 'Delegado';

  -- Un juez que no existe: falla y no cambia nada.
  BEGIN
    PERFORM revisar_propuesta_de_tarima('t049-p', TRUE, 'R', NULL, NULL, 't049-c', '{"S1_central_0": "no-existe"}');
    RAISE EXCEPTION '049: aceptó un juez que no existe';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  SELECT count(*) INTO n FROM roster_assignments WHERE competition_id = 't049-c';
  ASSERT n = 2, '049: un fallo dejó la tarima cambiada';
  ASSERT (SELECT status::text FROM approval_proposals WHERE id = 't049-p') = 'pendiente',
    '049: un fallo dejó la propuesta revisada';

  -- Aprobar: quita el hueco que sobra, añade el nuevo y conserva las marcas.
  ASSERT revisar_propuesta_de_tarima('t049-p', TRUE, 'R', NULL, NULL, 't049-c',
    '{"S1_central_0": "t049-b", "S2_central_0": "t049-a"}'), '049: no aprobó';
  ASSERT (SELECT string_agg(slot_key || '=' || referee_id, ',' ORDER BY slot_key)
            FROM roster_assignments WHERE competition_id = 't049-c')
         = 'S1_central_0=t049-b,S2_central_0=t049-a', '049: tarima mal guardada';
  ASSERT (SELECT cross_zone AND flags = '{"compartido": true}' FROM roster_assignments
           WHERE competition_id = 't049-c' AND slot_key = 'S1_central_0'), '049: perdió las marcas';
  ASSERT (SELECT aprobacion = 'Aprobado' AND estado = 'Completo' AND confirmados = 2
            FROM competitions WHERE id = 't049-c'), '049: campeonato sin marcar';

  -- El segundo revisor llega tarde y no toca nada.
  ASSERT NOT revisar_propuesta_de_tarima('t049-p', FALSE, 'Otro', NULL, 'no', 't049-c', '{}'),
    '049: revisó dos veces la misma propuesta';
  ASSERT (SELECT reviewed_by FROM approval_proposals WHERE id = 't049-p') = 'R', '049: pisó al primer revisor';

  -- Rechazar no toca la tarima.
  UPDATE approval_proposals SET status = 'pendiente' WHERE id = 't049-p';
  ASSERT revisar_propuesta_de_tarima('t049-p', FALSE, 'R', NULL, 'Falta uno', 't049-c', '{}'), '049: no rechazó';
  SELECT count(*) INTO n FROM roster_assignments WHERE competition_id = 't049-c';
  ASSERT n = 2, '049: rechazar cambió la tarima';
  ASSERT (SELECT aprobacion FROM competitions WHERE id = 't049-c') = 'Rechazado', '049: rechazo sin marcar';
END $$;

ROLLBACK;
