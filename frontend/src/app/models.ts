export type PositionStatus =
  | 'REQUESTED'
  | 'RESERVING_FUNDS'
  | 'BRIDGE_FUNDED'
  | 'SUBSCRIPTION_PENDING'
  | 'AWAITING_EPOCH'
  | 'TOKENS_CLAIMED'
  | 'COLLATERAL_DEPOSITED'
  | 'STABLECOIN_BORROWED'
  | 'BRIDGE_REPAID'
  | 'ACTIVE'
  | 'FAILED'
  | 'MANUAL_REVIEW'
  | 'UNWINDING'
  | 'CLOSED';

export interface User {
  id: string;
  createdAt: string;
}

export interface Position {
  id: string;
  userId: string;
  asset: string;
  depositAmount: string;
  targetLeverage: string;
  status: PositionStatus;
  closeRequested: boolean;
  version: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEvent {
  id: string;
  positionId: string | null;
  eventType: string;
  actorType: string;
  actorId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface CreatePositionRequest {
  userId: string;
  asset: 'MOCK_PRIVATE_CREDIT';
  depositAmount: string;
  targetLeverage: number;
}
