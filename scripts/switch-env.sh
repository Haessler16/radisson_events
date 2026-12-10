#!/usr/bin/env bash
# Switch the active environment for the Radisson dev server.
# Usage: ./scripts/switch-env.sh {local|prod|status}
set -euo pipefail

cd "$(dirname "$0")/.."

LOCAL=".env.local"
BACKUP=".env.local.bak"

case "${1:-status}" in
  local)
    if [ -f "$LOCAL" ]; then
      echo "Ya esta en local (.env.local presente)."
    elif [ -f "$BACKUP" ]; then
      mv "$BACKUP" "$LOCAL"
      echo "Cambiado a LOCAL (.env.local restaurado)."
    else
      echo "No hay .env.local ni .env.local.bak. Crea .env.local primero."
      exit 1
    fi
    ;;
  prod)
    if [ -f "$LOCAL" ]; then
      mv "$LOCAL" "$BACKUP"
      echo "Cambiado a PROD (.env.local desactivado)."
    else
      echo "Ya esta en prod (.env.local no existe)."
    fi
    ;;
  status)
    if [ -f "$LOCAL" ]; then
      echo "Activo: LOCAL (.env.local presente)"
    else
      echo "Activo: PROD (.env.local ausente)"
    fi
    ;;
  *)
    echo "Uso: $0 {local|prod|status}"
    exit 1
    ;;
esac

echo ""
echo "Recuerda reiniciar el dev server (npm run dev) para que tome el cambio."
echo "Para local, Supabase debe estar corriendo: supabase start"