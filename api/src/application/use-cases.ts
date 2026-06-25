import { createHash } from "node:crypto";

import { ConflictError, NotFoundError } from "../domain/errors.js";
import { Position, PositionStatus } from "../domain/models.js";
import {
  AuditEventRepository,
  DatabaseHealth,
  NewPosition,
  PositionRepository,
  UnitOfWork,
  UserRepository,
} from "./ports.js";

export type CreatePositionCommand = NewPosition & {
  idempotencyKey: string;
};

const createPositionEndpoint = "POST /positions";

type StoredPosition = Omit<Position, "createdAt" | "updatedAt"> & {
  createdAt: string;
  updatedAt: string;
};

function restoreStoredPosition(value: unknown): Position {
  const stored = value as StoredPosition;

  return {
    ...stored,
    status: stored.status as PositionStatus,
    createdAt: new Date(stored.createdAt),
    updatedAt: new Date(stored.updatedAt),
  };
}

function hashCreatePositionRequest(command: CreatePositionCommand): string {
  // A fixed field order gives semantically identical retries the same hash,
  // regardless of the property order in the original JSON.
  const canonicalBody = JSON.stringify({
    userId: command.userId,
    asset: command.asset,
    depositAmount: command.depositAmount,
    targetLeverage: command.targetLeverage,
  });

  return createHash("sha256").update(canonicalBody).digest("hex");
}

export class CheckHealth {
  constructor(private readonly database: DatabaseHealth) {}

  execute(): Promise<void> {
    return this.database.check();
  }
}

export class CreateUser {
  constructor(private readonly users: UserRepository) {}

  execute() {
    return this.users.create();
  }
}

export class CreatePosition {
  constructor(private readonly unitOfWork: UnitOfWork) {}

  execute(command: CreatePositionCommand): Promise<Position> {
    const requestHash = hashCreatePositionRequest(command);

    return this.unitOfWork.run(async (repositories) => {
      if (!(await repositories.users.exists(command.userId))) {
        throw new NotFoundError("User not found");
      }

      const reserved = await repositories.idempotency.reserve(
        command.userId,
        createPositionEndpoint,
        command.idempotencyKey,
        requestHash,
      );

      if (!reserved) {
        const stored = await repositories.idempotency.findForUpdate(
          command.userId,
          createPositionEndpoint,
          command.idempotencyKey,
        );

        if (!stored || stored.requestHash !== requestHash) {
          throw new ConflictError(
            "Idempotency key was already used for a different request",
          );
        }
        if (stored.responseStatus !== 202 || !stored.responseBody) {
          throw new ConflictError(
            "The original request is still being processed",
          );
        }

        return restoreStoredPosition(stored.responseBody);
      }

      const position = await repositories.positions.create(command);

      await repositories.jobs.enqueue(position.id, "OPEN_POSITION");
      await repositories.events.append({
        positionId: position.id,
        eventType: "POSITION_REQUESTED",
        actorType: "USER",
        actorId: command.userId,
        payload: {
          asset: command.asset,
          depositAmount: command.depositAmount,
          targetLeverage: command.targetLeverage,
        },
      });
      await repositories.idempotency.complete(
        command.userId,
        createPositionEndpoint,
        command.idempotencyKey,
        position.id,
        202,
        position,
      );

      return position;
    });
  }
}

export class GetPosition {
  constructor(private readonly positions: PositionRepository) {}

  async execute(id: string): Promise<Position> {
    const position = await this.positions.findById(id);
    if (!position) {
      throw new NotFoundError("Position not found");
    }
    return position;
  }
}

export class ListPositions {
  constructor(private readonly positions: PositionRepository) {}

  execute(userId?: string): Promise<Position[]> {
    return this.positions.list(userId);
  }
}

export class RequestPositionClose {
  constructor(private readonly unitOfWork: UnitOfWork) {}

  execute(id: string): Promise<Position> {
    return this.unitOfWork.run(async (repositories) => {
      let position = await repositories.positions.findByIdForUpdate(id);
      if (!position) {
        throw new NotFoundError("Position not found");
      }

      // Retrying a close request is harmless: only the first request queues work.
      if (!position.closeRequested && position.status !== "CLOSED") {
        position = await repositories.positions.markCloseRequested(position.id);
        await repositories.jobs.enqueue(position.id, "CLOSE_POSITION");
        await repositories.events.append({
          positionId: position.id,
          eventType: "POSITION_CLOSE_REQUESTED",
          actorType: "USER",
          actorId: position.userId,
        });
      }

      return position;
    });
  }
}

export class ListPositionEvents {
  constructor(
    private readonly positions: PositionRepository,
    private readonly events: AuditEventRepository,
  ) {}

  async execute(id: string) {
    if (!(await this.positions.findById(id))) {
      throw new NotFoundError("Position not found");
    }
    return this.events.listByPosition(id);
  }
}

export type UseCases = {
  checkHealth: CheckHealth;
  createUser: CreateUser;
  createPosition: CreatePosition;
  listPositions: ListPositions;
  getPosition: GetPosition;
  requestPositionClose: RequestPositionClose;
  listPositionEvents: ListPositionEvents;
};
