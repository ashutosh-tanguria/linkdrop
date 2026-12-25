# linkdrop

A tiny shared reading list. Paste a link, say why it is worth reading. Everyone with the address sees the 20 newest links, newest first.

One Node.js process and one PostgreSQL table. No framework, one runtime dependency (`pg`).

## Requirements

- Node.js 20 or newer
- PostgreSQL 14 or newer

## Run it locally

```bash
npm install
cp .env.example .env        # then edit DATABASE_URL
set -a && source .env && set +a
npm run db:init             # or: psql "$DATABASE_URL" -f db/schema.sql
npm start
```

The app listens on `0.0.0.0:8080` by default. Open http://localhost:8080 and drop a link.

## Deploy on Selfhost.dev

1. Fork this repository and connect it to a Selfhost.dev project using **Nixpacks** (port `8080`).
2. Add a **PostgreSQL 17** database in the same project with **Internet Access disabled** (private network only).
3. Find the exact private database container hostname in the Selfhost.dev console:
   - Open the database service → **Logs** → **Resource usage** → click **Measure now**.
   - Use the **copy button** to copy the full container name (do not type the truncated display value or use the server's public IP from the credentials email).
4. Set the `DATABASE_URL` environment variable on the Linkdrop service:

   ```text
   DATABASE_URL=postgresql://<DB_USER>:<URL_ENCODED_PASSWORD>@<EXACT_CONTAINER_NAME>:5432/<DB_NAME>
   ```

5. Deploy Linkdrop. On startup (and idempotently before queries), Linkdrop applies `db/schema.sql` (`CREATE TABLE IF NOT EXISTS links ...`), so the `links` table is created automatically inside the private project network without exposing PostgreSQL to the internet.

## Configuration

| Variable | What it is |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string, e.g. `postgresql://user:password@host:5432/linkdrop` |
| `HOST` | Interface to listen on (optional, defaults to `0.0.0.0`) |
| `PORT` | Port to listen on (optional, defaults to `8080`) |

## Scripts

- `npm start` — start the HTTP server.
- `npm run db:init` — apply `db/schema.sql` using `DATABASE_URL`.
- `npm test` — run the automated unit and HTTP verification suite (`node --test`).

## Health check

`GET /healthz` answers `ok` once the process is up.
