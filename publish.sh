#!/bin/bash
set -e

PLUGIN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_NAME=$(node -e "const p=require('$PLUGIN_DIR/package.json'); process.stdout.write(p.name)")
VERSION_TYPE="${1:-patch}"
# CORE_PATH="/Users/alonsoavila/Dev/zaamx/multinivel/golife/dbGoLife/mlm-medusa"
CORE_PATH="/Users/alonsoavila/Dev/hcw-store-2025/medusa/hcw-store"
CORE_ENV="$CORE_PATH/.env"

echo "📦 $PLUGIN_NAME"
echo "-------------------------------------------"

# Verificar login de npm
if ! npm whoami &>/dev/null; then
  echo "⚠️  No estás autenticado en npm."
  echo "   Ejecuta: npm login"
  echo "   npm abrirá una URL para autorización en el navegador."
  exit 1
fi

cd "$PLUGIN_DIR"

echo "⬆️  Subiendo versión ($VERSION_TYPE)..."
npm version "$VERSION_TYPE" --no-git-tag-version

NEW_VERSION=$(node -e "const p=require('$PLUGIN_DIR/package.json'); process.stdout.write(p.version)")
echo "   Nueva versión: $NEW_VERSION"

echo "🧹 Limpiando caché..."
rm -rf .medusa/server

echo "📥 Instalando dependencias..."
yarn install --silent

echo "🚀 Publicando en npm..."
npm publish --access public

echo ""
echo "🔍 Validando variables de entorno..."
# Extraer todas las process.env.VAR_NAME del código fuente del plugin
PLUGIN_VARS=$(grep -roh 'process\.env\.[A-Z_][A-Z0-9_]*' "$PLUGIN_DIR/src/" 2>/dev/null \
  | sed 's/process\.env\.//' | sort -u)

if [ -z "$PLUGIN_VARS" ]; then
  echo "   Sin variables de entorno requeridas."
else
  MISSING=()
  PRESENT=()
  for var in $PLUGIN_VARS; do
    if grep -q "^${var}=" "$CORE_ENV" 2>/dev/null; then
      PRESENT+=("$var")
    else
      MISSING+=("$var")
    fi
  done

  if [ ${#PRESENT[@]} -gt 0 ]; then
    echo "   ✅ Presentes en .env:"
    for v in "${PRESENT[@]}"; do echo "      $v"; done
  fi

  if [ ${#MISSING[@]} -gt 0 ]; then
    echo ""
    echo "   ⚠️  FALTAN en .env del core y/o producción:"
    for v in "${MISSING[@]}"; do echo "      $v="; done
    echo ""
    echo "   Agrega las variables faltantes a:"
    echo "   $CORE_ENV"
  else
    echo "   ✅ Todas las variables están en .env"
  fi
fi

echo ""
echo "📥 Instalando $PLUGIN_NAME@$NEW_VERSION en el core..."
cd "$CORE_PATH"

# El registry de npm puede tardar en propagar la nueva versión.
# Reintentamos hasta 5 veces con espera progresiva.
MAX_RETRIES=5
WAIT=8
for i in $(seq 1 $MAX_RETRIES); do
  if yarn add "${PLUGIN_NAME}@${NEW_VERSION}" 2>&1; then
    echo "   ✅ Instalado en el core"
    break
  else
    if [ $i -eq $MAX_RETRIES ]; then
      echo "   ❌ No se pudo instalar después de $MAX_RETRIES intentos."
      echo "   Intenta manualmente: cd $CORE_PATH && yarn add ${PLUGIN_NAME}@${NEW_VERSION}"
      exit 1
    fi
    echo "   ⏳ Registry aún propagando... reintentando en ${WAIT}s (intento $i/$MAX_RETRIES)"
    sleep $WAIT
    WAIT=$((WAIT + 5))
  fi
done

echo ""
echo "✅ $PLUGIN_NAME@$NEW_VERSION listo"
