# Inkwell Blog Platform

A full-stack blogging platform with MongoDB persistence, authentication, post CRUD, and comments.

## Run locally

1. Install and start MongoDB locally, or create a MongoDB Atlas database.
2. Set the connection variables in your shell:

```powershell
$env:MONGODB_URI="mongodb://127.0.0.1:27017"
$env:MONGODB_DB="inkwell"
```

For MongoDB Atlas, use the connection string supplied by Atlas as `MONGODB_URI`.

3. Install dependencies and start the app:

```powershell
npm.cmd install
npm.cmd start
```

Open http://localhost:3000.

The server creates these MongoDB collections automatically: `users`, `posts`, `comments`, and `sessions`.
