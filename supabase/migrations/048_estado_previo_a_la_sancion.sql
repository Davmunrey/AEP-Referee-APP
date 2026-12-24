-- 048 — Al terminar una sanción, el juez vuelve al estado que tenía antes.
--
-- Hasta ahora, revocarla o cumplirla dejaba siempre la ficha en «Activo» y
-- disponible, también a quien estaba inactivo o no disponible antes de ella.
-- Aquí se guarda ese estado mientras dura la sanción. NULL = no hay nada
-- guardado (fichas sancionadas antes de esta migración): se usa el valor de
-- siempre, activo y disponible.
--
-- Solo añade columnas: es idempotente y no toca ninguna fila.

ALTER TABLE public.referees ADD COLUMN IF NOT EXISTS estado_previo TEXT;
ALTER TABLE public.referees ADD COLUMN IF NOT EXISTS disp_previo BOOLEAN;

COMMENT ON COLUMN public.referees.estado_previo IS 'Estado de la ficha antes de la sanción en curso; NULL si no la hay.';
COMMENT ON COLUMN public.referees.disp_previo IS 'Disponibilidad antes de la sanción en curso; NULL si no la hay.';
