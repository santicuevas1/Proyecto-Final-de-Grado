// Pruebas de integración de Lumo (node test.js). Usa una BD temporal.
process.env.DB_FILE = require('path').join(require('os').tmpdir(), 'lumo-test-' + Date.now() + '.db');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { server } = require('./server');

async function main() {
  await new Promise((r) => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port;
  const post = async (p, b, t) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: JSON.stringify(b) });
    return { status: r.status, body: await r.json() };
  };
  const get = async (p, t) => { const r = await fetch(base + p, { headers: { Authorization: 'Bearer ' + t } }); return { status: r.status, body: await r.json() }; };

  // Registro y login
  let a = await post('/api/register', { username: 'ana', password: '123456' }); assert.equal(a.status, 201);
  assert.equal((await post('/api/register', { username: 'ANA', password: '123456' })).status, 409);
  assert.equal((await post('/api/register', { username: 'x', password: '123456' })).status, 400);
  assert.equal((await post('/api/register', { username: 'pepe', password: '123' })).status, 400);
  const b = await post('/api/register', { username: 'luis', password: 'abcdef' }); assert.equal(b.status, 201);
  assert.equal((await post('/api/login', { username: 'ana', password: 'mala' })).status, 401);
  const login = await post('/api/login', { username: 'ana', password: '123456' }); assert.equal(login.status, 200);
  assert.equal((await get('/api/channels', 'falso')).status, 401);

  // Canales
  const chans = (await get('/api/channels', a.body.token)).body; assert.equal(chans.length, 3);
  assert.equal((await post('/api/channels', { name: 'Mi Canal' }, a.body.token)).body.name, 'mi-canal');
  assert.equal((await post('/api/channels', { name: 'mi canal' }, a.body.token)).status, 409);

  // Tiempo real
  const sa = connect(base, { auth: { token: a.body.token } });
  const sb = connect(base, { auth: { token: b.body.token } });
  await Promise.all([new Promise((r) => sa.on('connect', r)), new Promise((r) => sb.on('connect', r))]);
  sa.emit('channel:join', chans[0].id); sb.emit('channel:join', chans[0].id);
  await new Promise((r) => setTimeout(r, 100));
  const got = new Promise((r) => sb.on('message:new', r));
  sa.emit('message:send', { channelId: chans[0].id, content: '  hola <b>mundo</b> ' }, (ack) => assert.equal(ack.ok, true));
  const m = await got;
  assert.equal(m.content, 'hola <b>mundo</b>'); assert.equal(m.user.username, 'ana');

  // Historial persistente
  const hist = (await get(`/api/channels/${chans[0].id}/messages`, b.body.token)).body;
  assert.equal(hist.length, 1);
  // Mensaje vacío rechazado
  await new Promise((r) => sa.emit('message:send', { channelId: chans[0].id, content: '   ' }, (ack) => { assert.ok(ack.error); r(); }));
  // Contactos
  const ta = a.body.token, tb = b.body.token, idA = a.body.user.id, idB = b.body.user.id;
  const del = async (p, t) => { const r = await fetch(base + p, { method: 'DELETE', headers: { Authorization: 'Bearer ' + t } }); return { status: r.status, body: await r.json() }; };
  assert.deepEqual((await get('/api/contacts', ta)).body, []);
  const found = (await get('/api/users?q=lu', ta)).body;
  assert.equal(found.length, 1); assert.equal(found[0].username, 'luis'); assert.equal(found[0].isContact, false);
  assert.equal((await get('/api/users?q=an', ta)).body.length, 0); // no se encuentra a sí mismo
  assert.equal((await get('/api/users?q=%25', ta)).body.length, 0); // el comodín % se escapa
  // Escribir a quien no es contacto está prohibido
  await new Promise((r) => sa.emit('dm:send', { toId: idB, content: 'hola' }, (ack) => { assert.ok(ack.error); r(); }));
  assert.equal((await get(`/api/dm/${idB}/messages`, ta)).status, 403);
  assert.equal((await post('/api/contacts', { username: 'nadie' }, ta)).status, 404);
  assert.equal((await post('/api/contacts', { username: 'ana' }, ta)).status, 400);
  const newContact = new Promise((r) => sb.on('contact:new', r));
  const added = await post('/api/contacts', { username: 'LUIS' }, ta);
  assert.equal(added.status, 201); assert.equal(added.body.username, 'luis'); assert.equal(added.body.online, true);
  assert.equal((await newContact).username, 'ana'); // luis recibe el aviso en tiempo real
  assert.equal((await post('/api/contacts', { username: 'luis' }, ta)).status, 409);
  assert.equal((await get('/api/contacts', tb)).body[0].username, 'ana'); // relación mutua

  // Mensajes privados en tiempo real
  const gotA = new Promise((r) => sa.on('dm:new', r)), gotB = new Promise((r) => sb.on('dm:new', r));
  const typing = new Promise((r) => sb.on('dm:typing', r));
  sa.emit('dm:typing', idB);
  assert.equal((await typing).username, 'ana');
  sa.emit('dm:send', { toId: idB, content: ' secreto ' }, (ack) => assert.equal(ack.ok, true));
  const [dA, dB] = await Promise.all([gotA, gotB]);
  assert.equal(dB.content, 'secreto'); assert.equal(dB.fromId, idA); assert.equal(dB.toId, idB); assert.equal(dA.id, dB.id);
  // El mensaje privado no llega a otros usuarios
  const c = await post('/api/register', { username: 'carla', password: 'qwerty' });
  assert.equal((await get(`/api/dm/${idA}/messages`, c.body.token)).status, 403);
  const dmHist = (await get(`/api/dm/${idA}/messages`, tb)).body;
  assert.equal(dmHist.length, 1); assert.equal(dmHist[0].user.username, 'ana');
  // Eliminar contacto
  assert.equal((await del(`/api/contacts/${idB}`, ta)).status, 200);
  assert.equal((await del(`/api/contacts/${idB}`, ta)).status, 404);
  assert.deepEqual((await get('/api/contacts', ta)).body, []);

  // Socket sin token rechazado
  const bad = connect(base, { auth: { token: 'nope' } });
  await new Promise((r) => bad.on('connect_error', r));

  [sa, sb, bad].forEach((s) => s.close()); server.close();
  console.log('Todas las pruebas OK');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
