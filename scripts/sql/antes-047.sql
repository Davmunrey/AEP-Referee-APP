-- Datos que la 047 puede encontrarse en producción. Los carga
-- replay-migrations.sh justo antes de aplicarla; los comprueba despues-047.sql.
INSERT INTO zones (code, name) VALUES ('T047', 'Zona de prueba') ON CONFLICT DO NOTHING;
INSERT INTO referees (id, nombre, zona, nivel, iniciales)
SELECT 't047-' || n, 'Juez ' || n, 'T047', 'Regional', 'JP'
FROM unnest(ARRAY['sancion', 'liquidacion', 'examen', 'informe', 'ascenso', 'limpio']) AS n;
INSERT INTO competitions (id, nombre, tipo, fecha, fecha_fin, sede)
VALUES ('t047-c', 'Campeonato', 'AEP-2', '2026-01-10', '2026-01-10', 'Sede');

INSERT INTO referee_sanctions
  (id, referee_id, referee_name, zona, motivo, fecha_inicio, fecha_fin, status, impuesta_por_nombre)
VALUES ('t047-s', 't047-sancion', 'Juez', 'T047', 'm', '2025-01-01', '2025-02-01', 'cumplida', 'Comité');
-- En borrador: el trigger de la 036 solo protege las aprobadas y pagadas.
INSERT INTO judge_compensation_claims (id, competition_id, referee_id, referee_name)
VALUES ('t047-l', 't047-c', 't047-liquidacion', 'Juez');
INSERT INTO referee_exams (id, referee_id, referee_name, tipo, nivel_objetivo, fecha, examinador)
VALUES ('t047-e', 't047-examen', 'Juez', 'Teórico', 'Nacional', '2025-01-01', 'Ex');
INSERT INTO referee_reports (id, referee_id, referee_name, titulo, tipo, contenido, autor)
VALUES ('t047-i', 't047-informe', 'Juez', 't', 'Desempeño', 'c', 'Autor');
-- Dato operativo: tiene que seguir cayendo con la ficha.
INSERT INTO competition_availability (competition_id, referee_id) VALUES ('t047-c', 't047-limpio');

INSERT INTO promotion_requests
  (id, referee_id, referee_name, from_level, to_level, zona, status, submitted_at, motivo)
VALUES
  ('t047-p1', 't047-ascenso', 'Juez', 'Regional', 'Nacional', 'T047', 'pendiente', '2026-01-01', 'primera'),
  ('t047-p2', 't047-ascenso', 'Juez', 'Regional', 'Nacional', 'T047', 'pendiente', '2026-03-01', 'mismo día'),
  ('t047-p3', 't047-ascenso', 'Juez', 'Regional', 'Nacional', 'T047', 'pendiente', '2026-03-01', 'la que queda'),
  ('t047-p4', 't047-ascenso', 'Juez', 'Regional', 'Nacional', 'T047', 'rechazado', '2026-04-01', 'resuelta');

-- Una clave ajena con otro nombre, como puede haberla en una base creada a mano.
ALTER TABLE referee_exams RENAME CONSTRAINT referee_exams_referee_id_fkey TO examenes_juez_fk;
