import { Type } from "@sinclair/typebox";

import {
  PositionStatus,
  positionStatuses,
} from "../../domain/models.js";

export const PositionStatusSchema = Type.Unsafe<PositionStatus>({
  type: "string",
  enum: [...positionStatuses],
});

export const ErrorResponseSchema = Type.Object({
  error: Type.String(),
});

export const UserResponseSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  createdAt: Type.String({ format: "date-time" }),
});

export const PositionResponseSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  userId: Type.String({ format: "uuid" }),
  asset: Type.String(),
  depositAmount: Type.String(),
  targetLeverage: Type.String(),
  status: PositionStatusSchema,
  closeRequested: Type.Boolean(),
  version: Type.String(),
  createdAt: Type.String({ format: "date-time" }),
  updatedAt: Type.String({ format: "date-time" }),
});

export const CreatePositionBodySchema = Type.Object({
  userId: Type.String({ format: "uuid" }),
  asset: Type.Literal("MOCK_PRIVATE_CREDIT"),
  depositAmount: Type.String({
    pattern: "^[0-9]+(?:\\.[0-9]{1,18})?$",
  }),
  targetLeverage: Type.Number({ minimum: 1, maximum: 3 }),
});

export const PositionParamsSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
});

export const ListPositionsQuerySchema = Type.Object({
  userId: Type.Optional(Type.String({ format: "uuid" })),
});

export const IdempotencyHeadersSchema = Type.Object({
  "idempotency-key": Type.String({ minLength: 1, maxLength: 128 }),
});

export const ClosePositionResponseSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  status: PositionStatusSchema,
  closeRequested: Type.Boolean(),
});

export const AuditEventResponseSchema = Type.Object({
  id: Type.String(),
  positionId: Type.Union([Type.String({ format: "uuid" }), Type.Null()]),
  eventType: Type.String(),
  actorType: Type.String(),
  actorId: Type.Union([Type.String(), Type.Null()]),
  payload: Type.Record(Type.String(), Type.Unknown()),
  createdAt: Type.String({ format: "date-time" }),
});
