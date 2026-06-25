export const positionStatuses = [
  "REQUESTED",
  "RESERVING_FUNDS",
  "BRIDGE_FUNDED",
  "SUBSCRIPTION_PENDING",
  "AWAITING_EPOCH",
  "TOKENS_CLAIMED",
  "COLLATERAL_DEPOSITED",
  "STABLECOIN_BORROWED",
  "BRIDGE_REPAID",
  "ACTIVE",
  "FAILED",
  "MANUAL_REVIEW",
  "UNWINDING",
  "CLOSED",
] as const;

export type PositionStatus = (typeof positionStatuses)[number];

export type User = {
  id: string;
  createdAt: Date;
};

export type Position = {
  id: string;
  userId: string;
  asset: string;
  depositAmount: string;
  targetLeverage: string;
  status: PositionStatus;
  closeRequested: boolean;
  version: string;
  createdAt: Date;
  updatedAt: Date;
};

export type AuditEvent = {
  id: string;
  positionId: string | null;
  eventType: string;
  actorType: string;
  actorId: string | null;
  payload: Record<string, unknown>;
  createdAt: Date;
};

export type StoredIdempotencyResult = {
  requestHash: string;
  responseStatus: number | null;
  responseBody: unknown;
};
