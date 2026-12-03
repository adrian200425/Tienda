// Todo texto dinámico se inserta con textContent (nunca innerHTML) => sin XSS
const $ = id => document.getElementById(id);
let token = sessionStorage.getItem('t'), user = JSON.parse(sessionStorage.getItem('u') || 'null');
let carrito = {}, productos = [];

function el(tag, text, attrs = {}) {
  const e = document.createElement(tag); if (text != null) e.textContent = text;
  Object.assign(e, attrs); return e;
}
function msg(t) { $('msg').textContent = t || ''; }
async function api(url, method = 'GET', body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json',
    ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) });
  const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Error'); return d;
}
const run = fn => async () => { try { msg(); await fn(); } catch (e) { msg(e.message); } };

function vista() {
  const on = !!token;
  $('auth').hidden = on; $('sesion').hidden = !on; $('carritoBox').hidden = !on;
  $('pedidosBox').hidden = !on; $('adminBox').hidden = !(on && user.rol === 'admin');
  if (on) $('quien').textContent = `Hola, ${user.nombre} (${user.rol})`;
  pintarProductos(); pintarCarrito(); if (on) cargarPedidos();
}
async function cargarProductos() { productos = await api('/api/productos'); pintarProductos(); }
function pintarProductos() {
  const box = $('productos'); box.replaceChildren();
  productos.forEach(p => {
    const c = el('div', null, { className: 'card row' });
    c.append(el('span', `${p.nombre} — ${p.categoria} — $${p.precio} (stock ${p.stock})`));
    if (token) { const b = el('button', 'Añadir'); b.onclick = () => { carrito[p.id] = (carrito[p.id] || 0) + 1; pintarCarrito(); }; c.append(b); }
    box.append(c);
  });
}
function pintarCarrito() {
  const box = $('carrito'); box.replaceChildren();
  const ids = Object.keys(carrito); if (!ids.length) box.append(el('span', 'Vacío'));
  ids.forEach(id => { const p = productos.find(x => x.id == id); if (p) box.append(el('div', `${p.nombre} x ${carrito[id]}`)); });
}
async function cargarPedidos() {
  const box = $('pedidos'); box.replaceChildren();
  (await api('/api/pedidos')).forEach(p => box.append(el('div', `Pedido #${p.id} — $${p.total.toFixed(2)} — ${p.fecha}`, { className: 'card' })));
}
function sesion(d) { token = d.token; user = d; sessionStorage.setItem('t', token); sessionStorage.setItem('u', JSON.stringify(d)); vista(); }

$('bLogin').onclick = run(async () => sesion(await api('/api/login', 'POST', { email: $('email').value, password: $('password').value })));
$('bReg').onclick = run(async () => { await api('/api/registro', 'POST', { nombre: $('nombre').value, email: $('email').value, password: $('password').value }); msg('Registrado, ya puedes entrar'); });
$('bSalir').onclick = () => { sessionStorage.clear(); token = user = null; carrito = {}; vista(); };
$('bComprar').onclick = run(async () => {
  const items = Object.entries(carrito).map(([id, c]) => ({ producto_id: +id, cantidad: c }));
  const r = await api('/api/pedidos', 'POST', { items }); carrito = {}; msg(`Pedido #${r.id} creado`);
  await cargarProductos(); vista();
});
$('bAdd').onclick = run(async () => {
  await api('/api/productos', 'POST', { nombre: $('pn').value, descripcion: $('pd').value,
    precio: parseFloat($('pp').value), stock: parseInt($('ps').value), categoria_id: +$('pc').value });
  await cargarProductos();
});
cargarProductos().then(vista);
