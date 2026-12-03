# Tienda Segura — guía para la defensa

## Arquitectura
Front (HTML+JS vanilla en /public) → API REST (Node + Express, server.js) → SQLite (tienda.db).
Todo se sirve desde un solo servicio. Login con JWT (2 h) y contraseñas con bcrypt.

## Base de datos (6 tablas)
usuarios, categorias, productos, pedidos, detalle_pedido, resenas.
Relaciones: productos→categorias, pedidos→usuarios, detalle_pedido→pedidos+productos, resenas→usuarios+productos.
Hay CHECK (precio>0, stock>=0, estrellas 1-5) y FOREIGN KEYS activadas.

## Defensas (qué responder si pregunta)
| Ataque | Defensa |
|---|---|
| Inyección SQL (`' OR 1=1--`) | Consultas parametrizadas (`?`), nunca se concatena texto en SQL |
| XSS (`<script>`) | El front usa `textContent`; helmet pone CSP que bloquea scripts inline |
| Fuerza bruta en login | rate-limit: 10 intentos/15 min; bcrypt lento (cost 12) |
| Enumeración de usuarios | Mismo mensaje "Credenciales incorrectas" exista o no el email |
| Robar contraseñas de la BD | Solo se guarda el hash bcrypt, jamás el texto plano |
| Acceder sin sesión | Middleware `auth` verifica el JWT → 401 |
| Cliente entra a rutas de admin | Middleware `soloAdmin` → 403 |
| IDOR (ver pedido ajeno /api/pedidos/5) | Se compara `usuario_id` con el del token → 404 |
| Manipular precio desde el navegador | El precio se lee de la BD en el servidor; el cliente solo manda id y cantidad |
| Stock negativo / cantidades absurdas | Validación + transacción atómica + CHECK en BD |
| Flood / body gigante | rate-limit global 100/min y límite de 10 KB |
| Fuga de información en errores | Errores genéricos, sin stack trace |
| Se hace admin al registrarse | El registro ignora el campo `rol`; siempre es 'cliente' |

## Límites honestos (por si pregunta qué falta)
HTTPS lo da Render; faltaría 2FA, refresco de tokens, CSRF no aplica (token en header, no cookie), SQLite en Render gratis se reinicia (usar disco persistente o Postgres en producción).

## Ejecutar local
npm install && npm start  →  http://localhost:3000
Admin de prueba: admin@tienda.com / Admin#2026secure (cámbiala con la variable ADMIN_PASSWORD).

## Publicar gratis (Render)
1. Sube la carpeta a GitHub. 2. render.com → New Web Service → ese repo.
3. Build: `npm install`  Start: `npm start`.
4. Variables: JWT_SECRET (texto largo aleatorio), ADMIN_PASSWORD.
5. Comparte la URL que te da Render con el profe.

## Pruebas rápidas que puede hacer el profe
- Login con `' OR '1'='1` → falla (400/401).
- Comentario/nombre con `<script>alert(1)</script>` → se muestra como texto.
- GET /api/pedidos/1 con otro usuario → 404.
- POST /api/productos como cliente → 403.
- 11 logins fallidos seguidos → bloqueo temporal.
