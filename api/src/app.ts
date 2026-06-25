import { Pool } from "pg";

import { buildHttpApp } from "./adapters/http/routes.js";
import {
  createPostgresRepositories,
  PostgresHealth,
  PostgresUnitOfWork,
} from "./adapters/postgres/repositories.js";
import {
  CheckHealth,
  CreatePosition,
  CreateUser,
  GetPosition,
  ListPositions,
  ListPositionEvents,
  RequestPositionClose,
} from "./application/use-cases.js";

// This composition root is the only place that chooses concrete technology.
// The application use cases depend on ports; here PostgreSQL and Fastify are
// plugged into those ports.
export function buildApp(pool: Pool) {
  const repositories = createPostgresRepositories(pool);
  const unitOfWork = new PostgresUnitOfWork(pool);

  return buildHttpApp({
    checkHealth: new CheckHealth(new PostgresHealth(pool)),
    createUser: new CreateUser(repositories.users),
    createPosition: new CreatePosition(unitOfWork),
    listPositions: new ListPositions(repositories.positions),
    getPosition: new GetPosition(repositories.positions),
    requestPositionClose: new RequestPositionClose(unitOfWork),
    listPositionEvents: new ListPositionEvents(
      repositories.positions,
      repositories.events,
    ),
  });
}
