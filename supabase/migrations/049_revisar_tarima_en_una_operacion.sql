-- 049 · Revisar una propuesta de tarima en una sola operación
--
-- Aprobar eran cuatro escrituras sueltas desde la aplicación: reclamar la
-- propuesta, vaciar la tarima, volver a llenarla y marcar el campeonato. Si se
-- cortaba entre medias, la tarima podía quedar vacía con la propuesta aprobada.
-- Dentro de una función es una transacción: o se guarda todo, o nada.
--
-- Crea una función y repite, por si faltaran, las dos columnas de la 022 que
-- usa: el esquema de producción no salió entero de este repositorio. Para deshacerla:
--   DROP FUNCTION public.revisar_propuesta_de_tarima(TEXT, BOOLEAN, TEXT, UUID, TEXT, TEXT, JSONB);

ALTER TABLE public.approval_proposals
  ADD COLUMN IF NOT EXISTS submitted_by_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_by_id  UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Devuelve FALSE, sin tocar nada, si la propuesta ya no estaba pendiente.
-- `p_asignaciones` es la tarima propuesta, ya saneada: {"clave del hueco": "id
-- del juez"}. Con `p_competition_id` nulo (el campeonato ya no existe) solo se
-- cierra la propuesta.
CREATE OR REPLACE FUNCTION public.revisar_propuesta_de_tarima(
  p_id             TEXT,
  p_aprobar        BOOLEAN,
  p_revisor        TEXT,
  p_revisor_id     UUID,
  p_comentario     TEXT,
  p_competition_id TEXT,
  p_asignaciones   JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- El UPDATE bloquea la fila: de dos revisores a la vez, solo gana uno. Van
  -- dos con el estado literal, y no un CASE, para que valga tanto si la columna
  -- es del tipo enumerado como si es texto.
  IF p_aprobar THEN
    UPDATE public.approval_proposals
       SET status = 'aprobado', reviewed_by = p_revisor, reviewed_by_id = p_revisor_id,
           reviewed_at = now(), comment = p_comentario
     WHERE id = p_id AND status = 'pendiente';
  ELSE
    UPDATE public.approval_proposals
       SET status = 'rechazado', reviewed_by = p_revisor, reviewed_by_id = p_revisor_id,
           reviewed_at = now(), comment = p_comentario
     WHERE id = p_id AND status = 'pendiente';
  END IF;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF p_competition_id IS NULL THEN
    RETURN TRUE;
  END IF;

  IF NOT p_aprobar THEN
    UPDATE public.competitions SET aprobacion = 'Rechazado' WHERE id = p_competition_id;
    RETURN TRUE;
  END IF;

  DELETE FROM public.roster_assignments
   WHERE competition_id = p_competition_id
     AND NOT (p_asignaciones ? slot_key);

  -- Un hueco que ya existía conserva sus marcas (*, ↑↓) y la de otra zona.
  INSERT INTO public.roster_assignments (competition_id, slot_key, referee_id)
  SELECT p_competition_id, a.key, a.value
    FROM jsonb_each_text(p_asignaciones) AS a
  ON CONFLICT (competition_id, slot_key)
  DO UPDATE SET referee_id = EXCLUDED.referee_id;

  UPDATE public.competitions
     SET aprobacion  = 'Aprobado',
         estado      = 'Completo',
         confirmados = (SELECT count(*) FROM jsonb_object_keys(p_asignaciones))
   WHERE id = p_competition_id;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.revisar_propuesta_de_tarima(TEXT, BOOLEAN, TEXT, UUID, TEXT, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revisar_propuesta_de_tarima(TEXT, BOOLEAN, TEXT, UUID, TEXT, TEXT, JSONB)
  TO service_role;
