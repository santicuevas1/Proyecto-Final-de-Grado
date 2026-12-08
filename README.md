# Lumo

**Lumo** = *Lugar Unido de Mensajes Online*. Chat web en tiempo real. Proyecto Intermodular DAW (Cesur) · **Incremento 1**.

## Funcionalidades (Incremento 1)
- Registro e inicio de sesión (contraseñas con scrypt + sal, sesión por token).
- Gestión de contactos: buscar usuarios, añadirlos por nombre (relación mutua) y eliminarlos.
- Mensajes privados en tiempo real entre contactos, con historial, aviso de no leídos e indicador «está escribiendo…».
- Canales de texto (3 por defecto) y creación de canales nuevos en tiempo real.
- Mensajes en tiempo real (Socket.io) con historial persistente en SQLite.
- Usuarios en línea, indicador «está escribiendo…», diseño adaptable a móvil y tema claro/oscuro a elección.

## Tecnologías
Node.js (≥ 22.5) · Express · Socket.io · SQLite (`node:sqlite`) · HTML/CSS/JS sin framework.

## Cómo ejecutarlo
```bash
npm install
npm start          # http://localhost:4300
npm test           # pruebas de integración (BD temporal)
```
La base de datos `lumo.db` se crea sola en la primera ejecución.

## Estructura
```
server.js      API REST + WebSockets + base de datos
public/        interfaz (index.html, style.css, app.js)
test.js        pruebas de integración
docs/capturas  capturas de pantalla de la memoria
```
