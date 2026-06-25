# RWA API

The API stores users and position requests in PostgreSQL. Position creation
also writes an `OPEN_POSITION` workflow job for the worker and an audit event in
the same database transaction.

Run the complete local environment from the repository root:

```bash
make
```

The Makefile exposes the API at `http://localhost:3000`.

## Example

Create a user:

```bash
curl -X POST http://localhost:3000/users
```

Create a position using the returned user ID:

```bash
curl -X POST http://localhost:3000/positions \
  -H 'content-type: application/json' \
  -H 'idempotency-key: first-position' \
  -d '{
    "userId": "REPLACE_WITH_USER_ID",
    "asset": "MOCK_PRIVATE_CREDIT",
    "depositAmount": "1000.00",
    "targetLeverage": 2
  }'
```

Read and close the position:

```bash
curl http://localhost:3000/positions
curl http://localhost:3000/positions/REPLACE_WITH_POSITION_ID
curl -X POST http://localhost:3000/positions/REPLACE_WITH_POSITION_ID/close
curl http://localhost:3000/positions/REPLACE_WITH_POSITION_ID/events
```

Repeating `POST /positions` with the same user, idempotency key, and request
body returns the original response instead of creating a second position.

## Architecture

The API uses a lightweight hexagonal architecture:

```text
HTTP adapter -> application use cases -> ports <- PostgreSQL adapter
                         |
                      domain
```

```text
src/
├── domain/                  Business types and errors
├── application/
│   ├── ports.ts             Interfaces required by the use cases
│   └── use-cases.ts         Application workflows
├── adapters/
│   ├── http/                Fastify routes and HTTP schemas
│   └── postgres/            SQL repository implementations
├── app.ts                   Dependency composition
└── index.ts                 Process startup and shutdown
```

The domain and application layers do not import Fastify or PostgreSQL. Concrete
technology is selected in `app.ts`, allowing tests or future integrations to
provide different adapters without changing the use cases.
