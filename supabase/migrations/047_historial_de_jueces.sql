-- 047 — El historial de un juez no se borra con su ficha, y un solo ascenso
--       pendiente por juez.
--
-- Las dos protecciones estaban solo en el código de la aplicación. Aquí pasan
-- a la base, que es donde no dependen de que cada camino de borrado acierte.
--
-- 1. Sanciones, liquidaciones, exámenes e informes colgaban del juez con
--    ON DELETE CASCADE (005, 014, 024): borrar la ficha se los llevaba sin
--    rastro. Pasan a ON DELETE RESTRICT: mientras existan, el juez no se
--    borra; si deja de arbitrar, se marca como inactivo.
--
--    El resto de claves ajenas hacia `referees` se queda como está:
--      · roster_assignments y promotion_requests (001) ya impiden el borrado
--        (sin ON DELETE).
--      · competition_availability (019), convocatoria_inscripciones (042),
--        designacion_respuestas (043) y judge_access_codes (045) siguen en
--        CASCADE: son datos operativos que sin el juez no significan nada.
--
-- 2. Índice único parcial en promotion_requests. El servicio ya respondía 409,
--    pero comprobaba y luego insertaba: dos peticiones a la vez pasaban las dos.
--
-- Idempotente. Lo único que quita filas es el apartado de solicitudes
-- pendientes duplicadas, y antes las guarda enteras en una tabla de cuarentena.
--
-- Para deshacerla hace falta otra migración (retirar este fichero no cambia la
-- base): ver «Migración 047» en docs/DATABASE.md.

-- ── 1. El historial impide borrar al juez ──────────────────────────────────

-- La clave ajena se busca en el catálogo y no por su nombre: producción se creó
-- en parte a mano, y un DROP CONSTRAINT IF EXISTS que no acertara con el nombre
-- dejaría viva la de CASCADE junto a la nueva. Dos claves entre las mismas
-- tablas romperían además las lecturas que incrustan `referees` por PostgREST.
DO $migracion047$
DECLARE
  tabla TEXT;
  clave RECORD;
BEGIN
  FOREACH tabla IN ARRAY ARRAY[
    'referee_sanctions', 'judge_compensation_claims', 'referee_exams', 'referee_reports'
  ]
  LOOP
    IF to_regclass('public.' || tabla) IS NULL THEN
      RAISE WARNING 'Migración 047: no existe %, se omite.', tabla;
      CONTINUE;
    END IF;

    FOR clave IN
      SELECT conname
      FROM pg_constraint
      WHERE contype = 'f'
        AND conrelid = ('public.' || tabla)::regclass
        AND confrelid = 'public.referees'::regclass
        AND confdeltype <> 'r'
    LOOP
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', tabla, clave.conname);
    END LOOP;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE contype = 'f'
        AND conrelid = ('public.' || tabla)::regclass
        AND confrelid = 'public.referees'::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I
           FOREIGN KEY (referee_id) REFERENCES public.referees(id) ON DELETE RESTRICT',
        tabla, tabla || '_referee_id_fkey');
    END IF;
  END LOOP;
END $migracion047$;

-- ── 2. Una solicitud de ascenso pendiente por juez ─────────────────────────

-- Si producción ya tiene duplicadas, CREATE UNIQUE INDEX fallaría. Mismo
-- criterio que la 034: se conserva la MÁS RECIENTE (mayor submitted_at;
-- desempate por id) y las demás se archivan enteras como jsonb.
CREATE TABLE IF NOT EXISTS public.promotion_requests_duplicadas_047 (
  archivada_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  fila         JSONB       NOT NULL
);

COMMENT ON TABLE public.promotion_requests_duplicadas_047 IS
  'Solicitudes de ascenso pendientes duplicadas, apartadas por la migración 047 al crear el índice único. Se puede vaciar cuando se haya comprobado que no hacían falta.';

ALTER TABLE public.promotion_requests_duplicadas_047 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.promotion_requests_duplicadas_047 FROM anon, authenticated;

-- Que nadie abra otra solicitud entre apartar las duplicadas y crear el índice.
LOCK TABLE public.promotion_requests IN SHARE ROW EXCLUSIVE MODE;

WITH descartadas AS (
  DELETE FROM public.promotion_requests a
  USING public.promotion_requests b
  WHERE a.status = 'pendiente'
    AND b.status = 'pendiente'
    AND a.referee_id = b.referee_id
    AND (
      a.submitted_at < b.submitted_at
      OR (a.submitted_at = b.submitted_at AND a.id < b.id)
    )
  RETURNING a.*
)
INSERT INTO public.promotion_requests_duplicadas_047 (fila)
SELECT to_jsonb(descartadas) FROM descartadas;

CREATE UNIQUE INDEX IF NOT EXISTS promotion_requests_one_pending
  ON public.promotion_requests (referee_id)
  WHERE status = 'pendiente';

-- Deja constancia en el log del workflow de cuántas se apartaron.
DO $$
DECLARE n BIGINT;
BEGIN
  SELECT count(*) INTO n FROM public.promotion_requests_duplicadas_047;
  IF n > 0 THEN
    RAISE NOTICE 'Migración 047: % solicitudes de ascenso pendientes duplicadas archivadas en promotion_requests_duplicadas_047 (revisar antes de vaciar).', n;
  END IF;
END $$;
