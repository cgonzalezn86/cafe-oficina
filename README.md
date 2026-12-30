# Café de oficina

Turno de quién paga el café: se marca quién ha venido, la app sugiere a quién le toca y se apunta quién paga.

- Página estática, sin compilación: `index.html`, `app.js` y `config.js`.
- Datos y acceso en Firebase (Firestore y Authentication). `config.js` no contiene secretos; protegen los datos las reglas de `firestore.rules`, que se pegan en la consola de Firebase.
- `firebase/` contiene la biblioteca oficial de Firebase 13.5.1 (Apache 2.0).
