-- 050 · Avisos en el móvil (Web Push)
--
-- `push_dispositivos`: los navegadores que han pedido avisos y de quién son.
-- `push_claves`: el par de claves con el que el servidor se identifica ante el
-- servicio de avisos del navegador. Lo genera la aplicación la primera vez; una
-- sola fila, porque cambiarlo invalida todos los dispositivos ya activados.
--
-- El aviso viaja vacío: al recibirlo, el dispositivo pide el texto a la
-- aplicación con la sesión de esa persona. Google, Apple y Mozilla no lo ven.
--
-- Solo crea tablas, cerradas al cliente como el resto. Repetible.

CREATE TABLE IF NOT EXISTS public.push_dispositivos (
  endpoint   TEXT        PRIMARY KEY CHECK (char_length(endpoint) <= 1000),
  user_id    UUID        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS push_dispositivos_user_idx ON public.push_dispositivos (user_id);

CREATE TABLE IF NOT EXISTS public.push_claves (
  id         INTEGER     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  publica    TEXT        NOT NULL,
  privada    TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.push_dispositivos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_claves ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_dispositivos, public.push_claves FROM anon, authenticated;
-- Explícito: Supabase deja de darlo por defecto a las tablas nuevas.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.push_dispositivos, public.push_claves TO service_role;
