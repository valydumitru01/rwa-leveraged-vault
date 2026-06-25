import { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import Fastify, { FastifyInstance } from "fastify";

import { UseCases } from "../../application/use-cases.js";
import { ConflictError, NotFoundError } from "../../domain/errors.js";
import { AuditEvent, Position, User } from "../../domain/models.js";
import {
  AuditEventResponseSchema,
  ClosePositionResponseSchema,
  CreatePositionBodySchema,
  ErrorResponseSchema,
  IdempotencyHeadersSchema,
  ListPositionsQuerySchema,
  PositionParamsSchema,
  PositionResponseSchema,
  UserResponseSchema,
} from "./schemas.js";

function presentUser(user: User) {
  return {
    id: user.id,
    createdAt: user.createdAt.toISOString(),
  };
}

function presentPosition(position: Position) {
  return {
    ...position,
    createdAt: position.createdAt.toISOString(),
    updatedAt: position.updatedAt.toISOString(),
  };
}

function presentAuditEvent(event: AuditEvent) {
  return {
    ...event,
    createdAt: event.createdAt.toISOString(),
  };
}

export function buildHttpApp(useCases: UseCases): FastifyInstance {
  const app = Fastify({ logger: true }).withTypeProvider<TypeBoxTypeProvider>();

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof NotFoundError) {
      return reply.code(404).send({ error: error.message });
    }
    if (error instanceof ConflictError) {
      return reply.code(409).send({ error: error.message });
    }
    if (
      typeof error === "object" &&
      error !== null &&
      "validation" in error
    ) {
      const message =
        "message" in error && typeof error.message === "string"
          ? error.message
          : "Invalid request";
      return reply.code(400).send({ error: message });
    }

    app.log.error(error);
    return reply.code(500).send({ error: "Internal server error" });
  });

  app.get("/health", async () => {
    await useCases.checkHealth.execute();
    return { status: "ok" };
  });

  app.post(
    "/users",
    {
      schema: {
        response: {
          201: UserResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (_request, reply) => {
      const user = await useCases.createUser.execute();
      return reply.code(201).send(presentUser(user));
    },
  );

  app.get(
    "/positions",
    {
      schema: {
        querystring: ListPositionsQuerySchema,
        response: {
          200: Type.Array(PositionResponseSchema),
          400: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const positions = await useCases.listPositions.execute(
        request.query.userId,
      );
      return positions.map(presentPosition);
    },
  );

  app.post(
    "/positions",
    {
      schema: {
        body: CreatePositionBodySchema,
        headers: IdempotencyHeadersSchema,
        response: {
          202: PositionResponseSchema,
          400: ErrorResponseSchema,
          404: ErrorResponseSchema,
          409: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const position = await useCases.createPosition.execute({
        ...request.body,
        idempotencyKey: request.headers["idempotency-key"],
      });
      return reply.code(202).send(presentPosition(position));
    },
  );

  app.get(
    "/positions/:id",
    {
      schema: {
        params: PositionParamsSchema,
        response: {
          200: PositionResponseSchema,
          400: ErrorResponseSchema,
          404: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const position = await useCases.getPosition.execute(request.params.id);
      return presentPosition(position);
    },
  );

  app.post(
    "/positions/:id/close",
    {
      schema: {
        params: PositionParamsSchema,
        response: {
          202: ClosePositionResponseSchema,
          400: ErrorResponseSchema,
          404: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const position = await useCases.requestPositionClose.execute(
        request.params.id,
      );
      return reply.code(202).send({
        id: position.id,
        status: position.status,
        closeRequested: position.closeRequested,
      });
    },
  );

  app.get(
    "/positions/:id/events",
    {
      schema: {
        params: PositionParamsSchema,
        response: {
          200: Type.Array(AuditEventResponseSchema),
          400: ErrorResponseSchema,
          404: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const events = await useCases.listPositionEvents.execute(
        request.params.id,
      );
      return events.map(presentAuditEvent);
    },
  );

  return app;
}
