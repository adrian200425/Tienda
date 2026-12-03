const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Database = require('better-sqlite3');
const path = require('path');

const SECRET = process.env.JWT_SECRET || require('crypto').randomBytes(32).toString('hex');
const db = new Database(process.env.DB_PATH || 'tienda.db');
db.pragma('foreign_keys = ON');

// ---------- BASE DE DATOS: 6 tablas ----------
db.exec(`
CREATE TABLE IF NOT EXISTS usuarios(
  id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  rol TEXT NOT NULL DEFAULT 'cliente' CHECK(rol IN ('cliente','admin')),
  creado TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS categorias(
  id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS productos(
  id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT NOT NULL,
  descripcion TEXT, precio REAL NOT NULL CHECK(precio>0),
  stock INTEGER NOT NULL CHECK(stock>=0),
  categoria_id INTEGER NOT NULL REFERENCES categorias(id));
CREATE TABLE IF NOT EXISTS pedidos(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  total REAL NOT NULL, fecha TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS detalle_pedido(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pedido_id INTEGER NOT NULL REFERENCES pedidos(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  cantidad INTEGER NOT NULL CHECK(cantidad>0), precio_unit REAL NOT NULL);
CREATE TABLE IF NOT EXISTS resenas(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  estrellas INTEGER NOT NULL CHECK(estrellas BETWEEN 1 AND 5), comentario TEXT);
`);

// Datos iniciales
if (!db.prepare('SELECT 1 FROM categorias').get()) {
  ['Electrónica', 'Ropa', 'Hogar'].forEach(n => db.prepare('INSERT INTO categorias(nombre) VALUES (?)').run(n));
  const p = db.prepare('INSERT INTO productos(nombre,descripcion,precio,stock,categoria_id) VALUES (?,?,?,?,?)');
  p.run('Audífonos', 'Bluetooth', 29.9, 20, 1);
  p.run('Camiseta', 'Algodón', 12.5, 50, 2);
  p.run('Lámpara', 'LED de escritorio', 18, 15, 3);
  const adminPass = process.env.ADMIN_PASSWORD || 'Admin#2026secure';
  db.prepare('INSERT INTO usuarios(nombre,email,password_hash,rol) VALUES (?,?,?,?)')
    .run('Admin', 'admin@tienda.com', bcrypt.hashSync(adminPass, 12), 'admin');
}

// ---------- APP + SEGURIDAD ----------
const app = express();
app.set('trust proxy', 1);
app.use(helmet());                          // cabeceras seguras + CSP
app.use(express.json({ limit: '10kb' }));   // limita tamaño del body
app.use(rateLimit({ windowMs: 60_000, max: 100 }));            // anti-flood
const loginLimiter = rateLimit({ windowMs: 15 * 60_000, max: 10,
  message: { error: 'Demasiados intentos, espera 15 minutos' } }); // anti fuerza bruta

const str = (v, max = 100) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const int = v => Number.isInteger(v) && v > 0;

// ---------- AUTENTICACIÓN / AUTORIZACIÓN ----------
function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  try { req.user = jwt.verify(t, SECRET); next(); }
  catch { res.status(401).json({ error: 'No autenticado' }); }
}
const soloAdmin = (req, res, next) =>
  req.user.rol === 'admin' ? next() : res.status(403).json({ error: 'Prohibido' });

app.post('/api/registro', loginLimiter, (req, res) => {
  const { nombre, email, password } = req.body;
  if (!str(nombre, 60) || !str(email, 100) || !/^\S+@\S+\.\S+$/.test(email) ||
      !str(password, 72) || password.length < 8)
    return res.status(400).json({ error: 'Datos inválidos (contraseña mínimo 8 caracteres)' });
  try {
    db.prepare('INSERT INTO usuarios(nombre,email,password_hash) VALUES (?,?,?)')
      .run(nombre.trim(), email.toLowerCase(), bcrypt.hashSync(password, 12));
    res.status(201).json({ ok: true });
  } catch { res.status(400).json({ error: 'No se pudo registrar' }); }
});

app.post('/api/login', loginLimiter, (req, res) => {
  const { email, password } = req.body;
  if (!str(email) || !str(password, 72)) return res.status(400).json({ error: 'Datos inválidos' });
  const u = db.prepare('SELECT * FROM usuarios WHERE email=?').get(email.toLowerCase());
  // Mensaje genérico: no revela si el email existe
  if (!u || !bcrypt.compareSync(password, u.password_hash))
    return res.status(401).json({ error: 'Credenciales incorrectas' });
  const token = jwt.sign({ id: u.id, rol: u.rol, nombre: u.nombre }, SECRET, { expiresIn: '2h' });
  res.json({ token, nombre: u.nombre, rol: u.rol });
});

// ---------- PRODUCTOS ----------
app.get('/api/productos', (req, res) => res.json(db.prepare(
  `SELECT p.id,p.nombre,p.descripcion,p.precio,p.stock,c.nombre AS categoria
   FROM productos p JOIN categorias c ON c.id=p.categoria_id`).all()));

app.post('/api/productos', auth, soloAdmin, (req, res) => {
  const { nombre, descripcion, precio, stock, categoria_id } = req.body;
  if (!str(nombre, 80) || !(typeof precio === 'number' && precio > 0) ||
      !Number.isInteger(stock) || stock < 0 || !int(categoria_id))
    return res.status(400).json({ error: 'Datos inválidos' });
  try {
    db.prepare('INSERT INTO productos(nombre,descripcion,precio,stock,categoria_id) VALUES (?,?,?,?,?)')
      .run(nombre, String(descripcion || '').slice(0, 300), precio, stock, categoria_id);
    res.status(201).json({ ok: true });
  } catch { res.status(400).json({ error: 'Categoría inválida' }); }
});

// ---------- PEDIDOS (el precio SIEMPRE se lee de la BD, nunca del cliente) ----------
app.post('/api/pedidos', auth, (req, res) => {
  const items = req.body.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > 20 ||
      !items.every(i => int(i.producto_id) && int(i.cantidad) && i.cantidad <= 100))
    return res.status(400).json({ error: 'Pedido inválido' });
  const crear = db.transaction(() => {
    let total = 0; const lineas = [];
    for (const i of items) {
      const p = db.prepare('SELECT * FROM productos WHERE id=?').get(i.producto_id);
      if (!p || p.stock < i.cantidad) throw new Error('Sin stock o producto inexistente');
      total += p.precio * i.cantidad; lineas.push([p, i.cantidad]);
    }
    const ped = db.prepare('INSERT INTO pedidos(usuario_id,total) VALUES (?,?)').run(req.user.id, total);
    for (const [p, c] of lineas) {
      db.prepare('INSERT INTO detalle_pedido(pedido_id,producto_id,cantidad,precio_unit) VALUES (?,?,?,?)')
        .run(ped.lastInsertRowid, p.id, c, p.precio);
      db.prepare('UPDATE productos SET stock=stock-? WHERE id=?').run(c, p.id);
    }
    return { id: ped.lastInsertRowid, total };
  });
  try { res.status(201).json(crear()); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// Solo ve SUS pedidos (evita IDOR). El admin ve todos.
app.get('/api/pedidos', auth, (req, res) => res.json(req.user.rol === 'admin'
  ? db.prepare('SELECT * FROM pedidos ORDER BY id DESC').all()
  : db.prepare('SELECT * FROM pedidos WHERE usuario_id=? ORDER BY id DESC').all(req.user.id)));

app.get('/api/pedidos/:id', auth, (req, res) => {
  const ped = db.prepare('SELECT * FROM pedidos WHERE id=?').get(Number(req.params.id));
  if (!ped || (ped.usuario_id !== req.user.id && req.user.rol !== 'admin'))
    return res.status(404).json({ error: 'No encontrado' });
  res.json({ ...ped, items: db.prepare(
    `SELECT p.nombre,d.cantidad,d.precio_unit FROM detalle_pedido d
     JOIN productos p ON p.id=d.producto_id WHERE d.pedido_id=?`).all(ped.id) });
});

// ---------- RESEÑAS ----------
app.post('/api/resenas', auth, (req, res) => {
  const { producto_id, estrellas, comentario } = req.body;
  if (!int(producto_id) || !Number.isInteger(estrellas) || estrellas < 1 || estrellas > 5)
    return res.status(400).json({ error: 'Datos inválidos' });
  try {
    db.prepare('INSERT INTO resenas(usuario_id,producto_id,estrellas,comentario) VALUES (?,?,?,?)')
      .run(req.user.id, producto_id, estrellas, String(comentario || '').slice(0, 300));
    res.status(201).json({ ok: true });
  } catch { res.status(400).json({ error: 'Producto inválido' }); }
});
app.get('/api/resenas/:pid', (req, res) => res.json(db.prepare(
  `SELECT u.nombre,r.estrellas,r.comentario FROM resenas r
   JOIN usuarios u ON u.id=r.usuario_id WHERE r.producto_id=?`).all(Number(req.params.pid))));

// ---------- FRONT + manejo de errores (sin filtrar detalles internos) ----------
app.use(express.static(path.join(__dirname, 'public')));
app.use((req, res) => res.status(404).json({ error: 'No encontrado' }));
app.use((err, req, res, next) => res.status(400).json({ error: 'Solicitud inválida' }));
app.listen(process.env.PORT || 3000, () => console.log('Servidor listo'));
