import {
  AuditEvent,
  Position,
  StoredIdempotencyResult,
  User,
} from "../domain/models.js";

export type NewPosition = {
  userId: string;
  asset: string;
  depositAmount: string;
  targetLeverage: number;
};

export type NewAuditEvent = {
  positionId: string;
  eventType: string;
  actorType: string;
  actorId: string | null;
  payload?: Record<string, unknown>;
};

export interface UserRepository {
  create(): Promise<User>;
  exists(id: string): Promise<boolean>;
}

export interface PositionRepository {
  create(input: NewPosition): Promise<Position>;
  list(userId?: string): Promise<Position[]>;
  findById(id: string): Promise<Position | null>;
  findByIdForUpdate(id: string): Promise<Position | null>;
  markCloseRequested(id: string): Promise<Position>;
}

export interface WorkflowJobRepository {
  enqueue(positionId: string, jobType: string): Promise<void>;
}

export interface AuditEventRepository {
  append(event: NewAuditEvent): Promise<void>;
  listByPosition(positionId: string): Promise<AuditEvent[]>;
}

export interface IdempotencyRepository {
  reserve(
    userId: string,
    endpoint: string,
    key: string,
    requestHash: string,
  ): Promise<boolean>;
  findForUpdate(
    userId: string,
    endpoint: string,
    key: string,
  ): Promise<StoredIdempotencyResult | null>;
  complete(
    userId: string,
    endpoint: string,
    key: string,
    resourceId: string,
    status: number,
    responseBody: unknown,
  ): Promise<void>;
}

export type Repositories = {
  users: UserRepository;
  positions: PositionRepository;
  jobs: WorkflowJobRepository;
  events: AuditEventRepository;
  idempotency: IdempotencyRepository;
};

export interface UnitOfWork {
  run<T>(operation: (repositories: Repositories) => Promise<T>): Promise<T>;
}

export interface DatabaseHealth {
  check(): Promise<void>;
}
