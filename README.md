# @zaamx/medusa-subscriptions

Plugin de suscripciones recurrentes para Medusa v2. Permite a los clientes suscribirse a productos y recibir cobros y órdenes automáticas cada 4 semanas, siempre en lunes, usando el método de pago guardado en Stripe.

## Compatibilidad

- `@medusajs/medusa` >= 2.7.0
- Stripe como proveedor de pago (off-session)

## Instalación

```bash
# En el proyecto Medusa principal
npx medusa plugin:add @zaamx/medusa-subscriptions
npx medusa db:migrate
```

## Desarrollo local

```bash
# Publicar, linkear y levantar el servidor de desarrollo
bash dev.sh
```

O paso a paso:

```bash
# 1. Publicar el plugin localmente
npx medusa plugin:publish

# 2. Agregar al proyecto principal
npx medusa plugin:add @zaamx/medusa-subscriptions

# 3. Correr migraciones
npx medusa db:migrate

# 4. Iniciar modo desarrollo con hot-reload
npx medusa plugin:develop
```

## Publicar nueva versión

```bash
# Cambiar version en package.json primero, luego:
npx medusa plugin:build
npm publish --access public
```

## Generar migraciones (solo si hay cambios al modelo)

```bash
npx medusa plugin:db:generate
```

## Documentación

- [DOC.md](./DOC.md) — Arquitectura técnica y modelo de datos
- [USAGE.md](./USAGE.md) — Guía de uso, endpoints y ejemplos de integración
