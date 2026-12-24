#!/usr/bin/env bash
#
# Instala las dependencias con `npm ci`. Si la red no deja llegar a
# cdn.sheetjs.com (pasa en los contenedores de Claude), prepara node_modules
# con la xlsx 0.18.5 de npm SIN tocar package.json ni el lockfile.
#
# Esa versión tiene avisos de seguridad sin parche: vale para comprobar en
# local y nada más. La que se despliega es la del lockfile, y la prueba el CI.
set -euo pipefail
cd "$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"

registro="$(mktemp)"
trap 'rm -rf "$registro" "${apano:-}"' EXIT

if npm ci --no-audit --no-fund >"$registro" 2>&1; then
  echo "Dependencias instaladas con npm ci."
  exit 0
fi
if ! grep -q "cdn.sheetjs.com" "$registro"; then
  tail -n 30 "$registro" >&2
  exit 1
fi

echo "cdn.sheetjs.com no responde: instalo con xlsx 0.18.5 solo en node_modules."
apano="$(mktemp -d)"
cp package.json package-lock.json "$apano/"
(
  cd "$apano"
  npm pkg set dependencies.xlsx=0.18.5
  npm install --no-audit --no-fund >"$registro" 2>&1 || { tail -n 30 "$registro" >&2; exit 1; }
)
rm -rf node_modules
mv "$apano/node_modules" node_modules
echo "Listo. Dilo en el informe: xlsx local 0.18.5, la fijada solo la prueba el CI."
