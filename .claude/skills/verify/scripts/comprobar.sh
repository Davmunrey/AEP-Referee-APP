#!/usr/bin/env bash
#
# Las comprobaciones del CI que no necesitan secretos, en local y en paralelo.
#
#   comprobar.sh rapido     auditorías, lint, tipos y tests         (~30 s)
#   comprobar.sh completo   + migraciones, e2e, build y e2e de prod (~2,5 min)
#
# Nunca usa Supabase: las claves van vacías y Postgres es uno de usar y tirar.
# Sale con 1 si algo falla y con 3 si algo no se ha podido ejecutar.
set -uo pipefail
cd "$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)" || exit 1

modo="${1:-rapido}"
case "$modo" in rapido | completo) ;; *) echo "Uso: $0 rapido | completo" >&2; exit 2 ;; esac
[ -d node_modules ] || { echo "Faltan dependencias: ejecuta antes instalar.sh" >&2; exit 2; }

export NEXT_PUBLIC_SUPABASE_URL='' NEXT_PUBLIC_SUPABASE_ANON_KEY='' SUPABASE_SERVICE_ROLE_KEY=''
if [ -z "${PLAYWRIGHT_EXECUTABLE_PATH:-}" ] && [ -x /opt/pw-browsers/chromium ]; then
  export PLAYWRIGHT_EXECUTABLE_PATH=/opt/pw-browsers/chromium
fi

registros="$(mktemp -d "${TMPDIR:-/tmp}/aep-comprobar.XXXXXX")"
echo "Registros en $registros"

# paso <nombre> <orden…>: ejecuta, guarda la salida y anota ok / FALLO / no ejecutado.
paso() {
  local nombre="$1" inicio=$SECONDS codigo resultado
  shift
  "$@" >"$registros/$nombre.log" 2>&1
  codigo=$?
  case $codigo in 0) resultado="ok" ;; 77) resultado="NO EJECUTADO" ;; *) resultado="FALLO" ;; esac
  echo "$resultado" >"$registros/$nombre.resultado"
  printf '  %-14s %-22s %ss\n' "$resultado" "$nombre" "$((SECONDS - inicio))"
}

# replay-migrations.sh BORRA los esquemas de la base que se le da. Por eso no
# se lee DATABASE_URL: siempre es un Postgres temporal creado aquí.
migraciones() (
  bin="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n 1)"
  [ -n "$bin" ] || bin="$(dirname "$(command -v initdb || echo /no/existe)")"
  [ -x "$bin/initdb" ] || { echo "No hay Postgres instalado (initdb)."; exit 77; }
  como=()
  datos="$(mktemp -d /tmp/aep-pg.XXXXXX)"
  # Postgres se niega a correr como root.
  if [ "$(id -u)" = 0 ]; then chown postgres "$datos"; como=(runuser -u postgres --); fi
  puerto="${MIGRACIONES_PORT:-5439}"
  trap '"${como[@]}" "$bin/pg_ctl" -D "$datos/d" -m immediate stop >/dev/null 2>&1; rm -rf "$datos"' EXIT
  "${como[@]}" "$bin/initdb" -D "$datos/d" -A trust -U postgres >/dev/null || exit 1
  "${como[@]}" "$bin/pg_ctl" -D "$datos/d" -l "$datos/log" -w \
    -o "-p $puerto -k $datos -c listen_addresses=localhost -c fsync=off" start || { cat "$datos/log"; exit 1; }
  scripts/replay-migrations.sh "postgresql://postgres@localhost:$puerto/postgres"
)

# Playwright reutilizaría un servidor que ya estuviera en el puerto, quizá con
# el código de otra rama. Y Next no deja correr dos `next dev` en la carpeta,
# así que la demo tiene que estar parada.
e2e_local() {
  local puerto
  for puerto in "${E2E_PORT:-3101}" "${DEMO_PORT:-3199}"; do
    if curl -s -o /dev/null "http://localhost:$puerto"; then
      echo "Hay un servidor en el puerto $puerto: páralo (si es la demo, demo.sh parar)."
      return 1
    fi
  done
  npm run e2e:local
}

echo "── rápido"
paso auditoria-prod npm run audit:prod &
paso auditoria-seguridad npm run audit:security &
paso lint npm run lint &
paso tipos npm run typecheck &
paso tests npm test &
wait

if [ "$modo" = completo ]; then
  echo "── completo"
  paso migraciones migraciones &
  paso e2e-local e2e_local &
  wait
  paso build npm run build
  if [ "$(cat "$registros/build.resultado")" = ok ]; then
    paso e2e-produccion npm run e2e:prod
  else
    echo "NO EJECUTADO" >"$registros/e2e-produccion.resultado"
    echo "  NO EJECUTADO   e2e-produccion (sin build)"
  fi
fi

fallos=0 pendientes=0
for f in "$registros"/*.resultado; do
  nombre="$(basename "$f" .resultado)"
  case "$(cat "$f")" in
    FALLO)
      fallos=$((fallos + 1))
      echo "── FALLO en $nombre: final de $registros/$nombre.log"
      tail -n 25 "$registros/$nombre.log"
      ;;
    "NO EJECUTADO") pendientes=$((pendientes + 1)) ;;
  esac
done
echo "Resultado ($modo): $fallos con fallo, $pendientes sin ejecutar"
[ "$fallos" -eq 0 ] || exit 1
[ "$pendientes" -eq 0 ] || exit 3
