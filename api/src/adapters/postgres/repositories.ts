import { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

import {
  AuditEventRepository,
  DatabaseHealth,
  IdempotencyRepository,
  NewAuditEvent,
  NewPosition,
  PositionRepository,
  Repositories,
  UnitOfWork,
  UserRepository,
  WorkflowJobRepository,
} from "../../application/ports.js";
import {
  AuditEvent,
  Position,
  PositionStatus,
  StoredIdempotencyResult,
  User,
} from "../../domain/models.js";

type Queryable = {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
};

type PositionRow = {
  id: string;
  user_id: string;
  asset: string;
  deposit_amount: string;
  target_leverage: string;
  status: PositionStatus;
  close_requested: boolean;
  version: string;
  created_at: Date;
  updated_at: Date;
};

type AuditEventRow = {
  id: string;
  position_id: string | null;
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  payload: Record<string, unknown>;
  created_at: Date;
};

function mapPosition(row: PositionRow): Position {
  return {
    id: row.id,
    userId: row.user_id,
    asset: row.asset,
    depositAmount: row.deposit_amount,
    targetLeverage: row.target_leverage,
    status: row.status,
    closeRequested: row.close_requested,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAuditEvent(row: AuditEventRow): AuditEvent {
  return {
    id: row.id,
    positionId: row.position_id,
    eventType: row.event_type,
    actorType: row.actor_type,
    actorId: row.actor_id,
    payload: row.payload,
    createdAt: row.created_at,
  };
}

class PostgresUserRepository implements UserRepository {
  constructor(private readonly database: Queryable) {}

  async create(): Promise<User> {
    const result = await this.database.query<{ id: string; created_at: Date }>(
      "INSERT INTO users DEFAULT VALUES RETURNING id, created_at",
    );
    return { id: result.rows[0].id, createdAt: result.rows[0].created_at };
  }

  async exists(id: string): Promise<boolean> {
    const result = await this.database.query(
      "SELECT 1 FROM users WHERE id = $1",
      [id],
    );
    return result.rowCount !== 0;
  }
}

class PostgresPositionRepository implements PositionRepository {
  constructor(private readonly database: Queryable) {}

  async create(input: NewPosition): Promise<Position> {
    const result = await this.database.query<PositionRow>(
      `
      INSERT INTO positions (
        user_id,
        asset,
        deposit_amount,
        target_leverage
      )
      VALUES ($1, $2, $3, $4)
      RETURNING *
      `,
      [
        input.userId,
        input.asset,
        input.depositAmount,
        input.targetLeverage,
      ],
    );
    return mapPosition(result.rows[0]);
  }

  async list(userId?: string): Promise<Position[]> {
    const result = userId
      ? await this.database.query<PositionRow>(
          `
          SELECT *
          FROM positions
          WHERE user_id = $1
          ORDER BY created_at DESC
          `,
          [userId],
        )
      : await this.database.query<PositionRow>(
          `
          SELECT *
          FROM positions
          ORDER BY created_at DESC
          `,
        );

    return result.rows.map(mapPosition);
  }

  async findById(id: string): Promise<Position | null> {
    const result = await this.database.query<PositionRow>(
      "SELECT * FROM positions WHERE id = $1",
      [id],
    );
    return result.rows[0] ? mapPosition(result.rows[0]) : null;
  }

  async findByIdForUpdate(id: string): Promise<Position | null> {
    const result = await this.database.query<PositionRow>(
      "SELECT * FROM positions WHERE id = $1 FOR UPDATE",
      [id],
    );
    return result.rows[0] ? mapPosition(result.rows[0]) : null;
  }

  async markCloseRequested(id: string): Promise<Position> {
    const result = await this.database.query<PositionRow>(
      `
      UPDATE positions
      SET close_requested = true,
          version = version + 1,
          updated_at = now()
      WHERE id = $1
      RETURNING *
      `,
      [id],
    );
    return mapPosition(result.rows[0]);
  }
}

class PostgresWorkflowJobRepository implements WorkflowJobRepository {
  constructor(private readonly database: Queryable) {}

  async enqueue(positionId: string, jobType: string): Promise<void> {
    await this.database.query(
      `
      INSERT INTO workflow_jobs (position_id, job_type)
      VALUES ($1, $2)
      `,
      [positionId, jobType],
    );
  }
}

class PostgresAuditEventRepository implements AuditEventRepository {
  constructor(private readonly database: Queryable) {}

  async append(event: NewAuditEvent): Promise<void> {
    await this.database.query(
      `
      INSERT INTO audit_events (
        position_id,
        event_type,
        actor_type,
        actor_id,
        payload
      )
      VALUES ($1, $2, $3, $4, $5::jsonb)
      `,
      [
        event.positionId,
        event.eventType,
        event.actorType,
        event.actorId,
        JSON.stringify(event.payload ?? {}),
      ],
    );
  }

  async listByPosition(positionId: string): Promise<AuditEvent[]> {
    const result = await this.database.query<AuditEventRow>(
      `
      SELECT *
      FROM audit_events
      WHERE position_id = $1
      ORDER BY id ASC
      `,
      [positionId],
    );
    return result.rows.map(mapAuditEvent);
  }
}

class PostgresIdempotencyRepository implements IdempotencyRepository {
  constructor(private readonly database: Queryable) {}

  async reserve(
    userId: string,
    endpoint: string,
    key: string,
    requestHash: string,
  ): Promise<boolean> {
    const result = await this.database.query(
      `
      INSERT INTO idempotency_keys (
        user_id,
        endpoint,
        idempotency_key,
        request_hash
      )
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (user_id, endpoint, idempotency_key) DO NOTHING
      RETURNING id
      `,
      [userId, endpoint, key, requestHash],
    );
    return result.rowCount !== 0;
  }

  async findForUpdate(
    userId: string,
    endpoint: string,
    key: string,
  ): Promise<StoredIdempotencyResult | null> {
    const result = await this.database.query<{
      request_hash: string;
      response_status: number | null;
      response_body: unknown;
    }>(
      `
      SELECT request_hash, response_status, response_body
      FROM idempotency_keys
      WHERE user_id = $1
        AND endpoint = $2
        AND idempotency_key = $3
      FOR UPDATE
      `,
      [userId, endpoint, key],
    );
    const row = result.rows[0];
    return row
      ? {
          requestHash: row.request_hash,
          responseStatus: row.response_status,
          responseBody: row.response_body,
        }
      : null;
  }

  async complete(
    userId: string,
    endpoint: string,
    key: string,
    resourceId: string,
    status: number,
    responseBody: unknown,
  ): Promise<void> {
    await this.database.query(
      `
      UPDATE idempotency_keys
      SET resource_id = $1,
          response_status = $2,
          response_body = $3::jsonb
      WHERE user_id = $4
        AND endpoint = $5
        AND idempotency_key = $6
      `,
      [
        resourceId,
        status,
        JSON.stringify(responseBody),
        userId,
        endpoint,
        key,
      ],
    );
  }
}

function createRepositories(database: Queryable): Repositories {
  return {
    users: new PostgresUserRepository(database),
    positions: new PostgresPositionRepository(database),
    jobs: new PostgresWorkflowJobRepository(database),
    events: new PostgresAuditEventRepository(database),
    idempotency: new PostgresIdempotencyRepository(database),
  };
}

export class PostgresUnitOfWork implements UnitOfWork {
  constructor(private readonly pool: Pool) {}

  async run<T>(
    operation: (repositories: Repositories) => Promise<T>,
  ): Promise<T> {
    const client: PoolClient = await this.pool.connect();

    try {
      await client.query("BEGIN");
      const result = await operation(createRepositories(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

export class PostgresHealth implements DatabaseHealth {
  constructor(private readonly pool: Pool) {}

  async check(): Promise<void> {
    await this.pool.query("SELECT 1");
  }
}

export function createPostgresRepositories(pool: Pool): Repositories {
  return createRepositories(pool);
}
