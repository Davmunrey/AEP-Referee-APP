#!/usr/bin/env bash
#
# La aplicación con datos inventados en memoria, sin Supabase ni credenciales.
# Uso: demo.sh arrancar | parar     (puerto: DEMO_PORT, 3199 por defecto)
set -euo pipefail
cd "$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"

puerto="${DEMO_PORT:-3199}"
estado="${TMPDIR:-/tmp}/aep-demo-$puerto"

case "${1:-}" in
  arrancar)
    if curl -s -o /dev/null "http://localhost:$puerto"; then
      echo "El puerto $puerto ya está ocupado: para lo que haya o usa DEMO_PORT." >&2
      exit 1
    fi
    # Las tres claves van vacías a propósito: así ganan a un .env.local con las
    # de producción, y la demo no puede tocar datos reales.
    AEP_DOCS_CAPTURE=1 NEXT_PUBLIC_RUN_LOCAL=true \
      NEXT_PUBLIC_SUPABASE_URL='' NEXT_PUBLIC_SUPABASE_ANON_KEY='' SUPABASE_SERVICE_ROLE_KEY='' \
      nohup node node_modules/next/dist/bin/next dev --turbopack -p "$puerto" >"$estado.log" 2>&1 &
    echo $! >"$estado.pid"
    for _ in $(seq 90); do
      if curl -sf -o /dev/null "http://localhost:$puerto/docs"; then
        echo "Demo en http://localhost:$puerto (registro: $estado.log)"
        exit 0
      fi
      sleep 1
    done
    echo "La demo no ha arrancado:" >&2
    tail -n 30 "$estado.log" >&2
    exit 1
    ;;
  parar)
    [ -f "$estado.pid" ] || { echo "No hay demo arrancada en el puerto $puerto."; exit 0; }
    kill "$(cat "$estado.pid")" 2>/dev/null || true
    rm -f "$estado.pid"
    echo "Demo parada."
    ;;
  *)
    echo "Uso: $0 arrancar | parar" >&2
    exit 2
    ;;
esac
