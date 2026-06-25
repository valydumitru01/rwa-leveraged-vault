-- SQL comments start with two hyphens.
-- PostgreSQL ignores everything after -- until the end of the line.


-- BEGIN starts a database transaction.
--
-- A transaction groups multiple SQL statements into one atomic operation:
-- either everything succeeds, or nothing is permanently applied.
--
-- This matters for migrations. We do not want PostgreSQL to create half the
-- tables and then stop because statement number 17 failed.
BEGIN;


-- CREATE EXTENSION enables an optional PostgreSQL module.
--
-- pgcrypto provides cryptographic functions, including gen_random_uuid().
-- We use UUIDs as identifiers for users, positions, jobs, and idempotency rows.
--
-- IF NOT EXISTS makes this safe to run when the extension already exists.
-- Without it, PostgreSQL would report an error on a repeated migration attempt.
CREATE
EXTENSION IF NOT EXISTS pgcrypto;


-- CREATE TYPE defines a custom PostgreSQL data type.
--
-- An ENUM restricts a column to one value from a fixed list.
-- This prevents invalid position states such as 'SORT_OF_ACTIVE'.
--
-- ENUMs are useful when values are stable. They are slightly annoying to
-- modify later, but that annoyance is sometimes useful in financial systems:
-- changing the state machine should be deliberate.
CREATE TYPE position_status AS ENUM (
  'REQUESTED',
  'RESERVING_FUNDS',
  'BRIDGE_FUNDED',
  'SUBSCRIPTION_PENDING',
  'AWAITING_EPOCH',
  'TOKENS_CLAIMED',
  'COLLATERAL_DEPOSITED',
  'STABLECOIN_BORROWED',
  'BRIDGE_REPAID',
  'ACTIVE',
  'FAILED',
  'MANUAL_REVIEW',
  'UNWINDING',
  'CLOSED'
);


-- This is another ENUM, this time for background jobs.
--
-- PENDING means the job is waiting to be claimed.
-- PROCESSING means a worker is handling it.
-- COMPLETED means it succeeded.
-- FAILED means it cannot currently continue.
CREATE TYPE workflow_job_status AS ENUM (
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'FAILED'
);


-- CREATE TABLE creates a table.
--
-- A table is roughly a strongly typed collection of records.
-- Each row is one record. Each column is one field.
--
-- This users table is intentionally tiny because authentication is not yet
-- part of the project.
CREATE TABLE users
(

    -- id is the primary identifier for a user.
    --
    -- UUID is a 128-bit identifier such as:
    -- 550e8400-e29b-41d4-a716-446655440000
    --
    -- PRIMARY KEY means:
    -- 1. The value must be unique.
    -- 2. The value cannot be NULL.
    -- 3. PostgreSQL automatically creates an index for it.
    --
    -- DEFAULT means callers may omit this column during INSERT.
    -- PostgreSQL will then generate the UUID itself.
    id         UUID PRIMARY KEY     DEFAULT gen_random_uuid(),

    -- TIMESTAMPTZ means "timestamp with time zone".
    --
    -- PostgreSQL stores the instant internally and converts it when displayed.
    -- It does not permanently store the original textual timezone.
    --
    -- NOT NULL means every user row must have this value.
    -- DEFAULT now() records the transaction's current time.
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);


-- This table stores the user's requested leveraged positions.
CREATE TABLE positions
(

    -- The position gets its own generated UUID.
    id              UUID PRIMARY KEY         DEFAULT gen_random_uuid(),

    -- user_id connects this position to a row in users.
    --
    -- REFERENCES creates a foreign-key constraint.
    -- PostgreSQL will reject a position whose user_id does not exist.
    --
    -- This protects relational integrity. The database does not merely trust
    -- that the application remembered to check.
    user_id         UUID            NOT NULL REFERENCES users (id),

    -- TEXT stores a variable-length string.
    --
    -- For now this may contain something like MOCK_PRIVATE_CREDIT.
    -- Later this could become a foreign key to an assets table.
    asset           TEXT            NOT NULL,

    -- NUMERIC stores exact decimal values.
    --
    -- NUMERIC(36, 18) allows:
    -- 36 total decimal digits,
    -- 18 of which may appear after the decimal point.
    --
    -- This is used instead of FLOAT or DOUBLE PRECISION because floating-point
    -- arithmetic cannot represent many decimal values exactly.
    deposit_amount  NUMERIC(36, 18) NOT NULL
    -- CHECK adds a rule that each row must satisfy.
    -- A deposit must be greater than zero.
        CHECK (deposit_amount > 0),

    -- Leverage also uses NUMERIC because it represents a financial ratio.
    target_leverage NUMERIC(10, 4)  NOT NULL
        -- Only leverage values between 1x and 3x are accepted.
        CHECK ( target_leverage >= 1 AND target_leverage <= 3 ),

    -- The column uses the position_status ENUM created earlier.
    --
    -- When the API inserts a position without specifying a status,
    -- it begins in REQUESTED.
    status          position_status NOT NULL DEFAULT 'REQUESTED',

    -- BOOLEAN stores true or false.
    --
    -- Closing is asynchronous. The API can set this to true, then the worker
    -- later performs the actual unwind.
    close_requested BOOLEAN         NOT NULL DEFAULT false,

    -- version will support optimistic locking.
    --
    -- Example:
    -- UPDATE positions
    -- SET status = 'ACTIVE', version = version + 1
    -- WHERE id = ... AND version = 3;
    --
    -- If another worker already changed the row, version is no longer 3 and
    -- the UPDATE modifies zero rows. That tells us we lost the race.
    version         BIGINT          NOT NULL DEFAULT 0,

    -- Creation timestamp.
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT now(),

    -- Last modification timestamp.
    --
    -- PostgreSQL does not update this automatically.
    -- Our UPDATE statements must explicitly set updated_at = now().
    updated_at      TIMESTAMPTZ     NOT NULL DEFAULT now()
);


-- CREATE INDEX creates an additional lookup structure.
--
-- Without an index, PostgreSQL may need to scan every row in positions to find
-- one user's positions.
--
-- With this index, queries such as:
--
-- SELECT * FROM positions WHERE user_id = '...';
--
-- can locate matching rows efficiently.
CREATE INDEX positions_user_id_idx ON positions (user_id);


-- This index helps queries that search by workflow state, such as:
--
-- SELECT * FROM positions WHERE status = 'AWAITING_EPOCH';
CREATE INDEX positions_status_idx ON positions (status);


-- This table stores durable work for the Rust worker.
--
-- The API inserts jobs. Worker processes claim and execute them.
-- Because the jobs are stored in PostgreSQL, they survive process crashes.
CREATE TABLE workflow_jobs
(

    -- Unique job identifier.
    id           UUID PRIMARY KEY             DEFAULT gen_random_uuid(),

    -- The position this job belongs to.
    --
    -- The foreign key prevents jobs from referring to nonexistent positions.
    position_id  UUID                NOT NULL REFERENCES positions (id),

    -- Describes what kind of work should run.
    --
    -- Examples might include:
    -- OPEN_POSITION
    -- CLOSE_POSITION
    -- RECONCILE_TRANSACTION
    job_type     TEXT                NOT NULL,

    -- New jobs begin as PENDING.
    status       workflow_job_status NOT NULL DEFAULT 'PENDING',

    -- The job cannot be claimed before this timestamp.
    --
    -- For a new job, now() makes it immediately available.
    -- For a retry, we might set this to now() + interval '30 seconds'.
    available_at TIMESTAMPTZ         NOT NULL DEFAULT now(),

    -- Number of execution attempts already made.
    attempts     INTEGER             NOT NULL DEFAULT 0,

    -- Safety limit preventing infinite automatic retries.
    max_attempts INTEGER             NOT NULL DEFAULT 10,

    -- Identifier of the worker that claimed the job.
    --
    -- This might contain a pod name or process identifier.
    locked_by    TEXT,

    -- Time at which the job was claimed.
    --
    -- If a worker crashes, this helps another worker determine that the lock
    -- has become stale.
    locked_at    TIMESTAMPTZ,

    -- Stores the latest error for debugging and operational visibility.
    last_error   TEXT,

    -- Job creation time.
    created_at   TIMESTAMPTZ         NOT NULL DEFAULT now(),

    -- Time of the latest job update.
    updated_at   TIMESTAMPTZ         NOT NULL DEFAULT now()
);


-- This index is designed for the worker's job-claim query.
--
-- The worker commonly asks:
--
-- WHERE status = 'PENDING'
--   AND available_at <= now()
--
-- The WHERE clause below makes this a partial index.
-- Only PENDING jobs are included in the index.
--
-- Completed jobs do not waste index space because workers never claim them.
CREATE INDEX workflow_jobs_claim_idx ON workflow_jobs (status, available_at) WHERE status = 'PENDING';


-- This table records an append-only history of important actions.
--
-- Examples:
-- POSITION_REQUESTED
-- BRIDGE_FUNDED
-- TRANSACTION_SUBMITTED
-- TRANSACTION_REVERTED
--
-- "Append-only" means the application should insert new events rather than
-- editing old ones. Later, database permissions can enforce that.
CREATE TABLE audit_events
(

    -- BIGSERIAL is an auto-incrementing 64-bit integer.
    --
    -- PostgreSQL automatically generates values 1, 2, 3, and so on.
    -- Sequential IDs are useful here because they give events a stable order.
    id          BIGSERIAL PRIMARY KEY,

    -- The related position.
    --
    -- This is nullable because some future system-wide events may not belong
    -- to one specific position.
    position_id UUID REFERENCES positions (id),

    -- Name of the event.
    event_type  TEXT        NOT NULL,

    -- Describes who or what produced it.
    --
    -- Examples:
    -- USER
    -- API
    -- WORKER
    -- ADMIN
    actor_type  TEXT        NOT NULL,

    -- Optional identifier for the actor.
    --
    -- This could be a user UUID, worker name, or administrator identifier.
    actor_id    TEXT,

    -- JSONB stores structured JSON in PostgreSQL's binary JSON format.
    --
    -- It is useful for event-specific metadata because different event types
    -- may need different fields.
    --
    -- The empty JSON object is used by default.
    payload     JSONB       NOT NULL DEFAULT '{}'::jsonb,

    -- Time the event was recorded.
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);


-- This composite index is ordered first by position_id, then by event id.
--
-- It supports queries such as:
--
-- SELECT *
-- FROM audit_events
-- WHERE position_id = '...'
-- ORDER BY id;
CREATE INDEX audit_events_position_id_idx ON audit_events (position_id, id);


-- This table makes POST requests idempotent.
--
-- Idempotent means repeating the same request does not create a second
-- position or execute the operation twice.
CREATE TABLE idempotency_keys
(

    -- Internal identifier for this idempotency record.
    id              UUID PRIMARY KEY     DEFAULT gen_random_uuid(),

    -- The user who owns the key.
    --
    -- Different users may use the same textual idempotency key safely because
    -- the key is scoped by user.
    user_id         UUID        NOT NULL REFERENCES users (id),

    -- The operation the key belongs to.
    --
    -- For example:
    -- POST /positions
    --
    -- The same key may be valid independently for another endpoint.
    endpoint        TEXT        NOT NULL,

    -- The value received in the Idempotency-Key HTTP header.
    idempotency_key TEXT        NOT NULL,

    -- A cryptographic hash of the canonical request contents.
    --
    -- This lets the API distinguish:
    -- 1. A legitimate retry of the same request.
    -- 2. Reuse of the same key for a different request.
    request_hash    TEXT        NOT NULL,

    -- The resource created by the request.
    --
    -- For POST /positions this will hold the position UUID.
    -- It is nullable while the request is still being processed.
    resource_id     UUID,

    -- HTTP status returned for the original request.
    --
    -- Example: 202.
    response_status INTEGER,

    -- Response body returned for the original request.
    --
    -- A repeated request can return the same result without creating another
    -- position.
    response_body   JSONB,

    -- Time this key was first recorded.
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- Optional expiry time.
    --
    -- NULL means no expiry has been assigned.
    expires_at      TIMESTAMPTZ,

    -- A table constraint can involve multiple columns.
    --
    -- UNIQUE means PostgreSQL will reject two rows having the same combination
    -- of user_id, endpoint, and idempotency_key.
    --
    -- This is the actual concurrency protection. Two API processes may race,
    -- but only one can successfully insert this combination.
    CONSTRAINT idempotency_keys_unique UNIQUE (user_id, endpoint, idempotency_key)
);


-- This index helps a cleanup task find expired idempotency records.
--
-- Example:
--
-- DELETE FROM idempotency_keys
-- WHERE expires_at < now();
CREATE INDEX idempotency_keys_expires_at_idx ON idempotency_keys (expires_at);


-- COMMIT permanently applies every change made since BEGIN.
--
-- If any previous statement failed, PostgreSQL marks the transaction as
-- aborted and COMMIT will not apply a half-completed schema.
COMMIT;