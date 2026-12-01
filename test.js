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
  // Socket sin token rechazado
  const bad = connect(base, { auth: { token: 'nope' } });
  await new Promise((r) => bad.on('connect_error', r));

  [sa, sb, bad].forEach((s) => s.close()); server.close();
  console.log('Todas las pruebas OK');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
