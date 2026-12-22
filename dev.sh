#!/bin/bash

# --- Variables de Ruta ---
CORE_PATH="/Users/alonsoavila/Dev/hcw-store-2025/medusa/hcw-store"
PLUGIN_PATH="/Users/alonsoavila/Dev/zaamx/multinivel/golife/dbGoLife/mlml-medusa-plugins/netme-subscriptions"
PLUGIN_NAME="@zaamx/medusa-subscriptions"

# --- Ejecución ---

echo "🚀 Publicando plugin..."
npx medusa plugin:publish | tail -3 && \

echo "📂 Entrando al core..."
cd "$CORE_PATH" && \

echo "➕ Añadiendo $PLUGIN_NAME..."
npx medusa plugin:add "$PLUGIN_NAME" && \

# --- echo "➕ Corriendo migraciones..." ---
# --- npx medusa db:migrate && \ ---

echo "🧹 Limpiando caché de Vite..."
rm -rf "$CORE_PATH/node_modules/.vite" && \

echo "🛠️ Regresando al plugin..."
cd "$PLUGIN_PATH" && \

echo "✅ Iniciando modo desarrollo..."
npx medusa plugin:develop