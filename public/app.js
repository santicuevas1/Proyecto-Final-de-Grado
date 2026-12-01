// Lumo - cliente web
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('lumo_token');
let me = null, socket = null, channels = [], current = null, registerMode = false;
const typingTimers = {};

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Error'), { status: res.status });
  return data;
}

function avatar(el, user) {
  el.textContent = user.username[0].toUpperCase();
  el.style.background = user.color;
}
function fmtTime(s) {
  const d = new Date(s.replace(' ', 'T') + 'Z');
  return d.toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

// ----- Autenticación -----
function showAuth() {
  $('app').classList.add('hidden'); $('auth').classList.remove('hidden');
}
function setMode(reg) {
  registerMode = reg;
  $('auth-sub').textContent = reg ? 'Crea tu cuenta' : 'Inicia sesión para entrar al chat';
  $('auth-submit').textContent = reg ? 'Registrarse' : 'Entrar';
  $('auth-toggle-text').textContent = reg ? '¿Ya tienes cuenta?' : '¿No tienes cuenta?';
  $('auth-toggle').textContent = reg ? 'Inicia sesión' : 'Regístrate';
  $('password').autocomplete = reg ? 'new-password' : 'current-password';
  $('auth-error').textContent = '';
}
$('auth-toggle').onclick = (e) => { e.preventDefault(); setMode(!registerMode); };
$('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const data = await api(registerMode ? '/api/register' : '/api/login', 'POST',
      { username: $('username').value.trim(), password: $('password').value });
    token = data.token; localStorage.setItem('lumo_token', token);
    $('password').value = '';
    await start(data.user);
  } catch (err) { $('auth-error').textContent = err.message; }
};
$('logout').onclick = async () => {
  try { await api('/api/logout', 'POST'); } catch {}
  localStorage.removeItem('lumo_token'); token = null;
  if (socket) socket.disconnect();
  showAuth();
};

// ----- Canales y mensajes -----
function renderChannels() {
  const ul = $('channels'); ul.innerHTML = '';
  channels.forEach((c) => {
    const li = document.createElement('li'), b = document.createElement('button');
    b.textContent = '# ' + c.name;
    if (current && c.id === current.id) b.classList.add('active');
    b.onclick = () => selectChannel(c);
    li.append(b); ul.append(li);
  });
}
function addMessage(m) {
  const box = $('messages');
  const empty = box.querySelector('.empty'); if (empty) empty.remove();
  const row = document.createElement('div'); row.className = 'msg' + (me && m.user.id === me.id ? ' mine' : '');
  const av = document.createElement('span'); av.className = 'avatar'; avatar(av, m.user);
  const wrap = document.createElement('div'); wrap.className = 'bubble';
  const head = document.createElement('div'); head.className = 'msg-head';
  const name = document.createElement('span'); name.className = 'msg-user'; name.textContent = m.user.username; name.style.color = m.user.color;
  const time = document.createElement('span'); time.className = 'msg-time'; time.textContent = fmtTime(m.createdAt);
  const body = document.createElement('div'); body.className = 'msg-body'; body.textContent = m.content; // textContent evita XSS
  head.append(name, time); wrap.append(head, body); row.append(av, wrap); box.append(row);
  box.scrollTop = box.scrollHeight;
}
async function selectChannel(c) {
  current = c; renderChannels();
  $('channel-title').textContent = c.name;
  $('input').placeholder = 'Enviar mensaje a #' + c.name;
  $('typing').textContent = '';
  socket.emit('channel:join', c.id);
  const msgs = await api(`/api/channels/${c.id}/messages`);
  $('messages').innerHTML = '';
  if (!msgs.length) {
    $('messages').innerHTML = '<p class="empty">Todavía no hay mensajes en #' + c.name.replace(/[<>&]/g, '') + '. ¡Escribe el primero!</p>';
  }
  msgs.forEach(addMessage);
}
$('composer').onsubmit = (e) => {
  e.preventDefault();
  const content = $('input').value.trim();
  if (!content || !current) return;
  socket.emit('message:send', { channelId: current.id, content }, (r) => {
    if (r && r.error) alert(r.error);
  });
  $('input').value = '';
};
let lastTyping = 0;
$('input').oninput = () => {
  if (current && Date.now() - lastTyping > 1500) { lastTyping = Date.now(); socket.emit('typing', current.id); }
};
$('add-channel').onclick = async () => {
  const name = prompt('Nombre del nuevo canal (a-z, 0-9 y guiones):');
  if (!name) return;
  try { const c = await api('/api/channels', 'POST', { name }); selectChannel(channels.find((x) => x.id === c.id) || c); }
  catch (err) { alert(err.message); }
};

function renderOnline(list) {
  const ul = $('online'); ul.innerHTML = '';
  $('online-title').textContent = list.length + ' en línea';
  list.forEach((u) => {
    const li = document.createElement('li'), av = document.createElement('span'), n = document.createElement('span');
    av.className = 'avatar'; avatar(av, u); n.textContent = u.username; li.append(av, n); ul.append(li);
  });
}

// ----- Tema claro / oscuro -----
document.querySelectorAll('[data-theme-toggle]').forEach((b) => {
  b.onclick = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('lumo_theme', next);
  };
});

// ----- Panel de usuarios en línea -----
$('online-btn').onclick = (e) => {
  e.stopPropagation();
  const open = $('online-panel').classList.toggle('hidden') === false;
  $('online-btn').setAttribute('aria-expanded', open);
};
document.addEventListener('click', (e) => {
  if (!$('online-panel').contains(e.target)) { $('online-panel').classList.add('hidden'); $('online-btn').setAttribute('aria-expanded', false); }
});

// ----- Arranque -----
async function start(user) {
  me = user;
  $('auth').classList.add('hidden'); $('app').classList.remove('hidden');
  avatar($('me-avatar'), me); $('me-name').textContent = me.username;
  if (socket) socket.disconnect();
  socket = io({ auth: { token } });
  socket.on('message:new', (m) => { if (current && m.channelId === current.id) addMessage(m); });
  socket.on('channel:new', (c) => { channels.push(c); renderChannels(); });
  socket.on('presence', renderOnline);
  socket.on('typing', ({ channelId, username }) => {
    if (!current || channelId !== current.id) return;
    $('typing').textContent = username + ' está escribiendo…';
    clearTimeout(typingTimers.t); typingTimers.t = setTimeout(() => ($('typing').textContent = ''), 2500);
  });
  socket.on('connect_error', showAuth);
  channels = await api('/api/channels');
  await new Promise((r) => (socket.connected ? r() : socket.once('connect', r)));
  await selectChannel(channels[0]);
}

(async () => {
  if (!token) return showAuth();
  try { const { user } = await api('/api/me'); await start(user); }
  catch { localStorage.removeItem('lumo_token'); token = null; showAuth(); }
})();
